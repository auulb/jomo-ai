import fs from 'node:fs';
import path from 'node:path';
import {
  buildSectionCounts,
  formatMonthLabel,
  inferControlledTags,
  isEventMetricKind,
  resolveWebsiteSourceId,
  sanitizeTags,
  stripLegacySectionsFromEdition,
  stripLegacySectionsFromIndex,
  validateEdition,
  validateEditionIndex,
  type Edition,
  type EditionIndex,
  type MetricDeltaKind,
  type MonthIndexEntry,
  type PackagePulseItem,
  type Signal,
  type SourceHealth,
  type SourceMetricEntry,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';
import { countCoveredSources, selectBalancedSignalsForSection } from '../ranking';
import { loadMonthlyRollup, type RollupSignalRecord } from '../rollup';
import { MONTHLY_SECTION_CAP, writeJsonAtomic } from '../storage';
import { aggregateToSignal } from './aggregate';
import type { ResolvedBackfillLocalization } from './translate-dedup';
import type { MonthlyRepoAggregate } from './types';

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
 * sanitizing embedded HTML/badges and inferring missing `delta_kind` on pre-ADR-0004 records.
 */
export function sanitizeExistingSignal(raw: Signal): Signal {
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

  const inferredDeltaKind: MetricDeltaKind =
    raw.primary_metric.delta_kind ??
    (isEventMetricKind(raw.primary_metric.kind) ? 'event' : 'monthly');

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
      delta_kind: inferredDeltaKind,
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

export function readExistingMonthlyEdition(dataDir: string, period: string): Edition | null {
  const filePath = path.join(dataDir, 'editions/monthly', `${period}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = stripLegacySectionsFromEdition(
      JSON.parse(fs.readFileSync(filePath, 'utf-8')),
    ) as Edition;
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

export function readExistingEditionIndex(dataDir: string): {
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
    const raw = stripLegacySectionsFromIndex(
      JSON.parse(fs.readFileSync(indexPath, 'utf-8')),
    ) as Partial<EditionIndex>;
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

function resolveAggSignal(
  agg: MonthlyRepoAggregate,
  resolvedTranslations: ReadonlyMap<string, ResolvedBackfillLocalization>,
): Signal {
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
}

function signalToRollupRecord(sig: Signal): RollupSignalRecord {
  const primarySourceId =
    sig.primary_metric.source_id ||
    resolveWebsiteSourceId(sig.primary_metric.source, sig.id);
  const deltaKind: MetricDeltaKind =
    sig.primary_metric.delta_kind ??
    (isEventMetricKind(sig.primary_metric.kind) ? 'event' : 'monthly');

  return {
    id: sig.id,
    section: sig.section,
    primary_source_id: primarySourceId,
    primary_source_label: sig.primary_metric.source,
    title_en: sig.title_en,
    title_zh: sig.title_zh,
    summary_zh: sig.summary_zh,
    raw_summary_en: sig.raw_summary_en ?? '',
    tags: [...sig.tags],
    translation_status: sig.translation_status,
    url: sig.url,
    ...(sig.papers_cool_url ? { papers_cool_url: sig.papers_cool_url } : {}),
    published_at: sig.published_at,
    first_seen_at: sig.first_seen_at,
    last_seen_at: sig.last_seen_at,
    metric_kind: sig.primary_metric.kind,
    unit_label: sig.primary_metric.unit_label,
    ...(sig.primary_metric.badge ? { badge: sig.primary_metric.badge } : {}),
    baseline: sig.primary_metric.baseline,
    current: sig.primary_metric.current,
    max_seen_value: sig.primary_metric.current,
    max_delta_month: sig.primary_metric.delta_month,
    last_delta_24h: sig.primary_metric.delta_24h,
    delta_kind: deltaKind,
    ...(sig.primary_metric.appearances !== undefined && sig.primary_metric.appearances >= 1
      ? { appearances: sig.primary_metric.appearances }
      : {}),
    is_newborn_month: sig.is_newborn_month,
    is_event_source: deltaKind === 'event' || isEventMetricKind(sig.primary_metric.kind),
    sources: { ...sig.sources },
    co_sources: [...sig.co_sources],
    related_ids: [...sig.related_ids],
    recent_valid: [],
  };
}

/**
 * Persists merged `todayJob` open-source records into `state/monthly-rollup/<month>.json`
 * (when that active live rollup file exists on disk) so subsequent daily pipeline runs
 * (`full` / `backfill-only` / `rebuild-editions`) never overwrite and delete backfilled repos.
 */
export function upsertMergedTodayJobIntoRollup(params: {
  dataDir: string;
  month: string;
  isoStr: string;
  mergedOpenSource: readonly Signal[];
  overlappingAggs: readonly MonthlyRepoAggregate[];
  newSignals: readonly Signal[];
}): { hasRollup: boolean; newlyInsertedCount: number; rollupTotalCount: number } {
  const { dataDir, month, isoStr, mergedOpenSource, overlappingAggs, newSignals } = params;
  const rollup = loadMonthlyRollup(dataDir, month);
  if (!rollup || rollup.frozen) {
    return { hasRollup: false, newlyInsertedCount: 0, rollupTotalCount: 0 };
  }

  let dirty = false;
  let newlyInsertedCount = 0;

  // Ensure any previously merged open-source signals present in the live edition
  // (e.g., from an earlier backfill run before rollup persistence existed) are also
  // backfilled into state/monthly-rollup/<month>.json.
  for (const sig of mergedOpenSource) {
    if (!rollup.signals[sig.id]) {
      rollup.signals[sig.id] = signalToRollupRecord(sig);
      dirty = true;
    }
  }

  // Preserve existing live rollup records intact; only enrich earliest first_seen_at & appearances
  for (const agg of overlappingAggs) {
    const existingRec = rollup.signals[agg.canonicalId];
    if (!existingRec) continue;
    if (agg.firstSeenAt < existingRec.first_seen_at) {
      existingRec.first_seen_at = agg.firstSeenAt;
      dirty = true;
    }
    if (existingRec.appearances === undefined && agg.appearances >= 1) {
      existingRec.appearances = agg.appearances;
      dirty = true;
    }
  }

  // Upsert brand-new todayJob open-source signals into rollup ledger
  for (const sig of newSignals) {
    if (rollup.signals[sig.id]) continue;
    rollup.signals[sig.id] = signalToRollupRecord(sig);
    newlyInsertedCount += 1;
    dirty = true;
  }

  if (dirty) {
    rollup.updated_at = isoStr;
    const rollupPath = path.join(dataDir, 'state/monthly-rollup', `${month}.json`);
    writeJsonAtomic(rollupPath, rollup);
  }

  return {
    hasRollup: true,
    newlyInsertedCount,
    rollupTotalCount: Object.keys(rollup.signals).length,
  };
}

/**
 * Losslessly merges `todayJob` open-source aggregates into an active live monthly edition
 * (e.g. `2026-12`), re-ranking combined live + `todayJob` `open-source` signals by native metric
 * BEFORE applying the 60-item cap, and persisting newly merged records into `state/monthly-rollup`.
 */
export function buildAndWriteMergedLiveEdition(params: {
  dataDir: string;
  month: string;
  isoStr: string;
  existingLive: Edition;
  selectedAggs: readonly MonthlyRepoAggregate[];
  resolvedTranslations: ReadonlyMap<string, ResolvedBackfillLocalization>;
}): Edition {
  const { dataDir, month, isoStr, existingLive, selectedAggs, resolvedTranslations } = params;

  const nonOpenSource = existingLive.signals.filter((s) => s.section !== 'open-source');
  const existingOpenSource = existingLive.signals.filter((s) => s.section === 'open-source');
  const seenIds = new Set<string>();
  const overlappingAggs: MonthlyRepoAggregate[] = [];
  const mergedOpenSource: Signal[] = [];

  for (const sig of existingOpenSource) {
    const key = sig.id.toLowerCase();
    seenIds.add(key);
    const overlappingAgg = selectedAggs.find((a) => a.canonicalId.toLowerCase() === key);
    if (overlappingAgg) {
      overlappingAggs.push(overlappingAgg);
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

  const newSignals: Signal[] = [];
  for (const agg of selectedAggs) {
    const key = agg.canonicalId.toLowerCase();
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    newSignals.push(resolveAggSignal(agg, resolvedTranslations));
  }

  // Persist into active state/monthly-rollup/<month>.json before writing edition
  const rollupUpsert = upsertMergedTodayJobIntoRollup({
    dataDir,
    month,
    isoStr,
    mergedOpenSource,
    overlappingAggs,
    newSignals,
  });

  // Merge and re-rank live + todayJob open-source signals by native metric BEFORE applying Top-60 cap
  const finalOpenSource = selectBalancedSignalsForSection(
    [...mergedOpenSource, ...newSignals],
    'open-source',
    MONTHLY_SECTION_CAP,
  );
  const allSignals = [...finalOpenSource, ...nonOpenSource];
  const sectionCounts = buildSectionCounts(allSignals, existingLive.packages);
  const coveredSources = countCoveredSources(allSignals, existingLive.packages);
  const addedCount = rollupUpsert.hasRollup ? rollupUpsert.newlyInsertedCount : newSignals.length;
  const totalSignals = Math.max(
    existingLive.meta.stats.total_signals + addedCount,
    rollupUpsert.rollupTotalCount,
    allSignals.length,
  );

  const updatedEdition: Edition = {
    schema_version: 1,
    type: 'monthly',
    period: month,
    generated_at: isoStr,
    frozen: false,
    meta: {
      stats: {
        total_signals: totalSignals,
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
  writeJsonAtomic(path.join(dataDir, 'editions/monthly', `${month}.json`), updatedEdition);
  return updatedEdition;
}

/**
 * Builds and writes a frozen historical monthly edition, ALWAYS preserving any existing
 * non-`open-source` Sections (`papers`, `agent-ecosystem`, etc.), `packages`, and `frozen: true`
 * if an already-frozen multi-section edition exists on disk.
 */
export function buildAndWriteFrozenHistoricalEdition(params: {
  dataDir: string;
  month: string;
  isoStr: string;
  totalAiCount: number;
  selectedAggs: readonly MonthlyRepoAggregate[];
  existingFrozen: Edition | null;
  healthySourcesCount: number;
  totalSourcesCount: number;
  resolvedTranslations: ReadonlyMap<string, ResolvedBackfillLocalization>;
}): Edition {
  const {
    dataDir,
    month,
    isoStr,
    totalAiCount,
    selectedAggs,
    existingFrozen,
    healthySourcesCount,
    totalSourcesCount,
    resolvedTranslations,
  } = params;

  const openSourceSignals = selectedAggs.map((agg) => resolveAggSignal(agg, resolvedTranslations));
  const preservedNonOpenSource = existingFrozen
    ? existingFrozen.signals.filter((s) => s.section !== 'open-source')
    : [];
  const packages = existingFrozen
    ? existingFrozen.packages
    : { pypi: [] as PackagePulseItem[], npm: [] as PackagePulseItem[] };

  const allSignals = [...openSourceSignals, ...preservedNonOpenSource];
  const sectionCounts = buildSectionCounts(allSignals, packages);
  const coveredSources = countCoveredSources(allSignals, packages);

  const healthySources =
    existingFrozen && existingFrozen.meta.stats.total_sources > 0
      ? existingFrozen.meta.stats.healthy_sources
      : totalSourcesCount > 0
        ? healthySourcesCount
        : coveredSources;
  const totalSources =
    existingFrozen && existingFrozen.meta.stats.total_sources > 0
      ? existingFrozen.meta.stats.total_sources
      : totalSourcesCount > 0
        ? totalSourcesCount
        : coveredSources;

  const edition: Edition = {
    schema_version: 1,
    type: 'monthly',
    period: month,
    generated_at: isoStr,
    frozen: true,
    meta: {
      stats: {
        total_signals: Math.max(totalAiCount + preservedNonOpenSource.length, allSignals.length),
        published_signals: allSignals.length,
        covered_sources: coveredSources,
        healthy_sources: healthySources,
        total_sources: totalSources,
        section_counts: sectionCounts,
      },
    },
    signals: allSignals,
    packages,
  };

  const validation = validateEdition(edition);
  if (!validation.ok) {
    throw new Error(
      `Historical monthly edition ${month} failed validation: ${validation.errors.join('; ')}`,
    );
  }
  writeJsonAtomic(path.join(dataDir, 'editions/monthly', `${month}.json`), edition);
  return edition;
}

/**
 * Rebuilds and validates `editions/index.json` descending across all monthly JSON files,
 * aligning `total_signals` with `ed.meta.stats.total_signals` (uncapped total per ADR-0002)
 * and `section_counts` with published per-Section counts.
 */
export function rebuildAndWriteEditionIndex(params: {
  dataDir: string;
  isoStr: string;
  dateStr: string;
  writtenEditions: ReadonlyMap<string, Edition>;
  existingIndexInfo: ReturnType<typeof readExistingEditionIndex>;
}): string {
  const { dataDir, isoStr, dateStr, writtenEditions, existingIndexInfo } = params;
  const monthlyDir = path.join(dataDir, 'editions/monthly');
  const mergedMonthEntries = new Map<string, MonthIndexEntry>(existingIndexInfo.existingMonths);

  if (fs.existsSync(monthlyDir)) {
    for (const file of fs.readdirSync(monthlyDir)) {
      if (!/^\d{4}-\d{2}\.json$/.test(file)) continue;
      const period = file.slice(0, 7);
      const ed = writtenEditions.get(period) ?? readExistingMonthlyEdition(dataDir, period);
      if (!ed) continue;
      mergedMonthEntries.set(period, {
        period,
        label: formatMonthLabel(period),
        frozen: ed.frozen,
        total_signals: ed.meta.stats.total_signals,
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

  const indexPath = path.join(dataDir, 'editions/index.json');
  writeJsonAtomic(indexPath, nextIndex);
  return indexPath;
}
