import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTROLLED_TAG_SET,
  SECTION_MAP,
  validateEdition,
  type Edition,
} from '@shared/index';
import { runPipeline } from '@pipeline/run-pipeline';
import type {
  Clock,
  HttpClient,
  HttpRequest,
  HttpResponse,
  RawSourceItem,
  SourceAdapter,
} from '@pipeline/types';

const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function createStubHttpClient(
  handler: (req: HttpRequest) => HttpResponse | Promise<HttpResponse>,
): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      return handler(req);
    },
  };
}

function createFixedClock(isoString: string): Clock {
  return { now: () => new Date(isoString) };
}

function makeAdapter(
  id: string,
  name: string,
  section: RawSourceItem['section'],
  items: RawSourceItem[],
): SourceAdapter {
  return {
    id,
    name,
    section,
    async fetch() {
      return items;
    },
  };
}

function makePaperItem(idx: number, upvotes: number, rawSummaryEn: string): RawSourceItem {
  const num = String(idx).padStart(5, '0');
  return {
    canonicalId: `paper:2612.${num}`,
    section: 'papers',
    sourceId: 'hf_daily_papers',
    sourceLabel: 'HF Daily Papers',
    titleEn: `Paper ${idx}: Sparse Attention Kernel Analysis`,
    rawSummaryEn,
    url: `https://arxiv.org/abs/2612.${num}`,
    publishedAt: '2026-12-16T10:00:00Z',
    metricKind: 'upvotes',
    metricValue: upvotes,
    nativeDelta24h: upvotes,
    unitLabel: '▲',
    sourceEntry: {
      label: 'HF Daily Papers',
      value: `${upvotes}▲`,
      url: `https://huggingface.co/papers/2612.${num}`,
      raw_value: upvotes,
    },
  };
}

function makeRepoItem(idx: number, stars: number, rawSummaryEn: string): RawSourceItem {
  return {
    canonicalId: `repo:org/ai-tool-${idx}`,
    section: 'open-source',
    sourceId: 'github_search',
    sourceLabel: 'GitHub AI Search',
    titleEn: `org/ai-tool-${idx} — Open-source AI agent toolkit`,
    rawSummaryEn,
    url: `https://github.com/org/ai-tool-${idx}`,
    publishedAt: '2026-12-15T10:00:00Z',
    metricKind: 'stars',
    metricValue: stars,
    nativeDelta24h: stars,
    unitLabel: '★',
    sourceEntry: {
      label: 'GitHub AI Search',
      value: `${stars}★`,
      url: `https://github.com/org/ai-tool-${idx}`,
      raw_value: stars,
    },
  };
}

