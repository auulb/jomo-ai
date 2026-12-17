import type { HttpClient } from '../types';

export type ProviderTier = 'L1' | 'L2';

export interface LlmProviderConfig {
  readonly id: 'cloudflare' | 'gemini' | 'openrouter' | 'zhipu' | 'groq';
  readonly tier: ProviderTier;
  readonly name: string;
  readonly endpoint: string;
  readonly apiKey: string;
  readonly models: readonly string[];
  readonly batchSize: number;
  readonly delayMs: number;
  readonly serialOnly: boolean;
  readonly extraHeaders?: Record<string, string>;
}

export interface MyMemoryConfig {
  readonly email: string;
  readonly endpoint: string;
}

export interface DetectedProviders {
  readonly llmProviders: LlmProviderConfig[];
  readonly myMemory: MyMemoryConfig | null;
}

export interface ProviderRuntimeState {
  consecutiveFailures: number;
  tripped: boolean;
  requestCount: number;
}

export const CIRCUIT_BREAKER_THRESHOLD = 2;
export const BACKOFF_SCHEDULE_MS: readonly number[] = [2_000, 6_000];
export const GROQ_BATCH_SIZE = 8;
export const GROQ_PACING_MS = 55_000;
export const DEFAULT_BATCH_SIZE = 15;

export function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Auto-detects active zero-cost providers strictly from the injected `env` map.
 * Unconfigured providers are silently skipped.
 * Order:
 *   L1: Cloudflare Workers AI ↔ Google Gemini Free
 *   L2: OpenRouter :free → Zhipu glm-4.7-flash (serial) → Groq (8/batch + 55s pacing)
 *   L3: MyMemory REST API (with `de` email parameter)
 *   L4: Always-on English `pending` fallback (handled in batch-translator)
 */
