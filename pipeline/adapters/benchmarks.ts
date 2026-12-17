import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { ControlledTag } from '@shared/index';
import { formatDateInShanghai } from '../date-utils';
import { writeJsonAtomic } from '../storage';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export const SWEBENCH_JSON_URL =
  'https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/main/data/leaderboards.json';
export const AIDER_POLYGLOT_YAML_URL =
  'https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml';
export const LMARENA_HISTORY_JSON_URL =
  'https://raw.githubusercontent.com/nakasyou/lmarena-history/main/output/scores.json';
export const EPOCH_AI_CSV_URL = 'https://epoch.ai/data/all_ai_models.csv';

export const SWEBENCH_PUBLIC_URL = 'https://www.swebench.com/';
export const AIDER_PUBLIC_URL = 'https://aider.chat/docs/leaderboards/';
export const LMARENA_PUBLIC_URL = 'https://lmarena.ai/leaderboard';
export const EPOCH_AI_PUBLIC_URL = 'https://epoch.ai/data/ai-models';

export interface SweBenchEntry {
  name: string;
  folder?: string;
  score: number;
  date?: string;
  oss: boolean;
  verified: boolean;
  site?: string;
}

export interface AiderPolyglotEntry {
  name: string;
  score: number;
  passRate1?: number;
  totalCost?: number;
  date?: string;
  editFormat?: string;
}

export interface LmArenaEntry {
  name: string;
  score: number;
  votes?: number;
}

export interface LmArenaSnapshot {
  latestDate: string;
  entries: LmArenaEntry[];
}

export interface EpochAiModelEntry {
  name: string;
  organization: string;
  domain: string;
  publicationDate: string;
  parameters?: string;
  trainingComputeFlop?: string;
  notabilityCriteria?: string;
  link?: string;
  frontier: boolean;
}

export interface RankedBoardItem {
  name: string;
  score: number;
  rank: number;
}

export interface BenchmarksBoardSnapshot {
  swebench_top5: RankedBoardItem[];
  aider_top5: RankedBoardItem[];
  lmarena_top5: RankedBoardItem[];
  lmarena_date?: string;
  epoch_models: string[];
}

export interface BenchmarksBaselineState {
  schema_version: 1;
  date: string;
  updated_at: string;
  prev?: BenchmarksBoardSnapshot;
  current: BenchmarksBoardSnapshot;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function slugify(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'model'
  );
}

export function parseSweBenchJson(jsonText: string): SweBenchEntry[] {
  const parsed = JSON.parse(jsonText) as {
    leaderboards?: Array<{ name?: unknown; results?: unknown[] }>;
  };
  const boards = parsed?.leaderboards;
  if (!Array.isArray(boards) || boards.length === 0) {
    throw new Error('SWE-bench payload missing leaderboards array');
  }

  const verifiedBoard =
    boards.find(
      (b) => typeof b?.name === 'string' && b.name.toLowerCase().includes('verified'),
    ) ?? boards[0];

  if (!verifiedBoard || !Array.isArray(verifiedBoard.results)) {
    throw new Error('SWE-bench Verified leaderboard missing results array');
  }

  const entries: SweBenchEntry[] = [];
  for (const raw of verifiedBoard.results as Array<Record<string, unknown>>) {
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    const score = toFiniteNumber(raw?.resolved);
    if (!name || score === null) continue;

    const folder = typeof raw.folder === 'string' && raw.folder.trim() ? raw.folder.trim() : undefined;
    const date = typeof raw.date === 'string' && raw.date.trim() ? raw.date.trim() : undefined;
    const site =
      typeof raw.site === 'string' && /^https?:\/\//i.test(raw.site.trim())
        ? raw.site.trim()
        : undefined;

    entries.push({
      name,
      ...(folder ? { folder } : {}),
      score: Math.round(score * 100) / 100,
      ...(date ? { date } : {}),
      oss: Boolean(raw.oss),
      verified: raw.verified !== false,
      ...(site ? { site } : {}),
    });
  }

  entries.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return entries;
}

