import {
  sanitizeTags,
  type ControlledTag,
  type ScoreBreakdown,
  type SectionId,
} from '@shared/index';

export function computeMetricBaseScore(delta: number, anchor: number): number {
  const safeDelta = Math.max(0, delta);
  const safeAnchor = Math.max(1, anchor);
  const ratio = Math.min(1, Math.log1p(safeDelta) / Math.log1p(safeAnchor));
  return Math.round(15 + 60 * ratio);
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
