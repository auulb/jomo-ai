import fs from 'node:fs';
import path from 'node:path';
import {
  SECTION_IDS,
  validateEdition,
  validateEditionIndex,
  validateSnapshot,
  type Edition,
  type EditionIndex,
  type PackagePulseItem,
  type SectionId,
  type Signal,
  type Snapshot,
  type SnapshotSignal,
  type SourceHealth,
  type SourcesConfig,
} from '@shared/index';
import { benchmarksAdapter } from './adapters/benchmarks';
import { githubTrendingAdapter } from './adapters/github-trending';
import { huggingFaceModelsAdapter } from './adapters/huggingface-models';
import { huggingFaceSpacesDatasetsAdapter } from './adapters/huggingface-spaces-datasets';
import { modelScopeModelsAdapter } from './adapters/modelscope-models';
import { modelScopeStudiosDatasetsAdapter } from './adapters/modelscope-studios-datasets';
import { ollamaLibraryAdapter } from './adapters/ollama-library';
import { openRouterModelsAdapter } from './adapters/openrouter-models';
import {
  mergeCanonicalObservations,
} from './canonical';
import { loadCreatorsConfig, loadSourcesConfig } from './config-loader';
import { applyDailyCooldown, loadCooldownState } from './cooldown';
import { createFetchHttpClient } from './http';
import {
  buildPackagePulseFromRollup,
  createEmptyRollup,
  loadMonthlyRollup,
  loadRecentSnapshotObservations,
  updateMonthlyRollup,
  type DailyComputedSignal,
  type RollupSignalRecord,
} from './rollup';
import { scoreSignalForWindow } from './scoring';
import {
  capSignalsPerSection,
  DAILY_EDITION_RETENTION_COUNT,
  freezePriorMonths,
  MONTHLY_SECTION_CAP,
  pruneExpiredMonthlyRollups,
  pruneOldDailyEditions,
  pruneOldSnapshots,
  writeJsonAtomic,
} from './storage';
import type {
  AdapterContext,
  Clock,
  PipelineOptions,
  PipelineResult,
  RawSourceItem,
  SourceAdapter,
} from './types';

const REGISTERED_ADAPTERS: readonly SourceAdapter[] = [
  githubTrendingAdapter,
  huggingFaceModelsAdapter,
  modelScopeModelsAdapter,
  ollamaLibraryAdapter,
  openRouterModelsAdapter,
  benchmarksAdapter,
  huggingFaceSpacesDatasetsAdapter,
  modelScopeStudiosDatasetsAdapter,
];

function formatDateInShanghai(date: Date): { dateStr: string; monthStr: string; isoStr: string } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const monthStr = `${parts.year}-${parts.month}`;
  const isoStr = `${dateStr}T${parts.hour}:${parts.minute}:${parts.second}+08:00`;
  return { dateStr, monthStr, isoStr };
}

function formatMonthLabel(monthStr: string): string {
  const [year, month] = monthStr.split('-');
  return `${year} 年 ${Number(month)} 月`;
}