export function parseAiderPolyglotYaml(yamlText: string): AiderPolyglotEntry[] {
  const parsed = YAML.parse(yamlText) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('Aider Polyglot YAML must parse to an array');
  }

  const bestByModel = new Map<string, AiderPolyglotEntry>();
  for (const raw of parsed as Array<Record<string, unknown>>) {
    const name = typeof raw?.model === 'string' ? raw.model.trim() : '';
    const score = toFiniteNumber(raw?.pass_rate_2 ?? raw?.pass_rate_1);
    if (!name || score === null) continue;

    const passRate1 = toFiniteNumber(raw?.pass_rate_1) ?? undefined;
    const totalCost = toFiniteNumber(raw?.total_cost) ?? undefined;
    const date = typeof raw?.date === 'string' && raw.date.trim() ? raw.date.trim() : undefined;
    const editFormat =
      typeof raw?.edit_format === 'string' && raw.edit_format.trim()
        ? raw.edit_format.trim()
        : undefined;

    const entry: AiderPolyglotEntry = {
      name,
      score: Math.round(score * 100) / 100,
      ...(passRate1 !== undefined ? { passRate1 } : {}),
      ...(totalCost !== undefined ? { totalCost } : {}),
      ...(date ? { date } : {}),
      ...(editFormat ? { editFormat } : {}),
    };

    const key = name.toLowerCase();
    const prev = bestByModel.get(key);
    if (!prev || entry.score > prev.score) {
      bestByModel.set(key, entry);
    }
  }

  return [...bestByModel.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export function parseLmArenaHistoryJson(jsonText: string): LmArenaSnapshot {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('LMArena History payload must be a date-keyed JSON object');
  }

  const dateKeys = Object.keys(parsed)
    .filter((k) => /^\d{8}$/.test(k) || /^\d{4}-\d{2}-\d{2}$/.test(k))
    .sort();
  if (dateKeys.length === 0) {
    throw new Error('LMArena History payload contains no valid date keys');
  }

  const latestRawKey = dateKeys[dateKeys.length - 1]!;
  const latestDate =
    latestRawKey.length === 8
      ? `${latestRawKey.slice(0, 4)}-${latestRawKey.slice(4, 6)}-${latestRawKey.slice(6, 8)}`
      : latestRawKey;

  const dayObj = parsed[latestRawKey] as Record<string, unknown> | undefined;
  const textObj = (dayObj?.text ?? dayObj) as Record<string, unknown> | undefined;
  const overall = (textObj?.overall ?? textObj?.full ?? textObj) as
    | Record<string, unknown>
    | undefined;

  if (!overall || typeof overall !== 'object' || Array.isArray(overall)) {
    throw new Error(`LMArena History ${latestRawKey} missing text.overall scores`);
  }

  const entries: LmArenaEntry[] = [];
  for (const [modelName, val] of Object.entries(overall)) {
    if (!modelName.trim()) continue;
    if (typeof val === 'number' && Number.isFinite(val)) {
      entries.push({ name: modelName.trim(), score: Math.round(val) });
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      const score = toFiniteNumber(rec.rating ?? rec.score ?? rec.elo);
      if (score === null) continue;
      const votes = toFiniteNumber(rec.votes ?? rec.num_battles) ?? undefined;
      entries.push({
        name: modelName.trim(),
        score: Math.round(score),
        ...(votes !== undefined ? { votes } : {}),
      });
    }
  }

  entries.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return { latestDate, entries };
}

/**
 * RFC-4180 compliant CSV parser handling quoted fields, embedded commas, and escaped quotes.
 */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
  }

  return rows;
}