describe('Seam 1 (Ticket 06): Four-tier zero-cost localization, 20 controlled tags, content-hash cache, and cross-month backfill', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-t06-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('batches signals 15/batch prioritized by per-Source Native Metric via L1 Cloudflare Workers AI, cleans/truncates inputs, strips markdown fences, matches by id, gracefully truncates overlong outputs, and enforces 20 controlled tags with Section fallback', async () => {
    const dataDir = makeTempDataDir();

    // 18 signals total: 10 papers (800-char limit) + 8 repos (600-char limit) -> 2 batches (15 + 3)
    const noisyPaperSummary =
      '<h1>Abstract</h1> **We** propose [SparseAttn](https://example.com) ' +
      '```code``` ' +
      'A'.repeat(1200);
    const noisyRepoSummary =
      '<div><b>Fast</b> `MCP` server ![badge](https://img.example/x.svg) ' +
      'B'.repeat(900) +
      '</div>';

    const paperItems = Array.from({ length: 10 }, (_, i) =>
      makePaperItem(i + 1, 20 + i * 25, noisyPaperSummary),
    );
    const repoItems = Array.from({ length: 8 }, (_, i) =>
      makeRepoItem(i + 1, 100 + i * 150, noisyRepoSummary),
    );

    interface CapturedBatch {
      url: string;
      model: string;
      systemPrompt: string;
      items: Array<{ id: string; summary_en: string }>;
    }
    const capturedBatches: CapturedBatch[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      if (req.url.includes('api.cloudflare.com/client/v4/accounts/acc-123/ai/v1/chat/completions')) {
        const body = JSON.parse(req.body ?? '{}') as {
          model: string;
          messages: Array<{ role: string; content: string }>;
        };
        const systemPrompt = body.messages.find((m) => m.role === 'system')?.content ?? '';
        const userContent = body.messages.find((m) => m.role === 'user')?.content ?? '{}';
        const userPayload = JSON.parse(userContent) as {
          items: Array<{ id: string; summary_en: string }>;
        };
        capturedBatches.push({
          url: req.url,
          model: body.model,
          systemPrompt,
          items: userPayload.items,
        });

        // Return items in REVERSED order wrapped in ```json markdown fences,
        // with overlong title/summary on one paper and hallucinated tags on another
        const responseItems = [...userPayload.items].reverse().map((item) => {
          if (item.id === 'paper:2612.00010') {
            return {
              id: item.id,
              is_ai_related: true,
              title_zh: '面向百万级超长上下文窗口与稀疏注意力机制的硬件感知分块量化推理加速算法全景技术解析报告超长标题测试',
              summary_zh:
                '本文提出一种全新的硬件感知分块量化稀疏解码方法，在百万上下文推理任务中大幅降低显存占用并提升解码吞吐，同时保持数学和代码评测基准的原始精度表现，适合大规模推理服务部署团队深入研读与工程落地参考，此处继续补充超长文本确保触发一百一十字优雅截断校验逻辑。',
              tags_zh: ['幻觉标签A', '推理优化', '瞎编标签B', '长上下文'],
            };
          }
          if (item.id === 'paper:2612.00009') {
            return {
              id: item.id,
              is_ai_related: true,
              title_zh: '论文九：稀疏注意力核分析',
              summary_zh: '通过分块调度优化长序列注意力计算延迟，降低单卡显存带宽瓶颈。',
              tags_zh: ['完全不存在的标签', '另一个幻觉标签'],
            };
          }
          return {
            id: item.id,
            is_ai_related: true,
            title_zh: `中文译题 ${item.id}`,
            summary_zh: `针对 ${item.id} 的克制工程看点，说明核心技术亮点与适用场景。`,
            tags_zh: ['Agent', '工程实践'],
          };
        });

        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/json' },
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: `\`\`\`json\n${JSON.stringify({ items: responseItems })}\n\`\`\``,
                },
              },
            ],
          }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: {
        CF_AI_API_TOKEN: 'cf-secret-token',
        CLOUDFLARE_ACCOUNT_ID: 'acc-123',
      },
      adapters: [
        makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', paperItems),
        makeAdapter('github_search', 'GitHub AI Search', 'open-source', repoItems),
      ],
    });

    expect(result.aborted).toBe(false);

    // 1. Batched 15 + 3 using Cloudflare L1 primary model
    expect(capturedBatches).toHaveLength(2);
    expect(capturedBatches[0]!.model).toBe('@cf/qwen/qwen3-30b-a3b-fp8');
    expect(capturedBatches[0]!.items).toHaveLength(15);
    expect(capturedBatches[1]!.items).toHaveLength(3);

    // 2. Anti-clickbait prompt constraint present
    expect(capturedBatches[0]!.systemPrompt).toContain('重磅');
    expect(capturedBatches[0]!.systemPrompt).toContain('炸裂');
    expect(capturedBatches[0]!.systemPrompt).toContain('颠覆');

    // 3. HTML/Markdown stripped & truncated: papers <= 800, repos <= 600
    const sentPaper = capturedBatches.flatMap((b) => b.items).find((x) => x.id === 'paper:2612.00010');
    const sentRepo = capturedBatches.flatMap((b) => b.items).find((x) => x.id === 'repo:org/ai-tool-8');
    expect(sentPaper).toBeDefined();
    expect(sentPaper!.summary_en).not.toContain('<h1>');
    expect(sentPaper!.summary_en).not.toContain('**');
    expect(sentPaper!.summary_en).not.toContain('```');
    expect(sentPaper!.summary_en.length).toBeLessThanOrEqual(800);
    expect(sentPaper!.summary_en.length).toBeGreaterThan(600);

    expect(sentRepo).toBeDefined();
    expect(sentRepo!.summary_en).not.toContain('<div>');
    expect(sentRepo!.summary_en).not.toContain('![badge]');
    expect(sentRepo!.summary_en.length).toBeLessThanOrEqual(600);

    // 4. Within each Source, highest native metric signals were placed in Batch 1 ahead of lowest-metric signals in Batch 2
    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(monthly).ok).toBe(true);

    const deltaById = new Map(monthly.signals.map((s) => [s.id, s.primary_metric.delta_month]));
    const batch1PaperDeltas = capturedBatches[0]!.items
      .filter((x) => x.id.startsWith('paper:'))
      .map((x) => deltaById.get(x.id)!);
    const batch2PaperDeltas = capturedBatches[1]!.items
      .filter((x) => x.id.startsWith('paper:'))
      .map((x) => deltaById.get(x.id)!);
    expect(batch1PaperDeltas.length).toBeGreaterThan(0);
    expect(batch2PaperDeltas.length).toBeGreaterThan(0);
    expect(Math.min(...batch1PaperDeltas)).toBeGreaterThanOrEqual(Math.max(...batch2PaperDeltas));

    // 5. ID-based matching (reversed response still matched properly), graceful truncation & Tag sanitization
    const p10 = monthly.signals.find((s) => s.id === 'paper:2612.00010')!;
    expect(p10.translation_status).toBe('llm_ok');
    expect(p10.title_zh.length).toBeLessThanOrEqual(40);
    expect(p10.summary_zh).not.toBeNull();
    expect(p10.summary_zh!.length).toBeLessThanOrEqual(110);
    expect(p10.tags).toEqual(['推理优化', '长上下文']);

    // 6. All hallucinated tags stripped -> Section fallback tag applied
    const p9 = monthly.signals.find((s) => s.id === 'paper:2612.00009')!;
    expect(p9.tags).toEqual([SECTION_MAP.papers.defaultTag]);

    // 7. All signals obey controlled tag whitelist
    for (const sig of monthly.signals) {
      expect(sig.translation_status).toBe('llm_ok');
      expect(sig.tags.length).toBeGreaterThanOrEqual(1);
      expect(sig.tags.length).toBeLessThanOrEqual(3);
      for (const tag of sig.tags) {
        expect(CONTROLLED_TAG_SET.has(tag)).toBe(true);
      }
    }
  });

  it('trips provider circuit breaker after 2 consecutive 429 batches (with 2s -> 6s backoff), skips tripped L1 Cloudflare on batch 3, and falls over to L1 Gemini Free with flash -> flash-lite fallback', async () => {
    const dataDir = makeTempDataDir();
    // 32 papers -> 3 batches (15 + 15 + 2)
    const papers = Array.from({ length: 32 }, (_, i) =>
      makePaperItem(i + 1, 50 + i * 10, `Paper ${i + 1} abstract on sparse inference kernels.`),
    );

    const sleepCalls: number[] = [];
    const cfModelsHit: string[] = [];
    const geminiModelsHit: string[] = [];
    let cfRequestCount = 0;

    const httpClient = createStubHttpClient((req): HttpResponse => {
      if (req.url.includes('api.cloudflare.com')) {
        cfRequestCount += 1;
        const body = JSON.parse(req.body ?? '{}') as { model: string };
        cfModelsHit.push(body.model);
        return { status: 429, ok: false, headers: {}, text: '{"error":"rate_limited"}' };
      }
      if (req.url.includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(req.body ?? '{}') as {
          model: string;
          messages: Array<{ role: string; content: string }>;
        };
        geminiModelsHit.push(body.model);
        // Simulate gemini-3.8-flash returning 429 once -> falls back to gemini-3.5-flash-lite
        if (body.model === 'gemini-3.8-flash') {
          return { status: 429, ok: false, headers: {}, text: '{"error":"quota"}' };
        }
        const payload = JSON.parse(body.messages[1]!.content) as { items: Array<{ id: string }> };
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: payload.items.map((it) => ({
                      id: it.id,
                      is_ai_related: true,
                      title_zh: `Gemini 译题 ${it.id}`,
                      summary_zh: `通过 Gemini Flash-Lite 产出的精炼技术看点。`,
                      tags_zh: ['推理优化'],
                    })),
                  }),
                },
              },
            ],
          }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      env: {
        CF_AI_API_TOKEN: 'cf-key',
        CLOUDFLARE_ACCOUNT_ID: 'acc-1',
        GEMINI_API_KEY: 'gem-key',
      },
      adapters: [makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', papers)],
    });

    expect(result.aborted).toBe(false);

    // Cloudflare was attempted for ONLY Batch 1 (3 attempts) and Batch 2 (3 attempts) = 6 requests,
    // then circuit-broken so Batch 3 sent ZERO requests to Cloudflare!
    expect(cfRequestCount).toBe(6);
    expect(cfModelsHit).toContain('@cf/qwen/qwen3-30b-a3b-fp8');
    expect(cfModelsHit).toContain('@cf/zai-org/glm-4.7-flash');

    // Backoff schedule 2000ms -> 6000ms observed
    expect(sleepCalls).toContain(2_000);
    expect(sleepCalls).toContain(6_000);

    // Gemini fell back from gemini-3.8-flash to gemini-3.5-flash-lite and translated all 32 signals
    expect(geminiModelsHit).toContain('gemini-3.8-flash');
    expect(geminiModelsHit).toContain('gemini-3.5-flash-lite');

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(monthly.signals).toHaveLength(32);
    expect(monthly.signals.every((s) => s.translation_status === 'llm_ok')).toBe(true);
    expect(monthly.signals.every((s) => s.title_zh.startsWith('Gemini 译题'))).toBe(true);
  });

  it('cascades L2 OpenRouter -> Zhipu (serial) -> Groq (8/batch + 55s pacing), then L3 MyMemory (title-only, summary_zh: null, mt_fallback) and L4 pending', async () => {
    const dataDir = makeTempDataDir();
    // 11 repos -> OpenRouter fails, Zhipu fails (1302), Groq splits into 8 + 3 with 55s pacing
    const repos = Array.from({ length: 11 }, (_, i) =>
      makeRepoItem(i + 1, 200 + i * 20, `Open-source MCP tool ${i + 1} for AI agents.`),
    );

    const sleepCalls: number[] = [];
    const groqBatchSizes: number[] = [];
    const providerOrder: string[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      if (req.url.includes('openrouter.ai')) {
        if (!providerOrder.includes('openrouter')) providerOrder.push('openrouter');
        return { status: 503, ok: false, headers: {}, text: 'upstream unavailable' };
      }
      if (req.url.includes('open.bigmodel.cn')) {
        if (!providerOrder.includes('zhipu')) providerOrder.push('zhipu');
        const body = JSON.parse(req.body ?? '{}') as { model: string };
        expect(body.model).toBe('glm-4.7-flash');
        return {
          status: 429,
          ok: false,
          headers: {},
          text: JSON.stringify({ error: { code: '1302', message: 'concurrency limit' } }),
        };
      }
      if (req.url.includes('api.groq.com')) {
        if (!providerOrder.includes('groq')) providerOrder.push('groq');
        const body = JSON.parse(req.body ?? '{}') as {
          model: string;
          messages: Array<{ role: string; content: string }>;
        };
        expect(body.model).toBe('qwen/qwen3.8-27b');
        const payload = JSON.parse(body.messages[1]!.content) as { items: Array<{ id: string }> };
        groqBatchSizes.push(payload.items.length);
        // Succeed on first 8-item batch, fail on second 3-item batch so remaining 3 cascade to L3 MyMemory + L4 pending
        if (payload.items.length === 8) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      items: payload.items.map((it) => ({
                        id: it.id,
                        is_ai_related: true,
                        title_zh: `Groq 译题 ${it.id}`,
                        summary_zh: '通过 Groq 8 条小批限速产出的中文工程看点。',
                        tags_zh: ['MCP / Skill'],
                      })),
                    }),
                  },
                },
              ],
            }),
          };
        }
        return { status: 429, ok: false, headers: {}, text: 'rate limit' };
      }
      if (req.url.includes('api.mymemory.translated.net/get')) {
        expect(req.url).toContain('de=jomo%40example.edu');
        // Succeed for tool-2 & tool-3, fail quota for tool-1 -> tool-1 drops to L4 pending
        if (req.url.includes('ai-tool-1%20')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({ quotaFinished: true, responseStatus: 429 }),
          };
        }
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            responseStatus: 200,
            responseData: { translatedText: '机翻中文标题：开源 AI Agent 工具集' },
          }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      env: {
        OPENROUTER_API_KEY: 'or-key',
        ZHIPU_API_KEY: 'zp-key',
        GROQ_API_KEY: 'gq-key',
        MYMEMORY_EMAIL: 'jomo@example.edu',
      },
      adapters: [makeAdapter('github_search', 'GitHub AI Search', 'open-source', repos)],
    });

    // Strict L2 waterfall order
    expect(providerOrder).toEqual(['openrouter', 'zhipu', 'groq']);
    // Groq re-chunked 11 items into 8 + 3 (with retries on the 3-item chunk) and paced 55,000ms
    expect(groqBatchSizes[0]).toBe(8);
    expect(groqBatchSizes[1]).toBe(3);
    expect(sleepCalls).toContain(55_000);

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(monthly).ok).toBe(true);
    expect(monthly.signals).toHaveLength(11);

    const llmOk = monthly.signals.filter((s) => s.translation_status === 'llm_ok');
    const mtFallback = monthly.signals.filter((s) => s.translation_status === 'mt_fallback');
    const pending = monthly.signals.filter((s) => s.translation_status === 'pending');

    expect(llmOk).toHaveLength(8);
    expect(mtFallback).toHaveLength(2);
    expect(pending).toHaveLength(1);

    // L3 MyMemory MUST translate title only and NEVER fabricate summary_zh
    for (const mt of mtFallback) {
      expect(mt.title_zh).toContain('机翻中文标题');
      expect(mt.summary_zh).toBeNull();
    }

    // L4 pending preserves original English title and sets summary_zh: null
    expect(pending[0]!.id).toBe('repo:org/ai-tool-1');
    expect(pending[0]!.title_zh).toBe(pending[0]!.title_en);
    expect(pending[0]!.summary_zh).toBeNull();
  });

  it('performs halving retry (min 5) on partially missing batch items before forwarding remaining missing items to the next provider', async () => {
    const dataDir = makeTempDataDir();
    // 14 papers in a single batch
    const papers = Array.from({ length: 14 }, (_, i) =>
      makePaperItem(i + 1, 50 + i * 10, `Paper ${i + 1} on sparse attention.`),
    );

    const cfRequestSizes: number[] = [];
    const geminiReceivedIds: string[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      if (req.url.includes('api.cloudflare.com')) {
        const body = JSON.parse(req.body ?? '{}') as {
          messages: Array<{ role: string; content: string }>;
        };
        const payload = JSON.parse(body.messages[1]!.content) as { items: Array<{ id: string }> };
        cfRequestSizes.push(payload.items.length);

        if (cfRequestSizes.length === 1) {
          // First pass (14 items): only return 4 items -> 10 missing -> halving retry MUST split 10 into 5 + 5!
          const returned = payload.items.slice(0, 4);
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      items: returned.map((it) => ({
                        id: it.id,
                        is_ai_related: true,
                        title_zh: `CF 首批 ${it.id}`,
                        summary_zh: '首批成功返回的技术看点。',
                        tags_zh: ['架构与算法'],
                      })),
                    }),
                  },
                },
              ],
            }),
          };
        }

        // Halving retry sub-batches (each size 5): return 4 of 5, leaving 1 missing per sub-batch (2 total)
        const returned = payload.items.slice(0, 4);
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: returned.map((it) => ({
                      id: it.id,
                      is_ai_related: true,
                      title_zh: `CF 二分重试 ${it.id}`,
                      summary_zh: '通过减半拆批重试成功补回的技术看点。',
                      tags_zh: ['推理优化'],
                    })),
                  }),
                },
              },
            ],
          }),
        };
      }

      if (req.url.includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(req.body ?? '{}') as {
          messages: Array<{ role: string; content: string }>;
        };
        const payload = JSON.parse(body.messages[1]!.content) as { items: Array<{ id: string }> };
        geminiReceivedIds.push(...payload.items.map((x) => x.id));
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: payload.items.map((it) => ({
                      id: it.id,
                      is_ai_related: true,
                      title_zh: `Gemini 接力 ${it.id}`,
                      summary_zh: '由下一通道接力补全的论文看点。',
                      tags_zh: ['长上下文'],
                    })),
                  }),
                },
              },
            ],
          }),
        };
      }

      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: {
        CF_AI_API_TOKEN: 'cf-key',
        CLOUDFLARE_ACCOUNT_ID: 'acc-1',
        GEMINI_API_KEY: 'gem-key',
      },
      adapters: [makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', papers)],
    });

    // 14 -> 10 missing -> halved into two chunks of 5 (min 5)
    expect(cfRequestSizes).toEqual([14, 5, 5]);
    // Remaining 2 still-missing items forwarded to Gemini
    expect(geminiReceivedIds).toHaveLength(2);

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(monthly.signals).toHaveLength(14);
    expect(monthly.signals.every((s) => s.translation_status === 'llm_ok')).toBe(true);
    expect(monthly.signals.filter((s) => s.title_zh.startsWith('CF 首批'))).toHaveLength(4);
    expect(monthly.signals.filter((s) => s.title_zh.startsWith('CF 二分重试'))).toHaveLength(8);
    expect(monthly.signals.filter((s) => s.title_zh.startsWith('Gemini 接力'))).toHaveLength(2);
  });

  it('bypasses LLM for package-pulse, native Chinese (>=35%), and structured numeric changes, and enforces one-way ai_filter protection (including local strict fallback on LLM degradation)', async () => {
    const dataDir = makeTempDataDir();
    const sentToLlmIds: string[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      if (req.url.includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(req.body ?? '{}') as {
          messages: Array<{ role: string; content: string }>;
        };
        const payload = JSON.parse(body.messages[1]!.content) as {
          items: Array<{ id: string; preserve_title_zh?: boolean }>;
        };
        sentToLlmIds.push(...payload.items.map((x) => x.id));

        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: payload.items.map((it) => {
                      if (it.id === 'community:hn:88801') {
                        // General tech source marked non-AI by LLM -> MUST be dropped
                        return {
                          id: it.id,
                          is_ai_related: false,
                          title_zh: 'PostgreSQL 18 真空清理优化',
                          summary_zh: '数据库常规性能讨论。',
                          tags_zh: ['工程实践'],
                        };
                      }
                      if (it.id === 'paper:2612.99999') {
                        // Core AI source erroneously marked false by LLM -> MUST NOT be dropped (one-way protection!)
                        return {
                          id: it.id,
                          is_ai_related: false,
                          title_zh: '核心论文：稀疏 KV 缓存压缩新范式',
                          summary_zh: '面向长上下文大模型推理的显存压缩方法，保持高吞吐与低精度损耗。',
                          tags_zh: ['推理优化', '长上下文'],
                        };
                      }
                      if (it.id === 'model:ms:qwen/qwen3-short-desc') {
                        // Native Chinese with empty summary: LLM tries to rewrite title, but original Chinese title MUST be preserved!
                        return {
                          id: it.id,
                          is_ai_related: true,
                          title_zh: '被 LLM 试图篡改的新标题',
                          summary_zh: '通义千问开源推理模型，兼顾长上下文代码与数学任务表现。',
                          tags_zh: ['大语言模型', '推理模型'],
                        };
                      }
                      return {
                        id: it.id,
                        is_ai_related: true,
                        title_zh: `译题 ${it.id}`,
                        summary_zh: '精炼中文工程看点。',
                        tags_zh: ['工程实践'],
                      };
                    }),
                  }),
                },
              },
            ],
          }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const adapters: SourceAdapter[] = [
      makeAdapter('package_pulse', 'Package Pulse', 'package-pulse', [
        {
          canonicalId: 'pkg:pypi:vllm',
          section: 'package-pulse',
          sourceId: 'package_pulse',
          sourceLabel: 'PyPI',
          titleEn: 'vllm',
          rawSummaryEn: 'vLLM inference engine',
          url: 'https://pypi.org/project/vllm/',
          publishedAt: '2026-12-17T00:00:00Z',
          metricKind: 'downloads',
          metricValue: 370000,
          nativeDelta24h: 370000,
          unitLabel: '/d',
          sourceEntry: { label: 'PyPI', value: '370,000/d', raw_value: 370000 },
          packagePulse: { registry: 'pypi', name: 'vllm', dailyDownloads: 370000 },
        },
      ]),
      makeAdapter('modelscope_models', '魔搭 ModelScope', 'models-benchmarks', [
        {
          // Native Chinese >= 35% WITH complete concise Chinese summary -> full LLM bypass!
          canonicalId: 'model:ms:qwen/qwen3-native-zh',
          section: 'models-benchmarks',
          sourceId: 'modelscope_models',
          sourceLabel: '魔搭 ModelScope',
          titleEn: '通义千问 Qwen3-30B-A3B 开源混合专家大模型',
          rawSummaryEn: '支持超长上下文推理与高效代码生成的开源混合专家大语言模型，单卡即可部署。',
          url: 'https://modelscope.cn/models/qwen/qwen3-native-zh',
          publishedAt: '2026-12-16T08:00:00Z',
          metricKind: 'likes',
          metricValue: 500,
          nativeDelta24h: 120,
          unitLabel: '♥',
          sourceEntry: { label: '魔搭', value: '500♥', raw_value: 500 },
        },
        {
          // Native Chinese >= 35% WITHOUT summary -> enters LLM for summary/tags, preserves Chinese title!
          canonicalId: 'model:ms:qwen/qwen3-short-desc',
          section: 'models-benchmarks',
          sourceId: 'modelscope_models',
          sourceLabel: '魔搭 ModelScope',
          titleEn: '通义千问 Qwen3-Coder 开源编程大模型',
          rawSummaryEn: '',
          url: 'https://modelscope.cn/models/qwen/qwen3-short-desc',
          publishedAt: '2026-12-16T08:00:00Z',
          metricKind: 'likes',
          metricValue: 400,
          nativeDelta24h: 80,
          unitLabel: '♥',
          sourceEntry: { label: '魔搭', value: '400♥', raw_value: 400 },
        },
      ]),
      makeAdapter('benchmarks', 'Benchmarks', 'models-benchmarks', [
        {
          // Structured numeric change without rich prose -> templated, ZERO LLM call!
          canonicalId: 'bench:swebench:verified-2026-12-17',
          section: 'models-benchmarks',
          sourceId: 'benchmarks',
          sourceLabel: 'SWE-bench',
          titleEn: 'SWE-bench Verified: Model-X 74.2%',
          rawSummaryEn: '74.2%',
          url: 'https://www.swebench.com/',
          publishedAt: '2026-12-17T01:00:00Z',
          metricKind: 'benchmark',
          metricValue: 74.2,
          nativeDelta24h: 1,
          unitLabel: '%',
          badge: 'Top 5 刷新',
          isEventSource: true,
          eventPriorTier: 'tier1',
          sourceEntry: { label: 'SWE-bench', value: '74.2%' },
        },
      ]),
      makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', [
        {
          canonicalId: 'paper:2612.99999',
          section: 'papers',
          sourceId: 'hf_daily_papers',
          sourceLabel: 'HF Daily Papers',
          titleEn: 'Sparse KV-Cache Compression for Long Context Reasoning',
          rawSummaryEn: 'Novel sparse attention compression paper.',
          url: 'https://arxiv.org/abs/2612.99999',
          publishedAt: '2026-12-16T10:00:00Z',
          metricKind: 'upvotes',
          metricValue: 200,
          nativeDelta24h: 80,
          unitLabel: '▲',
          aiFilterRequired: false,
          sourceEntry: { label: 'HF Daily Papers', value: '200▲', raw_value: 200 },
        },
      ]),
      makeAdapter('hacker_news', 'Hacker News', 'community', [
        {
          canonicalId: 'community:hn:88801',
          section: 'community',
          sourceId: 'hacker_news',
          sourceLabel: 'Hacker News',
          titleEn: 'PostgreSQL 18 Vacuum Improvements Deep Dive',
          rawSummaryEn: 'Database storage engine internals discussion.',
          url: 'https://news.ycombinator.com/item?id=88801',
          publishedAt: '2026-12-16T12:00:00Z',
          metricKind: 'points',
          metricValue: 300,
          nativeDelta24h: 300,
          unitLabel: 'pts',
          aiFilterRequired: true,
          sourceEntry: { label: 'Hacker News', value: '300 pts', raw_value: 300 },
        },
      ]),
    ];

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: { GEMINI_API_KEY: 'gem-key' },
      adapters,
    });

    // Bypassed items NEVER sent to LLM!
    expect(sentToLlmIds).not.toContain('pkg:pypi:vllm');
    expect(sentToLlmIds).not.toContain('model:ms:qwen/qwen3-native-zh');
    expect(sentToLlmIds).not.toContain('bench:swebench:verified-2026-12-17');
    // Items that DID go to LLM
    expect(sentToLlmIds).toContain('model:ms:qwen/qwen3-short-desc');
    expect(sentToLlmIds).toContain('paper:2612.99999');
    expect(sentToLlmIds).toContain('community:hn:88801');

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    const byId = new Map(monthly.signals.map((s) => [s.id, s]));

    // 1. package-pulse has static Chinese desc_zh from sources.yaml
    expect(monthly.packages.pypi[0]!.desc_zh).toBe('高吞吐大模型推理服务引擎');

    // 2. Native Chinese complete item preserved exact Chinese title & summary with zero LLM call
    expect(byId.get('model:ms:qwen/qwen3-native-zh')).toMatchObject({
      title_zh: '通义千问 Qwen3-30B-A3B 开源混合专家大模型',
      translation_status: 'llm_ok',
    });

    // 3. Native Chinese short-desc item preserved original Chinese title (ignored LLM's rewrite) & gained LLM summary
    expect(byId.get('model:ms:qwen/qwen3-short-desc')).toMatchObject({
      title_zh: '通义千问 Qwen3-Coder 开源编程大模型',
      summary_zh: '通义千问开源推理模型，兼顾长上下文代码与数学任务表现。',
      translation_status: 'llm_ok',
    });

    // 4. Structured numeric benchmark was templated cleanly with zero LLM call
    const bench = byId.get('bench:swebench:verified-2026-12-17')!;
    expect(bench.translation_status).toBe('llm_ok');
    expect(bench.summary_zh).toContain('74.2%');

    // 5. One-way ai_filter protection:
    //    - Core AI paper KEPT despite LLM returning is_ai_related: false
    //    - General-tech HN post DROPPED when LLM returned is_ai_related: false
    expect(byId.has('paper:2612.99999')).toBe(true);
    expect(byId.has('community:hn:88801')).toBe(false);

    // 6. Verify strict local AI filter fallback when LLM is completely unavailable (zero secrets)
    const fallbackDir = makeTempDataDir();
    await runPipeline({
      dataDir: fallbackDir,
      configDir: CONFIG_DIR,
      httpClient: createStubHttpClient(() => ({ status: 404, ok: false, headers: {}, text: '' })),
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: {}, // Zero secrets -> L4 pending + local strict AI filter on ai_filter: true
      adapters: [
        makeAdapter('hacker_news', 'Hacker News', 'community', [
          {
            canonicalId: 'community:hn:99101',
            section: 'community',
            sourceId: 'hacker_news',
            sourceLabel: 'Hacker News',
            titleEn: 'AI Startup Raises $500M Series C at $10B Valuation',
            rawSummaryEn: 'Venture capital funding and executive hiring news.',
            url: 'https://news.ycombinator.com/item?id=99101',
            publishedAt: '2026-12-17T01:00:00Z',
            metricKind: 'points',
            metricValue: 200,
            nativeDelta24h: 200,
            unitLabel: 'pts',
            aiFilterRequired: true,
            sourceEntry: { label: 'Hacker News', value: '200 pts', raw_value: 200 },
          },
          {
            canonicalId: 'community:hn:99102',
            section: 'community',
            sourceId: 'hacker_news',
            sourceLabel: 'Hacker News',
            titleEn: 'Ask HN: Practical MCP server sandboxing patterns for coding agents',
            rawSummaryEn: 'Engineers share deterministic MCP isolation patterns.',
            url: 'https://news.ycombinator.com/item?id=99102',
            publishedAt: '2026-12-17T01:00:00Z',
            metricKind: 'points',
            metricValue: 210,
            nativeDelta24h: 210,
            unitLabel: 'pts',
            aiFilterRequired: true,
            sourceEntry: { label: 'Hacker News', value: '210 pts', raw_value: 210 },
          },
        ]),
      ],
    });

    const fallbackMonthly = JSON.parse(
      fs.readFileSync(path.join(fallbackDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(fallbackMonthly.signals.map((s) => s.id)).toEqual(['community:hn:99102']);
  });

  it('reuses 60-day sha256 content-hash cache with zero LLM calls when unchanged and llm_ok, re-translates on hash change, and prunes >60-day entries', async () => {
    const dataDir = makeTempDataDir();
    const llmSentPerRun: string[][] = [];

    const makeLlmClient = (runLabel: string) =>
      createStubHttpClient((req): HttpResponse => {
        if (req.url.includes('generativelanguage.googleapis.com')) {
          const body = JSON.parse(req.body ?? '{}') as {
            messages: Array<{ role: string; content: string }>;
          };
          const payload = JSON.parse(body.messages[1]!.content) as { items: Array<{ id: string }> };
          llmSentPerRun[llmSentPerRun.length - 1]!.push(...payload.items.map((x) => x.id));
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      items: payload.items.map((it) => ({
                        id: it.id,
                        is_ai_related: true,
                        title_zh: `${runLabel} 译题 ${it.id}`,
                        summary_zh: `${runLabel} 产出的中文核心看点。`,
                        tags_zh: ['推理优化'],
                      })),
                    }),
                  },
                },
              ],
            }),
          };
        }
        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      });

    // Seed pre-existing cache with one 61-day-old expired entry and one 59-day-old valid entry
    const cachePath = path.join(dataDir, 'state/translation-cache.json');
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        schema_version: 1,
        updated_at: '2026-12-16T06:17:00+08:00',
        entries: {
          'repo:old/expired-61d': {
            canonical_id: 'repo:old/expired-61d',
            content_hash: 'deadbeef',
            title_zh: '旧条目',
            summary_zh: '旧看点',
            tags: ['Agent'],
            translation_status: 'llm_ok',
            provider: 'gemini',
            translated_at: '2026-10-17T06:17:00+08:00',
            last_used_at: '2026-10-17',
          },
          'repo:recent/valid-59d': {
            canonical_id: 'repo:recent/valid-59d',
            content_hash: 'cafebabe',
            title_zh: '仍有效条目',
            summary_zh: '有效看点',
            tags: ['Agent'],
            translation_status: 'llm_ok',
            provider: 'gemini',
            translated_at: '2026-10-19T06:17:00+08:00',
            last_used_at: '2026-10-19',
          },
        },
      }),
    );

    // Day 1 (2026-12-17): translate 2 signals
    llmSentPerRun.push([]);
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: makeLlmClient('Day1'),
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: { GEMINI_API_KEY: 'gem-key' },
      adapters: [
        makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', [
          makePaperItem(1, 150, 'Original abstract for paper 1.'),
          makePaperItem(2, 120, 'Original abstract for paper 2.'),
        ]),
      ],
    });
    expect(llmSentPerRun[0]!.sort()).toEqual(['paper:2612.00001', 'paper:2612.00002']);

    // Verify 61-day entry pruned, 59-day entry retained, and sha256 hashes stored
    const cacheAfterDay1 = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as {
      entries: Record<string, { content_hash: string; translation_status: string }>;
    };
    expect(cacheAfterDay1.entries['repo:old/expired-61d']).toBeUndefined();
    expect(cacheAfterDay1.entries['repo:recent/valid-59d']).toBeDefined();
    expect(cacheAfterDay1.entries['paper:2612.00001']?.content_hash).toMatch(/^[a-f0-9]{64}$/);

    // Day 2 (2026-12-18):
    // - paper 1 content UNCHANGED (only upvotes grew!) -> 0 LLM calls, cached Day1 title reused!
    // - paper 2 abstract UPDATED -> content_hash changed -> re-translated on Day2!
    llmSentPerRun.push([]);
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: makeLlmClient('Day2'),
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      env: { GEMINI_API_KEY: 'gem-key' },
      adapters: [
        makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', [
          makePaperItem(1, 210, 'Original abstract for paper 1.'),
          makePaperItem(2, 160, 'Revised abstract with new benchmark numbers for paper 2.'),
        ]),
      ],
    });

    expect(llmSentPerRun[1]).toEqual(['paper:2612.00002']);

    const monthlyDay2 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    const p1 = monthlyDay2.signals.find((s) => s.id === 'paper:2612.00001')!;
    const p2 = monthlyDay2.signals.find((s) => s.id === 'paper:2612.00002')!;
    expect(p1.title_zh).toBe('Day1 译题 paper:2612.00001');
    expect(p2.title_zh).toBe('Day2 译题 paper:2612.00002');
  });

  it('orders next-day backfill after current-day fresh items with a 50/day cap, supports mode=backfill-only, and enforces the 3-day cross-month grace backfill boundary (immutable on Day 4+)', async () => {
    const dataDir = makeTempDataDir();

    // 1. Day 1 (2026-12-30): Ingest 58 papers with ZERO LLM secrets -> all 58 become `pending`
    const dec30Papers = Array.from({ length: 58 }, (_, i) =>
      makePaperItem(i + 1, 10 + i * 5, `December 30 paper ${i + 1} abstract.`),
    );

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createStubHttpClient(() => ({ status: 404, ok: false, headers: {}, text: '' })),
      clock: createFixedClock('2026-12-30T06:17:00+08:00'),
      env: {}, // Zero secrets -> all pending
      adapters: [makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', dec30Papers)],
    });

    const dec30Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(dec30Monthly.signals.every((s) => s.translation_status === 'pending')).toBe(true);

    // 2. Day 2 (2026-12-31): 3 NEW fresh papers + LLM key restored!
    //    Must translate the 3 fresh papers FIRST, then AT MOST 50 historical backfill papers (leaving 8 still pending in 2026-12!).
    const dec31Order: string[] = [];
    const okLlmClient = (prefix: string) =>
      createStubHttpClient((req): HttpResponse => {
        if (req.url.includes('generativelanguage.googleapis.com')) {
          const body = JSON.parse(req.body ?? '{}') as {
            messages: Array<{ role: string; content: string }>;
          };
          const payload = JSON.parse(body.messages[1]!.content) as { items: Array<{ id: string }> };
          if (prefix === 'Dec31') {
            dec31Order.push(...payload.items.map((x) => x.id));
          }
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      items: payload.items.map((it) => ({
                        id: it.id,
                        is_ai_related: true,
                        title_zh: `${prefix} 补译 ${it.id}`,
                        summary_zh: `${prefix} 成功补译的论文核心看点。`,
                        tags_zh: ['架构与算法'],
                      })),
                    }),
                  },
                },
              ],
            }),
          };
        }
        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      });

    const dec31FreshPapers = [
      makePaperItem(101, 250, 'Brand new Dec 31 fresh paper 101.'),
      makePaperItem(102, 240, 'Brand new Dec 31 fresh paper 102.'),
      makePaperItem(103, 230, 'Brand new Dec 31 fresh paper 103.'),
    ];

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: okLlmClient('Dec31'),
      clock: createFixedClock('2026-12-31T06:17:00+08:00'),
      env: { GEMINI_API_KEY: 'gem-key' },
      adapters: [makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', dec31FreshPapers)],
    });

    // Fresh 3 items MUST be first in the translation queue, followed by exactly 50 backfill items = 53 total
    expect(dec31Order.slice(0, 3)).toEqual([
      'paper:2612.00101',
      'paper:2612.00102',
      'paper:2612.00103',
    ]);
    expect(dec31Order).toHaveLength(53);

    // Of the 61 total papers in Dec 2026 rollup (top 60 published in 2026-12.json),
    // 53 are now llm_ok and 8 lowest-score historical ones remain pending (7 of those in Top 60)
    const dec31Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    const dec31Pending = dec31Monthly.signals.filter((s) => s.translation_status === 'pending');
    expect(dec31Pending).toHaveLength(7);

    // 3. Cross-month Day 2 (2027-01-02, within 3-day grace window!) in mode: 'backfill-only':
    //    Backfills the remaining 7 pending signals inside the just-frozen 2026-12 archive!
    //    (First seed 2 of them with a separate pending test? Wait: let's test Day 2 grace backfill
    //     on 2026-12, AND also test Day 4 immutability on a fresh archive!)
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      mode: 'backfill-only',
      httpClient: okLlmClient('Jan02Grace'),
      clock: createFixedClock('2027-01-02T06:17:00+08:00'),
      env: { GEMINI_API_KEY: 'gem-key' },
    });

    const gracePatchedDec = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    // Frozen flag preserved AND all 7 remaining pending signals in 2026-12 upgraded to llm_ok!
    expect(gracePatchedDec.frozen).toBe(true);
    expect(gracePatchedDec.signals.every((s) => s.translation_status === 'llm_ok')).toBe(true);
    expect(
      gracePatchedDec.signals.filter((s) => s.title_zh.startsWith('Jan02Grace 补译')),
    ).toHaveLength(7);

    // 4. Cross-month Day 4 (2027-01-04, AFTER 3-day grace window closes!):
    //    Seed a separate workspace where 2026-12 is frozen with pending items; Day 4 MUST NOT touch 2026-12!
    const day4Dir = makeTempDataDir();
    await runPipeline({
      dataDir: day4Dir,
      configDir: CONFIG_DIR,
      httpClient: createStubHttpClient(() => ({ status: 404, ok: false, headers: {}, text: '' })),
      clock: createFixedClock('2026-12-31T06:17:00+08:00'),
      env: {}, // All pending
      adapters: [
        makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', [
          makePaperItem(1, 100, 'Dec 31 pending paper.'),
        ]),
      ],
    });

    // Freeze 2026-12 on Jan 1 with no secrets, then run Jan 4 WITH Gemini key
    await runPipeline({
      dataDir: day4Dir,
      configDir: CONFIG_DIR,
      httpClient: createStubHttpClient(() => ({ status: 404, ok: false, headers: {}, text: '' })),
      clock: createFixedClock('2027-01-01T06:17:00+08:00'),
      env: {},
      adapters: [
        makeAdapter('hf_daily_papers', 'HF Daily Papers', 'papers', [
          makePaperItem(201, 120, 'Jan 1 paper.'),
        ]),
      ],
    });

    const frozenDecBeforeDay4 = fs.readFileSync(
      path.join(day4Dir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    expect(JSON.parse(frozenDecBeforeDay4).frozen).toBe(true);
    expect(JSON.parse(frozenDecBeforeDay4).signals[0].translation_status).toBe('pending');

    await runPipeline({
      dataDir: day4Dir,
      configDir: CONFIG_DIR,
      mode: 'backfill-only',
      httpClient: okLlmClient('Jan04TooLate'),
      clock: createFixedClock('2027-01-04T06:17:00+08:00'),
      env: { GEMINI_API_KEY: 'gem-key' },
    });

    // Prior month 2026-12 MUST remain byte-for-byte immutable on Day 4+!
    const frozenDecAfterDay4 = fs.readFileSync(
      path.join(day4Dir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    expect(frozenDecAfterDay4).toBe(frozenDecBeforeDay4);

    // Meanwhile current month 2027-01 WAS backfilled normally on Day 4!
    const janMonthly = JSON.parse(
      fs.readFileSync(path.join(day4Dir, 'editions/monthly/2027-01.json'), 'utf-8'),
    ) as Edition;
    expect(janMonthly.signals[0]!.translation_status).toBe('llm_ok');
    expect(janMonthly.signals[0]!.title_zh).toBe('Jan04TooLate 补译 paper:2612.00201');
  });
});
