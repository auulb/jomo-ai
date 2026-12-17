import {
  sanitizeTags,
  type ControlledTag,
  type ScoreBreakdown,
  type SectionId,
  type SourceMetricEntry,
  type SourcesConfig,
} from '@shared/index';
import { getSourcePlatformGroup } from './canonical';
import { daysBetweenDates } from './rollup';
import type { EventPriorTier } from './types';

export interface AnchorPair {
  daily: number;
  monthly: number;
}

const DEFAULT_ANCHORS_BY_SOURCE: Record<string, AnchorPair> = {
  github_trending: { daily: 1000, monthly: 10000 },
  github_search: { daily: 1000, monthly: 10000 },
  huggingface_models: { daily: 150, monthly: 1000 },
  huggingface_spaces_datasets: { daily: 150, monthly: 1000 },
  modelscope_models: { daily: 100, monthly: 800 },
  modelscope_studios_datasets: { daily: 100, monthly: 800 },
  hf_daily_papers: { daily: 100, monthly: 300 },
  alphaxiv: { daily: 80, monthly: 250 },
  skills_sh: { daily: 500, monthly: 5000 },
  clawhub: { daily: 500, monthly: 5000 },
  creators_labs: { daily: 100000, monthly: 500000 },
  hacker_news: { daily: 400, monthly: 800 },
  lobsters: { daily: 40, monthly: 80 },
};

const EVENT_TIER_RANGES: Record<EventPriorTier, { min: number; max: number; defaultScore: number }> =
  {
    tier1: { min: 68, max: 72, defaultScore: 70 },
    tier2: { min: 58, max: 65, defaultScore: 62 },
    tier3: { min: 44, max: 54, defaultScore: 50 },
  };

/**
 * Resolves the Daily or Monthly logarithmic saturation anchor for a source + metric kind.
 */
export function resolveAnchor(
  sourceId: string,
  metricKind: string,
  window: 'daily' | 'monthly',
  sourcesConfig: SourcesConfig,
): number {
  const lowerSrc = sourceId.toLowerCase();
  const lowerKind = metricKind.toLowerCase();

  // Metric-specific secondary anchors explicitly specified in spec / Issue 06
  if (
    (lowerSrc === 'modelscope_models' || lowerSrc === 'modelscope_studios_datasets') &&
    lowerKind === 'downloads'
  ) {
    return window === 'daily' ? 20000 : 200000;
  }
  if (lowerSrc === 'creators_labs' && (lowerKind === 'engagement' || lowerKind === 'likes')) {
    return window === 'daily' ? 150 : 500;
  }

  const configured = sourcesConfig.sources[sourceId]?.anchors?.[window];
  if (typeof configured === 'number' && configured > 0) {
    return configured;
  }

  const fallback = DEFAULT_ANCHORS_BY_SOURCE[lowerSrc]?.[window];
  if (typeof fallback === 'number' && fallback > 0) {
    return fallback;
  }

  return window === 'daily' ? 1000 : 10000;
}

/**
 * Computes logarithmic saturation BaseScore in [15, 75] for metric-bearing sources.
 */
export function computeMetricBaseScore(delta: number, anchor: number): number {
  const safeDelta = Math.max(0, delta);
  const safeAnchor = Math.max(1, anchor);
  const ratio = Math.min(1, Math.log1p(safeDelta) / Math.log1p(safeAnchor));
  return Math.round(15 + 60 * ratio);
}

/**
 * Infers the 3-tier event prior when an event adapter did not explicitly set one.
 */
export function inferEventPriorTier(
  canonicalId: string,
  metricKind: string,
  badge?: string,
): EventPriorTier {
  if (canonicalId.startsWith('bench:') || canonicalId.startsWith('model:or:')) {
    return 'tier1';
  }
  if (canonicalId.startsWith('release:')) {
    const tag = badge || canonicalId.split('@')[1] || '';
    if (/^v?\d+\.0\.0$/i.test(tag.trim())) {
      return 'tier1';
    }
    return 'tier3';
  }
  if (
    canonicalId.startsWith('changelog:') ||
    canonicalId.startsWith('podcast:') ||
    metricKind === 'post'
  ) {
    return 'tier2';
  }
  return 'tier3';
}