export function parseEpochAiCsv(csvText: string): EpochAiModelEntry[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    throw new Error('Epoch AI CSV missing header or data rows');
  }

  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  const colIndex = (...candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headers.indexOf(c.toLowerCase());
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const nameIdx = colIndex('model', 'system');
  const orgIdx = colIndex('organization');
  const domainIdx = colIndex('domain');
  const dateIdx = colIndex('publication date', 'release date');
  const paramsIdx = colIndex('parameters');
  const computeIdx = colIndex('training compute (flop)', 'training compute');
  const notabilityIdx = colIndex('notability criteria');
  const linkIdx = colIndex('link', 'url');
  const frontierIdx = colIndex('frontier model');

  if (nameIdx < 0) {
    throw new Error('Epoch AI CSV missing Model/System column');
  }

  const entries: EpochAiModelEntry[] = [];
  for (const row of rows.slice(1)) {
    const name = (row[nameIdx] ?? '').trim();
    if (!name) continue;

    const organization = (orgIdx >= 0 ? row[orgIdx] : '')?.trim() || 'Unknown';
    const domain = (domainIdx >= 0 ? row[domainIdx] : '')?.trim() || 'Language';
    const publicationDate = (dateIdx >= 0 ? row[dateIdx] : '')?.trim() || '';
    const parameters = (paramsIdx >= 0 ? row[paramsIdx] : '')?.trim() || undefined;
    const trainingComputeFlop = (computeIdx >= 0 ? row[computeIdx] : '')?.trim() || undefined;
    const notabilityCriteria = (notabilityIdx >= 0 ? row[notabilityIdx] : '')?.trim() || undefined;
    const linkRaw = (linkIdx >= 0 ? row[linkIdx] : '')?.trim();
    const link = linkRaw && /^https?:\/\//i.test(linkRaw) ? linkRaw : undefined;

    const frontierCell = (frontierIdx >= 0 ? row[frontierIdx] : '')?.trim().toLowerCase();
    const isFrontier =
      frontierCell === 'true' ||
      frontierCell === '1' ||
      frontierCell === 'yes' ||
      (notabilityCriteria !== undefined &&
        /frontier|notable|significant/i.test(notabilityCriteria));

    if (!isFrontier) continue;

    entries.push({
      name,
      organization,
      domain,
      publicationDate,
      ...(parameters ? { parameters } : {}),
      ...(trainingComputeFlop ? { trainingComputeFlop } : {}),
      ...(notabilityCriteria ? { notabilityCriteria } : {}),
      ...(link ? { link } : {}),
      frontier: true,
    });
  }

  entries.sort((a, b) => b.publicationDate.localeCompare(a.publicationDate) || a.name.localeCompare(b.name));
  return entries;
}

function toTop5(entries: ReadonlyArray<{ name: string; score: number }>): RankedBoardItem[] {
  return entries.slice(0, 5).map((entry, idx) => ({
    name: entry.name,
    score: entry.score,
    rank: idx + 1,
  }));
}

function loadBaseline(statePath: string): BenchmarksBaselineState | null {
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8')) as BenchmarksBaselineState;
  } catch {
    return null;
  }
}

interface Top5DiffOptions {
  boardKey: 'swebench' | 'aider' | 'lmarena';
  boardLabelZh: string;
  boardLabelEn: string;
  metricUnitZh: string;
  metricUnitSymbol: string;
  publicUrl: string;
  tags: ControlledTag[];
  todayDate: string;
  nowIso: string;
  currentTop5: RankedBoardItem[];
  previousTop5: RankedBoardItem[] | null;
  extraDetailFn?: (name: string) => string;
}

