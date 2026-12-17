import fs from 'node:fs';
import path from 'node:path';
import {
  sanitizeTags,
  type ControlledTag,
  type PackagePulseItem,
  type SectionId,
  type Snapshot,
  type SourceMetricEntry,
  type SourcesConfig,
  type TranslationStatus,
} from '@shared/index';
import {
  formatCoSourceBadge,
  getSourcePlatformGroup,
  linkBidirectionalRelations,
  type MergedObservation,
} from './canonical';
import { inferControlledTags } from './scoring';
import type { EventPriorTier, PackagePulseObservation } from './types';

export interface ValidMetricObservation {
  date: string;
  value: number;
}

export interface RollupSignalRecord {
  id: string;
  section: SectionId;
  primary_source_id: string;
  primary_source_label: string;
  title_en: string;
  title_zh: string;
  summary_zh: string | null;
  raw_summary_en: string;
  tags: ControlledTag[];
  translation_status: TranslationStatus;
  url: string;
  papers_cool_url?: string;
  published_at: string;
  first_seen_at: string;
  last_seen_at: string;
  metric_kind: string;
  unit_label: string;
  badge?: string;
  baseline: number;
  current: number;
  max_seen_value: number;
  max_delta_month: number;
  last_delta_24h: number;
  is_newborn_month: boolean;
  is_event_source: boolean;
  event_prior_tier?: EventPriorTier;
  event_prior_score?: number;
  sources: Record<string, SourceMetricEntry>;
  co_sources: string[];
  related_ids: string[];
  ai_filter_applied?: boolean;
  recent_valid: ValidMetricObservation[];
}

export interface RollupPackageRecord {
  name: string;
  registry: 'pypi' | 'npm';
  desc_zh: string;
  url: string;
  daily_history: Record<string, number>;
  fallback_growth_pct?: number;
}

export interface MonthlyRollup {
  schema_version: 1;
  month: string;
  updated_at: string;
  frozen: boolean;
  signals: Record<string, RollupSignalRecord>;
  packages: {
    pypi: Record<string, RollupPackageRecord>;
    npm: Record<string, RollupPackageRecord>;
  };
}

export interface DailyComputedSignal {
  record: RollupSignalRecord;
  delta24h: number;
  effectiveCurrent: number;
  todaySources: Record<string, SourceMetricEntry>;
  todayCoSources: string[];
}

const MS_PER_DAY = 86_400_000;

/**
 * Computes signed integer calendar day difference (dateB - dateA) for YYYY-MM-DD strings.
 */
export function daysBetweenDates(dateA: string, dateB: string): number {
  const [ya, ma, da] = dateA.split('-').map(Number);
  const [yb, mb, db] = dateB.split('-').map(Number);
  const ta = Date.UTC(ya!, (ma! || 1) - 1, da! || 1);
  const tb = Date.UTC(yb!, (mb! || 1) - 1, db! || 1);
  return Math.round((tb - ta) / MS_PER_DAY);
}

/**
 * Computes signed integer month difference (monthB - monthA) for YYYY-MM strings.
 */
export function monthsBetweenPeriods(monthA: string, monthB: string): number {
  const [ya, ma] = monthA.split('-').map(Number);
  const [yb, mb] = monthB.split('-').map(Number);
  return (yb! - ya!) * 12 + (mb! - ma!);
}

export function createEmptyRollup(month: string, updatedAt: string): MonthlyRollup {
  return {
    schema_version: 1,
    month,
    updated_at: updatedAt,
    frozen: false,
    signals: {},
    packages: {
      pypi: {},
      npm: {},
    },
  };
}

export function loadMonthlyRollup(dataDir: string, month: string): MonthlyRollup | null {
  const rollupPath = path.join(dataDir, 'state/monthly-rollup', `${month}.json`);
  if (!fs.existsSync(rollupPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(rollupPath, 'utf-8')) as MonthlyRollup;
  } catch {
    return null;
  }
}

/**
 * Loads recent valid (> 0) metric observations from the last `lookbackDays` daily snapshots
 * strictly before `todayDate`, enabling 0-value anomaly protection even across month boundaries.
 */
