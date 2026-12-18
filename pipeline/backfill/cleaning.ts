const VALID_REPO_SLUG_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+$/;

const RESERVED_GITHUB_OWNERS = new Set([
  'trending',
  'search',
  'topics',
  'explore',
  'marketplace',
  'features',
  'sponsors',
  'orgs',
  'settings',
  'login',
  'signup',
  'pricing',
  'about',
  'notifications',
  'pulls',
  'issues',
  'codespaces',
  'collections',
  'events',
]);

const NSFW_OR_SPAM_REGEX =
  /(?:\b(?:porn|pornhub|xvideos|xnxx|hentai|nsfw|onlyfans|sex(?:cam|toy|video|chat)?|nude|nudity|erotic|jav|adult[-_\s]?(?:video|site|content|chat)|escort|gambl(?:e|ing)|casino|slot[-_\s]?machine|crack(?:ed)?[-_\s]?(?:key|serial|keygen)|warez|cheat[-_\s]?(?:engine|hack|aimbot)|aimbot|wallhack|ddos[-_\s]?attack|carding|phishing[-_\s]?kit|free[-_\s]?v2ray|v2ray[-_\s]?free[-_\s]?node|free[-_\s]?ssr|clash[-_\s]?free[-_\s]?node)\b|色情|成人视频|涩图|黄片|博彩|赌博|外挂|破解版|免费节点|白嫖节点|翻墙节点|机场订阅)/i;

const NON_AI_AGENT_TOPICS = new Set([
  'user-agent',
  'build-agent',
  'monitoring-agent',
  'travel-agent',
  'ssh-agent',
  'snmp-agent',
  'metrics-agent',
  'log-agent',
  'telemetry-agent',
  'backup-agent',
]);

// Unambiguous core AI/ML/LLM/Agent/MCP/RAG/Inference GitHub topics.
// Deliberately excludes overly generic buzzwords ("ai", "agent", "skills", "benchmark", "claude-code", "generative-ai")
// that non-AI repos frequently attach as secondary or vibe-coding tags.
const CORE_AI_TOPICS = new Set([
  'artificial-intelligence',
  'llm',
  'llms',
  'large-language-models',
  'large-language-model',
  'machine-learning',
  'deep-learning',
  'neural-network',
  'neural-networks',
  'ai-agent',
  'ai-agents',
  'agentic',
  'agentic-ai',
  'coding-agent',
  'multi-agent',
  'autonomous-agents',
  'mcp',
  'mcp-server',
  'model-context-protocol',
  'rag',
  'retrieval-augmented-generation',
  'langchain',
  'langgraph',
  'llamaindex',
  'transformer',
  'transformers',
  'diffusion',
  'stable-diffusion',
  'multimodal',
  'vlm',
  'vision-language-model',
  'computer-vision',
  'nlp',
  'natural-language-processing',
  'speech-recognition',
  'text-to-speech',
  'tts',
  'asr',
  'stt',
  'voice-ai',
  'whisper',
  'ocr',
  'vllm',
  'sglang',
  'ollama',
  'llama-cpp',
  'gguf',
  'mlx',
  'inference',
  'llm-inference',
  'quantization',
  'fine-tuning',
  'finetuning',
  'lora',
  'qlora',
  'rlhf',
  'reinforcement-learning',
  'pytorch',
  'tensorflow',
  'jax',
  'huggingface',
  'prompt-engineering',
  'context-engineering',
  'embeddings',
  'vector-database',
  'vector-search',
  'evals',
  'llm-evaluation',
  'embodied-ai',
  'comfyui',
  'tensorrt',
  'onnx',
  'ai-coding',
  'synthetic-data',
  'agent-skills',
]);

// High-precision AI technical keywords (deliberately avoids ambiguous bare words like "model", "vision", "skill", or "superpowers")
const AI_HIGH_PRECISION_REGEX =
  /(?:\b(?:ai|a\.i\.|llm|llms|large language model\w*|foundation model\w*|reasoning model\w*|language model\w*|world model\w*|vision[- ]language|diffusion model\w*|multimodal|vlm|vla|gpt(?:-\d[\w.-]*)?|chatgpt|claude(?:[- ]code)?|anthropic|openai|gemini|deepseek|qwen|llama(?:\.cpp|index)?|mistral|gemma|grok|kimi|minimax|moonshot|glm(?:-\d)?|autogpt|langchain|langgraph|langflow|dify|ragflow|crewai|autogen|pydantic[- ]ai|litellm|openclaw|clawhub|browser[- ]use|manus|codex|cursor|aider|cline|openhands|opencode|copilot|mcp|model context protocol|agentic|ai[- ]agent\w*|coding[- ]agent\w*|multi[- ]agent|autonomous[- ]agent\w*|agent[- ]framework|agent[- ]platform|agent[- ]browser|agent[- ]skills?|claude[- ]skills?|rag\b|retrieval[- ]augmented|vector[- ]database|vector[- ]search|embedding\w*|machine learning|deep learning|neural network\w*|transformer\w*|stable[- ]diffusion|comfyui|controlnet|whisper|speech[- ]to[- ]text|text[- ]to[- ]speech|text[- ]to[- ]image|text[- ]to[- ]video|image[- ]generation|video[- ]generation|voice[- ]clon\w*|vibevoice|ocr\b|vllm|sglang|ollama|gguf|mlx\b|onnx|tensorrt|safetensors|cuda[- ]kernel\w*|flash[- ]?attention|kv[- ]?cache|fp8|speculative decoding|quantiz\w*|fine[- ]?tun\w*|lora\b|qlora\b|rlhf\b|rlvr\b|grpo\b|dpo\b|sft\b|reinforcement learning|prompt[- ]engineering|context[- ]engineering|swe[- ]?bench|llm[- ]eval\w*|huggingface|modelscope|pytorch|tensorflow|jax\b|keras|scikit[- ]learn|xgboost|lightgbm|embodied[- ]ai|robotics|humanoid|chatbot|generative[- ]ai|genai|autoresearch|hermes[- ]agent|agency[- ]agents|deer[- ]flow|mirofish|tradingagents)\b|大模型|人工智能|机器学习|深度学习|智能体|多模态|推理引擎|推理优化|模型微调|向量数据库|知识库检索|提示词|上下文工程|具身智能|语音合成|文生图|文生视频)/i;

