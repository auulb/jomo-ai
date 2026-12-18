import fs from 'node:fs';
import path from 'node:path';
import {
  getPreviousMonthPeriod,
  inferControlledTags,
  type Edition,
  type SourcesConfig,
} from '@shared/index';
import { loadSourcesConfig } from '../config-loader';
import { formatDateInShanghai } from '../date-utils';
import { createFetchHttpClient } from '../http';
import { compareSignalsWithinSource } from '../ranking';
import { MONTHLY_SECTION_CAP } from '../storage';
import type { Clock } from '../types';
import {
  aggregateJwj330MonthRepo,
  aggregateMonthlyRankKey,
  aggregateToSignal,
  aggregateTodayJobMonthRepo,
  deduplicateRenamedMonthlyAggregates,
  mergeMonthlyOriginAggregates,
} from './aggregate';
import { isAiRelevantRepo, isNsfwOrSpamRepo, isSuspiciousFakeDelta } from './cleaning';
import {
  buildAndWriteFrozenHistoricalEdition,
  buildAndWriteMergedLiveEdition,
  readExistingEditionIndex,
  readExistingMonthlyEdition,
  rebuildAndWriteEditionIndex,
} from './merge';
import { enrichRepoMetadataWithCache } from './metadata-cache';
import { scanJwj330Directory, scanTodayJobDirectory } from './parsers';
import { dedupAndLocalizeSelectedRepos } from './translate-dedup';
import type {
  LegacyBackfillOptions,
  LegacyBackfillResult,
  MonthlyRepoAggregate,
  ParsedLegacyObservation,
  RepoMetadataCache,
} from './types';

function propagateKnownMetadataAcrossMonths(
  monthlyAggregates: ReadonlyMap<string, MonthlyRepoAggregate[]>,
): void {
  const knownDescBySlug = new Map<string, string>();
  const knownLangBySlug = new Map<string, string>();
  const knownCreatedBySlug = new Map<string, string>();

  for (const [, aggs] of monthlyAggregates) {
    for (const agg of aggs) {
      if (agg.description && !knownDescBySlug.has(agg.slug)) {
        knownDescBySlug.set(agg.slug, agg.description);
      }
      if (agg.language && !knownLangBySlug.has(agg.slug)) {
        knownLangBySlug.set(agg.slug, agg.language);
      }
      if (agg.createdAt && !knownCreatedBySlug.has(agg.slug)) {
        knownCreatedBySlug.set(agg.slug, agg.createdAt);
      }
    }
  }
  for (const [, aggs] of monthlyAggregates) {
    for (const agg of aggs) {
      if (!agg.description) {
        const known = knownDescBySlug.get(agg.slug);
        if (known) agg.description = known;
      }
      if (!agg.language) {
        const known = knownLangBySlug.get(agg.slug);
        if (known) agg.language = known;
      }
      if (!agg.createdAt) {
        const known = knownCreatedBySlug.get(agg.slug);
        if (known) agg.createdAt = known;
      }
    }
  }
}

function collectSlugsNeedingEnrichment(
  monthlyAggregates: ReadonlyMap<string, MonthlyRepoAggregate[]>,
  maxCandidatesPerMonth: number,
): string[] {
  const sortedMonthsDesc = [...monthlyAggregates.keys()].sort((a, b) => b.localeCompare(a));
  const tier1Slugs = new Set<string>();
  const tier2Slugs = new Set<string>();

  for (const month of sortedMonthsDesc) {
    const aggs = monthlyAggregates.get(month) ?? [];
    const withDescription: MonthlyRepoAggregate[] = [];
    for (const agg of aggs) {
      const needsCreatedAtForFakeDeltaCheck =
        Boolean(agg.fromGhArchiveGrowth) &&
        !agg.createdAt &&
        agg.current >= 2000 &&
        agg.deltaMonth >= agg.current * 0.95;

      if (!agg.description || agg.current <= 0 || needsCreatedAtForFakeDeltaCheck) {
        tier1Slugs.add(agg.slug);
      } else if (agg.topics.length === 0) {
        withDescription.push(agg);
      }
    }
    const sorted = withDescription.sort(
      (a, b) => aggregateMonthlyRankKey(b) - aggregateMonthlyRankKey(a),
    );
    for (const agg of sorted.slice(0, maxCandidatesPerMonth)) {
      if (!tier1Slugs.has(agg.slug)) {
        tier2Slugs.add(agg.slug);
      }
    }
  }

  for (const slug of tier2Slugs) {
    tier1Slugs.add(slug);
  }
  return [...tier1Slugs];
}