export function loadRecentSnapshotObservations(
  dataDir: string,
  todayDate: string,
  lookbackDays = 3,
): Map<string, ValidMetricObservation> {
  const snapsDir = path.join(dataDir, 'state/snapshots');
  const latestValidById = new Map<string, ValidMetricObservation>();
  if (!fs.existsSync(snapsDir)) return latestValidById;

  const files = fs
    .readdirSync(snapsDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort(); // ascending by date

  for (const file of files) {
    const snapDate = file.slice(0, 10);
    const diff = daysBetweenDates(snapDate, todayDate);
    if (diff < 1 || diff > lookbackDays) continue;

    try {
      const snap = JSON.parse(fs.readFileSync(path.join(snapsDir, file), 'utf-8')) as Snapshot;
      for (const sig of snap.signals) {
        if (sig.metric_value > 0) {
          latestValidById.set(sig.id, { date: snapDate, value: sig.metric_value });
        }
      }
    } catch {
      // Ignore corrupt snapshot files
    }
  }

  return latestValidById;
}

function findLatestValidWithinWindow(
  recentValid: readonly ValidMetricObservation[],
  externalValid: ValidMetricObservation | undefined,
  todayDate: string,
  windowDays = 3,
): ValidMetricObservation | undefined {
  const candidates: ValidMetricObservation[] = [];

  for (const obs of recentValid) {
    const diff = daysBetweenDates(obs.date, todayDate);
    if (diff >= 1 && diff <= windowDays && obs.value > 0) {
      candidates.push(obs);
    }
  }
  if (externalValid) {
    const diff = daysBetweenDates(externalValid.date, todayDate);
    if (diff >= 1 && diff <= windowDays && externalValid.value > 0) {
      candidates.push(externalValid);
    }
  }

  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.date.localeCompare(a.date));
  return candidates[0];
}

function mergeSourceMaps(
  existing: Record<string, SourceMetricEntry>,
  incoming: Record<string, SourceMetricEntry>,
): Record<string, SourceMetricEntry> {
  const merged: Record<string, SourceMetricEntry> = { ...existing };
  for (const [sourceId, entry] of Object.entries(incoming)) {
    const prev = merged[sourceId];
    if (!prev || (entry.raw_value ?? 0) >= (prev.raw_value ?? 0)) {
      merged[sourceId] = entry;
    }
  }
  return merged;
}

function rebuildCoSources(
  primarySourceId: string,
  sources: Record<string, SourceMetricEntry>,
): string[] {
  const primaryGroup = getSourcePlatformGroup(primarySourceId);
  const seen = new Set<string>([primaryGroup]);
  const badges: string[] = [];

  for (const [sourceId, entry] of Object.entries(sources)) {
    const group = getSourcePlatformGroup(sourceId);
    if (!seen.has(group)) {
      seen.add(group);
      badges.push(formatCoSourceBadge(sourceId, entry));
    }
  }
  return badges;
}

function isPublishedInMonth(publishedAt: string, monthStr: string): boolean {
  if (!publishedAt || publishedAt.length < 7) return false;
  return publishedAt.slice(0, 7) === monthStr;
}

/**
 * Updates the full internal monthly rollup ledger with today's merged observations
 * and returns today's daily computed signals with anomaly-guarded 24h Heat Deltas.
 */