export function detectProviders(env: Record<string, string | undefined>): DetectedProviders {
  const llmProviders: LlmProviderConfig[] = [];

  const cfToken = env.CF_AI_API_TOKEN?.trim();
  const cfAccount = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (cfToken && cfAccount) {
    llmProviders.push({
      id: 'cloudflare',
      tier: 'L1',
      name: 'Cloudflare Workers AI',
      endpoint: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/ai/v1/chat/completions`,
      apiKey: cfToken,
      models: ['@cf/qwen/qwen3-30b-a3b-fp8', '@cf/zai-org/glm-4.7-flash'],
      batchSize: DEFAULT_BATCH_SIZE,
      delayMs: 0,
      serialOnly: false,
    });
  }

  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    llmProviders.push({
      id: 'gemini',
      tier: 'L1',
      name: 'Google Gemini Free',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      apiKey: geminiKey,
      models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'],
      batchSize: DEFAULT_BATCH_SIZE,
      delayMs: 0,
      serialOnly: false,
    });
  }

  const openRouterKey = env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    llmProviders.push({
      id: 'openrouter',
      tier: 'L2',
      name: 'OpenRouter :free',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: openRouterKey,
      models: [env.OPENROUTER_MODEL?.trim() || 'openrouter/free'],
      batchSize: DEFAULT_BATCH_SIZE,
      delayMs: 0,
      serialOnly: false,
      extraHeaders: {
        'HTTP-Referer': 'https://auulb.github.io/jomo-ai/',
        'X-Title': 'JOMO AI Tracker',
      },
    });
  }

  const zhipuKey = env.ZHIPU_API_KEY?.trim();
  if (zhipuKey) {
    llmProviders.push({
      id: 'zhipu',
      tier: 'L2',
      name: 'Zhipu BigModel',
      endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
      apiKey: zhipuKey,
      models: ['glm-4.7-flash'],
      batchSize: DEFAULT_BATCH_SIZE,
      delayMs: 0,
      serialOnly: true,
    });
  }

  const groqKey = env.GROQ_API_KEY?.trim();
  if (groqKey) {
    llmProviders.push({
      id: 'groq',
      tier: 'L2',
      name: 'Groq Free',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: groqKey,
      models: ['qwen/qwen3.8-27b'],
      batchSize: GROQ_BATCH_SIZE,
      delayMs: GROQ_PACING_MS,
      serialOnly: true,
    });
  }

  const myMemoryEmail = env.MYMEMORY_EMAIL?.trim();
  const myMemory: MyMemoryConfig | null = myMemoryEmail
    ? {
        email: myMemoryEmail,
        endpoint: 'https://api.mymemory.translated.net/get',
      }
    : null;

  return { llmProviders, myMemory };
}

export interface ChatCompletionResult {
  ok: boolean;
  content?: string;
  modelUsed?: string;
  retryableFailure?: boolean;
  error?: string;
}

function isQuotaOrTransientError(status: number, bodyText: string): boolean {
  if (status === 429 || status >= 500 || status === 408) {
    return true;
  }
  // Zhipu dynamic concurrency limit codes 1302 / 1305 or generic quota/rate limit bodies
  if (/"code"\s*:\s*"?(1302|1305|rate_limit|quota_exceeded)"?/i.test(bodyText)) {
    return true;
  }
  return false;
}

/**
 * Calls an OpenAI Chat Completions compatible provider with 2s -> 6s exponential backoff
 * and per-platform model fallback (e.g. Cloudflare qwen3 -> glm-4.7-flash; Gemini 3.8 -> flash-lite).
 * Updates the provider's circuit breaker state on consecutive 429/5xx/quota batch failures.
 */
export async function callLlmProviderBatch(
  provider: LlmProviderConfig,
  state: ProviderRuntimeState,
  systemPrompt: string,
  userContent: string,
  httpClient: HttpClient,
  sleep: (ms: number) => Promise<void>,
): Promise<ChatCompletionResult> {
  if (state.tripped) {
    return { ok: false, retryableFailure: true, error: `${provider.id} circuit breaker tripped` };
  }

  // Respect pacing delay between consecutive requests on rate-limited providers (e.g. Groq 55s)
  if (provider.delayMs > 0 && state.requestCount > 0) {
    await sleep(provider.delayMs);
  }

  const maxAttempts = BACKOFF_SCHEDULE_MS.length + 1; // 1 initial + 2 retries (2s -> 6s)
  let lastError = 'Unknown LLM error';
  let sawRetryable = false;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0) {
      const backoffMs = BACKOFF_SCHEDULE_MS[attempt - 1] ?? 6_000;
      await sleep(backoffMs);
    }

    const model = provider.models[Math.min(attempt, provider.models.length - 1)]!;
    state.requestCount += 1;

    try {
      const res = await httpClient.request({
        url: provider.endpoint,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
          ...(provider.extraHeaders ?? {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        }),
        timeoutMs: 30_000,
      });

      if (res.ok) {
        if (isQuotaOrTransientError(res.status, res.text)) {
          sawRetryable = true;
          lastError = `${provider.id} quota/rate-limit payload`;
          continue;
        }
        try {
          const parsed = JSON.parse(res.text) as {
            choices?: Array<{ message?: { content?: string } }>;
            result?: { response?: string };
          };
          const content =
            parsed.choices?.[0]?.message?.content ?? parsed.result?.response ?? '';
          if (typeof content === 'string' && content.trim().length > 0) {
            state.consecutiveFailures = 0;
            return { ok: true, content, modelUsed: model };
          }
          lastError = `${provider.id} returned empty completion content`;
          // Non-429 structural response issue -> do not retry backoff loop; return cleanly
          return { ok: false, retryableFailure: false, error: lastError };
        } catch {
          lastError = `${provider.id} returned non-JSON HTTP 200 envelope`;
          return { ok: false, retryableFailure: false, error: lastError };
        }
      }

      if (isQuotaOrTransientError(res.status, res.text)) {
        sawRetryable = true;
        lastError = `${provider.id} HTTP ${res.status}`;
        continue;
      }

      // Non-retryable 4xx (e.g. 401/403 invalid key or bad request) -> trip immediately if auth error
      lastError = `${provider.id} HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403 || res.status === 402) {
        state.tripped = true;
      }
      return { ok: false, retryableFailure: false, error: lastError };
    } catch (err) {
      sawRetryable = true;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (sawRetryable) {
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      state.tripped = true;
    }
  }

  return { ok: false, retryableFailure: sawRetryable, error: lastError };
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  const buf = Buffer.from(input, 'utf-8');
  if (buf.length <= maxBytes) return input;
  let end = input.length;
  while (end > 0 && Buffer.byteLength(input.slice(0, end), 'utf-8') > maxBytes) {
    end -= 1;
  }
  return input.slice(0, end).trimEnd();
}

/**
 * L3 MyMemory REST API title-only machine translation.
 * Strictly obeys MyMemory's 500-byte `q` parameter limit and passes `de=<email>`.
 * NEVER translates summaries or fabricates `summary_zh`.
 */
export async function translateTitleWithMyMemory(
  titleEn: string,
  config: MyMemoryConfig,
  httpClient: HttpClient,
): Promise<string | null> {
  const safeQuery = truncateUtf8Bytes(titleEn.trim(), 460);
  if (!safeQuery) return null;

  const url = `${config.endpoint}?q=${encodeURIComponent(safeQuery)}&langpair=en|zh-CN&de=${encodeURIComponent(config.email)}`;
  try {
    const res = await httpClient.request({
      url,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeoutMs: 15_000,
    });
    if (!res.ok) return null;

    const payload = JSON.parse(res.text) as {
      responseStatus?: number | string;
      responseData?: { translatedText?: string };
      quotaFinished?: boolean;
    };
    if (payload.quotaFinished === true) return null;
    const statusNum = Number(payload.responseStatus ?? 200);
    if (statusNum >= 400) return null;

    const translated = payload.responseData?.translatedText?.trim();
    if (!translated || /^MYMEMORY WARNING/i.test(translated)) {
      return null;
    }
    return translated;
  } catch {
    return null;
  }
}