function buildTop5DiffSignals(opts: Top5DiffOptions): RawSourceItem[] {
  if (opts.currentTop5.length === 0) return [];

  // Cold start Day 1: emit current #1 leader as initial baseline event
  if (!opts.previousTop5 || opts.previousTop5.length === 0) {
    const leader = opts.currentTop5[0]!;
    const scoreStr =
      opts.metricUnitSymbol === '%' ? `${leader.score}%` : `${leader.score} ${opts.metricUnitSymbol}`;
    const detail = opts.extraDetailFn ? opts.extraDetailFn(leader.name) : '';

    return [
      {
        canonicalId: `bench:${opts.boardKey}:${slugify(leader.name)}-${opts.todayDate}`,
        section: 'models-benchmarks',
        sourceId: 'benchmarks',
        sourceLabel: opts.boardLabelEn,
        titleEn: `${opts.boardLabelEn} Top-5 Leader: ${leader.name} (${scoreStr})`,
        titleZh: `${opts.boardLabelZh}当前第 1 名：${leader.name}（${scoreStr}）`,
        summaryZh: `截至 ${opts.todayDate}，${leader.name} 以 ${scoreStr} 位列 ${opts.boardLabelZh} 第 1 名${detail ? `（${detail}）` : ''}，作为后续每日 Top 5 变动追踪基线。`,
        rawSummaryEn: `${opts.boardLabelEn} current #1 leader is ${leader.name} at ${scoreStr}.`,
        tags: opts.tags,
        translationStatus: 'llm_ok',
        url: opts.publicUrl,
        publishedAt: opts.nowIso,
        metricKind: 'benchmark',
        metricValue: leader.score,
        nativeDelta24h: 1,
        unitLabel: opts.metricUnitSymbol,
        badge: '评测榜首',
        isEventSource: true,
        eventPriorTier: 'tier1',
        eventPriorScore: 68,
        sourceEntry: {
          label: opts.boardLabelEn,
          value: scoreStr,
          delta: '#1 基线',
          url: opts.publicUrl,
          raw_value: leader.score,
        },
      },
    ];
  }

  const prevByName = new Map(opts.previousTop5.map((item) => [item.name.toLowerCase(), item]));
  const prevLeader = opts.previousTop5[0];
  const signals: RawSourceItem[] = [];

  for (const cur of opts.currentTop5) {
    const prev = prevByName.get(cur.name.toLowerCase());
    const isNewEntrant = !prev;
    const improvedRank = prev !== undefined && cur.rank < prev.rank;
    const improvedScore = prev !== undefined && cur.score > prev.score;

    if (!isNewEntrant && !improvedRank && !improvedScore) {
      continue;
    }

    const scoreStr =
      opts.metricUnitSymbol === '%' ? `${cur.score}%` : `${cur.score} ${opts.metricUnitSymbol}`;
    const detail = opts.extraDetailFn ? opts.extraDetailFn(cur.name) : '';

    let titleZh: string;
    let summaryZh: string;
    let deltaText: string;

    if (cur.rank === 1 && (!prevLeader || prevLeader.name.toLowerCase() !== cur.name.toLowerCase())) {
      const diffVal = prevLeader ? Math.round((cur.score - prevLeader.score) * 100) / 100 : 0;
      const diffClause =
        prevLeader && diffVal > 0
          ? `，较前任第 1 名 ${prevLeader.name}（${prevLeader.score}${opts.metricUnitSymbol === '%' ? '%' : ` ${opts.metricUnitSymbol}`}）提升 ${diffVal}${opts.metricUnitZh}`
          : '';
      titleZh = `${opts.boardLabelZh} Top 5 刷新：${cur.name} 以 ${scoreStr} 登顶第 1 名`;
      summaryZh = `在 ${opts.boardLabelZh} 中，${cur.name} 取得 ${scoreStr}${diffClause}${detail ? `，${detail}` : ''}。`;
      deltaText = prevLeader && diffVal > 0 ? `+${diffVal}${opts.metricUnitSymbol} 登顶` : '新晋 #1';
    } else if (isNewEntrant) {
      titleZh = `${opts.boardLabelZh} Top 5 刷新：${cur.name} 以 ${scoreStr} 新晋第 ${cur.rank} 名`;
      summaryZh = `在 ${opts.boardLabelZh} 中，${cur.name} 首次进入前五并位列第 ${cur.rank} 名，成绩达到 ${scoreStr}${detail ? `（${detail}）` : ''}。`;
      deltaText = `新晋 #${cur.rank}`;
    } else {
      const prevRank = prev!.rank;
      const prevScoreStr =
        opts.metricUnitSymbol === '%'
          ? `${prev!.score}%`
          : `${prev!.score} ${opts.metricUnitSymbol}`;
      const scoreDiff = Math.round((cur.score - prev!.score) * 100) / 100;
      if (prevRank === cur.rank) {
        titleZh = `${opts.boardLabelZh} Top 5 刷新：${cur.name} 蝉联第 ${cur.rank} 名（${scoreStr}）`;
        summaryZh = `在 ${opts.boardLabelZh} 中，${cur.name} 蝉联第 ${cur.rank} 名（得分由 ${prevScoreStr} 升至 ${scoreStr}${scoreDiff > 0 ? `，提升 ${scoreDiff}${opts.metricUnitZh}` : ''}）${detail ? `，${detail}` : ''}。`;
        deltaText =
          scoreDiff > 0 ? `+${scoreDiff}${opts.metricUnitSymbol}` : `蝉联 #${cur.rank}`;
      } else {
        titleZh = `${opts.boardLabelZh} Top 5 刷新：${cur.name} 升至第 ${cur.rank} 名（${scoreStr}）`;
        summaryZh = `在 ${opts.boardLabelZh} 中，${cur.name} 排名由第 ${prevRank} 名升至第 ${cur.rank} 名，最新成绩 ${scoreStr}${scoreDiff > 0 ? `（提升 ${scoreDiff}${opts.metricUnitZh}）` : ''}${detail ? `，${detail}` : ''}。`;
        deltaText = `#${prevRank}→#${cur.rank}`;
      }
    }

    signals.push({
      canonicalId: `bench:${opts.boardKey}:${slugify(cur.name)}-${opts.todayDate}`,
      section: 'models-benchmarks',
      sourceId: 'benchmarks',
      sourceLabel: opts.boardLabelEn,
      titleEn: `${opts.boardLabelEn} Top 5 Refresh: ${cur.name} ranks #${cur.rank} (${scoreStr})`,
      titleZh,
      summaryZh,
      rawSummaryEn: `${cur.name} refreshed ${opts.boardLabelEn} Top 5 at rank #${cur.rank} with ${scoreStr}.`,
      tags: opts.tags,
      translationStatus: 'llm_ok',
      url: opts.publicUrl,
      publishedAt: opts.nowIso,
      metricKind: 'benchmark',
      metricValue: cur.score,
      nativeDelta24h: 1,
      unitLabel: opts.metricUnitSymbol,
      badge: 'Top 5 刷新',
      isEventSource: true,
      eventPriorTier: 'tier1',
      eventPriorScore: cur.rank === 1 ? 72 : 70,
      sourceEntry: {
        label: opts.boardLabelEn,
        value: scoreStr,
        delta: deltaText,
        url: opts.publicUrl,
        raw_value: cur.score,
      },
    });
  }

  return signals;
}