export function updateMonthlyRollup(
  rollup: MonthlyRollup,
  observations: readonly MergedObservation[],
  packageObservations: readonly PackagePulseObservation[],
  dateStr: string,
  monthStr: string,
  isoStr: string,
  recentSnapshotValid: ReadonlyMap<string, ValidMetricObservation>,
  sourcesConfig: SourcesConfig,
): { rollup: MonthlyRollup; dailyComputed: DailyComputedSignal[] } {
  rollup.updated_at = isoStr;
  const dailyComputed: DailyComputedSignal[] = [];

  for (const obs of observations) {
    const existing = rollup.signals[obs.canonicalId];
    const isNewborn = existing
      ? existing.is_newborn_month
      : !obs.publishedAtIsEstimated && isPublishedInMonth(obs.publishedAt, monthStr);

    const lastValid = findLatestValidWithinWindow(
      existing?.recent_valid ?? [],
      recentSnapshotValid.get(obs.canonicalId),
      dateStr,
      3,
    );

    // Single-day 0-value anomaly guard: carry forward last valid positive observation within 3 days
    const isZeroGlitch = !obs.isEventSource && obs.metricValue <= 0 && lastValid !== undefined;
    const effectiveValue = isZeroGlitch ? lastValid.value : Math.max(0, obs.metricValue);

    let delta24h: number;
    if (obs.isEventSource) {
      delta24h = obs.nativeDelta24h > 0 ? obs.nativeDelta24h : 1;
    } else if (isZeroGlitch) {
      delta24h = 0;
    } else if (lastValid) {
      const gap = daysBetweenDates(lastValid.date, dateStr);
      if (gap === 1) {
        delta24h = Math.max(0, effectiveValue - lastValid.value);
      } else {
        delta24h =
          obs.nativeDelta24h > 0
            ? obs.nativeDelta24h
            : Math.max(0, effectiveValue - lastValid.value);
      }
    } else if (existing && existing.last_seen_at !== dateStr) {
      delta24h =
        obs.nativeDelta24h > 0
          ? obs.nativeDelta24h
          : Math.max(0, effectiveValue - existing.current);
    } else {
      // First observation ever
      if (obs.nativeDelta24h > 0) {
        delta24h = obs.nativeDelta24h;
      } else if (isNewborn) {
        delta24h = effectiveValue;
      } else {
        delta24h = 0;
      }
    }

    // Monthly baseline calculation (ADR 0002)
    let baseline: number;
    if (existing) {
      baseline = existing.baseline;
    } else if (obs.isEventSource || isNewborn) {
      baseline = 0;
    } else if (lastValid && daysBetweenDates(lastValid.date, dateStr) === 1) {
      // Incumbent seen yesterday in previous month -> exact baseline is yesterday's value
      baseline = lastValid.value;
    } else {
      // Incumbent first seen mid-month -> max(0, first_seen - first_native_24h_delta)
      baseline = Math.max(0, effectiveValue - Math.max(0, obs.nativeDelta24h));
    }

    const maxSeenValue = existing
      ? Math.max(existing.max_seen_value, effectiveValue)
      : effectiveValue;
    const currentMonthDelta = obs.isEventSource
      ? Math.max(1, effectiveValue)
      : Math.max(0, maxSeenValue - baseline);
    const maxDeltaMonth = existing
      ? Math.max(existing.max_delta_month, currentMonthDelta)
      : currentMonthDelta;

    // Update rolling last-3 valid positive observations
    const nextRecentValid: ValidMetricObservation[] = [
      ...(existing?.recent_valid ?? []).filter((v) => v.date !== dateStr),
    ];
    if (!isZeroGlitch && effectiveValue > 0) {
      nextRecentValid.push({ date: dateStr, value: effectiveValue });
    }
    nextRecentValid.sort((a, b) => a.date.localeCompare(b.date));
    const trimmedRecentValid = nextRecentValid.slice(-3);

    const mergedSources = existing
      ? mergeSourceMaps(existing.sources, obs.sources)
      : { ...obs.sources };
    const mergedCoSources = rebuildCoSources(obs.primarySourceId, mergedSources);

    const relatedSet = new Set<string>([
      ...(existing?.related_ids ?? []),
      ...obs.relatedIds,
    ]);
    relatedSet.delete(obs.canonicalId);

    const keepExistingLocalization = existing?.translation_status === 'llm_ok';
    const resolvedTitleZh = keepExistingLocalization
      ? existing.title_zh
      : obs.titleZh || existing?.title_zh || obs.titleEn;
    const resolvedSummaryZh = keepExistingLocalization
      ? existing.summary_zh
      : obs.summaryZh ?? existing?.summary_zh ?? null;
    const resolvedTranslationStatus: TranslationStatus = keepExistingLocalization
      ? 'llm_ok'
      : obs.translationStatus ?? existing?.translation_status ?? 'pending';
    const resolvedTags =
      keepExistingLocalization && existing.tags.length > 0
        ? existing.tags
        : obs.tags && obs.tags.length > 0
          ? sanitizeTags(obs.tags, obs.section)
          : existing?.tags && existing.tags.length > 0
            ? existing.tags
            : inferControlledTags(`${obs.titleEn} ${obs.rawSummaryEn}`, obs.section);

    const record: RollupSignalRecord = {
      id: obs.canonicalId,
      section: obs.section,
      primary_source_id: existing?.primary_source_id ?? obs.primarySourceId,
      primary_source_label: existing?.primary_source_label ?? obs.primarySourceLabel,
      title_en: obs.titleEn || existing?.title_en || obs.canonicalId,
      title_zh: resolvedTitleZh,
      summary_zh: resolvedSummaryZh,
      raw_summary_en: obs.rawSummaryEn || existing?.raw_summary_en || '',
      tags: resolvedTags,
      translation_status: resolvedTranslationStatus,
      url: existing?.url || obs.url,
      ...(obs.papersCoolUrl || existing?.papers_cool_url
        ? { papers_cool_url: obs.papersCoolUrl ?? existing?.papers_cool_url }
        : {}),
      published_at: existing?.published_at || obs.publishedAt,
      first_seen_at: existing?.first_seen_at ?? dateStr,
      last_seen_at: dateStr,
      metric_kind: obs.metricKind,
      unit_label: obs.unitLabel,
      ...(obs.badge || existing?.badge ? { badge: obs.badge ?? existing?.badge } : {}),
      baseline,
      current: effectiveValue,
      max_seen_value: maxSeenValue,
      max_delta_month: maxDeltaMonth,
      last_delta_24h: delta24h,
      is_newborn_month: isNewborn,
      is_event_source: obs.isEventSource,
      ...(obs.eventPriorTier || existing?.event_prior_tier
        ? { event_prior_tier: obs.eventPriorTier ?? existing?.event_prior_tier }
        : {}),
      ...(obs.eventPriorScore !== undefined || existing?.event_prior_score !== undefined
        ? { event_prior_score: obs.eventPriorScore ?? existing?.event_prior_score }
        : {}),
      sources: mergedSources,
      co_sources: mergedCoSources,
      related_ids: [...relatedSet],
      ...(obs.aiFilterApplied !== undefined
        ? { ai_filter_applied: obs.aiFilterApplied }
        : existing?.ai_filter_applied !== undefined
          ? { ai_filter_applied: existing.ai_filter_applied }
          : {}),
      recent_valid: trimmedRecentValid,
    };

    rollup.signals[obs.canonicalId] = record;

    dailyComputed.push({
      record,
      delta24h,
      effectiveCurrent: effectiveValue,
      todaySources: obs.sources,
      todayCoSources: obs.coSources,
    });
  }

  // Enforce bidirectional related_ids across the entire monthly rollup
  const rollupMap = new Map<string, { relatedIds: string[] }>();
  for (const [id, rec] of Object.entries(rollup.signals)) {
    rollupMap.set(id, { relatedIds: rec.related_ids });
  }
  linkBidirectionalRelations(rollupMap);

  // Update package-pulse daily download history (non-cumulative daily averages + growth %)
  const pypiCfg = new Map(sourcesConfig.package_pulse.pypi.map((p) => [p.name, p]));
  const npmCfg = new Map(sourcesConfig.package_pulse.npm.map((p) => [p.name, p]));

  for (const pkg of packageObservations) {
    const bucket = pkg.registry === 'pypi' ? rollup.packages.pypi : rollup.packages.npm;
    const cfg = pkg.registry === 'pypi' ? pypiCfg.get(pkg.name) : npmCfg.get(pkg.name);
    const existingPkg = bucket[pkg.name];
    const nextHistory = {
      ...(existingPkg?.daily_history ?? {}),
      [dateStr]: Math.max(0, pkg.dailyDownloads),
    };
    bucket[pkg.name] = {
      name: pkg.name,
      registry: pkg.registry,
      desc_zh: pkg.descZh ?? existingPkg?.desc_zh ?? cfg?.desc_zh ?? pkg.name,
      url:
        existingPkg?.url ??
        cfg?.url ??
        (pkg.registry === 'pypi'
          ? `https://pypi.org/project/${pkg.name}/`
          : `https://www.npmjs.com/package/${pkg.name}`),
      daily_history: nextHistory,
      ...(pkg.fallbackGrowthPct !== undefined
        ? { fallback_growth_pct: pkg.fallbackGrowthPct }
        : existingPkg?.fallback_growth_pct !== undefined
          ? { fallback_growth_pct: existingPkg.fallback_growth_pct }
          : {}),
    };
  }

  return { rollup, dailyComputed };
}

