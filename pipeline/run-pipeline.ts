import fs from 'node:fs';
import path from 'node:path';
import {
  SECTION_IDS,
  validateEdition,
  validateEditionIndex,
  validateSnapshot,
  type Edition,
  type EditionIndex,
  type SectionId,
  type Signal,
  type Snapshot,
  type SnapshotSignal,
  type SourceHealth,
  type SourcesConfig,
} from '@shared/index';
import { githubTrendingAdapter } from './adapters/github-trending';
import { loadCreatorsConfig, loadSourcesConfig } from './config-loader';
import { createFetchHttpClient } from './http';
import { computeJomoScore, computeMetricBaseScore, inferControlledTags } from './scoring';
import type {
  AdapterContext,
  Clock,
  PipelineOptions,
  PipelineResult,
  RawSourceItem,
  SourceAdapter,
} from './types';

const REGISTERED_ADAPTERS: readonly SourceAdapter[] = [githubTrendingAdapter];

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

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  fs.renameSync(tmpPath, filePath);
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
): Edition {
  const sorted = [...signals].sort(
    (a, b) =>
      b.jomo_score - a.jomo_score ||
      b.primary_metric.delta_24h - a.primary_metric.delta_24h ||
      a.id.localeCompare(b.id),
  );
  const topSignal = sorted[0];
  const healthySources = sourceHealth.filter((h) => h.ok).length;

  return {
    schema_version: 1,
    type,
    period,
    generated_at: generatedAt,
    frozen: false,
    meta: {
      stats: {
        total_signals: sorted.length,
        published_signals: sorted.length,
        top_jomo_score: topSignal?.jomo_score ?? 0,
        top_signal_title: topSignal?.title_zh ?? '',
        healthy_sources: healthySources,
        total_sources: sourceHealth.length,
        cooldown_hidden_count: 0,
        section_counts: buildSectionCounts(sorted),
      },
    },
    signals: sorted,
    packages: {
      pypi: [],
      npm: [],
    },
  };
}

function toSignals(
  items: readonly RawSourceItem[],
  dateStr: string,
  sourcesConfig: SourcesConfig,
  window: 'daily' | 'monthly',
): Signal[] {
  const merged = new Map<string, RawSourceItem>();
  for (const item of items) {
    if (!merged.has(item.canonicalId)) {
      merged.set(item.canonicalId, item);
    }
  }

  const signals: Signal[] = [];
  for (const item of merged.values()) {
    const srcCfg = sourcesConfig.sources[item.sourceId];
    const anchor =
      window === 'daily'
        ? (srcCfg?.anchors?.daily ?? 1000)
        : (srcCfg?.anchors?.monthly ?? 10000);
    const deltaForWindow = item.nativeDelta24h;
    const baseScore = computeMetricBaseScore(deltaForWindow, anchor);
    const { score, breakdown } = computeJomoScore(baseScore, 0, false);

    // Day-1 existing baseline: max(0, current - native_24h_delta)
    const baseline = Math.max(0, item.metricValue - item.nativeDelta24h);
    const deltaMonth = Math.max(item.nativeDelta24h, item.metricValue - baseline);

    signals.push({
      id: item.canonicalId,
      section: item.section,
      title_en: item.titleEn,
      title_zh: item.titleEn,
      summary_zh: null,
      raw_summary_en: item.rawSummaryEn,
      tags: inferControlledTags(`${item.titleEn} ${item.rawSummaryEn}`, item.section),
      translation_status: 'pending',
      url: item.url,
      ...(item.papersCoolUrl ? { papers_cool_url: item.papersCoolUrl } : {}),
      published_at: item.publishedAt,
      first_seen_at: dateStr,
      last_seen_at: dateStr,
      jomo_score: score,
      score_breakdown: breakdown,
      primary_metric: {
        source: item.sourceLabel,
        kind: item.metricKind,
        baseline,
        current: item.metricValue,
        delta_24h: item.nativeDelta24h,
        delta_month: deltaMonth,
        unit_label: item.unitLabel,
        ...(item.badge ? { badge: item.badge } : {}),
      },
      sources: {
        [item.sourceId]: item.sourceEntry,
      },
      co_sources: [],
      related_ids: item.relatedIds ?? [],
      is_newborn_month: baseline === 0,
      cooldown_break: false,
    });
  }

  return signals;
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

  const enabledAdapters = REGISTERED_ADAPTERS.filter(
    (adapter) => sourcesConfig.sources[adapter.id]?.enabled === true,
  );

  const adapterCtx: AdapterContext = {
    httpClient,
    clock,
    sourcesConfig,
    creatorsConfig,
    env,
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

  // Persist Snapshot
  const snapshotSignals: SnapshotSignal[] = collectedItems.map((item) => ({
    id: item.canonicalId,
    section: item.section,
    title_en: item.titleEn,
    raw_summary_en: item.rawSummaryEn,
    url: item.url,
    published_at: item.publishedAt,
    primary_source: item.sourceLabel,
    metric_kind: item.metricKind,
    metric_value: item.metricValue,
    native_delta_24h: item.nativeDelta24h,
    unit_label: item.unitLabel,
    sources: { [item.sourceId]: item.sourceEntry },
    co_sources: [],
    related_ids: item.relatedIds ?? [],
    ...(item.language ? { language: item.language } : {}),
    ...(item.aiFilterRequired !== undefined ? { ai_filter_applied: item.aiFilterRequired } : {}),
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

  // Build Monthly & Daily Editions
  const monthlySignals = toSignals(collectedItems, dateStr, sourcesConfig, 'monthly');
  const dailySignals = toSignals(collectedItems, dateStr, sourcesConfig, 'daily');

  const monthlyEdition = buildEdition('monthly', monthStr, isoStr, monthlySignals, sourceHealth);
  const dailyEdition = buildEdition('daily', dateStr, isoStr, dailySignals, sourceHealth);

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

  // Merge and persist global EditionIndex
  const existingMonths = (previousIndex?.months ?? []).filter((m) => m.period !== monthStr);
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
    .slice(0, 7);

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