function buildEpochDiffSignals(
  currentModels: readonly EpochAiModelEntry[],
  previousNames: readonly string[] | null,
  todayDate: string,
  nowIso: string,
): RawSourceItem[] {
  if (currentModels.length === 0) return [];

  let candidates: EpochAiModelEntry[];
  if (!previousNames) {
    // Cold start Day 1: emit only the latest frontier model published within 30 days (or latest 1)
    candidates = currentModels.slice(0, 1);
  } else {
    const prevSet = new Set(previousNames.map((n) => n.toLowerCase()));
    candidates = currentModels.filter((m) => !prevSet.has(m.name.toLowerCase()));
  }

  return candidates.map((model) => {
    const url = model.link ?? EPOCH_AI_PUBLIC_URL;
    const metaBits = [
      model.domain ? `领域：${model.domain}` : '',
      model.trainingComputeFlop ? `估算训练算力：${model.trainingComputeFlop} FLOP` : '',
      model.publicationDate ? `发布日期：${model.publicationDate}` : '',
    ].filter(Boolean);

    return {
      canonicalId: `bench:epoch:${slugify(model.name)}`,
      section: 'models-benchmarks',
      sourceId: 'benchmarks',
      sourceLabel: 'Epoch AI',
      titleEn: `Epoch AI Frontier Model: ${model.name} (${model.organization})`,
      titleZh: `Epoch AI 收录新前沿模型：${model.name}（${model.organization}）`,
      summaryZh: `Epoch AI 前沿模型数据库新增收录 ${model.organization} 发布的 ${model.name}（${metaBits.join('，')}）。`,
      rawSummaryEn: `Epoch AI added frontier model ${model.name} by ${model.organization} (${model.domain}, compute: ${model.trainingComputeFlop ?? 'N/A'}, published: ${model.publicationDate || todayDate}).`,
      tags: ['大语言模型', '评测基准'] as ControlledTag[],
      translationStatus: 'llm_ok',
      url,
      publishedAt: model.publicationDate ? `${model.publicationDate}T00:00:00Z` : nowIso,
      metricKind: 'benchmark',
      metricValue: 1,
      nativeDelta24h: 1,
      unitLabel: '前沿',
      badge: '新前沿模型',
      isEventSource: true,
      eventPriorTier: 'tier1',
      eventPriorScore: 70,
      sourceEntry: {
        label: 'Epoch AI',
        value: model.trainingComputeFlop ? `${model.trainingComputeFlop} FLOP` : '前沿模型',
        delta: model.organization,
        url,
      },
    };
  });
}

