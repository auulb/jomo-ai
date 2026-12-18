import fs from 'node:fs';
import path from 'node:path';
import {
  SECTION_IDS,
  getWebsiteSourceLabel,
  inferControlledTags,
  resolveWebsiteSourceId,
  sanitizeTags,
  validateEdition,
  validateEditionIndex,
  type ControlledTag,
  type Edition,
  type EditionIndex,
  type MetricDeltaKind,
  type MonthIndexEntry,
  type PackagePulseItem,
  type SectionId,
  type Signal,
  type SourceHealth,
  type SourceMetricEntry,
  type SourcesConfig,
  type TranslationStatus,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';
import { loadSourcesConfig } from '../config-loader';
import { formatDateInShanghai } from '../date-utils';
import { createFetchHttpClient } from '../http';
import {
  translateCandidatesWaterfall,
  type LocalizationCandidate,
} from '../localization/batch-translator';
import {
  computeContentHash,
  loadTranslationCache,
  lookupReusableCacheEntry,
  normalizeTitleForHash,
  saveTranslationCache,
  type TranslationCache,
} from '../localization/cache';
import { compareSignalsWithinSource, countCoveredSources } from '../ranking';
import { MONTHLY_SECTION_CAP, writeJsonAtomic } from '../storage';
import type { Clock } from '../types';
import { isAiRelevantRepo, isNsfwOrSpamRepo } from './cleaning';
import { enrichRepoMetadataWithCache } from './metadata-cache';
import { scanJwj330Directory, scanTodayJobDirectory } from './parsers';
import type {
  LegacyBackfillOptions,
  LegacyBackfillResult,
  MonthlyRepoAggregate,
  ParsedLegacyObservation,
  RepoMetadataCache,
} from './types';

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function formatMonthLabel(monthStr: string): string {
  const [year, month] = monthStr.split('-');
  return `${year} 年 ${Number(month)} 月`;
}

function previousMonthPeriod(period: string): string {
  const [yStr, mStr] = period.split('-');
  let year = Number(yStr);
  let month = Number(mStr) - 1;
  if (month <= 0) {
    year -= 1;
    month = 12;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function buildSectionCounts(
  signals: readonly Signal[],
  packages: { pypi: readonly PackagePulseItem[]; npm: readonly PackagePulseItem[] },
): Partial<Record<SectionId, number>> {
  const counts: Partial<Record<SectionId, number>> = {};
  for (const sec of SECTION_IDS) {
    counts[sec] = 0;
  }
  for (const sig of signals) {
    counts[sig.section] = (counts[sig.section] ?? 0) + 1;
  }
  counts['package-pulse'] = packages.pypi.length + packages.npm.length;
  return counts;
}

function resolveExistingSignalPrimarySourceId(raw: Signal): string {
  if (raw.primary_metric.source_id && raw.primary_metric.source_id.trim().length > 0) {
    return resolveWebsiteSourceId(raw.primary_metric.source_id, raw.id);
  }
  const sourceLabelLower = raw.primary_metric.source.trim().toLowerCase();
  for (const [key, entry] of Object.entries(raw.sources ?? {})) {
    if (entry.label.trim().toLowerCase() === sourceLabelLower) {
      return resolveWebsiteSourceId(key, raw.id);
    }
  }
  const firstSourceKey = Object.keys(raw.sources ?? {})[0];
  if (firstSourceKey) {
    return resolveWebsiteSourceId(firstSourceKey, raw.id);
  }
  return resolveWebsiteSourceId(raw.primary_metric.source, raw.id);
}

/**
 * Projects any existing Signal read from disk onto the clean ADR-0004 schema,
 * ensuring backwards-compatible lossless merges even against pre-Ticket-01 data branches.
 */
function sanitizeExistingSignal(raw: Signal): Signal {
  const primaryWebsiteId = resolveExistingSignalPrimarySourceId(raw);
  const sources: Record<string, SourceMetricEntry> = {};
  for (const [key, entry] of Object.entries(raw.sources ?? {})) {
    const resolvedKey = resolveWebsiteSourceId(key, raw.id);
    sources[resolvedKey] = {
      label: entry.label,
      value: entry.value,
      ...(entry.delta !== undefined ? { delta: entry.delta } : {}),
      ...(entry.url !== undefined ? { url: entry.url } : {}),
      ...(entry.raw_value !== undefined ? { raw_value: entry.raw_value } : {}),
      ...(entry.raw_delta !== undefined ? { raw_delta: entry.raw_delta } : {}),
    };
  }

  return {
    id: raw.id,
    section: raw.section,
    title_en: sanitizeSignalText(raw.title_en),
    title_zh: sanitizeSignalText(raw.title_zh),
    summary_zh: raw.summary_zh !== null ? sanitizeSignalText(raw.summary_zh) : null,
    ...(raw.raw_summary_en !== undefined
      ? { raw_summary_en: sanitizeSignalText(raw.raw_summary_en) }
      : {}),
    tags: sanitizeTags(raw.tags, raw.section),
    translation_status: raw.translation_status,
    url: raw.url,
    ...(raw.papers_cool_url ? { papers_cool_url: raw.papers_cool_url } : {}),
    published_at: raw.published_at,
    first_seen_at: raw.first_seen_at,
    last_seen_at: raw.last_seen_at,
    primary_metric: {
      source: raw.primary_metric.source,
      source_id: primaryWebsiteId,
      kind: raw.primary_metric.kind,
      baseline: raw.primary_metric.baseline,
      current: raw.primary_metric.current,
      delta_24h: raw.primary_metric.delta_24h,
      delta_month: raw.primary_metric.delta_month,
      ...(raw.primary_metric.delta_kind ? { delta_kind: raw.primary_metric.delta_kind } : {}),
      ...(raw.primary_metric.appearances ? { appearances: raw.primary_metric.appearances } : {}),
      unit_label: raw.primary_metric.unit_label,
      ...(raw.primary_metric.badge ? { badge: raw.primary_metric.badge } : {}),
    },
    sources,
    co_sources: Array.isArray(raw.co_sources) ? [...raw.co_sources] : [],
    related_ids: Array.isArray(raw.related_ids) ? [...raw.related_ids] : [],
    is_newborn_month: Boolean(raw.is_newborn_month),
  };
}

function readExistingMonthlyEdition(dataDir: string, period: string): Edition | null {
  const filePath = path.join(dataDir, 'editions/monthly', `${period}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Edition;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.signals)) return null;
    const cleanSignals = raw.signals.map(sanitizeExistingSignal);
    const packages = {
      pypi: Array.isArray(raw.packages?.pypi) ? raw.packages.pypi : [],
      npm: Array.isArray(raw.packages?.npm) ? raw.packages.npm : [],
    };
    const sectionCounts = buildSectionCounts(cleanSignals, packages);
    const coveredSources = countCoveredSources(cleanSignals, packages);
    return {
      schema_version: 1,
      type: 'monthly',
      period: raw.period || period,
      generated_at: raw.generated_at,
      frozen: Boolean(raw.frozen),
      meta: {
        stats: {
          total_signals: raw.meta?.stats?.total_signals ?? cleanSignals.length,
          published_signals: cleanSignals.length,
          covered_sources: coveredSources,
          healthy_sources: raw.meta?.stats?.healthy_sources ?? 0,
          total_sources: raw.meta?.stats?.total_sources ?? 0,
          section_counts: sectionCounts,
        },
      },
      signals: cleanSignals,
      packages,
    };
  } catch {
    return null;
  }
}

function readExistingEditionIndex(dataDir: string): {
  sourceHealth: SourceHealth[];
  healthSummary?: EditionIndex['health_summary'];
  existingMonths: Map<string, MonthIndexEntry>;
} {
  const indexPath = path.join(dataDir, 'editions/index.json');
  const existingMonths = new Map<string, MonthIndexEntry>();
  if (!fs.existsSync(indexPath)) {
    return { sourceHealth: [], existingMonths };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as Partial<EditionIndex>;
    const sourceHealth = Array.isArray(raw.source_health) ? raw.source_health : [];
    if (Array.isArray(raw.months)) {
      for (const m of raw.months) {
        if (m && typeof m.period === 'string' && /^\d{4}-\d{2}$/.test(m.period)) {
          existingMonths.set(m.period, {
            period: m.period,
            label: m.label || formatMonthLabel(m.period),
            frozen: Boolean(m.frozen),
            total_signals: typeof m.total_signals === 'number' ? m.total_signals : 0,
            path: m.path || `editions/monthly/${m.period}.json`,
            section_counts: m.section_counts ?? {},
          });
        }
      }
    }
    return {
      sourceHealth,
      ...(raw.health_summary ? { healthSummary: raw.health_summary } : {}),
      existingMonths,
    };
  } catch {
    return { sourceHealth: [], existingMonths };
  }
}

function pickBestNonEmpty(...values: Array<string | undefined | null>): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function aggregateJwj330MonthRepo(
  month: string,
  slug: string,
  records: readonly ParsedLegacyObservation[],
  prevMonthEndStars: number | undefined,
): MonthlyRepoAggregate | null {
  if (records.length === 0) return null;

  const fullName = records[records.length - 1]!.fullName;
  const url = `https://github.com/${fullName}`;
  const description = pickBestNonEmpty(...records.map((r) => r.description));
  const language = pickBestNonEmpty(...records.map((r) => r.language)) || undefined;
  const createdAt = pickBestNonEmpty(...records.map((r) => r.createdAt)) || undefined;

  const allDates = [...new Set(records.map((r) => r.date))].sort();
  const firstSeenAt = allDates[0]!;
  const lastSeenAt = allDates[allDates.length - 1]!;

  // Group records by tier:
  // Tier 1: gharchive_growth JSON (past_month > past_week > past_24_hours)
  // Tier 2: Structured daily star snapshots (top1000 / top5000 / lang_top10_md)
  // Tier 3: anagithub supplement (echarts / table) — used ONLY when Tier 1 & Tier 2 have no data for this repo in this month
  const ghMonth = records.filter((r) => r.recordKind === 'gharchive_growth_month');
  const ghWeek = records.filter((r) => r.recordKind === 'gharchive_growth_week');
  const ghDay = records.filter((r) => r.recordKind === 'gharchive_growth_day');
  const snapshots = records.filter(
    (r) =>
      r.recordKind === 'top1000_json' ||
      r.recordKind === 'top5000_json' ||
      r.recordKind === 'lang_top10_md',
  );
  const anaRecords = records.filter(
    (r) =>
      r.recordKind === 'anagithub_echarts_month' ||
      r.recordKind === 'anagithub_echarts_week' ||
      r.recordKind === 'anagithub_echarts_day' ||
      r.recordKind === 'anagithub_table_md',
  );

  // Compute daily snapshot series if present
  const starsByDate = new Map<string, number>();
  for (const snap of snapshots) {
    const prev = starsByDate.get(snap.date) ?? 0;
    if (snap.stars > prev) {
      starsByDate.set(snap.date, snap.stars);
    }
  }
  const snapDates = [...starsByDate.keys()].sort();

  const maxStarsAcrossAll = Math.max(0, ...records.map((r) => r.stars));
  const latestDayGrowth =
    ghDay.length > 0 ? Math.max(...ghDay.map((r) => r.growth ?? 0)) : 0;

  let baseline = maxStarsAcrossAll;
  let current = maxStarsAcrossAll;
  let deltaMonth = 0;
  let deltaKind: MetricDeltaKind = 'total_only';
  let appearances = allDates.length;

  if (ghMonth.length > 0) {
    // Prefer end-of-month / max 30-day growth from gharchive_growth_past_month
    const best = ghMonth.reduce((acc, item) =>
      (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
    );
    deltaMonth = best.growth ?? 0;
    current = Math.max(maxStarsAcrossAll, best.stars);
    baseline = Math.max(0, current - deltaMonth);
    deltaKind = 'monthly';
  } else if (snapDates.length >= 2 || (snapDates.length === 1 && prevMonthEndStars !== undefined)) {
    const firstSnapStars = starsByDate.get(snapDates[0]!)!;
    const lastSnapStars = starsByDate.get(snapDates[snapDates.length - 1]!)!;
    const refBaseline =
      prevMonthEndStars !== undefined && prevMonthEndStars <= lastSnapStars
        ? prevMonthEndStars
        : firstSnapStars;
    const diff = lastSnapStars - refBaseline;
    current = Math.max(lastSnapStars, firstSnapStars);
    appearances = snapDates.length;
    if (diff > 0) {
      baseline = refBaseline;
      deltaMonth = diff;
      deltaKind = 'monthly';
    } else {
      baseline = current;
      deltaMonth = 0;
      deltaKind = 'total_only';
    }
  } else if (ghWeek.length > 0) {
    const best = ghWeek.reduce((acc, item) =>
      (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
    );
    deltaMonth = best.growth ?? 0;
    current = Math.max(maxStarsAcrossAll, best.stars);
    baseline = Math.max(0, current - deltaMonth);
    deltaKind = 'observed_diff';
  } else if (ghDay.length > 0) {
    const best = ghDay.reduce((acc, item) =>
      (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
    );
    deltaMonth = best.growth ?? 0;
    current = Math.max(maxStarsAcrossAll, best.stars);
    baseline = Math.max(0, current - deltaMonth);
    deltaKind = 'observed_diff';
  } else if (snapDates.length === 1) {
    current = starsByDate.get(snapDates[0]!)!;
    baseline = current;
    deltaMonth = 0;
    deltaKind = 'total_only';
    appearances = 1;
  } else if (anaRecords.length > 0) {
    // Supplement from anagithub (ECharts monthly > weekly > daily > table)
    const eMonth = anaRecords.filter((r) => r.recordKind === 'anagithub_echarts_month');
    const eWeek = anaRecords.filter((r) => r.recordKind === 'anagithub_echarts_week');
    const eDay = anaRecords.filter((r) => r.recordKind === 'anagithub_echarts_day');
    const tables = anaRecords.filter((r) => r.recordKind === 'anagithub_table_md');

    if (eMonth.length > 0) {
      const best = eMonth.reduce((acc, item) =>
        (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
      );
      deltaMonth = best.growth ?? 0;
      current = maxStarsAcrossAll;
      baseline = current > 0 ? Math.max(0, current - deltaMonth) : 0;
      deltaKind = 'monthly';
    } else if (eWeek.length > 0) {
      const best = eWeek.reduce((acc, item) =>
        (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
      );
      deltaMonth = best.growth ?? 0;
      current = maxStarsAcrossAll;
      baseline = current > 0 ? Math.max(0, current - deltaMonth) : 0;
      deltaKind = 'observed_diff';
    } else if (tables.length > 0) {
      const tableStarsByDate = new Map<string, number>();
      for (const row of tables) {
        const prev = tableStarsByDate.get(row.date) ?? 0;
        if (row.stars > prev) tableStarsByDate.set(row.date, row.stars);
      }
      const tDates = [...tableStarsByDate.keys()].sort();
      if (tDates.length >= 2) {
        const firstS = tableStarsByDate.get(tDates[0]!)!;
        const lastS = tableStarsByDate.get(tDates[tDates.length - 1]!)!;
        const diff = lastS - firstS;
        current = Math.max(firstS, lastS);
        if (diff > 0) {
          baseline = firstS;
          deltaMonth = diff;
          deltaKind = 'observed_diff';
        } else {
          baseline = current;
          deltaMonth = 0;
          deltaKind = 'total_only';
        }
      } else {
        const best = tables.reduce((acc, item) =>
          (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
        );
        deltaMonth = best.growth ?? 0;
        current = Math.max(maxStarsAcrossAll, best.stars);
        baseline = Math.max(0, current - deltaMonth);
        deltaKind = deltaMonth > 0 ? 'observed_diff' : 'total_only';
      }
    } else if (eDay.length > 0) {
      const best = eDay.reduce((acc, item) =>
        (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
      );
      deltaMonth = best.growth ?? 0;
      current = maxStarsAcrossAll;
      baseline = current > 0 ? Math.max(0, current - deltaMonth) : 0;
      deltaKind = 'observed_diff';
    }
  }

  return {
    month,
    slug,
    canonicalId: `repo:${slug}`,
    fullName,
    url,
    origin: 'jwj330',
    hasJwj330: true,
    hasTodayJob: false,
    primarySourceId: 'github_archive',
    primarySourceLabel: getWebsiteSourceLabel('github_archive'),
    baseline,
    current,
    delta24h: latestDayGrowth,
    deltaMonth,
    deltaKind,
    appearances,
    firstSeenAt,
    lastSeenAt,
    description,
    topics: [],
    ...(language ? { language } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

/**
 * Aggregates `todayJob` Trending observations for a single (month, slug) enforcing
 * the zero-fabrication rule:
 * - >= 2 distinct days AND (last - first) > 0 -> `observed_diff`
 * - 1 day OR (last - first) <= 0 -> `total_only` with `delta_month: 0` and honest `appearances`
 */
function aggregateTodayJobMonthRepo(
  month: string,
  slug: string,
  records: readonly ParsedLegacyObservation[],
): MonthlyRepoAggregate | null {
  if (records.length === 0) return null;

  const starsByDate = new Map<string, number>();
  let fullName = records[0]!.fullName;
  let language: string | undefined;

  for (const rec of records) {
    fullName = rec.fullName;
    if (rec.language) language = rec.language;
    const prev = starsByDate.get(rec.date) ?? 0;
    if (rec.stars > prev) {
      starsByDate.set(rec.date, rec.stars);
    }
  }

  const dates = [...starsByDate.keys()].sort();
  const appearances = dates.length;
  const firstSeenAt = dates[0]!;
  const lastSeenAt = dates[dates.length - 1]!;
  const firstStars = starsByDate.get(firstSeenAt)!;
  const lastStars = starsByDate.get(lastSeenAt)!;
  const maxStars = Math.max(...starsByDate.values());

  let baseline = maxStars;
  let current = maxStars;
  let deltaMonth = 0;
  let deltaKind: MetricDeltaKind = 'total_only';

  if (appearances >= 2) {
    const diff = lastStars - firstStars;
    if (diff > 0) {
      baseline = firstStars;
      current = lastStars;
      deltaMonth = diff;
      deltaKind = 'observed_diff';
    }
  }

  return {
    month,
    slug,
    canonicalId: `repo:${slug}`,
    fullName,
    url: `https://github.com/${fullName}`,
    origin: 'todayJob',
    hasJwj330: false,
    hasTodayJob: true,
    primarySourceId: 'github_trending',
    primarySourceLabel: getWebsiteSourceLabel('github_trending'),
    baseline,
    current,
    delta24h: 0,
    deltaMonth,
    deltaKind,
    appearances,
    firstSeenAt,
    lastSeenAt,
    description: '',
    topics: [],
    ...(language ? { language } : {}),
    todayJobStars: current,
    todayJobDelta: deltaMonth,
    todayJobAppearances: appearances,
  };
}

function mergeMonthlyOriginAggregates(
  jwj: MonthlyRepoAggregate | null,
  tj: MonthlyRepoAggregate | null,
): MonthlyRepoAggregate | null {
  if (jwj && !tj) return jwj;
  if (tj && !jwj) return tj;
  if (!jwj || !tj) return null;

  // Prefer exact snapshot/growth monthly delta from jwj330; otherwise prefer observed_diff over total_only
  const tierRank = (k: MetricDeltaKind, delta: number): number => {
    if (k === 'monthly' && delta > 0) return 3;
    if (k === 'observed_diff' && delta > 0) return 2;
    return 1;
  };
  const jwjTier = tierRank(jwj.deltaKind, jwj.deltaMonth);
  const tjTier = tierRank(tj.deltaKind, tj.deltaMonth);
  const winner = jwjTier >= tjTier ? jwj : tj;

  const firstSeenAt = jwj.firstSeenAt <= tj.firstSeenAt ? jwj.firstSeenAt : tj.firstSeenAt;
  const lastSeenAt = jwj.lastSeenAt >= tj.lastSeenAt ? jwj.lastSeenAt : tj.lastSeenAt;
  const current = Math.max(jwj.current, tj.current);
  const deltaMonth = winner.deltaMonth;
  const deltaKind = winner.deltaKind;
  const baseline = deltaMonth > 0 ? Math.max(0, current - deltaMonth) : current;

  return {
    ...winner,
    hasJwj330: true,
    hasTodayJob: true,
    primarySourceId: jwjTier >= tjTier ? 'github_archive' : 'github_trending',
    primarySourceLabel: getWebsiteSourceLabel(
      jwjTier >= tjTier ? 'github_archive' : 'github_trending',
    ),
    baseline,
    current,
    deltaMonth,
    deltaKind,
    appearances: Math.max(jwj.appearances, tj.appearances),
    firstSeenAt,
    lastSeenAt,
    description: pickBestNonEmpty(jwj.description, tj.description),
    language: pickBestNonEmpty(jwj.language, tj.language) || undefined,
    createdAt: pickBestNonEmpty(jwj.createdAt, tj.createdAt) || undefined,
    todayJobStars: tj.current,
    todayJobDelta: tj.deltaMonth,
    todayJobAppearances: tj.appearances,
  };
}

function aggregateMonthlyRankKey(agg: MonthlyRepoAggregate): number {
  const tier =
    agg.deltaKind === 'monthly' && agg.deltaMonth > 0
      ? 3
      : agg.deltaKind === 'observed_diff' && agg.deltaMonth > 0
        ? 2
        : 1;
  if (tier >= 2) {
    return tier * 1e12 + agg.deltaMonth * 1e6 + Math.min(agg.current, 999_999);
  }
  return tier * 1e12 + agg.appearances * 1e8 + Math.min(agg.current, 99_999_999);
}

function buildCanonicalRepoTitleEn(fullName: string, description: string): string {
  return description ? `${fullName} — ${description}` : fullName;
}

function buildCanonicalRepoSummaryEn(
  fullName: string,
  description: string,
  topics: readonly string[],
  language?: string,
): string {
  if (description) return description;
  const extras: string[] = [];
  if (language) extras.push(language);
  if (topics.length > 0) extras.push(`topics: ${topics.slice(0, 5).join(', ')}`);
  return extras.length > 0
    ? `GitHub repository ${fullName} (${extras.join('; ')})`
    : `GitHub repository ${fullName}`;
}

function aggregateToSignal(
  agg: MonthlyRepoAggregate,
  localized: {
    title_zh: string;
    summary_zh: string | null;
    tags: ControlledTag[];
    translation_status: TranslationStatus;
  },
): Signal {
  const titleEn = buildCanonicalRepoTitleEn(agg.fullName, agg.description);
  const rawSummaryEn = buildCanonicalRepoSummaryEn(
    agg.fullName,
    agg.description,
    agg.topics,
    agg.language,
  );
  const publishedAt =
    agg.createdAt && /^\d{4}-\d{2}-\d{2}/.test(agg.createdAt)
      ? agg.createdAt.includes('T')
        ? agg.createdAt
        : `${agg.createdAt.slice(0, 10)}T00:00:00Z`
      : `${agg.firstSeenAt}T00:00:00Z`;
  const isNewbornMonth = Boolean(agg.createdAt && agg.createdAt.startsWith(`${agg.month}-`));

  const sources: Record<string, SourceMetricEntry> = {};
  if (agg.hasJwj330) {
    sources.github_archive = {
      label: getWebsiteSourceLabel('github_archive'),
      value: `${formatNumber(agg.current)}★`,
      ...(agg.deltaMonth > 0 && agg.primarySourceId === 'github_archive'
        ? { delta: `+${formatNumber(agg.deltaMonth)}★`, raw_delta: agg.deltaMonth }
        : {}),
      url: agg.url,
      raw_value: agg.current,
    };
  }
  if (agg.hasTodayJob) {
    const tjStars = agg.todayJobStars ?? agg.current;
    const tjDelta = agg.todayJobDelta ?? (agg.primarySourceId === 'github_trending' ? agg.deltaMonth : 0);
    sources.github_trending = {
      label: getWebsiteSourceLabel('github_trending'),
      value: `${formatNumber(tjStars)}★`,
      ...(tjDelta > 0
        ? { delta: `+${formatNumber(tjDelta)}★`, raw_delta: tjDelta }
        : {}),
      url: agg.url,
      raw_value: tjStars,
    };
  }

  const includeAppearances =
    agg.deltaKind === 'total_only' ||
    agg.deltaKind === 'observed_diff' ||
    agg.hasTodayJob;

  return {
    id: agg.canonicalId,
    section: 'open-source',
    title_en: sanitizeSignalText(titleEn),
    title_zh: sanitizeSignalText(localized.title_zh),
    summary_zh: localized.summary_zh !== null ? sanitizeSignalText(localized.summary_zh) : null,
    raw_summary_en: sanitizeSignalText(rawSummaryEn),
    tags: sanitizeTags(localized.tags, 'open-source'),
    translation_status: localized.translation_status,
    url: agg.url,
    published_at: publishedAt,
    first_seen_at: agg.firstSeenAt,
    last_seen_at: agg.lastSeenAt,
    primary_metric: {
      source: agg.primarySourceLabel,
      source_id: agg.primarySourceId,
      kind: 'stars',
      baseline: agg.baseline,
      current: agg.current,
      delta_24h: agg.delta24h,
      delta_month: agg.deltaMonth,
      delta_kind: agg.deltaKind,
      ...(includeAppearances && agg.appearances >= 1
        ? { appearances: agg.appearances }
        : {}),
      unit_label: '★',
    },
    sources,
    co_sources: [],
    related_ids: [],
    is_newborn_month: isNewbornMonth,
  };
}

function lookupExistingLlmOkInCache(
  cache: TranslationCache,
  canonicalId: string,
  contentHash: string,
  todayDate: string,
) {
  const exact = lookupReusableCacheEntry(cache, canonicalId, contentHash, todayDate);
  if (exact) return exact;

  // Also reuse an existing llm_ok translation for the exact same canonical GitHub repo
  // (e.g., cached by the live daily pipeline with minor punctuation differences in title_en)
  const existing = cache.entries[canonicalId];
  if (existing && existing.translation_status === 'llm_ok' && existing.summary_zh) {
    existing.last_used_at = todayDate;
    return existing;
  }
  return null;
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

  // Step 1: Parse both legacy repositories
  const jwjObs = options.jwj330Dir ? scanJwj330Directory(options.jwj330Dir) : [];
  const tjObs = options.todayJobDir ? scanTodayJobDirectory(options.todayJobDir) : [];
  const allObservations = [...jwjObs, ...tjObs];

  // Build month-end snapshot lookup from jwj330 so the next month can use accurate prior-month baseline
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

  // Group parsed observations by month -> slug -> origin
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

  // Aggregate per-month per-repo metrics (jwj330 + todayJob merged per month)
  const monthlyAggregates = new Map<string, MonthlyRepoAggregate[]>();
  const sortedMonthsAsc = [...allMonthsSet].sort();

  for (const month of sortedMonthsAsc) {
    const jwjSlugMap = jwjByMonth.get(month) ?? new Map<string, ParsedLegacyObservation[]>();
    const tjSlugMap = tjByMonth.get(month) ?? new Map<string, ParsedLegacyObservation[]>();
    const prevEndMap = jwjMonthEndSnapshots.get(previousMonthPeriod(month));

    const monthSlugs = new Set<string>([...jwjSlugMap.keys(), ...tjSlugMap.keys()]);
    const aggs: MonthlyRepoAggregate[] = [];

    for (const slug of monthSlugs) {
      const jwjRecords = jwjSlugMap.get(slug) ?? [];
      const tjRecords = tjSlugMap.get(slug) ?? [];

      // Only use prior-month snapshot baseline if the prior snapshot was from the last 7 days of prev month
      const prevSnap = prevEndMap?.get(slug);
      const prevSnapDay = prevSnap ? Number(prevSnap.date.slice(8, 10)) : 0;
      const prevBaseline = prevSnap && prevSnapDay >= 24 ? prevSnap.stars : undefined;

      const jwjAgg = aggregateJwj330MonthRepo(month, slug, jwjRecords, prevBaseline);
      const tjAgg = aggregateTodayJobMonthRepo(month, slug, tjRecords);
      const merged = mergeMonthlyOriginAggregates(jwjAgg, tjAgg);
      if (!merged) continue;

      // Early deterministic NSFW drop before wasting API calls
      if (isNsfwOrSpamRepo(merged.fullName, merged.description)) continue;

      aggs.push(merged);
    }

    if (aggs.length > 0) {
      monthlyAggregates.set(month, aggs);
    }
  }

  // Propagate known non-empty descriptions/languages/createdAt across months for the same slug
  // before building the GitHub API enrichment queue (avoids re-fetching repos whose description
  // already exists in another month's gharchive_growth or top5000 snapshot).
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

  // Step 2: Identify unique candidate repos missing description or topics and enrich via cached GitHub API.
  // Priority Tier 1 (ALWAYS FIRST, newest months first): repos still missing description or star count.
  // Priority Tier 2 (SECOND, newest months first): top candidates per month that already have a description.
  const sortedMonthsDescForEnrich = [...monthlyAggregates.keys()].sort((a, b) => b.localeCompare(a));
  const slugsNeedingEnrichment = new Set<string>();
  const tier2Slugs = new Set<string>();

  for (const month of sortedMonthsDescForEnrich) {
    const aggs = monthlyAggregates.get(month) ?? [];
    const withDescription: MonthlyRepoAggregate[] = [];
    for (const agg of aggs) {
      if (!agg.description || agg.current <= 0) {
        slugsNeedingEnrichment.add(agg.slug);
      } else if (agg.topics.length === 0) {
        withDescription.push(agg);
      }
    }
    const sorted = withDescription.sort(
      (a, b) => aggregateMonthlyRankKey(b) - aggregateMonthlyRankKey(a),
    );
    for (const agg of sorted.slice(0, maxCandidatesPerMonth)) {
      if (!slugsNeedingEnrichment.has(agg.slug)) {
        tier2Slugs.add(agg.slug);
      }
    }
  }
  for (const slug of tier2Slugs) {
    slugsNeedingEnrichment.add(slug);
  }

  const githubToken = options.githubToken ?? env.GITHUB_TOKEN ?? env.GH_TOKEN;
  const enrichResult = await enrichRepoMetadataWithCache({
    slugsToEnrich: [...slugsNeedingEnrichment],
    cachePath: metadataCachePath,
    httpClient,
    isoStr,
    ...(githubToken ? { githubToken } : {}),
    ...(options.maxConcurrency !== undefined ? { maxConcurrency: options.maxConcurrency } : {}),
    ...(options.skipMetadataFetch ? { skipFetch: true } : {}),
  });
  const metadataCache: RepoMetadataCache = enrichResult.cache;

  // Attach cached/enriched GitHub metadata back onto every monthly aggregate and
  // deduplicate renamed/redirected GitHub repos (e.g. clawdbot/clawdbot -> openclaw/openclaw)
  // within each month so a single repository never appears twice under old & new slugs.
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

      // Supplement star count when source had 0 stars (e.g., ECharts-only supplement)
      if (agg.current <= 0 && meta.stargazers_count > 0) {
        agg.current = meta.stargazers_count;
        agg.baseline =
          agg.deltaMonth > 0 ? Math.max(0, agg.current - agg.deltaMonth) : agg.current;
      }
    }
    for (const agg of aggs) {
      if (agg.current < agg.deltaMonth) {
        agg.current = agg.deltaMonth;
        agg.baseline = 0;
      }
    }

    const dedupedByCanonicalSlug = new Map<string, MonthlyRepoAggregate>();
    for (const agg of aggs) {
      const existing = dedupedByCanonicalSlug.get(agg.slug);
      if (!existing) {
        dedupedByCanonicalSlug.set(agg.slug, agg);
        continue;
      }
      const winner =
        aggregateMonthlyRankKey(agg) > aggregateMonthlyRankKey(existing) ? agg : existing;
      const loser = winner === agg ? existing : agg;
      const mergedCurrent = Math.max(winner.current, loser.current);
      const mergedDelta = winner.deltaMonth;
      const mergedBaseline =
        mergedDelta > 0 ? Math.max(0, mergedCurrent - mergedDelta) : mergedCurrent;
      const mergedTopics =
        winner.topics.length >= loser.topics.length ? winner.topics : loser.topics;

      dedupedByCanonicalSlug.set(agg.slug, {
        ...winner,
        hasJwj330: winner.hasJwj330 || loser.hasJwj330,
        hasTodayJob: winner.hasTodayJob || loser.hasTodayJob,
        baseline: mergedBaseline,
        current: mergedCurrent,
        delta24h: Math.max(winner.delta24h, loser.delta24h),
        deltaMonth: mergedDelta,
        appearances: Math.max(winner.appearances, loser.appearances),
        firstSeenAt:
          winner.firstSeenAt <= loser.firstSeenAt ? winner.firstSeenAt : loser.firstSeenAt,
        lastSeenAt: winner.lastSeenAt >= loser.lastSeenAt ? winner.lastSeenAt : loser.lastSeenAt,
        description: pickBestNonEmpty(winner.description, loser.description),
        topics: [...mergedTopics],
        ...(pickBestNonEmpty(winner.language, loser.language)
          ? { language: pickBestNonEmpty(winner.language, loser.language) }
          : {}),
        ...(pickBestNonEmpty(winner.createdAt, loser.createdAt)
          ? { createdAt: pickBestNonEmpty(winner.createdAt, loser.createdAt) }
          : {}),
        notFound: Boolean(winner.notFound && loser.notFound),
        ...(winner.todayJobStars !== undefined || loser.todayJobStars !== undefined
          ? { todayJobStars: Math.max(winner.todayJobStars ?? 0, loser.todayJobStars ?? 0) }
          : {}),
        ...(winner.todayJobDelta !== undefined || loser.todayJobDelta !== undefined
          ? { todayJobDelta: Math.max(winner.todayJobDelta ?? 0, loser.todayJobDelta ?? 0) }
          : {}),
        ...(winner.todayJobAppearances !== undefined || loser.todayJobAppearances !== undefined
          ? {
              todayJobAppearances: Math.max(
                winner.todayJobAppearances ?? 0,
                loser.todayJobAppearances ?? 0,
              ),
            }
          : {}),
      });
    }
    monthlyAggregates.set(month, [...dedupedByCanonicalSlug.values()]);
  }

  // Step 3: Strict AI filtering & Monthly Top 60 truncation FIRST (before any translation!)
  const existingEditionsByMonth = new Map<string, Edition>();
  const existingOpenSourceIdsByMonth = new Map<string, Set<string>>();

  const selectedByMonth = new Map<
    string,
    { totalAiCount: number; selected: MonthlyRepoAggregate[] }
  >();

  for (const month of sortedMonthsAsc) {
    const aggs = monthlyAggregates.get(month) ?? [];
    const existingEdition = readExistingMonthlyEdition(options.dataDir, month);
    const isActiveLiveMonth = Boolean(existingEdition && !existingEdition.frozen);
    if (existingEdition && isActiveLiveMonth) {
      existingEditionsByMonth.set(month, existingEdition);
      existingOpenSourceIdsByMonth.set(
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

    if (aiFiltered.length === 0 && !isActiveLiveMonth) {
      continue;
    }

    // Rank strictly by Native Metric / Heat Delta using shared ranking semantics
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
      const existingIds = existingOpenSourceIdsByMonth.get(month)!;
      const existingOpenSourceCount = existingIds.size;
      const remainingSlots = Math.max(0, MONTHLY_SECTION_CAP - existingOpenSourceCount);
      const overlapping: MonthlyRepoAggregate[] = [];
      const brandNew: MonthlyRepoAggregate[] = [];

      for (const { agg } of provisionalSignals) {
        if (existingIds.has(agg.canonicalId.toLowerCase())) {
          overlapping.push(agg);
        } else if (brandNew.length < remainingSlots) {
          brandNew.push(agg);
        }
      }

      selectedByMonth.set(month, {
        totalAiCount: existingOpenSourceCount + aiFiltered.filter((a) => !existingIds.has(a.canonicalId.toLowerCase())).length,
        selected: [...overlapping, ...brandNew],
      });
    } else {
      selectedByMonth.set(month, {
        totalAiCount: aiFiltered.length,
        selected: provisionalSignals.slice(0, MONTHLY_SECTION_CAP).map((p) => p.agg),
      });
    }
  }

  // Step 4: Cross-month global deduplication by canonical repo:<owner/repo> -> translation cache -> single translation pass
  interface UniqueRepoForTranslation {
    canonicalId: string;
    fullName: string;
    description: string;
    topics: string[];
    language?: string;
    titleEn: string;
    rawSummaryEn: string;
    contentHash: string;
    monthCount: number;
    maxDelta: number;
    maxStars: number;
  }

  const uniqueReposMap = new Map<string, UniqueRepoForTranslation>();

  for (const [month, entry] of selectedByMonth) {
    const existingLiveIds = existingOpenSourceIdsByMonth.get(month);
    for (const agg of entry.selected) {
      // Skip repos already present in an active live month edition (they keep their existing localization)
      if (existingLiveIds?.has(agg.canonicalId.toLowerCase())) {
        continue;
      }
      const prev = uniqueReposMap.get(agg.canonicalId);
      const bestDesc = pickBestNonEmpty(prev?.description, agg.description);
      const bestTopics =
        (prev?.topics.length ?? 0) >= agg.topics.length ? (prev?.topics ?? []) : agg.topics;
      const bestLang = pickBestNonEmpty(prev?.language, agg.language) || undefined;
      const titleEn = buildCanonicalRepoTitleEn(agg.fullName, bestDesc);
      const rawSummaryEn = buildCanonicalRepoSummaryEn(
        agg.fullName,
        bestDesc,
        bestTopics,
        bestLang,
      );
      const contentHash = computeContentHash(titleEn, rawSummaryEn, 'open-source');

      uniqueReposMap.set(agg.canonicalId, {
        canonicalId: agg.canonicalId,
        fullName: agg.fullName,
        description: bestDesc,
        topics: bestTopics,
        ...(bestLang ? { language: bestLang } : {}),
        titleEn,
        rawSummaryEn,
        contentHash,
        monthCount: (prev?.monthCount ?? 0) + 1,
        maxDelta: Math.max(prev?.maxDelta ?? 0, agg.deltaMonth),
        maxStars: Math.max(prev?.maxStars ?? 0, agg.current),
      });
    }
  }

  const translationCache = loadTranslationCache(options.dataDir, isoStr);
  const resolvedTranslations = new Map<
    string,
    {
      title_zh: string;
      summary_zh: string | null;
      tags: ControlledTag[];
      translation_status: TranslationStatus;
    }
  >();
  const uncachedCandidates: LocalizationCandidate[] = [];
  let uniqueReposReusedFromTranslationCache = 0;

  // Sort unique repos by cross-month recurrence, then max delta, then stars
  const orderedUniqueRepos = [...uniqueReposMap.values()].sort(
    (a, b) =>
      b.monthCount - a.monthCount ||
      b.maxDelta - a.maxDelta ||
      b.maxStars - a.maxStars ||
      a.canonicalId.localeCompare(b.canonicalId),
  );

  for (const repo of orderedUniqueRepos) {
    const cached = lookupExistingLlmOkInCache(
      translationCache,
      repo.canonicalId,
      repo.contentHash,
      dateStr,
    );
    if (cached) {
      uniqueReposReusedFromTranslationCache += 1;
      resolvedTranslations.set(repo.canonicalId, {
        title_zh: cached.title_zh,
        summary_zh: cached.summary_zh,
        tags: sanitizeTags(cached.tags, 'open-source'),
        translation_status: cached.translation_status,
      });
      continue;
    }

    uncachedCandidates.push({
      id: repo.canonicalId,
      section: 'open-source',
      primarySourceId: 'github_archive',
      primarySourceLabel: getWebsiteSourceLabel('github_archive'),
      titleEn: repo.titleEn,
      rawSummaryEn: repo.rawSummaryEn,
      metricValue: repo.maxDelta > 0 ? repo.maxDelta : repo.maxStars,
      unitLabel: '★',
      priorityMetric: repo.monthCount * 1_000_000 + repo.maxDelta,
      // AI filter already applied strictly with GitHub topics before global dedup
      requiresAiFilter: false,
      contentHash: repo.contentHash,
    });
  }

  let uniqueReposTranslatedViaLlm = 0;

  if (!options.skipTranslation && uncachedCandidates.length > 0) {
    const waterfallResults = await translateCandidatesWaterfall({
      candidates: uncachedCandidates,
      sourcesConfig,
      env,
      httpClient,
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });

    for (const candidate of uncachedCandidates) {
      const repo = uniqueReposMap.get(candidate.id)!;
      const res = waterfallResults.get(candidate.id);
      const fallbackTags = inferControlledTags(
        `${repo.fullName} ${repo.description} ${repo.topics.join(' ')}`,
        'open-source',
      );

      if (res && res.translation_status === 'llm_ok') {
        uniqueReposTranslatedViaLlm += 1;
        const tags = sanitizeTags(res.tags, 'open-source');
        resolvedTranslations.set(candidate.id, {
          title_zh: res.title_zh,
          summary_zh: res.summary_zh,
          tags,
          translation_status: 'llm_ok',
        });
        translationCache.entries[candidate.id] = {
          canonical_id: candidate.id,
          content_hash: candidate.contentHash,
          title_zh: res.title_zh,
          summary_zh: res.summary_zh,
          tags,
          translation_status: 'llm_ok',
          provider: res.provider,
          translated_at: isoStr,
          last_used_at: dateStr,
        };
      } else if (res && res.translation_status === 'mt_fallback') {
        const tags = sanitizeTags(res.tags.length > 0 ? res.tags : fallbackTags, 'open-source');
        resolvedTranslations.set(candidate.id, {
          title_zh: res.title_zh,
          summary_zh: null,
          tags,
          translation_status: 'mt_fallback',
        });
        translationCache.entries[candidate.id] = {
          canonical_id: candidate.id,
          content_hash: candidate.contentHash,
          title_zh: res.title_zh,
          summary_zh: null,
          tags,
          translation_status: 'mt_fallback',
          provider: res.provider,
          translated_at: isoStr,
          last_used_at: dateStr,
        };
      } else {
        resolvedTranslations.set(candidate.id, {
          title_zh: normalizeTitleForHash(repo.titleEn),
          summary_zh: null,
          tags: fallbackTags,
          translation_status: 'pending',
        });
      }
    }
  } else {
    for (const candidate of uncachedCandidates) {
      const repo = uniqueReposMap.get(candidate.id)!;
      const fallbackTags = inferControlledTags(
        `${repo.fullName} ${repo.description} ${repo.topics.join(' ')}`,
        'open-source',
      );
      resolvedTranslations.set(candidate.id, {
        title_zh: normalizeTitleForHash(repo.titleEn),
        summary_zh: null,
        tags: fallbackTags,
        translation_status: 'pending',
      });
    }
  }

  saveTranslationCache(options.dataDir, translationCache, isoStr);

  // Step 5: Build & validate monthly Editions (`2025-12`..`2026-11` frozen, active `2026-12` merged)
  const existingIndexInfo = readExistingEditionIndex(options.dataDir);
  const healthySourcesCount = existingIndexInfo.sourceHealth.filter((h) => h.ok).length;
  const totalSourcesCount = existingIndexInfo.sourceHealth.length;

  const writtenEditions = new Map<string, Edition>();

  for (const month of sortedMonthsAsc) {
    const entry = selectedByMonth.get(month);
    if (!entry) continue;

    const existingLive = existingEditionsByMonth.get(month);

    if (existingLive) {
      // Lossless merge into existing live monthly edition (e.g. 2026-12)
      const nonOpenSource = existingLive.signals.filter((s) => s.section !== 'open-source');
      const existingOpenSource = existingLive.signals.filter((s) => s.section === 'open-source');
      const existingById = new Map<string, Signal>();
      for (const sig of existingOpenSource) {
        existingById.set(sig.id.toLowerCase(), sig);
      }

      const mergedOpenSource: Signal[] = [];
      const seenIds = new Set<string>();

      // First keep all existing open-source signals with their exact monthly delta & co-occurrences
      for (const sig of existingOpenSource) {
        const key = sig.id.toLowerCase();
        seenIds.add(key);
        const overlappingAgg = entry.selected.find((a) => a.canonicalId.toLowerCase() === key);
        if (overlappingAgg) {
          const earliestFirstSeen =
            overlappingAgg.firstSeenAt < sig.first_seen_at
              ? overlappingAgg.firstSeenAt
              : sig.first_seen_at;
          mergedOpenSource.push({
            ...sig,
            first_seen_at: earliestFirstSeen,
            primary_metric: {
              ...sig.primary_metric,
              ...(sig.primary_metric.appearances === undefined && overlappingAgg.appearances >= 1
                ? { appearances: overlappingAgg.appearances }
                : {}),
            },
          });
        } else {
          mergedOpenSource.push(sig);
        }
      }

      // Append brand-new todayJob AI repos up to MONTHLY_SECTION_CAP
      const newSignals: Signal[] = [];
      for (const agg of entry.selected) {
        const key = agg.canonicalId.toLowerCase();
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        const loc = resolvedTranslations.get(agg.canonicalId) ?? {
          title_zh: agg.fullName,
          summary_zh: null,
          tags: inferControlledTags(
            `${agg.fullName} ${agg.description} ${agg.topics.join(' ')}`,
            'open-source',
          ),
          translation_status: 'pending' as const,
        };
        newSignals.push(aggregateToSignal(agg, loc));
      }

      const finalOpenSource = [...mergedOpenSource, ...newSignals].slice(0, MONTHLY_SECTION_CAP);
      const allSignals = [...finalOpenSource, ...nonOpenSource];
      const sectionCounts = buildSectionCounts(allSignals, existingLive.packages);
      const coveredSources = countCoveredSources(allSignals, existingLive.packages);

      const updatedEdition: Edition = {
        schema_version: 1,
        type: 'monthly',
        period: month,
        generated_at: isoStr,
        frozen: false,
        meta: {
          stats: {
            total_signals: Math.max(
              existingLive.meta.stats.total_signals + newSignals.length,
              allSignals.length,
            ),
            published_signals: allSignals.length,
            covered_sources: coveredSources,
            healthy_sources: existingLive.meta.stats.healthy_sources,
            total_sources: existingLive.meta.stats.total_sources,
            section_counts: sectionCounts,
          },
        },
        signals: allSignals,
        packages: existingLive.packages,
      };

      const validation = validateEdition(updatedEdition);
      if (!validation.ok) {
        throw new Error(
          `Merged monthly edition ${month} failed validation: ${validation.errors.join('; ')}`,
        );
      }
      writeJsonAtomic(
        path.join(options.dataDir, 'editions/monthly', `${month}.json`),
        updatedEdition,
      );
      writtenEditions.set(month, updatedEdition);
    } else {
      // Standard frozen historical monthly edition (2025-12 .. 2026-11)
      const signals = entry.selected.map((agg) => {
        const loc = resolvedTranslations.get(agg.canonicalId) ?? {
          title_zh: agg.fullName,
          summary_zh: null,
          tags: inferControlledTags(
            `${agg.fullName} ${agg.description} ${agg.topics.join(' ')}`,
            'open-source',
          ),
          translation_status: 'pending' as const,
        };
        return aggregateToSignal(agg, loc);
      });

      const packages = { pypi: [] as PackagePulseItem[], npm: [] as PackagePulseItem[] };
      const sectionCounts = buildSectionCounts(signals, packages);
      const coveredSources = countCoveredSources(signals, packages);

      const edition: Edition = {
        schema_version: 1,
        type: 'monthly',
        period: month,
        generated_at: isoStr,
        frozen: true,
        meta: {
          stats: {
            total_signals: entry.totalAiCount,
            published_signals: signals.length,
            covered_sources: coveredSources,
            healthy_sources: totalSourcesCount > 0 ? healthySourcesCount : coveredSources,
            total_sources: totalSourcesCount > 0 ? totalSourcesCount : coveredSources,
            section_counts: sectionCounts,
          },
        },
        signals,
        packages,
      };

      const validation = validateEdition(edition);
      if (!validation.ok) {
        throw new Error(
          `Historical monthly edition ${month} failed validation: ${validation.errors.join('; ')}`,
        );
      }
      writeJsonAtomic(
        path.join(options.dataDir, 'editions/monthly', `${month}.json`),
        edition,
      );
      writtenEditions.set(month, edition);
    }
  }

  // Step 6: Rebuild and validate editions/index.json sorted descending with accurate section_counts
  const monthlyDir = path.join(options.dataDir, 'editions/monthly');
  const mergedMonthEntries = new Map<string, MonthIndexEntry>(existingIndexInfo.existingMonths);

  if (fs.existsSync(monthlyDir)) {
    for (const file of fs.readdirSync(monthlyDir)) {
      if (!/^\d{4}-\d{2}\.json$/.test(file)) continue;
      const period = file.slice(0, 7);
      const ed = writtenEditions.get(period) ?? readExistingMonthlyEdition(options.dataDir, period);
      if (!ed) continue;
      mergedMonthEntries.set(period, {
        period,
        label: formatMonthLabel(period),
        frozen: ed.frozen,
        total_signals: ed.meta.stats.published_signals,
        path: `editions/monthly/${period}.json`,
        section_counts: ed.meta.stats.section_counts,
      });
    }
  }

  const sortedMonthsDesc = [...mergedMonthEntries.values()].sort((a, b) =>
    b.period.localeCompare(a.period),
  );
  const latestMonth = sortedMonthsDesc[0]?.period ?? dateStr.slice(0, 7);

  const nextIndex: EditionIndex = {
    schema_version: 1,
    updated_at: isoStr,
    latest_month: latestMonth,
    months: sortedMonthsDesc,
    source_health: existingIndexInfo.sourceHealth,
    ...(existingIndexInfo.healthSummary
      ? { health_summary: existingIndexInfo.healthSummary }
      : {}),
  };

  const indexValidation = validateEditionIndex(nextIndex);
  if (!indexValidation.ok) {
    throw new Error(
      `Backfill EditionIndex failed validation: ${indexValidation.errors.join('; ')}`,
    );
  }

  const indexPath = path.join(options.dataDir, 'editions/index.json');
  writeJsonAtomic(indexPath, nextIndex);

  return {
    monthsWritten: [...writtenEditions.keys()].sort((a, b) => b.localeCompare(a)),
    totalParsedObservations: allObservations.length,
    uniqueReposEnrichedFromApi: enrichResult.fetchedFromApi,
    uniqueReposFromMetadataCache: enrichResult.reusedFromCache,
    uniqueAiReposSelected: uniqueReposMap.size,
    uniqueReposTranslatedViaLlm,
    uniqueReposReusedFromTranslationCache,
    metadataCachePath,
    indexPath,
  };
}
