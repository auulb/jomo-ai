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
import {
  awesomeMcpAdapter,
  clawhubAdapter,
  mcpRegistryAdapter,
  skillsShAdapter,
} from './adapters/agent-ecosystem';
import { benchmarksAdapter } from './adapters/benchmarks';
import { CODE_RELEASES_PAPERS_ADAPTERS } from './adapters/code-releases-papers';
import { hackerNewsAdapter, lobstersAdapter } from './adapters/community';
import { creatorsLabsAdapter } from './adapters/creators-labs';
import { huggingFaceModelsAdapter } from './adapters/huggingface-models';
import { huggingFaceSpacesDatasetsAdapter } from './adapters/huggingface-spaces-datasets';
import { modelScopeModelsAdapter } from './adapters/modelscope-models';
import { modelScopeStudiosDatasetsAdapter } from './adapters/modelscope-studios-datasets';
import { ollamaLibraryAdapter } from './adapters/ollama-library';
import { openRouterModelsAdapter } from './adapters/openrouter-models';
import { packagePulseAdapter } from './adapters/package-pulse';
import { reconcileHealthAlertIssue } from './alerts';
import {
  mergeCanonicalObservations,
} from './canonical';
import { loadCreatorsConfig, loadSourcesConfig } from './config-loader';
import { applyDailyCooldown, loadCooldownState } from './cooldown';
import { formatDateInShanghai } from './date-utils';
import { createFetchHttpClient } from './http';
import { localizeRollupAndBackfill } from './localization/index';
import {
  DEFAULT_SOURCE_MAX_RETRIES,
  DEFAULT_SOURCE_RETRY_BASE_DELAY_MS,
  DEFAULT_SOURCE_TIMEOUT_MS,
  loadPriorConsecutiveFailures,
  runAdapterWithFaultTolerance,
  shouldTriggerCircuitBreaker,
  shouldTriggerMonthlySquash,
  summarizeSourceHealth,
  writeSourceHealthState,
} from './resilience';
import {
  buildPackagePulseFromRollup,
  createEmptyRollup,
  loadMonthlyRollup,
  loadRecentSnapshotObservations,
  updateMonthlyRollup,
  type DailyComputedSignal,
  type MonthlyRollup,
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

export const REGISTERED_ADAPTERS: readonly SourceAdapter[] = [
  ...CODE_RELEASES_PAPERS_ADAPTERS,
  huggingFaceModelsAdapter,
  modelScopeModelsAdapter,
  ollamaLibraryAdapter,
  openRouterModelsAdapter,
  benchmarksAdapter,
  huggingFaceSpacesDatasetsAdapter,
  modelScopeStudiosDatasetsAdapter,
  skillsShAdapter,
  clawhubAdapter,
  mcpRegistryAdapter,
  awesomeMcpAdapter,
  packagePulseAdapter,
  creatorsLabsAdapter,
  hackerNewsAdapter,
  lobstersAdapter,
];

function formatMonthLabel(monthStr: string): string {
  const [year, month] = monthStr.split('-');
  return `${year} 年 ${Number(month)} 月`;
}

function buildValidatedMonthlyEditionFromRollup(
  rollup: MonthlyRollup,
  monthStr: string,
  dateStr: string,
  isoStr: string,
  sourceHealth: SourceHealth[],
  sourcesConfig: SourcesConfig,
  label: string,
): { edition: Edition; packages: { pypi: PackagePulseItem[]; npm: PackagePulseItem[] } } {
  const packages = buildPackagePulseFromRollup(rollup);
  const monthlySignals = Object.values(rollup.signals).map((rec) =>
    rollupRecordToMonthlySignal(rec, dateStr, sourcesConfig),
  );
  const edition = buildEdition(
    'monthly',
    monthStr,
    isoStr,
    monthlySignals,
    sourceHealth,
    packages,
    { cooldownHiddenCount: 0, frozen: false },
  );
  const validation = validateEdition(edition);
  if (!validation.ok) {
    throw new Error(`${label} failed validation: ${validation.errors.join('; ')}`);
  }
  return { edition, packages };
}

function buildMergedMonthsIndex(
  previousIndex: EditionIndex | null,
  monthStr: string,
  totalSignals: number,
): EditionIndex['months'] {
  const existingMonths = (previousIndex?.months ?? [])
    .filter((m) => m.period !== monthStr)
    .map((m) => (m.period < monthStr ? { ...m, frozen: true } : m));
  return [
    {
      period: monthStr,
      label: formatMonthLabel(monthStr),
      frozen: false,
      total_signals: totalSignals,
      path: `editions/monthly/${monthStr}.json`,
    },
    ...existingMonths,
  ].sort((a, b) => b.period.localeCompare(a.period));
}

function pruneDataRetention(dataDir: string, dateStr: string, monthStr: string): void {
  pruneOldSnapshots(dataDir, dateStr);
  pruneOldDailyEditions(dataDir, DAILY_EDITION_RETENTION_COUNT);
  pruneExpiredMonthlyRollups(dataDir, monthStr);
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
  const prevFailureMap = loadPriorConsecutiveFailures(options.dataDir, previousIndex);

  const snapshotPath = path.join(options.dataDir, 'state/snapshots', `${dateStr}.json`);
  const indexPath = path.join(options.dataDir, 'editions/index.json');
  const monthlyEditionPath = path.join(options.dataDir, 'editions/monthly', `${monthStr}.json`);
  const dailyEditionPath = path.join(options.dataDir, 'editions/daily', `${dateStr}.json`);
  const latestDailyPath = path.join(options.dataDir, 'editions/daily/latest.json');

  // Backfill-only mode: skip adapter fetching, backfill degraded items in current month
  // and (days 1..3) just-frozen prior month archive, then refresh published editions.
  if (mode === 'backfill-only') {
    freezePriorMonths(options.dataDir, monthStr);

    const existingRollup =
      loadMonthlyRollup(options.dataDir, monthStr) ?? createEmptyRollup(monthStr, isoStr);

    await localizeRollupAndBackfill({
      dataDir: options.dataDir,
      rollup: existingRollup,
      todayObservedIds: new Set<string>(),
      dateStr,
      monthStr,
      isoStr,
      mode: 'backfill-only',
      sourcesConfig,
      env,
      httpClient,
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });

    const sourceHealth = previousIndex?.source_health ?? [];
    const hasCurrentRollup = Object.keys(existingRollup.signals).length > 0;
    let totalPublished = 0;

    if (hasCurrentRollup) {
      const rollupPath = path.join(options.dataDir, 'state/monthly-rollup', `${monthStr}.json`);
      existingRollup.updated_at = isoStr;
      writeJsonAtomic(rollupPath, existingRollup);

      const { edition: monthlyEdition } = buildValidatedMonthlyEditionFromRollup(
        existingRollup,
        monthStr,
        dateStr,
        isoStr,
        sourceHealth,
        sourcesConfig,
        'Backfilled Monthly Edition',
      );
      writeJsonAtomic(monthlyEditionPath, monthlyEdition);
      totalPublished = monthlyEdition.signals.length;

      // Also patch existing latest daily edition if present so upgraded translations reflect immediately
      const dailyCandidates = [
        latestDailyPath,
        ...(previousIndex?.latest_daily
          ? [path.join(options.dataDir, 'editions/daily', `${previousIndex.latest_daily}.json`)]
          : []),
      ];
      for (const dPath of new Set(dailyCandidates)) {
        if (!fs.existsSync(dPath)) continue;
        try {
          const dailyEd = JSON.parse(fs.readFileSync(dPath, 'utf-8')) as Edition;
          let patched = false;
          for (const sig of dailyEd.signals) {
            const rec = existingRollup.signals[sig.id];
            if (rec && rec.translation_status === 'llm_ok' && sig.translation_status !== 'llm_ok') {
              sig.title_zh = rec.title_zh;
              sig.summary_zh = rec.summary_zh;
              sig.tags = rec.tags;
              sig.translation_status = rec.translation_status;
              patched = true;
            }
          }
          if (patched) {
            if (dailyEd.signals[0]) {
              dailyEd.meta.stats.top_signal_title = dailyEd.signals[0].title_zh;
            }
            writeJsonAtomic(dPath, dailyEd);
          }
        } catch {
          // Ignore corrupt daily files during backfill patch
        }
      }
    }

    return {
      date: dateStr,
      month: monthStr,
      mode,
      snapshotPath,
      indexPath,
      monthlyEditionPath,
      dailyEditionPath,
      sourceHealth,
      healthSummary: summarizeSourceHealth(sourceHealth),
      totalSignals: totalPublished,
      aborted: false,
      circuitBreakerTriggered: false,
      squashTriggered: false,
    };
  }

  // Rebuild-editions mode: recompute current Monthly Edition and EditionIndex from existing
  // state/monthly-rollup without scraping any Source adapters or consuming LLM quota.
  if (mode === 'rebuild-editions') {
    freezePriorMonths(options.dataDir, monthStr);

    const existingRollup =
      loadMonthlyRollup(options.dataDir, monthStr) ?? createEmptyRollup(monthStr, isoStr);
    const sourceHealth = previousIndex?.source_health ?? [];
    const healthSummary = summarizeSourceHealth(sourceHealth);
    const { edition: monthlyEdition } = buildValidatedMonthlyEditionFromRollup(
      existingRollup,
      monthStr,
      dateStr,
      isoStr,
      sourceHealth,
      sourcesConfig,
      'Rebuilt Monthly Edition',
    );
    writeJsonAtomic(monthlyEditionPath, monthlyEdition);

    const months = buildMergedMonthsIndex(
      previousIndex,
      monthStr,
      monthlyEdition.meta.stats.total_signals,
    );

    const editionIndex: EditionIndex = {
      schema_version: 1,
      updated_at: isoStr,
      latest_month: monthStr,
      latest_daily: previousIndex?.latest_daily ?? dateStr,
      months,
      daily_dates: previousIndex?.daily_dates ?? [],
      source_health: sourceHealth,
      health_summary: healthSummary,
    };
    const indexValidation = validateEditionIndex(editionIndex);
    if (!indexValidation.ok) {
      throw new Error(
        `Rebuilt EditionIndex failed validation: ${indexValidation.errors.join('; ')}`,
      );
    }
    writeJsonAtomic(indexPath, editionIndex);

    pruneDataRetention(options.dataDir, dateStr, monthStr);

    return {
      date: dateStr,
      month: monthStr,
      mode,
      snapshotPath,
      indexPath,
      monthlyEditionPath,
      dailyEditionPath,
      sourceHealth,
      healthSummary,
      totalSignals: monthlyEdition.signals.length,
      aborted: false,
      circuitBreakerTriggered: false,
      squashTriggered: false,
    };
  }

  const enabledAdapters = options.adapters
    ? [...options.adapters]
    : REGISTERED_ADAPTERS.filter(
        (adapter) => sourcesConfig.sources[adapter.id]?.enabled === true,
      );

  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const sourceMaxRetries = options.sourceMaxRetries ?? DEFAULT_SOURCE_MAX_RETRIES;
  const sourceRetryBaseDelayMs =
    options.sourceRetryBaseDelayMs ?? DEFAULT_SOURCE_RETRY_BASE_DELAY_MS;

  const collectedItems: RawSourceItem[] = [];
  const sourceHealth: SourceHealth[] = [];

  const adapterCtx: AdapterContext = {
    httpClient,
    clock,
    sourcesConfig,
    creatorsConfig,
    env,
    dataDir: options.dataDir,
    sleep,
    collectedItems,
  };

  for (const adapter of enabledAdapters) {
    const prevFailures = prevFailureMap.get(adapter.id) ?? 0;
    const adapterTimeoutMs =
      options.sourceTimeoutMs ?? adapter.timeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;
    const outcome = await runAdapterWithFaultTolerance(adapter, adapterCtx, {
      timeoutMs: adapterTimeoutMs,
      maxRetries: sourceMaxRetries,
      retryBaseDelayMs: sourceRetryBaseDelayMs,
      sleep,
      checkedAtIso: isoStr,
      prevConsecutiveFailures: prevFailures,
    });
    if (outcome.items.length > 0) {
      collectedItems.push(...outcome.items);
    }
    sourceHealth.push(outcome.health);
  }

  const healthSummary = summarizeSourceHealth(sourceHealth);
  const circuitBreakerTriggered = shouldTriggerCircuitBreaker(sourceHealth);

  // Always persist internal source-health state so consecutive_failures accumulate across days
  writeSourceHealthState(
    options.dataDir,
    dateStr,
    isoStr,
    sourceHealth,
    healthSummary,
    circuitBreakerTriggered,
  );

  // Circuit breaker: >70% enabled sources failed -> preserve previous published editions
  if (circuitBreakerTriggered) {
    const alertResult = await reconcileHealthAlertIssue({
      dateStr,
      isoStr,
      sourceHealth,
      healthSummary,
      circuitBreakerTriggered: true,
      httpClient,
      env,
    });
    return {
      date: dateStr,
      month: monthStr,
      mode,
      snapshotPath,
      indexPath,
      monthlyEditionPath,
      dailyEditionPath,
      sourceHealth,
      healthSummary,
      totalSignals: 0,
      aborted: true,
      circuitBreakerTriggered: true,
      squashTriggered: false,
      alertResult,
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

  // Update internal full 100% monthly rollup ledger first so JOMO Scores are known before localization
  const { rollup, dailyComputed: rawDailyComputed } = updateMonthlyRollup(
    existingRollup,
    observations,
    packageObservations,
    dateStr,
    monthStr,
    isoStr,
    recentSnapshotValid,
    sourcesConfig,
  );

  // Freeze prior months before localization so Day 1..3 grace backfill operates on frozen prior archive
  freezePriorMonths(options.dataDir, monthStr);

  // Run 4-tier zero-cost localization, 20 controlled tags, 60-day hash cache, and backfill queue
  const todayObservedIds = new Set<string>(observations.map((o) => o.canonicalId));
  const locOutcome = await localizeRollupAndBackfill({
    dataDir: options.dataDir,
    rollup,
    todayObservedIds,
    dateStr,
    monthStr,
    isoStr,
    mode: 'full',
    sourcesConfig,
    env,
    httpClient,
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });

  const droppedIds = locOutcome.droppedIds;
  const dailyComputed =
    droppedIds.size > 0
      ? rawDailyComputed.filter((item) => !droppedIds.has(item.record.id))
      : rawDailyComputed;
  const keptObservations =
    droppedIds.size > 0
      ? observations.filter((item) => !droppedIds.has(item.canonicalId))
      : observations;

  // Persist Snapshot (excluding items dropped by one-way ai_filter)
  const snapshotSignals: SnapshotSignal[] = keptObservations.map((item) => ({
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

  const rollupPath = path.join(options.dataDir, 'state/monthly-rollup', `${monthStr}.json`);
  writeJsonAtomic(rollupPath, rollup);

  // Build Monthly & Daily Editions (apply 3-day cooldown ONLY to Daily Edition)
  const { edition: monthlyEdition, packages } = buildValidatedMonthlyEditionFromRollup(
    rollup,
    monthStr,
    dateStr,
    isoStr,
    sourceHealth,
    sourcesConfig,
    'Generated Monthly Edition',
  );
  const rawDailySignals = dailyComputed.map((item) =>
    dailyComputedToSignal(item, dateStr, sourcesConfig),
  );

  const prevCooldownState = loadCooldownState(options.dataDir, isoStr);
  const { visibleSignals: dailySignals, cooldownHiddenCount, nextState: nextCooldownState } =
    applyDailyCooldown(rawDailySignals, prevCooldownState, dateStr, isoStr);
  const cooldownsPath = path.join(options.dataDir, 'state/cooldowns.json');
  writeJsonAtomic(cooldownsPath, nextCooldownState);

  const dailyEdition = buildEdition(
    'daily',
    dateStr,
    isoStr,
    dailySignals,
    sourceHealth,
    packages,
    { cooldownHiddenCount, frozen: false },
  );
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
  pruneDataRetention(options.dataDir, dateStr, monthStr);

  // Merge and persist global EditionIndex
  const months = buildMergedMonthsIndex(
    previousIndex,
    monthStr,
    monthlyEdition.meta.stats.total_signals,
  );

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
    health_summary: healthSummary,
  };

  const indexValidation = validateEditionIndex(editionIndex);
  if (!indexValidation.ok) {
    throw new Error(
      `Generated EditionIndex failed validation: ${indexValidation.errors.join('; ')}`,
    );
  }
  writeJsonAtomic(indexPath, editionIndex);

  const squashTriggered = shouldTriggerMonthlySquash(dateStr);
  const alertResult = await reconcileHealthAlertIssue({
    dateStr,
    isoStr,
    sourceHealth,
    healthSummary,
    circuitBreakerTriggered: false,
    httpClient,
    env,
  });

  return {
    date: dateStr,
    month: monthStr,
    mode,
    snapshotPath,
    indexPath,
    monthlyEditionPath,
    dailyEditionPath,
    sourceHealth,
    healthSummary,
    totalSignals: monthlyEdition.signals.length,
    aborted: false,
    circuitBreakerTriggered: false,
    squashTriggered,
    alertResult,
  };
}

export interface SingleSourceDryRunOptions {
  sourceId: string;
  configDir?: string;
  httpClient?: PipelineOptions['httpClient'];
  clock?: Clock;
  env?: Record<string, string | undefined>;
  sleep?: PipelineOptions['sleep'];
  sourceTimeoutMs?: number;
  sourceMaxRetries?: number;
  sourceRetryBaseDelayMs?: number;
  adapters?: readonly SourceAdapter[];
}

export interface SingleSourceDryRunResult {
  source_id: string;
  section: SectionId;
  dry_run: true;
  ok: boolean;
  status: 'ok' | 'degraded' | 'failed';
  duration_ms: number;
  raw_count: number;
  normalized_count: number;
  error?: string;
  samples: Array<{
    id: string;
    section: SectionId;
    title_en: string;
    url: string;
    metric_kind: string;
    metric_value: number;
  }>;
}

/**
 * Runs a single named SourceAdapter in read-only diagnostic mode:
 * zero writes to `data/`, zero LLM localization, zero GitHub Issue alerts.
 */
export async function runSingleSourceDryRun(
  options: SingleSourceDryRunOptions,
): Promise<SingleSourceDryRunResult> {
  const configDir = options.configDir ?? path.resolve(process.cwd(), 'config');
  const sourcesConfig = loadSourcesConfig(configDir);
  const creatorsConfig = loadCreatorsConfig(configDir);
  const adapters = options.adapters ?? REGISTERED_ADAPTERS;
  const adapter = adapters.find((a) => a.id === options.sourceId);

  if (!adapter) {
    const available = adapters.map((a) => a.id).join(', ');
    throw new Error(`Unknown source "${options.sourceId}". Available sources: ${available}`);
  }

  const clock: Clock = options.clock ?? { now: () => new Date() };
  const httpClient = options.httpClient ?? createFetchHttpClient();
  const env = options.env ?? (process.env as Record<string, string | undefined>);

  const sleepFn =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // Intentionally omit `dataDir` so stateful diff adapters never mutate `data/state/`.
  const adapterCtx: AdapterContext = {
    httpClient,
    clock,
    sourcesConfig,
    creatorsConfig,
    env,
    sleep: sleepFn,
  };

  const outcome = await runAdapterWithFaultTolerance(adapter, adapterCtx, {
    timeoutMs: options.sourceTimeoutMs ?? adapter.timeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS,
    maxRetries: options.sourceMaxRetries ?? DEFAULT_SOURCE_MAX_RETRIES,
    retryBaseDelayMs: options.sourceRetryBaseDelayMs ?? DEFAULT_SOURCE_RETRY_BASE_DELAY_MS,
    sleep: sleepFn,
    prevConsecutiveFailures: 0,
    checkedAtIso: clock.now().toISOString(),
  });

  const { observations, packageObservations } = mergeCanonicalObservations(outcome.items);

  return {
    source_id: adapter.id,
    section: adapter.section,
    dry_run: true,
    ok: outcome.health.ok,
    status: outcome.health.status ?? (outcome.health.ok ? 'ok' : 'failed'),
    duration_ms: outcome.health.duration_ms ?? outcome.health.latency_ms,
    raw_count: outcome.items.length,
    normalized_count: observations.length + packageObservations.length,
    ...(outcome.health.error ? { error: outcome.health.error } : {}),
    samples: observations.slice(0, 3).map((s) => ({
      id: s.canonicalId,
      section: s.section,
      title_en: s.titleEn,
      url: s.url,
      metric_kind: s.metricKind,
      metric_value: s.metricValue,
    })),
  };
}