/**
 * Computes BaseScore for metricless event-driven sources:
 * - Tier 1: [68, 72] (default 70)
 * - Tier 2: [58, 65] (default 62)
 * - Tier 3: [44, 54] (default 50)
 * Monthly stays stable without decay; Daily applies mild age decay (-2/day, max -10).
 */
export function computeEventBaseScore(
  tier: EventPriorTier,
  window: 'daily' | 'monthly',
  publishedAt: string,
  todayDate: string,
  customScore?: number,
): number {
  const spec = EVENT_TIER_RANGES[tier];
  const rawPrior =
    customScore !== undefined
      ? Math.max(spec.min, Math.min(spec.max, Math.round(customScore)))
      : spec.defaultScore;

  if (window === 'monthly') {
    return rawPrior;
  }

  const publishedDate = publishedAt && publishedAt.length >= 10 ? publishedAt.slice(0, 10) : todayDate;
  const ageDays = Math.max(0, daysBetweenDates(publishedDate, todayDate));
  const decay = Math.min(10, ageDays * 2);
  return Math.max(15, rawPrior - decay);
}

/**
 * Counts independent external co-occurring sources beyond the primary carrier platform.
 */
export function countExtraIndependentSources(
  primarySourceId: string,
  sources: Record<string, SourceMetricEntry>,
): number {
  const groups = new Set<string>([getSourcePlatformGroup(primarySourceId)]);
  for (const sourceId of Object.keys(sources)) {
    groups.add(getSourcePlatformGroup(sourceId));
  }
  return Math.max(0, groups.size - 1);
}

/**
 * Checks whether a secondary community source (HN or Lobste.rs) attached to a non-community Signal
 * reaches >= 50% of its community anchor (HN >= 200 pts or Lobste.rs >= 20 by default).
 */
export function hasHighSecondaryCommunity(
  primarySourceId: string,
  section: SectionId,
  sources: Record<string, SourceMetricEntry>,
  sourcesConfig: SourcesConfig,
): boolean {
  if (section === 'community') return false;

  const primaryGroup = getSourcePlatformGroup(primarySourceId);
  const hnHalfAnchor = (sourcesConfig.sources.hacker_news?.anchors?.daily ?? 400) * 0.5;
  const lobstersHalfAnchor = (sourcesConfig.sources.lobsters?.anchors?.daily ?? 40) * 0.5;

  for (const [sourceId, entry] of Object.entries(sources)) {
    const group = getSourcePlatformGroup(sourceId);
    if (group === primaryGroup) continue;

    const rawVal = entry.raw_value ?? 0;
    if (group === 'hacker_news' && rawVal >= hnHalfAnchor) {
      return true;
    }
    if (group === 'lobsters' && rawVal >= lobstersHalfAnchor) {
      return true;
    }
  }

  return false;
}

export function computeJomoScore(
  baseScore: number,
  coOccurrenceCount: number,
  highSecondaryCommunity = false,
): { score: number; breakdown: ScoreBreakdown } {
  const extraSources = Math.max(0, coOccurrenceCount);
  const coBase = Math.min(20, extraSources * 12);
  const coBonus = Math.min(25, coBase + (highSecondaryCommunity && extraSources > 0 ? 5 : 0));
  const clampedBase = Math.max(0, Math.min(75, Math.round(baseScore)));
  const total = Math.min(100, clampedBase + coBonus);

  return {
    score: total,
    breakdown: {
      base: clampedBase,
      co_occurrence: coBonus,
    },
  };
}

export interface SignalScoringInput {
  id: string;
  section: SectionId;
  primarySourceId: string;
  metricKind: string;
  badge?: string;
  delta: number;
  isEventSource: boolean;
  eventPriorTier?: EventPriorTier;
  eventPriorScore?: number;
  publishedAt: string;
  sources: Record<string, SourceMetricEntry>;
}