function applyMetadataAndPostEnrichmentChecks(
  monthlyAggregates: Map<string, MonthlyRepoAggregate[]>,
  metadataCache: RepoMetadataCache,
): void {
  for (const [month, aggs] of monthlyAggregates) {
    for (const agg of aggs) {
      const meta = metadataCache.repos[agg.slug];
      if (!meta) continue;
      if (!meta.not_found && meta.full_name && meta.full_name.includes('/')) {
        agg.fullName = meta.full_name;
        agg.slug = meta.full_name.toLowerCase();
        agg.canonicalId = `repo:${agg.slug}`;
        agg.url = `https://github.com/${meta.full_name}`;
      }
      if (!agg.description && meta.description) {
        agg.description = meta.description;
      }
      if (meta.topics.length > 0) {
        agg.topics = [...meta.topics];
      }
      if (!agg.language && meta.language) {
        agg.language = meta.language;
      }
      if (!agg.createdAt && meta.created_at) {
        agg.createdAt = meta.created_at;
      }
      agg.archived = meta.archived;
      agg.notFound = meta.not_found;

      if (agg.current <= 0 && meta.stargazers_count > 0) {
        agg.current = meta.stargazers_count;
        agg.baseline =
          agg.deltaMonth > 0 ? Math.max(0, agg.current - agg.deltaMonth) : agg.current;
      }
    }

    const postChecked: MonthlyRepoAggregate[] = [];
    for (const agg of aggs) {
      if (agg.current < agg.deltaMonth) {
        agg.current = agg.deltaMonth;
        agg.baseline = 0;
      }
      // Deferred fake-delta validation for gharchive_growth once GitHub `created_at` is known:
      // genuine newborn viral AI repos created in `agg.month` survive; established repos with
      // full-star dumps (`growth >= stars * 0.95` and `created_at < month`) are rejected.
      if (
        agg.fromGhArchiveGrowth &&
        agg.deltaMonth > 0 &&
        isSuspiciousFakeDelta({
          stars: agg.current,
          growth: agg.deltaMonth,
          month: agg.month,
          createdAt: agg.createdAt,
        })
      ) {
        continue;
      }
      postChecked.push(agg);
    }

    monthlyAggregates.set(month, deduplicateRenamedMonthlyAggregates(postChecked));
  }
}

/**
 * Single top-level entry point for cleaning, enriching, AI-filtering, globally deduplicating,
 * translating, and merging legacy GitHub history from `jwj330/jwj330.github.io` and
 * `auulb/todayJob` into standard monthly Editions under `open-source`.
 */