/**
 * Computes non-cumulative daily average downloads and growth percentage for package-pulse items.
 */
export function buildPackagePulseFromRollup(rollup: MonthlyRollup): {
  pypi: PackagePulseItem[];
  npm: PackagePulseItem[];
} {
  const summarize = (records: Record<string, RollupPackageRecord>): PackagePulseItem[] => {
    const items: PackagePulseItem[] = [];
    for (const rec of Object.values(records)) {
      const entries = Object.entries(rec.daily_history).sort(([a], [b]) => a.localeCompare(b));
      if (entries.length === 0) continue;

      const values = entries.map(([, v]) => v);
      const dailyAvg = Math.round(values.reduce((acc, v) => acc + v, 0) / values.length);

      let growthPct = rec.fallback_growth_pct ?? 0;
      if (values.length >= 2) {
        const half = Math.max(1, Math.floor(values.length / 2));
        const earlier = values.slice(0, half);
        const recent = values.slice(values.length - half);
        const earlierAvg = earlier.reduce((a, b) => a + b, 0) / earlier.length;
        const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
        if (earlierAvg > 0) {
          growthPct = Math.round(((recentAvg - earlierAvg) / earlierAvg) * 1000) / 10;
        }
      }

      items.push({
        name: rec.name,
        registry: rec.registry,
        desc_zh: rec.desc_zh,
        daily_avg: dailyAvg,
        growth_pct: growthPct,
        url: rec.url,
      });
    }
    return items.sort((a, b) => b.daily_avg - a.daily_avg || a.name.localeCompare(b.name));
  };

  return {
    pypi: summarize(rollup.packages.pypi),
    npm: summarize(rollup.packages.npm),
  };
}