/**
 * Computes deterministic JOMO Score + score_breakdown for a Signal in either Daily or Monthly window.
 */
export function scoreSignalForWindow(
  input: SignalScoringInput,
  window: 'daily' | 'monthly',
  todayDate: string,
  sourcesConfig: SourcesConfig,
): { score: number; breakdown: ScoreBreakdown } {
  let baseScore: number;
  if (input.isEventSource) {
    const tier =
      input.eventPriorTier ?? inferEventPriorTier(input.id, input.metricKind, input.badge);
    baseScore = computeEventBaseScore(
      tier,
      window,
      input.publishedAt,
      todayDate,
      input.eventPriorScore,
    );
  } else {
    const anchor = resolveAnchor(input.primarySourceId, input.metricKind, window, sourcesConfig);
    baseScore = computeMetricBaseScore(input.delta, anchor);
  }

  const extraSources = countExtraIndependentSources(input.primarySourceId, input.sources);
  const highCommunity = hasHighSecondaryCommunity(
    input.primarySourceId,
    input.section,
    input.sources,
    sourcesConfig,
  );

  return computeJomoScore(baseScore, extraSources, highCommunity);
}

const KEYWORD_TAG_RULES: ReadonlyArray<{ pattern: RegExp; tag: ControlledTag }> = [
  { pattern: /\b(coding agent|claude code|codex|cursor|aider|cline|openhands)\b/i, tag: 'Coding Agent' },
  { pattern: /\b(mcp|model context protocol|skill|skills\.sh|clawhub)\b/i, tag: 'MCP / Skill' },
  { pattern: /\b(agent|agentic|langgraph|multi-agent|autonomous)\b/i, tag: 'Agent' },
  { pattern: /\b(prompt|context engineering)\b/i, tag: '提示与上下文工程' },
  { pattern: /\b(eval|evals|benchmark|swebench|swe-bench|leaderboard)\b/i, tag: '评测基准' },
  { pattern: /\b(cuda|fp8|kv-?cache|vllm|sglang|inference|quantiz|flash|sparse attention|kernel)\b/i, tag: '推理优化' },
  { pattern: /\b(llama\.cpp|ollama|mlx|local|edge|gguf|apple silicon|on-device)\b/i, tag: '本地与端侧部署' },
  { pattern: /\b(rag|vector|retrieval|embedding)\b/i, tag: 'RAG / 检索' },
  { pattern: /\b(sandbox|security|safety|alignment|guardrail)\b/i, tag: '安全与对齐' },
  { pattern: /\b(multimodal|vision|image|video|vlm)\b/i, tag: '多模态' },
  { pattern: /\b(voice|speech|audio|asr|tts|robot|embodied)\b/i, tag: '语音与具身' },
  { pattern: /\b(long context|128k|1m context)\b/i, tag: '长上下文' },
  { pattern: /\b(reasoning|o1|o3|r1|rlvr|chain-of-thought)\b/i, tag: '推理模型' },
  { pattern: /\b(fine-?tun|lora|rlhf|pretrain|training)\b/i, tag: '训练与微调' },
  { pattern: /\b(dataset|synthetic data|corpus)\b/i, tag: '数据集与合成数据' },
  { pattern: /\b(gpu|hopper|blackwell|h200|b200|hardware|tpu|npu)\b/i, tag: '算力与硬件' },
  { pattern: /\b(llm|language model|transformer)\b/i, tag: '大语言模型' },
];

export function inferControlledTags(text: string, section: SectionId): ControlledTag[] {
  const matched: ControlledTag[] = [];
  for (const rule of KEYWORD_TAG_RULES) {
    if (rule.pattern.test(text)) {
      matched.push(rule.tag);
      if (matched.length === 3) break;
    }
  }
  return sanitizeTags(matched, section);
}
