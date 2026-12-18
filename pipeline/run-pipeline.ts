import fs from 'node:fs';
import path from 'node:path';
import {
  buildSectionCounts,
  formatMonthLabel,
  isSingleWindowVoteSource,
  resolveWebsiteSourceId,
  stripLegacySectionsFromEdition,
  stripLegacySectionsFromIndex,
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
  type SourceMetricEntry,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';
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
import { formatDateInShanghai } from './date-utils';
import { createFetchHttpClient } from './http';
import { localizeRollupAndBackfill } from './localization/index';
import { countCoveredSources, rankAndCapMonthlySignals } from './ranking';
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
  type MonthlyRollup,
  type RollupSignalRecord,
} from './rollup';
import {
  freezePriorMonths,
  MONTHLY_SECTION_CAP,
  pruneExpiredMonthlyRollups,
  pruneOldSnapshots,
  writeJsonAtomic,
} from './storage';
import type {
  AdapterContext,
  AlertDispatchResult,
  Clock,
  HttpClient,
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

function buildValidatedMonthlyEditionFromRollup(
  rollup: MonthlyRollup,
  monthStr: string,
  isoStr: string,
  sourceHealth: SourceHealth[],
  label: string,
): { edition: Edition; packages: { pypi: PackagePulseItem[]; npm: PackagePulseItem[] } } {
  const packages = buildPackagePulseFromRollup(rollup);
  const monthlySignals = Object.values(rollup.signals).map((rec) =>
    rollupRecordToMonthlySignal(rec),
  );
  const edition = buildEdition(
    monthStr,
    isoStr,
    monthlySignals,
    sourceHealth,
    packages,
    { frozen: false },
  );
  const validation = validateEdition(edition);
  if (!validation.ok) {
    throw new Error(`${label} failed validation: ${validation.errors.join('; ')}`);
  }
  return { edition, packages };
}

function readMonthSectionCountsFromDisk(
  dataDir: string,
  period: string,
): Partial<Record<SectionId, number>> {
  const monthlyPath = path.join(dataDir, 'editions/monthly', `${period}.json`);
  if (!fs.existsSync(monthlyPath)) return {};
  try {
    const parsed = stripLegacySectionsFromEdition(
      JSON.parse(fs.readFileSync(monthlyPath, 'utf-8')),
    ) as Partial<Edition>;
    return parsed.meta?.stats?.section_counts ?? {};
  } catch {
    return {};
  }
}

function buildMergedMonthsIndex(
  dataDir: string,
  previousIndex: EditionIndex | null,
  monthStr: string,
  totalSignals: number,
  sectionCounts: Partial<Record<SectionId, number>>,
): EditionIndex['months'] {
  const existingMonths = (previousIndex?.months ?? [])
    .filter((m) => m.period !== monthStr)
    .map((m) => ({
      ...m,
      frozen: m.period < monthStr ? true : m.frozen,
      section_counts: m.section_counts ?? readMonthSectionCountsFromDisk(dataDir, m.period),
    }));
  return [
    {
      period: monthStr,
      label: formatMonthLabel(monthStr),
      frozen: false,
      total_signals: totalSignals,
      path: `editions/monthly/${monthStr}.json`,
      section_counts: sectionCounts,
    },
    ...existingMonths,
  ].sort((a, b) => b.period.localeCompare(a.period));
}

function pruneDataRetention(dataDir: string, dateStr: string, monthStr: string): void {
  pruneOldSnapshots(dataDir, dateStr);
  pruneExpiredMonthlyRollups(dataDir, monthStr);
}

function readExistingIndex(dataDir: string): EditionIndex | null {
  const indexPath = path.join(dataDir, 'editions/index.json');
  if (!fs.existsSync(indexPath)) return null;
  try {
    return stripLegacySectionsFromIndex(
      JSON.parse(fs.readFileSync(indexPath, 'utf-8')),
    ) as EditionIndex;
  } catch {
    return null;
  }
}

function buildEdition(
  period: string,
  generatedAt: string,
  signals: Signal[],
  sourceHealth: SourceHealth[],
  packages: { pypi: PackagePulseItem[]; npm: PackagePulseItem[] },
  options: {
    frozen?: boolean;
  } = {},
): Edition {
  const publishedSignals = rankAndCapMonthlySignals(signals, MONTHLY_SECTION_CAP);
  const healthySources = sourceHealth.filter((h) => h.ok).length;
  const coveredSources = countCoveredSources(publishedSignals, packages);
  const sectionCounts = buildSectionCounts(publishedSignals, packages);

  return {
    schema_version: 1,
    type: 'monthly',
    period,
    generated_at: generatedAt,
    frozen: options.frozen ?? false,
    meta: {
      stats: {
        total_signals: signals.length,
        published_signals: publishedSignals.length,
        covered_sources: coveredSources,
        healthy_sources: healthySources,
        total_sources: sourceHealth.length,
        section_counts: sectionCounts,
      },
    },
    signals: publishedSignals,
    packages,
  };
}

function rollupRecordToMonthlySignal(rec: RollupSignalRecord): Signal {
  const primaryWebsiteId = resolveWebsiteSourceId(rec.primary_source_id, rec.id);
  const normalizedSources: Record<string, SourceMetricEntry> = {};

  for (const [key, entry] of Object.entries(rec.sources)) {
    const resolvedKey = resolveWebsiteSourceId(key, rec.id);
    const prev = normalizedSources[resolvedKey];
    if (!prev || (entry.raw_value ?? 0) >= (prev.raw_value ?? 0)) {
      normalizedSources[resolvedKey] = { ...entry };
    }
  }

  const primaryEntry = normalizedSources[primaryWebsiteId];
  if (primaryEntry && !rec.is_event_source) {
    normalizedSources[primaryWebsiteId] = {
      ...primaryEntry,
      raw_value: rec.max_seen_value,
      raw_delta: rec.max_delta_month,
    };
  }

  for (const [sourceKey, entry] of Object.entries(normalizedSources)) {
    if (sourceKey === primaryWebsiteId) continue;
    if (
      entry.raw_delta === undefined &&
      entry.raw_value !== undefined &&
      entry.raw_value > 0 &&
      (rec.is_newborn_month || isSingleWindowVoteSource(sourceKey))
    ) {
      normalizedSources[sourceKey] = {
        ...entry,
        raw_delta: entry.raw_value,
      };
    }
  }

  return {
    id: rec.id,
    section: rec.section,
    title_en: sanitizeSignalText(rec.title_en),
    title_zh: sanitizeSignalText(rec.title_zh),
    summary_zh: rec.summary_zh !== null ? sanitizeSignalText(rec.summary_zh) : null,
    raw_summary_en: sanitizeSignalText(rec.raw_summary_en),
    tags: rec.tags,
    translation_status: rec.translation_status,
    url: rec.url,
    ...(rec.papers_cool_url ? { papers_cool_url: rec.papers_cool_url } : {}),
    published_at: rec.published_at,
    first_seen_at: rec.first_seen_at,
    last_seen_at: rec.last_seen_at,
    primary_metric: {
      source: rec.primary_source_label,
      source_id: primaryWebsiteId,
      kind: rec.metric_kind,
      baseline: rec.baseline,
      current: rec.max_seen_value,
      delta_24h: rec.last_delta_24h,
      delta_month: rec.max_delta_month,
      delta_kind: rec.delta_kind ?? (rec.is_event_source ? 'event' : 'monthly'),
      ...(rec.appearances !== undefined && rec.appearances >= 1
        ? { appearances: rec.appearances }
        : {}),
      unit_label: rec.unit_label,
      ...(rec.badge ? { badge: rec.badge } : {}),
    },
    sources: normalizedSources,
    co_sources: rec.co_sources,
    related_ids: rec.related_ids,
    is_newborn_month: rec.is_newborn_month,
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

  // Backfill-only mode: skip adapter fetching, backfill degraded items in current month
  // and (days 1..3) just-frozen prior month archive, then refresh published Monthly Edition.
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
        isoStr,
        sourceHealth,
        'Backfilled Monthly Edition',
      );
      writeJsonAtomic(monthlyEditionPath, monthlyEdition);
      totalPublished = monthlyEdition.signals.length;
    }

    return {
      date: dateStr,
      month: monthStr,
      mode,
      snapshotPath,
      indexPath,
      monthlyEditionPath,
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
      isoStr,
      sourceHealth,
      'Rebuilt Monthly Edition',
    );
    writeJsonAtomic(monthlyEditionPath, monthlyEdition);

    const months = buildMergedMonthsIndex(
      options.dataDir,
      previousIndex,
      monthStr,
      monthlyEdition.meta.stats.total_signals,
      monthlyEdition.meta.stats.section_counts,
    );

    const editionIndex: EditionIndex = {
      schema_version: 1,
      updated_at: isoStr,
      latest_month: monthStr,
      months,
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

  // Merge raw observations across all 8 canonical sections
  const { observations, packageObservations } = mergeCanonicalObservations(
    collectedItems,
    knownPostIds,
  );

  // Update internal full 100% monthly rollup ledger first so native monthly deltas are known before localization
  const { rollup } = updateMonthlyRollup(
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
  const keptObservations =
    droppedIds.size > 0
      ? observations.filter((item) => !droppedIds.has(item.canonicalId))
      : observations;

  // Persist daily Snapshot (excluding items dropped by one-way ai_filter) for baseline delta tracking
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

  // Build and persist Monthly Edition (monthly-only per ADR 0004)
  const { edition: monthlyEdition } = buildValidatedMonthlyEditionFromRollup(
    rollup,
    monthStr,
    isoStr,
    sourceHealth,
    'Generated Monthly Edition',
  );
  writeJsonAtomic(monthlyEditionPath, monthlyEdition);

  // Enforce ADR 0002 month rollover freezing & tiered storage retention pruning
  freezePriorMonths(options.dataDir, monthStr);
  pruneDataRetention(options.dataDir, dateStr, monthStr);

  // Merge and persist global monthly-only EditionIndex with per-month section_counts
  const months = buildMergedMonthsIndex(
    options.dataDir,
    previousIndex,
    monthStr,
    monthlyEdition.meta.stats.total_signals,
    monthlyEdition.meta.stats.section_counts,
  );

  const editionIndex: EditionIndex = {
    schema_version: 1,
    updated_at: isoStr,
    latest_month: monthStr,
    months,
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

  const alertDispatchResult = await triggerProAlertDispatch({
    dateStr,
    monthStr,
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
    sourceHealth,
    healthSummary,
    totalSignals: monthlyEdition.signals.length,
    aborted: false,
    circuitBreakerTriggered: false,
    squashTriggered,
    alertResult,
    alertDispatchResult,
  };
}

async function triggerProAlertDispatch(params: {
  dateStr: string;
  monthStr: string;
  httpClient: HttpClient;
  env: Record<string, string | undefined>;
}): Promise<AlertDispatchResult> {
  const dispatchUrl = params.env.JOMO_ALERT_DISPATCH_URL?.trim();
  const dispatchSecret = params.env.ALERT_DISPATCH_SECRET?.trim();
  if (!dispatchUrl || !dispatchSecret) {
    return {
      triggered: false,
      ok: true,
      reason: 'not_configured',
    };
  }

  try {
    const response = await params.httpClient.request({
      url: dispatchUrl,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dispatchSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        date: params.dateStr,
        month: params.monthStr,
      }),
      timeoutMs: 15_000,
    });

    if (!response.ok) {
      const errMsg = `Alert dispatch endpoint returned HTTP ${response.status}`;
      console.warn(`[JOMO pipeline] Pro alert dispatch warning: ${errMsg}`);
      return {
        triggered: true,
        ok: false,
        status: response.status,
        error: errMsg,
      };
    }

    let dispatched: number | undefined;
    let failed: number | undefined;
    let skipped: number | undefined;
    try {
      const parsed = JSON.parse(response.text) as Record<string, unknown>;
      if (typeof parsed.dispatched === 'number') dispatched = parsed.dispatched;
      if (typeof parsed.failed === 'number') failed = parsed.failed;
      if (typeof parsed.skipped === 'number') skipped = parsed.skipped;
    } catch {
      // Non-JSON 2xx response is still considered delivered
    }

    return {
      triggered: true,
      ok: true,
      status: response.status,
      ...(dispatched !== undefined ? { dispatched } : {}),
      ...(failed !== undefined ? { failed } : {}),
      ...(skipped !== undefined ? { skipped } : {}),
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn(`[JOMO pipeline] Pro alert dispatch warning (non-blocking): ${errMsg}`);
    return {
      triggered: true,
      ok: false,
      error: errMsg,
    };
  }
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
