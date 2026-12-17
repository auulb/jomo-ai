import type { SourcesConfig } from '@shared/index';

/**
 * One-way ai_filter protection:
 * Only sources explicitly configured with `ai_filter: true` (general tech sources such as
 * GitHub Trending, HN Front Page, Fireship/Theo, Vercel Blog, Total TypeScript) may drop
 * non-AI items. Core AI sources (ai_filter: false or merged with a core AI source) are
 * NEVER dropped by LLM `is_ai_related: false`.
 */
export function requiresAiFilter(
  primarySourceId: string,
  aiFilterApplied: boolean | undefined,
  sourcesConfig: SourcesConfig,
): boolean {
  if (aiFilterApplied === false) return false;
  if (aiFilterApplied === true) return true;
  return sourcesConfig.sources[primarySourceId]?.ai_filter === true;
}

const STRICT_LOCAL_AI_POSITIVE_REGEX =
  /(?:\b(?:ai|llm|llms|gpt|gpt-\d|claude|gemini|deepseek|qwen|llama|mistral|openai|anthropic|agent|agents|agentic|mcp|model context protocol|skill|skills|rag|embedding|embeddings|vector|cuda|tensor|transformer|diffusion|multimodal|vlm|vllm|sglang|ollama|gguf|mlx|lora|qlora|rlhf|rlvr|fine-?tun\w*|inference|quantiz\w*|eval|evals|benchmark|swebench|swe-bench|prompt|copilot|codex|cursor|langchain|langgraph|huggingface|modelscope|arxiv|neural|vision|speech|asr|tts|kv-?cache|fp8|sparse attention|machine learning|deep learning|foundation model|reasoning model|open-?weight|chatbot|model|subagent|context engineering)\b|大模型|人工智能|智能体|推理优化|推理模型|微调|多模态|算力|向量检索|评测基准|上下文工程)/i;

const GOSSIP_OR_FUNDING_REGEX =
  /\b(raises?\s+\$?\d+(?:\.\d+)?[mb]|series\s+[a-e]\b|valuation\s+of\s+\$|hires?\s+new\s+(?:ceo|cfo|cto|vp|president)|acquires?\s+startup|stock\s+price|ipo\s+filing|board\s+drama)\b/i;

const STRONG_TECHNICAL_RELEASE_REGEX =
  /\b(open-?source|weights|paper|arxiv|github|release|benchmark|cuda|kernel|sdk|cli|api|eval|inference|quantiz|mcp|agent)\b/i;

/**
 * Strict local AI keyword filter used as fallback when LLM localization is degraded
 * on `ai_filter: true` general-tech sources.
 */
export function matchesStrictLocalAiFilter(text: string): boolean {
  if (!STRICT_LOCAL_AI_POSITIVE_REGEX.test(text)) {
    return false;
  }
  if (GOSSIP_OR_FUNDING_REGEX.test(text) && !STRONG_TECHNICAL_RELEASE_REGEX.test(text)) {
    return false;
  }
  return true;
}