function readExistingIndex(dataDir: string): EditionIndex | null {
  const indexPath = path.join(dataDir, 'editions/index.json');
  if (!fs.existsSync(indexPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as EditionIndex;
  } catch {
    return null;
  }
}

function buildSectionCounts(signals: readonly Signal[]): Partial<Record<SectionId, number>> {
  const counts: Partial<Record<SectionId, number>> = {};
  for (const sec of SECTION_IDS) {
    counts[sec] = 0;
  }
  for (const sig of signals) {
    counts[sig.section] = (counts[sig.section] ?? 0) + 1;
  }
  return counts;
}

function buildEdition(
  type: 'monthly' | 'daily',
  period: string,
  generatedAt: string,
  signals: Signal[],
  sourceHealth: SourceHealth[],
  packages: { pypi: PackagePulseItem[]; npm: PackagePulseItem[] },
  options: {
    cooldownHiddenCount?: number;
    frozen?: boolean;
  } = {},
): Edition {
  const sorted = [...signals].sort(
    (a, b) =>
      b.jomo_score - a.jomo_score ||
      (type === 'monthly'
        ? b.primary_metric.delta_month - a.primary_metric.delta_month
        : b.primary_metric.delta_24h - a.primary_metric.delta_24h) ||
      a.id.localeCompare(b.id),
  );
  const publishedSignals =
    type === 'monthly' ? capSignalsPerSection(sorted, MONTHLY_SECTION_CAP) : sorted;
  const topSignal = publishedSignals[0] ?? sorted[0];
  const healthySources = sourceHealth.filter((h) => h.ok).length;
  const sectionCounts = buildSectionCounts(sorted);
  sectionCounts['package-pulse'] = packages.pypi.length + packages.npm.length;

  return {
    schema_version: 1,
    type,
    period,
    generated_at: generatedAt,
    frozen: options.frozen ?? false,
    meta: {
      stats: {
        total_signals: sorted.length,
        published_signals: publishedSignals.length,
        top_jomo_score: topSignal?.jomo_score ?? 0,
        top_signal_title: topSignal?.title_zh ?? '',
        healthy_sources: healthySources,
        total_sources: sourceHealth.length,
        cooldown_hidden_count: options.cooldownHiddenCount ?? 0,
        section_counts: sectionCounts,
      },
    },
    signals: publishedSignals,
    packages,
  };
}

function rollupRecordToMonthlySignal(
  rec: RollupSignalRecord,
  dateStr: string,
  sourcesConfig: SourcesConfig,
): Signal {
  const { score, breakdown } = scoreSignalForWindow(
    {
      id: rec.id,
      section: rec.section,
      primarySourceId: rec.primary_source_id,
      metricKind: rec.metric_kind,
      ...(rec.badge ? { badge: rec.badge } : {}),
      delta: rec.max_delta_month,
      isEventSource: rec.is_event_source,
      ...(rec.event_prior_tier ? { eventPriorTier: rec.event_prior_tier } : {}),
      ...(rec.event_prior_score !== undefined ? { eventPriorScore: rec.event_prior_score } : {}),
      publishedAt: rec.published_at,
      sources: rec.sources,
    },
    'monthly',
    dateStr,
    sourcesConfig,
  );

  return {
    id: rec.id,
    section: rec.section,
    title_en: rec.title_en,
    title_zh: rec.title_zh,
    summary_zh: rec.summary_zh,
    raw_summary_en: rec.raw_summary_en,
    tags: rec.tags,
    translation_status: rec.translation_status,
    url: rec.url,
    ...(rec.papers_cool_url ? { papers_cool_url: rec.papers_cool_url } : {}),
    published_at: rec.published_at,
    first_seen_at: rec.first_seen_at,
    last_seen_at: rec.last_seen_at,
    jomo_score: score,
    score_breakdown: breakdown,
    primary_metric: {
      source: rec.primary_source_label,
      kind: rec.metric_kind,
      baseline: rec.baseline,
      current: rec.max_seen_value,
      delta_24h: rec.last_delta_24h,
      delta_month: rec.max_delta_month,
      unit_label: rec.unit_label,
      ...(rec.badge ? { badge: rec.badge } : {}),
    },
    sources: rec.sources,
    co_sources: rec.co_sources,
    related_ids: rec.related_ids,
    is_newborn_month: rec.is_newborn_month,
    cooldown_break: false,
  };
}

function dailyComputedToSignal(
  item: DailyComputedSignal,
  dateStr: string,
  sourcesConfig: SourcesConfig,
): Signal {
  const rec = item.record;
  const { score, breakdown } = scoreSignalForWindow(
    {
      id: rec.id,
      section: rec.section,
      primarySourceId: rec.primary_source_id,
      metricKind: rec.metric_kind,
      ...(rec.badge ? { badge: rec.badge } : {}),
      delta: item.delta24h,
      isEventSource: rec.is_event_source,
      ...(rec.event_prior_tier ? { eventPriorTier: rec.event_prior_tier } : {}),
      ...(rec.event_prior_score !== undefined ? { eventPriorScore: rec.event_prior_score } : {}),
      publishedAt: rec.published_at,
      sources: item.todaySources,
    },
    'daily',
    dateStr,
    sourcesConfig,
  );

  return {
    id: rec.id,
    section: rec.section,
    title_en: rec.title_en,
    title_zh: rec.title_zh,
    summary_zh: rec.summary_zh,
    raw_summary_en: rec.raw_summary_en,
    tags: rec.tags,
    translation_status: rec.translation_status,
    url: rec.url,
    ...(rec.papers_cool_url ? { papers_cool_url: rec.papers_cool_url } : {}),
    published_at: rec.published_at,
    first_seen_at: rec.first_seen_at,
    last_seen_at: rec.last_seen_at,
    jomo_score: score,
    score_breakdown: breakdown,
    primary_metric: {
      source: rec.primary_source_label,
      kind: rec.metric_kind,
      baseline: rec.baseline,
      current: item.effectiveCurrent,
      delta_24h: item.delta24h,
      delta_month: rec.max_delta_month,
      unit_label: rec.unit_label,
      ...(rec.badge ? { badge: rec.badge } : {}),
    },
    sources: item.todaySources,
    co_sources: item.todayCoSources,
    related_ids: rec.related_ids,
    is_newborn_month: rec.is_newborn_month,
    cooldown_break: false,
  };
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
  const mode = options.mode ?? 'full';
  const configDir = options.configDir ?? path.resolve(process.cwd(), 'config');
  const httpClient = options.httpClient ?? createFetchHttpClient();
  const clock: Clock = options.clock ?? { now: () => new Date() };
  const env = options.env ?? process.env;

  const sourcesConfig = loadSourcesConfig(configDir);
  const creatorsConfig = loadCreatorsConfig(configDir);

  const now = clock.now();
  const { dateStr, monthStr, isoStr } = formatDateInShanghai(now);
  const previousIndex = readExistingIndex(options.dataDir);
  const prevFailureMap = new Map<string, number>(
    (previousIndex?.source_health ?? []).map((h) => [h.source_id, h.consecutive_failures]),
  );

  const enabledAdapters = options.adapters
    ? [...options.adapters]
    : REGISTERED_ADAPTERS.filter(
        (adapter) => sourcesConfig.sources[adapter.id]?.enabled === true,
      );

  const adapterCtx: AdapterContext = {
    httpClient,
    clock,
    sourcesConfig,
    creatorsConfig,
    env,
    dataDir: options.dataDir,
  };

  const collectedItems: RawSourceItem[] = [];
  const sourceHealth: SourceHealth[] = [];

  for (const adapter of enabledAdapters) {
    const startMs = Date.now();
    try {
      const items = await adapter.fetch(adapterCtx);
      collectedItems.push(...items);
      sourceHealth.push({
        source_id: adapter.id,
        name: adapter.name,
        section: adapter.section,
        ok: true,
        item_count: items.length,
        latency_ms: Math.max(0, Date.now() - startMs),
        checked_at: isoStr,
        consecutive_failures: 0,
      });
    } catch (err) {
      const prevFailures = prevFailureMap.get(adapter.id) ?? 0;
      sourceHealth.push({
        source_id: adapter.id,
        name: adapter.name,
        section: adapter.section,
        ok: false,
        item_count: 0,
        latency_ms: Math.max(0, Date.now() - startMs),
        checked_at: isoStr,
        consecutive_failures: prevFailures + 1,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const snapshotPath = path.join(options.dataDir, 'state/snapshots', `${dateStr}.json`);
  const indexPath = path.join(options.dataDir, 'editions/index.json');
  const monthlyEditionPath = path.join(options.dataDir, 'editions/monthly', `${monthStr}.json`);
  const dailyEditionPath = path.join(options.dataDir, 'editions/daily', `${dateStr}.json`);
  const latestDailyPath = path.join(options.dataDir, 'editions/daily/latest.json');

  const failedCount = sourceHealth.filter((h) => !h.ok).length;
  const failureRatio = sourceHealth.length > 0 ? failedCount / sourceHealth.length : 0;

  // Circuit breaker: >70% enabled sources failed -> preserve previous published editions
  if (failureRatio > 0.7) {
    return {
      date: dateStr,
      month: monthStr,
      mode,
      snapshotPath,
      indexPath,
      monthlyEditionPath,
      dailyEditionPath,
      sourceHealth,
      totalSignals: 0,
      aborted: true,
    };
  }

  // Load existing internal monthly rollup and recent 3-day snapshot valid observations
  const existingRollup =
    loadMonthlyRollup(options.dataDir, monthStr) ?? createEmptyRollup(monthStr, isoStr);
  const knownPostIds = new Set<string>(
    Object.keys(existingRollup.signals).filter((id) => id.startsWith('post:')),
  );
  const recentSnapshotValid = loadRecentSnapshotObservations(options.dataDir, dateStr, 3);

  // Merge raw observations across all 9 canonical namespaces
  const { observations, packageObservations } = mergeCanonicalObservations(
    collectedItems,
    knownPostIds,
  );

  // Persist Snapshot
  const snapshotSignals: SnapshotSignal[] = observations.map((item) => ({
    id: item.canonicalId,
    section: item.section,
    title_en: item.titleEn,
    raw_summary_en: item.rawSummaryEn,
    url: item.url,
    published_at: item.publishedAt,
    primary_source: item.primarySourceLabel,
    metric_kind: item.metricKind,
    metric_value: item.metricValue,
    native_delta_24h: item.nativeDelta24h,
    unit_label: item.unitLabel,
    sources: item.sources,
    co_sources: item.coSources,
    related_ids: item.relatedIds,
    ...(item.language ? { language: item.language } : {}),
    ...(item.aiFilterApplied !== undefined ? { ai_filter_applied: item.aiFilterApplied } : {}),
  }));

  const snapshot: Snapshot = {
    schema_version: 1,
    date: dateStr,
    generated_at: isoStr,
    source_health: sourceHealth,
    signals: snapshotSignals,
  };

  const snapValidation = validateSnapshot(snapshot);
  if (!snapValidation.ok) {
    throw new Error(`Generated Snapshot failed validation: ${snapValidation.errors.join('; ')}`);
  }
  writeJsonAtomic(snapshotPath, snapshot);

  // Update & persist internal full 100% monthly rollup ledger
  const { rollup, dailyComputed } = updateMonthlyRollup(
    existingRollup,
    observations,
    packageObservations,
    dateStr,
    monthStr,
    isoStr,
    recentSnapshotValid,
    sourcesConfig,
  );
  const rollupPath = path.join(options.dataDir, 'state/monthly-rollup', `${monthStr}.json`);
  writeJsonAtomic(rollupPath, rollup);

  const packages = buildPackagePulseFromRollup(rollup);

  // Build Monthly & Daily Editions (apply 3-day cooldown ONLY to Daily Edition)
  const monthlySignals = Object.values(rollup.signals).map((rec) =>
    rollupRecordToMonthlySignal(rec, dateStr, sourcesConfig),
  );
  const rawDailySignals = dailyComputed.map((item) =>
    dailyComputedToSignal(item, dateStr, sourcesConfig),
  );

  const prevCooldownState = loadCooldownState(options.dataDir, isoStr);
  const { visibleSignals: dailySignals, cooldownHiddenCount, nextState: nextCooldownState } =
    applyDailyCooldown(rawDailySignals, prevCooldownState, dateStr, isoStr);
  const cooldownsPath = path.join(options.dataDir, 'state/cooldowns.json');
  writeJsonAtomic(cooldownsPath, nextCooldownState);

  const monthlyEdition = buildEdition(
    'monthly',
    monthStr,
    isoStr,
    monthlySignals,
    sourceHealth,
    packages,
    { cooldownHiddenCount: 0, frozen: false },
  );
  const dailyEdition = buildEdition(
    'daily',
    dateStr,
    isoStr,
    dailySignals,
    sourceHealth,
    packages,
    { cooldownHiddenCount, frozen: false },
  );

  const monthlyValidation = validateEdition(monthlyEdition);
  if (!monthlyValidation.ok) {
    throw new Error(
      `Generated Monthly Edition failed validation: ${monthlyValidation.errors.join('; ')}`,
    );
  }
  const dailyValidation = validateEdition(dailyEdition);
  if (!dailyValidation.ok) {
    throw new Error(
      `Generated Daily Edition failed validation: ${dailyValidation.errors.join('; ')}`,
    );
  }

  writeJsonAtomic(monthlyEditionPath, monthlyEdition);
  writeJsonAtomic(dailyEditionPath, dailyEdition);
  writeJsonAtomic(latestDailyPath, dailyEdition);

  // Enforce ADR 0002 month rollover freezing & tiered storage retention pruning
  freezePriorMonths(options.dataDir, monthStr);
  pruneOldSnapshots(options.dataDir, dateStr);
  pruneOldDailyEditions(options.dataDir, DAILY_EDITION_RETENTION_COUNT);
  pruneExpiredMonthlyRollups(options.dataDir, monthStr);

  // Merge and persist global EditionIndex
  const existingMonths = (previousIndex?.months ?? [])
    .filter((m) => m.period !== monthStr)
    .map((m) => (m.period < monthStr ? { ...m, frozen: true } : m));
  const months = [
    {
      period: monthStr,
      label: formatMonthLabel(monthStr),
      frozen: false,
      total_signals: monthlyEdition.meta.stats.total_signals,
      path: `editions/monthly/${monthStr}.json`,
    },
    ...existingMonths,
  ].sort((a, b) => b.period.localeCompare(a.period));

  const existingDailies = (previousIndex?.daily_dates ?? []).filter((d) => d.date !== dateStr);
  const dailyDates = [
    {
      date: dateStr,
      total_signals: dailyEdition.meta.stats.total_signals,
      path: `editions/daily/${dateStr}.json`,
    },
    ...existingDailies,
  ]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, DAILY_EDITION_RETENTION_COUNT);

  const editionIndex: EditionIndex = {
    schema_version: 1,
    updated_at: isoStr,
    latest_month: monthStr,
    latest_daily: dateStr,
    months,
    daily_dates: dailyDates,
    source_health: sourceHealth,
  };

  const indexValidation = validateEditionIndex(editionIndex);
  if (!indexValidation.ok) {
    throw new Error(
      `Generated EditionIndex failed validation: ${indexValidation.errors.join('; ')}`,
    );
  }
  writeJsonAtomic(indexPath, editionIndex);

  return {
    date: dateStr,
    month: monthStr,
    mode,
    snapshotPath,
    indexPath,
    monthlyEditionPath,
    dailyEditionPath,
    sourceHealth,
    totalSignals: monthlyEdition.signals.length,
    aborted: false,
  };
}