export async function runLegacyBackfill(
  options: LegacyBackfillOptions,
): Promise<LegacyBackfillResult> {
  const configDir = options.configDir ?? path.resolve(process.cwd(), 'config');
  const httpClient = options.httpClient ?? createFetchHttpClient();
  const clock: Clock = options.clock ?? { now: () => new Date() };
  const env = options.env ?? process.env;
  const metadataCachePath =
    options.metadataCachePath ??
    path.join(options.dataDir, 'state/legacy-github-metadata-cache.json');
  const maxCandidatesPerMonth = options.maxCandidatesPerMonthBeforeFilter ?? 500;

  const { dateStr, isoStr } = formatDateInShanghai(clock.now());
  const sourcesConfig: SourcesConfig = loadSourcesConfig(configDir);

  // Remove stale legacy Daily Edition cooldown state file if present
  const staleCooldownsPath = path.join(options.dataDir, 'state/cooldowns.json');
  if (fs.existsSync(staleCooldownsPath)) {
    fs.rmSync(staleCooldownsPath, { force: true });
  }

  // Step 1: Parse both legacy repositories & build per-month aggregates
  const jwjObs = options.jwj330Dir ? scanJwj330Directory(options.jwj330Dir) : [];
  const tjObs = options.todayJobDir ? scanTodayJobDirectory(options.todayJobDir) : [];
  const allObservations = [...jwjObs, ...tjObs];

  const jwjMonthEndSnapshots = new Map<string, Map<string, { date: string; stars: number }>>();
  for (const obs of jwjObs) {
    if (
      obs.recordKind !== 'top1000_json' &&
      obs.recordKind !== 'top5000_json' &&
      obs.recordKind !== 'lang_top10_md'
    ) {
      continue;
    }
    let slugMap = jwjMonthEndSnapshots.get(obs.month);
    if (!slugMap) {
      slugMap = new Map();
      jwjMonthEndSnapshots.set(obs.month, slugMap);
    }
    const prev = slugMap.get(obs.slug);
    if (!prev || obs.date > prev.date || (obs.date === prev.date && obs.stars > prev.stars)) {
      slugMap.set(obs.slug, { date: obs.date, stars: obs.stars });
    }
  }

  const jwjByMonth = new Map<string, Map<string, ParsedLegacyObservation[]>>();
  const tjByMonth = new Map<string, Map<string, ParsedLegacyObservation[]>>();
  const allMonthsSet = new Set<string>();

  for (const obs of jwjObs) {
    allMonthsSet.add(obs.month);
    let m = jwjByMonth.get(obs.month);
    if (!m) {
      m = new Map();
      jwjByMonth.set(obs.month, m);
    }
    const arr = m.get(obs.slug);
    if (arr) arr.push(obs);
    else m.set(obs.slug, [obs]);
  }
  for (const obs of tjObs) {
    allMonthsSet.add(obs.month);
    let m = tjByMonth.get(obs.month);
    if (!m) {
      m = new Map();
      tjByMonth.set(obs.month, m);
    }
    const arr = m.get(obs.slug);
    if (arr) arr.push(obs);
    else m.set(obs.slug, [obs]);
  }

  const monthlyAggregates = new Map<string, MonthlyRepoAggregate[]>();
  const sortedMonthsAsc = [...allMonthsSet].sort();

  for (const month of sortedMonthsAsc) {
    const jwjSlugMap = jwjByMonth.get(month) ?? new Map<string, ParsedLegacyObservation[]>();
    const tjSlugMap = tjByMonth.get(month) ?? new Map<string, ParsedLegacyObservation[]>();
    const prevEndMap = jwjMonthEndSnapshots.get(getPreviousMonthPeriod(month));

    const monthSlugs = new Set<string>([...jwjSlugMap.keys(), ...tjSlugMap.keys()]);
    const aggs: MonthlyRepoAggregate[] = [];

    for (const slug of monthSlugs) {
      const jwjRecords = jwjSlugMap.get(slug) ?? [];
      const tjRecords = tjSlugMap.get(slug) ?? [];
      const prevSnap = prevEndMap?.get(slug);
      const prevSnapDay = prevSnap ? Number(prevSnap.date.slice(8, 10)) : 0;
      const prevBaseline = prevSnap && prevSnapDay >= 24 ? prevSnap.stars : undefined;

      const jwjAgg = aggregateJwj330MonthRepo(month, slug, jwjRecords, prevBaseline);
      const tjAgg = aggregateTodayJobMonthRepo(month, slug, tjRecords);
      const merged = mergeMonthlyOriginAggregates(jwjAgg, tjAgg);
      if (!merged) continue;
      if (isNsfwOrSpamRepo(merged.fullName, merged.description)) continue;
      aggs.push(merged);
    }

    if (aggs.length > 0) {
      monthlyAggregates.set(month, aggs);
    }
  }

  propagateKnownMetadataAcrossMonths(monthlyAggregates);

  // Step 2: Enrich missing metadata/topics/created_at via cached GitHub API & run post-enrichment checks
  const slugsToEnrich = collectSlugsNeedingEnrichment(monthlyAggregates, maxCandidatesPerMonth);
  const githubToken = options.githubToken ?? env.GITHUB_TOKEN ?? env.GH_TOKEN;
  const enrichResult = await enrichRepoMetadataWithCache({
    slugsToEnrich,
    cachePath: metadataCachePath,
    httpClient,
    isoStr,
    ...(githubToken ? { githubToken } : {}),
    ...(options.maxConcurrency !== undefined ? { maxConcurrency: options.maxConcurrency } : {}),
    ...(options.skipMetadataFetch ? { skipFetch: true } : {}),
  });

  applyMetadataAndPostEnrichmentChecks(monthlyAggregates, enrichResult.cache);

  // Step 3: Strict AI filtering & Monthly Top 60 selection FIRST (before any translation!)
  // Preserve ALL existing editions (both active live AND already-frozen multi-section editions)
  const existingEditionsByMonth = new Map<string, Edition>();
  const existingLiveOpenSourceIdsByMonth = new Map<string, Set<string>>();
  const selectedByMonth = new Map<
    string,
    { totalAiCount: number; selected: MonthlyRepoAggregate[] }
  >();

  for (const month of sortedMonthsAsc) {
    const aggs = monthlyAggregates.get(month) ?? [];
    const existingEdition = readExistingMonthlyEdition(options.dataDir, month);
    if (existingEdition) {
      existingEditionsByMonth.set(month, existingEdition);
    }
    const isActiveLiveMonth = Boolean(existingEdition && !existingEdition.frozen);
    if (existingEdition && isActiveLiveMonth) {
      existingLiveOpenSourceIdsByMonth.set(
        month,
        new Set(
          existingEdition.signals
            .filter((s) => s.section === 'open-source')
            .map((s) => s.id.toLowerCase()),
        ),
      );
    }

    const aiFiltered = aggs.filter((agg) => {
      if (agg.notFound) return false;
      return isAiRelevantRepo({
        fullName: agg.fullName,
        description: agg.description,
        topics: agg.topics,
        language: agg.language,
      });
    });

    if (aiFiltered.length === 0 && !existingEdition) {
      continue;
    }

    const provisionalSignals = aiFiltered.map((agg) => ({
      agg,
      signal: aggregateToSignal(agg, {
        title_zh: agg.fullName,
        summary_zh: null,
        tags: inferControlledTags(
          `${agg.fullName} ${agg.description} ${agg.topics.join(' ')}`,
          'open-source',
        ),
        translation_status: 'pending',
      }),
    }));
    provisionalSignals.sort((a, b) => compareSignalsWithinSource(a.signal, b.signal));

    if (isActiveLiveMonth && existingEdition) {
      const existingIds = existingLiveOpenSourceIdsByMonth.get(month)!;
      const overlapping: MonthlyRepoAggregate[] = [];
      const brandNew: MonthlyRepoAggregate[] = [];

      // Keep top brand-new candidates (up to MONTHLY_SECTION_CAP) so they compete fairly
      // with existing live signals during re-ranking in Step 5 before the 60-item cap!
      for (const { agg } of provisionalSignals) {
        if (existingIds.has(agg.canonicalId.toLowerCase())) {
          overlapping.push(agg);
        } else if (brandNew.length < MONTHLY_SECTION_CAP) {
          brandNew.push(agg);
        }
      }

      selectedByMonth.set(month, {
        totalAiCount:
          existingIds.size +
          aiFiltered.filter((a) => !existingIds.has(a.canonicalId.toLowerCase())).length,
        selected: [...overlapping, ...brandNew],
      });
    } else {
      selectedByMonth.set(month, {
        totalAiCount: aiFiltered.length,
        selected: provisionalSignals.slice(0, MONTHLY_SECTION_CAP).map((p) => p.agg),
      });
    }
  }

  // Step 4: Global canonical deduplication across months -> cache lookup -> single-pass LLM translation
  const locResult = await dedupAndLocalizeSelectedRepos({
    dataDir: options.dataDir,
    selectedByMonth,
    existingLiveOpenSourceIdsByMonth,
    sourcesConfig,
    env,
    httpClient,
    dateStr,
    isoStr,
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.skipTranslation ? { skipTranslation: true } : {}),
  });

  // Step 5: Build & validate monthly Editions (merge live + rollup, preserve frozen multi-section editions)
  const existingIndexInfo = readExistingEditionIndex(options.dataDir);
  const healthySourcesCount = existingIndexInfo.sourceHealth.filter((h) => h.ok).length;
  const totalSourcesCount = existingIndexInfo.sourceHealth.length;
  const writtenEditions = new Map<string, Edition>();

  for (const month of sortedMonthsAsc) {
    const entry = selectedByMonth.get(month);
    if (!entry) continue;

    const existingEdition = existingEditionsByMonth.get(month) ?? null;
    if (existingEdition && !existingEdition.frozen) {
      const updated = buildAndWriteMergedLiveEdition({
        dataDir: options.dataDir,
        month,
        isoStr,
        existingLive: existingEdition,
        selectedAggs: entry.selected,
        resolvedTranslations: locResult.resolvedTranslations,
      });
      writtenEditions.set(month, updated);
    } else {
      const frozen = buildAndWriteFrozenHistoricalEdition({
        dataDir: options.dataDir,
        month,
        isoStr,
        totalAiCount: entry.totalAiCount,
        selectedAggs: entry.selected,
        existingFrozen: existingEdition,
        healthySourcesCount,
        totalSourcesCount,
        resolvedTranslations: locResult.resolvedTranslations,
      });
      writtenEditions.set(month, frozen);
    }
  }

  // Step 6: Rebuild and validate editions/index.json
  const indexPath = rebuildAndWriteEditionIndex({
    dataDir: options.dataDir,
    isoStr,
    dateStr,
    writtenEditions,
    existingIndexInfo,
  });

  return {
    monthsWritten: [...writtenEditions.keys()].sort((a, b) => b.localeCompare(a)),
    totalParsedObservations: allObservations.length,
    uniqueReposEnrichedFromApi: enrichResult.fetchedFromApi,
    uniqueReposFromMetadataCache: enrichResult.reusedFromCache,
    uniqueAiReposSelected: locResult.uniqueAiReposSelected,
    uniqueReposTranslatedViaLlm: locResult.uniqueReposTranslatedViaLlm,
    uniqueReposReusedFromTranslationCache: locResult.uniqueReposReusedFromTranslationCache,
    metadataCachePath,
    indexPath,
  };
}