export const benchmarksAdapter: SourceAdapter = {
  id: 'benchmarks',
  name: '权威评测榜（SWE-bench / Aider / LMArena / Epoch AI）',
  section: 'models-benchmarks',
  timeoutMs: 40_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.benchmarks;
    const quota = sourceCfg?.daily_quota ?? 15;
    const now = ctx.clock.now();
    const nowIso = now.toISOString();
    const todayDate = formatDateInShanghai(now).dateStr;

    const statePath = ctx.dataDir
      ? path.join(ctx.dataDir, 'state/benchmarks-baseline.json')
      : null;
    const previousState = statePath ? loadBaseline(statePath) : null;
    const compareSnapshot: BenchmarksBoardSnapshot | null = previousState
      ? previousState.date === todayDate
        ? (previousState.prev ?? null)
        : previousState.current
      : null;

    const headers = {
      'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
      Accept: '*/*',
    };

    const errors: string[] = [];
    let sweEntries: SweBenchEntry[] | null = null;
    let aiderEntries: AiderPolyglotEntry[] | null = null;
    let lmArenaSnap: LmArenaSnapshot | null = null;
    let epochEntries: EpochAiModelEntry[] | null = null;

    try {
      const res = await ctx.httpClient.request({ url: SWEBENCH_JSON_URL, method: 'GET', headers, timeoutMs: 15_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sweEntries = parseSweBenchJson(res.text);
    } catch (err) {
      errors.push(`SWE-bench: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const res = await ctx.httpClient.request({ url: AIDER_POLYGLOT_YAML_URL, method: 'GET', headers, timeoutMs: 15_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      aiderEntries = parseAiderPolyglotYaml(res.text);
    } catch (err) {
      errors.push(`Aider Polyglot: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const res = await ctx.httpClient.request({ url: LMARENA_HISTORY_JSON_URL, method: 'GET', headers, timeoutMs: 15_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      lmArenaSnap = parseLmArenaHistoryJson(res.text);
    } catch (err) {
      errors.push(`LMArena: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const res = await ctx.httpClient.request({ url: EPOCH_AI_CSV_URL, method: 'GET', headers, timeoutMs: 15_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      epochEntries = parseEpochAiCsv(res.text);
    } catch (err) {
      errors.push(`Epoch AI: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!sweEntries && !aiderEntries && !lmArenaSnap && !epochEntries) {
      throw new Error(`All 4 benchmark sources failed: ${errors.join('; ')}`);
    }

    const signals: RawSourceItem[] = [];

    const sweTop5 = sweEntries ? toTop5(sweEntries) : (compareSnapshot?.swebench_top5 ?? []);
    if (sweEntries) {
      const sweByName = new Map(sweEntries.map((e) => [e.name.toLowerCase(), e]));
      signals.push(
        ...buildTop5DiffSignals({
          boardKey: 'swebench',
          boardLabelZh: 'SWE-bench Verified 评测榜',
          boardLabelEn: 'SWE-bench',
          metricUnitZh: ' 个百分点',
          metricUnitSymbol: '%',
          publicUrl: SWEBENCH_PUBLIC_URL,
          tags: ['评测基准', 'Coding Agent'],
          todayDate,
          nowIso,
          currentTop5: sweTop5,
          previousTop5: compareSnapshot ? compareSnapshot.swebench_top5 : null,
          extraDetailFn: (name) => (sweByName.get(name.toLowerCase())?.oss ? '开源权重方案' : ''),
        }),
      );
    }

    const aiderTop5 = aiderEntries ? toTop5(aiderEntries) : (compareSnapshot?.aider_top5 ?? []);
    if (aiderEntries) {
      const aiderByName = new Map(aiderEntries.map((e) => [e.name.toLowerCase(), e]));
      signals.push(
        ...buildTop5DiffSignals({
          boardKey: 'aider',
          boardLabelZh: 'Aider Polyglot 代码编辑榜',
          boardLabelEn: 'Aider Polyglot',
          metricUnitZh: ' 个百分点',
          metricUnitSymbol: '%',
          publicUrl: AIDER_PUBLIC_URL,
          tags: ['评测基准', 'Coding Agent'],
          todayDate,
          nowIso,
          currentTop5: aiderTop5,
          previousTop5: compareSnapshot ? compareSnapshot.aider_top5 : null,
          extraDetailFn: (name) => {
            const cost = aiderByName.get(name.toLowerCase())?.totalCost;
            return cost !== undefined ? `225 题评测成本 $${cost.toFixed(2)}` : '';
          },
        }),
      );
    }

    const lmArenaTop5 = lmArenaSnap
      ? toTop5(lmArenaSnap.entries)
      : (compareSnapshot?.lmarena_top5 ?? []);
    if (lmArenaSnap) {
      signals.push(
        ...buildTop5DiffSignals({
          boardKey: 'lmarena',
          boardLabelZh: 'LMArena 文本总榜',
          boardLabelEn: 'LMArena',
          metricUnitZh: ' Elo',
          metricUnitSymbol: 'Elo',
          publicUrl: LMARENA_PUBLIC_URL,
          tags: ['评测基准', '大语言模型'],
          todayDate,
          nowIso,
          currentTop5: lmArenaTop5,
          previousTop5: compareSnapshot ? compareSnapshot.lmarena_top5 : null,
        }),
      );
    }

    const epochModelNames = epochEntries
      ? [...new Set([...(compareSnapshot?.epoch_models ?? []), ...epochEntries.map((e) => e.name)])].sort()
      : (compareSnapshot?.epoch_models ?? []);
    if (epochEntries) {
      signals.push(
        ...buildEpochDiffSignals(
          epochEntries,
          compareSnapshot ? compareSnapshot.epoch_models : null,
          todayDate,
          nowIso,
        ),
      );
    }

    const nextSnapshot: BenchmarksBoardSnapshot = {
      swebench_top5: sweTop5,
      aider_top5: aiderTop5,
      lmarena_top5: lmArenaTop5,
      ...(lmArenaSnap?.latestDate ?? compareSnapshot?.lmarena_date
        ? { lmarena_date: lmArenaSnap?.latestDate ?? compareSnapshot?.lmarena_date }
        : {}),
      epoch_models: epochModelNames,
    };

    if (statePath) {
      const nextState: BenchmarksBaselineState = {
        schema_version: 1,
        date: todayDate,
        updated_at: nowIso,
        ...(compareSnapshot ? { prev: compareSnapshot } : {}),
        current: nextSnapshot,
      };
      writeJsonAtomic(statePath, nextState);
    }

    return signals.slice(0, quota);
  },
};
