import {
  getWebsiteSourceLabel,
  inferControlledTags,
  sanitizeTags,
  type ControlledTag,
  type SourcesConfig,
  type TranslationStatus,
} from '@shared/index';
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
import type { HttpClient, SleepFn } from '../types';
import {
  buildCanonicalRepoSummaryEn,
  buildCanonicalRepoTitleEn,
  pickBestNonEmpty,
} from './aggregate';
import type { MonthlyRepoAggregate } from './types';

export interface ResolvedBackfillLocalization {
  title_zh: string;
  summary_zh: string | null;
  tags: ControlledTag[];
  translation_status: TranslationStatus;
}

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

function lookupExistingLlmOkInCache(
  cache: TranslationCache,
  canonicalId: string,
  contentHash: string,
  todayDate: string,
) {
  const exact = lookupReusableCacheEntry(cache, canonicalId, contentHash, todayDate);
  if (exact) return exact;

  // Reuse an existing llm_ok translation for the exact same canonical GitHub repo
  // even if minor punctuation differs between live and legacy title_en strings.
  const existing = cache.entries[canonicalId];
  if (existing && existing.translation_status === 'llm_ok' && existing.summary_zh) {
    existing.last_used_at = todayDate;
    return existing;
  }
  return null;
}

export interface DedupAndLocalizeOptions {
  dataDir: string;
  selectedByMonth: ReadonlyMap<string, { totalAiCount: number; selected: MonthlyRepoAggregate[] }>;
  existingLiveOpenSourceIdsByMonth: ReadonlyMap<string, ReadonlySet<string>>;
  sourcesConfig: SourcesConfig;
  env: Record<string, string | undefined>;
  httpClient: HttpClient;
  dateStr: string;
  isoStr: string;
  sleep?: SleepFn;
  skipTranslation?: boolean;
}

export interface DedupAndLocalizeResult {
  resolvedTranslations: Map<string, ResolvedBackfillLocalization>;
  uniqueAiReposSelected: number;
  uniqueReposTranslatedViaLlm: number;
  uniqueReposReusedFromTranslationCache: number;
}

/**
 * Step 4: Cross-month global deduplication by canonical `repo:<owner/repo>` ->
 * reuse `translation-cache.json` -> single-pass free waterfall translation -> cache writeback.
 */
export async function dedupAndLocalizeSelectedRepos(
  options: DedupAndLocalizeOptions,
): Promise<DedupAndLocalizeResult> {
  const uniqueReposMap = new Map<string, UniqueRepoForTranslation>();

  for (const [month, entry] of options.selectedByMonth) {
    const existingLiveIds = options.existingLiveOpenSourceIdsByMonth.get(month);
    for (const agg of entry.selected) {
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

  const translationCache = loadTranslationCache(options.dataDir, options.isoStr);
  const resolvedTranslations = new Map<string, ResolvedBackfillLocalization>();
  const uncachedCandidates: LocalizationCandidate[] = [];
  let uniqueReposReusedFromTranslationCache = 0;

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
      options.dateStr,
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
      requiresAiFilter: false,
      contentHash: repo.contentHash,
    });
  }

  let uniqueReposTranslatedViaLlm = 0;

  if (!options.skipTranslation && uncachedCandidates.length > 0) {
    const waterfallResults = await translateCandidatesWaterfall({
      candidates: uncachedCandidates,
      sourcesConfig: options.sourcesConfig,
      env: options.env,
      httpClient: options.httpClient,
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
          translated_at: options.isoStr,
          last_used_at: options.dateStr,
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
          translated_at: options.isoStr,
          last_used_at: options.dateStr,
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

  saveTranslationCache(options.dataDir, translationCache, options.isoStr);

  return {
    resolvedTranslations,
    uniqueAiReposSelected: uniqueReposMap.size,
    uniqueReposTranslatedViaLlm,
    uniqueReposReusedFromTranslationCache,
  };
}