// Deep technical AI terms (excluding bare "ai" / "a.i.") used to distinguish true AI repos
// from general life/interview guides that merely list "AI" as one passing bullet point.
const DEEP_AI_TECHNICAL_REGEX =
  /(?:\b(?:llm|llms|large language model\w*|foundation model\w*|reasoning model\w*|language model\w*|world model\w*|vision[- ]language|diffusion model\w*|multimodal|vlm|vla|gpt(?:-\d[\w.-]*)?|chatgpt|claude(?:[- ]code)?|anthropic|openai|gemini|deepseek|qwen|llama(?:\.cpp|index)?|mistral|gemma|grok|kimi|minimax|moonshot|glm(?:-\d)?|autogpt|langchain|langgraph|langflow|dify|ragflow|crewai|autogen|pydantic[- ]ai|litellm|openclaw|clawhub|browser[- ]use|codex|aider|cline|openhands|opencode|mcp|model context protocol|agentic|ai[- ]agent\w*|coding[- ]agent\w*|multi[- ]agent|autonomous[- ]agent\w*|agent[- ]framework|agent[- ]platform|agent[- ]skills?|rag\b|retrieval[- ]augmented|vector[- ]database|vector[- ]search|embedding\w*|machine learning|deep learning|neural network\w*|transformer\w*|stable[- ]diffusion|comfyui|whisper|speech[- ]to[- ]text|text[- ]to[- ]speech|vllm|sglang|ollama|gguf|mlx\b|onnx|tensorrt|flash[- ]?attention|quantiz\w*|fine[- ]?tun\w*|lora\b|qlora\b|rlhf\b|rlvr\b|grpo\b|dpo\b|reinforcement learning|prompt[- ]engineering|context[- ]engineering|swe[- ]?bench|llm[- ]eval\w*|huggingface|modelscope|pytorch|tensorflow|jax\b|embodied[- ]ai|autoresearch)\b|大模型|机器学习|深度学习|智能体|多模态|推理引擎|推理优化|模型微调|向量数据库|知识库检索|上下文工程|具身智能)/i;

// General non-AI guides/utilities that occasionally include bare "AI" or noisy AI topics
const GENERAL_NON_AI_GUIDE_REGEX =
  /(?:人生指南|人生进阶指南|终身学习指南|面试指南|八股文|Java\s*面试|前端面试|后端(?:通用)?面试)/i;

const CLEARLY_NON_AI_DESC_REGEX =
  /(?:\b(?:mac and pc cleaner|system cleaner|debloat any|android or google tv|component library|accessible components|transferring data with url syntax|http client|css utility|web framework|database engine|file manager)\b|开源技术教程|人生指南|面试指南)/i;

// Secondary AI signals that count when paired with known AI repo/org context
const KNOWN_AI_ORGS = new Set([
  'openai',
  'anthropics',
  'huggingface',
  'deepseek-ai',
  'qwenlm',
  'meta-llama',
  'mistralai',
  'vllm-project',
  'sgl-project',
  'ggml-org',
  'ggerganov',
  'ollama',
  'langchain-ai',
  'run-llama',
  'langflow-ai',
  'langgenius',
  'infiniflow',
  'openclaw',
  'modelcontextprotocol',
  'comfyanonymous',
  'automatic1111',
  'pytorch',
  'tensorflow',
  'keras-team',
  'unslothai',
  'lm-sys',
  'lmsys',
  'nousresearch',
  'allenai',
  'eleutherai',
  'togethercomputer',
  'fireworks-ai',
  'cohere-ai',
  'stability-ai',
  'black-forest-labs',
  'browser-use',
  'all-hands-ai',
  'pydantic',
  'crewaiinc',
  'ag-ui-protocol',
  'voltagent',
]);

