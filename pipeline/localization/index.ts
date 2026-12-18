import fs from 'node:fs';
import path from 'node:path';
import {
  getPreviousMonthPeriod,
  resolveWebsiteSourceId,
  stripLegacySectionsFromEdition,
  type Edition,
  type SourcesConfig,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';
import {
  loadMonthlyRollup,
  type MonthlyRollup,
  type RollupSignalRecord,
} from '../rollup';
import { writeJsonAtomic } from '../storage';
import type { HttpClient } from '../types';
import { requiresAiFilter } from './ai-filter';
import {
  translateCandidatesWaterfall,
  type LocalizationCandidate,
  type LocalizedItemResult,
} from './batch-translator';
import {
  computeContentHash,
  loadTranslationCache,
  lookupReusableCacheEntry,
  pruneTranslationCache,
  saveTranslationCache,
  type TranslationCache,
} from './cache';

export const MAX_DAILY_BACKFILL = 50;
export const CROSS_MONTH_GRACE_DAYS = 3;

export { getPreviousMonthPeriod };

export function isWithinCrossMonthGraceWindow(dateStr: string): boolean {
  const day = Number(dateStr.slice(8, 10));
  return day >= 1 && day <= CROSS_MONTH_GRACE_DAYS;
}

function computeNativePriorityMetric(rec: RollupSignalRecord): number {
  if (rec.is_event_source) {
    const ts = Date.parse(rec.published_at);
    return Number.isNaN(ts) ? 0 : ts;
  }
  return rec.max_delta_month > 0 ? rec.max_delta_month : rec.max_seen_value;
}

/**
 * Orders localization candidates by per-Source native metric rank (round-robin interleaving
 * across websites so top items from every website enter Batch 1 without cross-source starvation).
 */
function orderCandidatesByPerSourceNativePriority(
  candidates: readonly LocalizationCandidate[],
): LocalizationCandidate[] {
  const buckets = new Map<string, LocalizationCandidate[]>();
  for (const cand of candidates) {
    const key = resolveWebsiteSourceId(cand.primarySourceId, cand.id);
    const list = buckets.get(key);
    if (list) {
      list.push(cand);
    } else {
      buckets.set(key, [cand]);
    }
  }

  const orderedKeys = [...buckets.keys()].sort();
  let maxLen = 0;
  for (const key of orderedKeys) {
    const list = buckets.get(key)!;
    list.sort((a, b) => b.priorityMetric - a.priorityMetric || a.id.localeCompare(b.id));
    if (list.length > maxLen) maxLen = list.length;
  }

  const interleaved: LocalizationCandidate[] = [];
  for (let rank = 0; rank < maxLen; rank += 1) {
    for (const key of orderedKeys) {
      const item = buckets.get(key)![rank];
      if (item) interleaved.push(item);
    }
  }
  return interleaved;
}

function applyResultToRollupRecord(rec: RollupSignalRecord, res: LocalizedItemResult): void {
  rec.title_zh = sanitizeSignalText(res.title_zh);
  rec.summary_zh = res.summary_zh !== null ? sanitizeSignalText(res.summary_zh) : null;
  rec.tags = res.tags;
  rec.translation_status = res.translation_status;
}

function recordCacheEntry(
  cache: TranslationCache,
  candidate: LocalizationCandidate,
  res: LocalizedItemResult,
  isoStr: string,
  dateStr: string,
): void {
  // Store cache entries for non-dropped items so content hashes & status are tracked
  if (res.droppedByAiFilter) return;
  cache.entries[candidate.id] = {
    canonical_id: candidate.id,
    content_hash: candidate.contentHash,
    title_zh: res.title_zh,
    summary_zh: res.summary_zh,
    tags: res.tags,
    translation_status: res.translation_status,
    provider: res.provider,
    translated_at: isoStr,
    last_used_at: dateStr,
  };
}

export interface LocalizeRollupOptions {
  dataDir: string;
  rollup: MonthlyRollup;
  todayObservedIds: ReadonlySet<string>;
  dateStr: string;
  monthStr: string;
  isoStr: string;
  mode: 'full' | 'backfill-only';
  sourcesConfig: SourcesConfig;
  env: Record<string, string | undefined>;
  httpClient: HttpClient;
  sleep?: (ms: number) => Promise<void>;
}

export interface LocalizeRollupOutcome {
  droppedIds: Set<string>;
  cacheHits: number;
  freshTranslated: number;
  backfilledCurrentMonth: number;
  backfilledPriorMonth: number;
}

/**
 * Orchestrates Ticket 06 localization across:
 * 1. 60-day SHA-256 content-hash cache (zero-LLM reuse when hash unchanged & llm_ok)
 * 2. Fresh/updated current-month signals (ordered by per-Source native metric priority first)
 * 3. Backfill queue of historical degraded (mt_fallback / pending) signals from current month
 *    AND (during days 1..3 of a new month) the just-frozen prior month archive,
 *    strictly capped at 50/day after current-day fresh items.
 * 4. One-way `ai_filter` drops applied cleanly to rollup & snapshots.
 */
export async function localizeRollupAndBackfill(
  options: LocalizeRollupOptions,
): Promise<LocalizeRollupOutcome> {
  const {
    dataDir,
    rollup,
    todayObservedIds,
    dateStr,
    monthStr,
    isoStr,
    mode,
    sourcesConfig,
    env,
    httpClient,
    sleep,
  } = options;

  const cache = loadTranslationCache(dataDir, isoStr);
  pruneTranslationCache(cache, dateStr);

  let cacheHits = 0;
  const freshCandidates: LocalizationCandidate[] = [];
  const currentMonthBackfillCandidates: LocalizationCandidate[] = [];
  const priorMonthBackfillCandidates: LocalizationCandidate[] = [];

  // 1. Classify current-month rollup signals
  for (const rec of Object.values(rollup.signals)) {
    const contentHash = computeContentHash(rec.title_en, rec.raw_summary_en, rec.section);
    const cached = lookupReusableCacheEntry(cache, rec.id, contentHash, dateStr);
    if (cached) {
      rec.title_zh = sanitizeSignalText(cached.title_zh);
      rec.summary_zh = cached.summary_zh !== null ? sanitizeSignalText(cached.summary_zh) : null;
      rec.tags = cached.tags;
      rec.translation_status = 'llm_ok';
      cacheHits += 1;
      continue;
    }

    const existingCacheEntry = cache.entries[rec.id];
    const hashChanged = existingCacheEntry !== undefined && existingCacheEntry.content_hash !== contentHash;
    const isDegraded = rec.translation_status !== 'llm_ok';
    const isObservedToday = todayObservedIds.has(rec.id);

    if (mode === 'backfill-only') {
      if (!isDegraded && !hashChanged) continue;
      currentMonthBackfillCandidates.push({
        id: rec.id,
        section: rec.section,
        primarySourceId: rec.primary_source_id,
        primarySourceLabel: rec.primary_source_label,
        titleEn: rec.title_en,
        rawSummaryEn: rec.raw_summary_en,
        metricValue: rec.max_seen_value,
        unitLabel: rec.unit_label,
        ...(rec.badge ? { badge: rec.badge } : {}),
        priorityMetric: computeNativePriorityMetric(rec),
        requiresAiFilter: requiresAiFilter(rec.primary_source_id, rec.ai_filter_applied, sourcesConfig),
        contentHash,
      });
      continue;
    }

    // Full mode:
    // - Fresh today (first seen today OR content hash changed while observed today) -> Queue A (fresh)
    // - Historical degraded (first_seen_at < dateStr AND degraded status, hash unchanged) -> Queue B (backfill, capped 50/day)
    if (!isDegraded && !hashChanged) {
      // Already llm_ok in rollup without cache entry -> seed cache so future runs reuse it
      cache.entries[rec.id] = {
        canonical_id: rec.id,
        content_hash: contentHash,
        title_zh: rec.title_zh,
        summary_zh: rec.summary_zh,
        tags: rec.tags,
        translation_status: 'llm_ok',
        provider: 'rollup:existing',
        translated_at: isoStr,
        last_used_at: dateStr,
      };
      continue;
    }

    const candidate: LocalizationCandidate = {
      id: rec.id,
      section: rec.section,
      primarySourceId: rec.primary_source_id,
      primarySourceLabel: rec.primary_source_label,
      titleEn: rec.title_en,
      rawSummaryEn: rec.raw_summary_en,
      metricValue: rec.max_seen_value,
      unitLabel: rec.unit_label,
      ...(rec.badge ? { badge: rec.badge } : {}),
      priorityMetric: computeNativePriorityMetric(rec),
      requiresAiFilter: requiresAiFilter(rec.primary_source_id, rec.ai_filter_applied, sourcesConfig),
      contentHash,
    };

    const isHistoricalDegraded = rec.first_seen_at < dateStr && isDegraded && !hashChanged;
    if (isHistoricalDegraded) {
      currentMonthBackfillCandidates.push(candidate);
    } else if (isObservedToday || hashChanged || rec.first_seen_at === dateStr) {
      freshCandidates.push(candidate);
    }
  }

  // 2. Cross-month 3-day grace window backfill for just-frozen prior month archive
  const prevMonthStr = getPreviousMonthPeriod(monthStr);
  const prevMonthlyPath = path.join(dataDir, 'editions/monthly', `${prevMonthStr}.json`);
  const prevRollupPath = path.join(dataDir, 'state/monthly-rollup', `${prevMonthStr}.json`);
  let prevMonthlyEdition: Edition | null = null;
  let prevRollup: MonthlyRollup | null = null;
  let prevMonthDirtyFromCache = false;
  let backfilledPriorMonth = 0;

  if (isWithinCrossMonthGraceWindow(dateStr) && fs.existsSync(prevMonthlyPath)) {
    try {
      prevMonthlyEdition = stripLegacySectionsFromEdition(
        JSON.parse(fs.readFileSync(prevMonthlyPath, 'utf-8')),
      ) as Edition;
      prevRollup = loadMonthlyRollup(dataDir, prevMonthStr);

      const currentIds = new Set<string>([
        ...freshCandidates.map((c) => c.id),
        ...currentMonthBackfillCandidates.map((c) => c.id),
      ]);

      for (const sig of prevMonthlyEdition.signals) {
        if (sig.translation_status === 'llm_ok') continue;
        const rawSummary =
          sig.raw_summary_en ?? prevRollup?.signals[sig.id]?.raw_summary_en ?? '';
        const contentHash = computeContentHash(sig.title_en, rawSummary, sig.section);

        const cached = lookupReusableCacheEntry(cache, sig.id, contentHash, dateStr);
        if (cached) {
          const cleanTitleZh = sanitizeSignalText(cached.title_zh);
          const cleanSummaryZh =
            cached.summary_zh !== null ? sanitizeSignalText(cached.summary_zh) : null;
          sig.title_zh = cleanTitleZh;
          sig.summary_zh = cleanSummaryZh;
          sig.tags = cached.tags;
          sig.translation_status = 'llm_ok';
          if (prevRollup?.signals[sig.id]) {
            const pRec = prevRollup.signals[sig.id]!;
            pRec.title_zh = cleanTitleZh;
            pRec.summary_zh = cleanSummaryZh;
            pRec.tags = cached.tags;
            pRec.translation_status = 'llm_ok';
          }
          prevMonthDirtyFromCache = true;
          backfilledPriorMonth += 1;
          cacheHits += 1;
          continue;
        }

        // Avoid duplicate translation if already scheduled in current month
        if (currentIds.has(sig.id)) continue;

        priorMonthBackfillCandidates.push({
          id: sig.id,
          section: sig.section,
          primarySourceId:
            prevRollup?.signals[sig.id]?.primary_source_id ??
            sig.primary_metric.source_id ??
            sig.primary_metric.source,
          primarySourceLabel: sig.primary_metric.source,
          titleEn: sig.title_en,
          rawSummaryEn: rawSummary,
          metricValue: sig.primary_metric.current,
          unitLabel: sig.primary_metric.unit_label,
          ...(sig.primary_metric.badge ? { badge: sig.primary_metric.badge } : {}),
          priorityMetric:
            sig.primary_metric.delta_month > 0
              ? sig.primary_metric.delta_month
              : sig.primary_metric.current,
          requiresAiFilter: false, // Already published in prior month; never drop during backfill
          contentHash,
        });
      }
    } catch {
      prevMonthlyEdition = null;
      prevRollup = null;
    }
  }

  // 3. Order queues: Fresh per-Source top items FIRST, followed by Backfill queue capped at 50/day
  const orderedFresh = orderCandidatesByPerSourceNativePriority(freshCandidates);
  const combinedBackfill = orderCandidatesByPerSourceNativePriority([
    ...currentMonthBackfillCandidates,
    ...priorMonthBackfillCandidates,
  ]).slice(0, MAX_DAILY_BACKFILL);

  const orderedQueue = [...orderedFresh, ...combinedBackfill];

  // 4. Execute 4-tier waterfall
  const results =
    orderedQueue.length > 0
      ? await translateCandidatesWaterfall({
          candidates: orderedQueue,
          sourcesConfig,
          env,
          httpClient,
          ...(sleep ? { sleep } : {}),
        })
      : new Map<string, LocalizedItemResult>();

  const droppedIds = new Set<string>();
  let freshTranslated = 0;
  let backfilledCurrentMonth = 0;

  const freshIdSet = new Set(freshCandidates.map((c) => c.id));
  const currentBackfillIdSet = new Set(currentMonthBackfillCandidates.map((c) => c.id));

  // 5. Apply results to current-month rollup and update cache
  for (const candidate of orderedQueue) {
    const res = results.get(candidate.id);
    if (!res) continue;

    recordCacheEntry(cache, candidate, res, isoStr, dateStr);

    const rec = rollup.signals[candidate.id];
    if (rec) {
      if (res.droppedByAiFilter) {
        droppedIds.add(candidate.id);
        delete rollup.signals[candidate.id];
        continue;
      }
      // For backfill items, only overwrite existing mt_fallback with llm_ok (never downgrade mt_fallback -> pending)
      if (
        currentBackfillIdSet.has(candidate.id) &&
        rec.translation_status === 'mt_fallback' &&
        res.translation_status === 'pending'
      ) {
        continue;
      }
      applyResultToRollupRecord(rec, res);
      if (freshIdSet.has(candidate.id) && res.translation_status === 'llm_ok') {
        freshTranslated += 1;
      } else if (currentBackfillIdSet.has(candidate.id) && res.translation_status === 'llm_ok') {
        backfilledCurrentMonth += 1;
      }
    }
  }

  // 6. Apply upgraded llm_ok translations back into just-frozen prior month archive (Day 1..3 only!)
  let prevMonthDirtyFromLlm = false;
  if (prevMonthlyEdition && isWithinCrossMonthGraceWindow(dateStr)) {
    for (const sig of prevMonthlyEdition.signals) {
      if (sig.translation_status === 'llm_ok') continue;
      const res = results.get(sig.id);
      if (res && res.translation_status === 'llm_ok' && !res.droppedByAiFilter) {
        const cleanTitleZh = sanitizeSignalText(res.title_zh);
        const cleanSummaryZh = res.summary_zh !== null ? sanitizeSignalText(res.summary_zh) : null;
        sig.title_zh = cleanTitleZh;
        sig.summary_zh = cleanSummaryZh;
        sig.tags = res.tags;
        sig.translation_status = 'llm_ok';
        prevMonthDirtyFromLlm = true;
        backfilledPriorMonth += 1;

        if (prevRollup?.signals[sig.id]) {
          const pRec = prevRollup.signals[sig.id]!;
          pRec.title_zh = cleanTitleZh;
          pRec.summary_zh = cleanSummaryZh;
          pRec.tags = res.tags;
          pRec.translation_status = 'llm_ok';
        }
      }
    }

    if (prevMonthDirtyFromCache || prevMonthDirtyFromLlm) {
      prevMonthlyEdition.frozen = true;
      writeJsonAtomic(prevMonthlyPath, prevMonthlyEdition);
      if (prevRollup && fs.existsSync(prevRollupPath)) {
        prevRollup.frozen = true;
        writeJsonAtomic(prevRollupPath, prevRollup);
      }
    }
  }

  saveTranslationCache(dataDir, cache, isoStr);

  return {
    droppedIds,
    cacheHits,
    freshTranslated,
    backfilledCurrentMonth,
    backfilledPriorMonth,
  };
}

export * from './ai-filter';
export * from './batch-translator';
export * from './cache';
export * from './providers';