// Repo name patterns that clearly denote AI tools even if description is terse
const AI_REPO_NAME_REGEX =
  /(?:^|\/|[-_])(?:ai|llm|gpt|chatgpt|claude|gemini|deepseek|qwen|llama|mistral|ollama|vllm|sglang|ggml|mcp|rag|agent|agents|agentic|diffusion|comfyui|whisper|transformers|langchain|langgraph|langflow|dify|openclaw|clawhub|codex|aider|cline|openhands|opencode|autoresearch|vibevoice|skillevaluator|stitch-skills|tradingagents|deer-flow|hermes-agent|agency-agents|claude-code|claude-mem|claude-howto)(?:$|[-_\d])/i;

export function normalizeAndValidateRepoSlug(raw: string): { fullName: string; slug: string } | null {
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/^\/+/, '')
    .replace(/[?#].*$/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');

  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length !== 2) return null;

  const candidate = `${parts[0]}/${parts[1]}`;
  if (!VALID_REPO_SLUG_REGEX.test(candidate)) return null;
  if (candidate.includes('..')) return null;

  const ownerLower = parts[0]!.toLowerCase();
  if (RESERVED_GITHUB_OWNERS.has(ownerLower)) return null;

  return {
    fullName: candidate,
    slug: candidate.toLowerCase(),
  };
}

export function isNsfwOrSpamRepo(
  fullName: string,
  description = '',
  topics: readonly string[] = [],
): boolean {
  const combined = `${fullName} ${description} ${topics.join(' ')}`;
  return NSFW_OR_SPAM_REGEX.test(combined);
}

/**
 * Guards against Day-1 full-baseline fake deltas (e.g., anagithub20251229 reporting
 * +452,853 stars in 24h for an established repo created years earlier).
 */
export function isSuspiciousFakeDelta(params: {
  stars: number;
  growth: number;
  month: string;
  createdAt?: string;
}): boolean {
  const { stars, growth, month, createdAt } = params;
  if (!Number.isFinite(growth) || growth <= 0) return true;
  if (stars > 0 && growth > stars) return true;

  // Exact full-star dump on an established repo (> 2,000 stars)
  if (stars >= 2000 && growth >= stars * 0.95) {
    if (!createdAt) return true;
    const createdMonth = createdAt.slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(createdMonth) && createdMonth < month) {
      return true;
    }
  }

  // Unreasonably huge single-period dump (> 100k stars in one month for an older repo)
  if (growth >= 100_000 && stars > 0 && growth >= stars * 0.85) {
    return true;
  }

  return false;
}

function isCoreAiTopic(rawTopic: string): boolean {
  const norm = rawTopic.trim().toLowerCase();
  if (!norm || NON_AI_AGENT_TOPICS.has(norm)) return false;
  if (CORE_AI_TOPICS.has(norm)) return true;
  if (/^(?:llm|mcp|rag|vlm|ai-agent|coding-agent)-/.test(norm)) return true;
  if (/-(?:llm|llms|ai-agent|ai-agents|mcp|rag|inference|diffusion|embeddings)$/.test(norm)) {
    return true;
  }
  return false;
}

export function isAiRelevantRepo(params: {
  fullName: string;
  description?: string;
  topics?: readonly string[];
  language?: string;
}): boolean {
  const { fullName, description = '', topics = [] } = params;

  if (isNsfwOrSpamRepo(fullName, description, topics)) {
    return false;
  }

  const sanitizeNegatedAi = (text: string): string =>
    text.replace(/\b(?:non|anti|no)[-_\s]+ai\b/gi, ' ');
  const cleanName = sanitizeNegatedAi(fullName);
  const cleanDesc = sanitizeNegatedAi(description).trim();
  const ownerLower = fullName.split('/')[0]?.toLowerCase() ?? '';
  const hasAiName = AI_REPO_NAME_REGEX.test(cleanName);

  // Reject general non-AI life/career/interview guides that only mention bare "AI" in passing
  if (
    !hasAiName &&
    !KNOWN_AI_ORGS.has(ownerLower) &&
    GENERAL_NON_AI_GUIDE_REGEX.test(cleanDesc) &&
    !DEEP_AI_TECHNICAL_REGEX.test(cleanDesc)
  ) {
    return false;
  }

  // 1. Strong AI signal in name or description
  if (hasAiName || AI_HIGH_PRECISION_REGEX.test(`${cleanName} ${cleanDesc}`)) {
    return true;
  }

  // 2. Known dedicated AI organization
  if (KNOWN_AI_ORGS.has(ownerLower)) {
    return true;
  }

  // 3. Topic-based fallback (when name + description had zero AI/ML/LLM signal):
  //    Never pass clearly non-AI descriptions; require >= 2 distinct core AI topics for
  //    non-empty descriptions, or >= 1 core AI topic when description is missing.
  const distinctCoreTopics = new Set<string>();
  for (const topic of topics) {
    const norm = topic.trim().toLowerCase();
    if (isCoreAiTopic(norm)) {
      distinctCoreTopics.add(norm);
    }
  }

  if (distinctCoreTopics.size === 0) {
    return false;
  }

  if (cleanDesc.length === 0) {
    return true;
  }

  if (CLEARLY_NON_AI_DESC_REGEX.test(cleanDesc)) {
    return false;
  }

  return distinctCoreTopics.size >= 2;
}
