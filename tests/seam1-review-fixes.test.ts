import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCreatorsLabsAdapter, creatorsLabsAdapter } from '@pipeline/adapters/creators-labs';
import { packagePulseAdapter } from '@pipeline/adapters/package-pulse';
import { modelScopeModelsAdapter } from '@pipeline/adapters/modelscope-models';
import { modelScopeStudiosDatasetsAdapter } from '@pipeline/adapters/modelscope-studios-datasets';
import { arxivRssAdapter } from '@pipeline/adapters/arxiv-rss';
import { hackerNewsAdapter } from '@pipeline/adapters/community';
import { benchmarksAdapter } from '@pipeline/adapters/benchmarks';
import { githubSearchAdapter } from '@pipeline/adapters/github-search';
import { loadCreatorsConfig } from '@pipeline/config-loader';
import { createFetchHttpClient } from '@pipeline/http';
import { backfillYouTubeChannelIds } from '../scripts/resolve-youtube-channels';
import { runPipeline, runSingleSourceDryRun } from '@pipeline/run-pipeline';
import { createFixedClock as createSeamClock, noopSleep } from './helpers/pipeline-seam';
import type { Clock, HttpClient, HttpRequest, HttpResponse, SourceAdapter } from '@pipeline/types';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CONFIG_DIR = path.join(ROOT_DIR, 'config');
const RAW_DIR = path.join(ROOT_DIR, 'fixtures/raw');

function createFixedClock(isoString: string): Clock {
  return { now: () => new Date(isoString) };
}

describe('Seam 1 (Review Fixes): Timeout budgets, AbortSignal & Seam discipline', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-fix-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes an AbortSignal into AdapterContext and HttpRequest, aborting timed-out attempts cleanly without leaking retries', async () => {
    const dataDir = makeTempDir();
    const observedAdapterSignals: Array<AbortSignal | undefined> = [];
    const observedReqSignals: Array<AbortSignal | undefined> = [];
    let leakedAfterAbort = false;

    const hangingHttpClient: HttpClient = {
      async request(req: HttpRequest): Promise<HttpResponse> {
        observedReqSignals.push(req.signal);
        return new Promise<HttpResponse>((resolve, reject) => {
          const timer = setTimeout(() => {
            leakedAfterAbort = true;
            resolve({ status: 200, ok: true, headers: {}, text: 'late' });
          }, 250);
          req.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('aborted by signal'));
            },
            { once: true },
          );
        });
      },
    };

    const slowAdapter: SourceAdapter = {
      id: 'slow_src',
      name: 'Slow Source',
      section: 'open-source',
      async fetch(ctx) {
        observedAdapterSignals.push(ctx.signal);
        await ctx.httpClient.request({ url: 'https://example.com/slow', method: 'GET' });
        return [];
      },
    };

    const okAdapter: SourceAdapter = {
      id: 'ok_src',
      name: 'OK Source',
      section: 'open-source',
      async fetch() {
        return [];
      },
    };

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      httpClient: hangingHttpClient,
      adapters: [slowAdapter, okAdapter],
      sourceTimeoutMs: 35,
      sourceMaxRetries: 1,
      sleep: async () => {},
      env: {},
    });

    expect(result.aborted).toBe(false);
    expect(observedAdapterSignals).toHaveLength(2);
    expect(observedAdapterSignals[0]).toBeInstanceOf(AbortSignal);
    expect(observedAdapterSignals[0]?.aborted).toBe(true);
    expect(observedAdapterSignals[1]?.aborted).toBe(true);
    expect(observedReqSignals[0]).toBeInstanceOf(AbortSignal);
    expect(observedReqSignals[0]?.aborted).toBe(true);

    // Wait briefly to ensure no leaked timer resolved after abort
    await new Promise((r) => setTimeout(r, 60));
    expect(leakedAfterAbort).toBe(false);
  });

  it('createFetchHttpClient honors req.signal and aborts immediately without retrying', async () => {
    let fetchCalls = 0;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      fetchCalls += 1;
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = createFetchHttpClient(2);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('caller cancelled')), 20);

    await expect(
      client.request({
        url: 'https://example.com/abort-test',
        method: 'GET',
        timeoutMs: 15_000,
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    expect(fetchCalls).toBe(1);
  });

  it('declares multi-request wall-clock timeoutMs budgets on multi-request adapters and uses <=10s primary timeout on ModelScope .ai before .cn fallback', async () => {
    expect(creatorsLabsAdapter.timeoutMs).toBeGreaterThanOrEqual(120_000);
    expect(packagePulseAdapter.timeoutMs).toBeGreaterThanOrEqual(60_000);
    expect(hackerNewsAdapter.timeoutMs).toBeGreaterThanOrEqual(60_000);
    expect(modelScopeModelsAdapter.timeoutMs).toBeGreaterThanOrEqual(30_000);
    expect(modelScopeStudiosDatasetsAdapter.timeoutMs).toBeGreaterThanOrEqual(30_000);
    expect(arxivRssAdapter.timeoutMs).toBeGreaterThanOrEqual(30_000);
    expect(benchmarksAdapter.timeoutMs).toBeGreaterThanOrEqual(30_000);
    expect(githubSearchAdapter.timeoutMs).toBeGreaterThanOrEqual(30_000);

    // Verify ModelScope primary .ai request uses <= 10_000ms timeout before falling back to .cn
    const dataDir = makeTempDir();
    const recordedTimeouts: Array<{ url: string; timeoutMs?: number }> = [];
    const msFixture = fs.readFileSync(path.join(RAW_DIR, 'modelscope-models.json'), 'utf-8');

    const res = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [modelScopeModelsAdapter],
      sleep: async () => {},
      env: {},
      httpClient: {
        async request(req) {
          recordedTimeouts.push({ url: req.url, timeoutMs: req.timeoutMs });
          if (req.url.startsWith('https://modelscope.ai/')) {
            throw new Error('simulated .ai timeout');
          }
          return { status: 200, ok: true, headers: {}, text: msFixture };
        },
      },
    });

    expect(res.aborted).toBe(false);
    const aiReq = recordedTimeouts.find((r) => r.url.startsWith('https://modelscope.ai/'));
    const cnReq = recordedTimeouts.find((r) => r.url.startsWith('https://modelscope.cn/'));
    expect(aiReq?.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(cnReq).toBeDefined();
  });

  it('creators_labs paces YouTube requests via ctx.sleep (no VITEST env shortcut)', async () => {
    const dataDir = makeTempDir();
    const sleepCalls: number[] = [];
    const ytXml = fs.readFileSync(path.join(RAW_DIR, 'youtube-uulf-mattpocock.xml'), 'utf-8');

    const adapter = createCreatorsLabsAdapter();
    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [adapter],
      env: {},
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      httpClient: {
        async request(req) {
          if (req.url.includes('youtube.com/feeds/videos.xml')) {
            return { status: 200, ok: true, headers: {}, text: ytXml };
          }
          return { status: 404, ok: false, headers: {}, text: 'Not Found' };
        },
      },
    });

    expect(result.aborted).toBe(false);
    // Multiple YouTube channels in config/creators.yaml -> ctx.sleep invoked with default 2200ms pacing even under Vitest!
    expect(sleepCalls.filter((ms) => ms === 2200).length).toBeGreaterThanOrEqual(5);
  });
});

describe('Seam 1 (Review Fixes): Cursor Changelog deduplication, Bluesky handle IDs & case-insensitive canonical IDs', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-fix-canon-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps cursor-changelog out of config/creators.yaml and does not route cursor.com/changelog links into a removed releases section', async () => {
    const creatorsCfg = loadCreatorsConfig(CONFIG_DIR);
    expect(creatorsCfg.creators.some((c) => c.id === 'cursor-changelog')).toBe(false);

    const dataDir = makeTempDir();
    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [hackerNewsAdapter],
      sleep: async () => {},
      env: {},
      httpClient: {
        async request(req) {
          if (req.url.startsWith('https://hn.algolia.com/api/v1/search?')) {
            return {
              status: 200,
              ok: true,
              headers: {},
              text: JSON.stringify({
                hits: [
                  {
                    objectID: '900101',
                    title: 'Cursor 2.4 Background Agent Sandboxing',
                    url: 'https://cursor.com/changelog#2-4',
                    points: 320,
                    num_comments: 140,
                    created_at: '2026-12-16T20:00:00Z',
                  },
                ],
              }),
            };
          }
          if (req.url.startsWith('https://hn.algolia.com/api/v1/search_by_date?')) {
            return { status: 200, ok: true, headers: {}, text: JSON.stringify({ hits: [] }) };
          }
          return { status: 404, ok: false, headers: {}, text: 'Not Found' };
        },
      },
    });

    expect(result.aborted).toBe(false);
    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(monthly.signals.some((s: { section: string }) => s.section === 'releases')).toBe(false);
    expect(monthly.signals.find((s: { id: string }) => s.id === 'community:hn:900101')?.section).toBe('community');
  });

  it('aligns Bluesky canonical IDs to lowercase handle/rkey across creators_labs and HN URLs and lowercases model/space/dataset/bsky IDs', async () => {
    const dataDir = makeTempDir();
    const bskyFeed = JSON.stringify({
      feed: [
        {
          post: {
            uri: 'at://did:plc:simonwillison123/app.bsky.feed.post/3Lxyz789',
            author: { did: 'did:plc:simonwillison123', handle: 'SimonWillison.net' },
            record: {
              text: 'Detailed AI agent sandboxing patterns with SQLite and MCP tools.',
              createdAt: '2026-12-16T14:00:00Z',
            },
            likeCount: 120,
            repostCount: 35,
          },
        },
      ],
    });

    const mixedCaseModelAdapter: SourceAdapter = {
      id: 'huggingface_models',
      name: 'HF Models',
      section: 'models-benchmarks',
      async fetch() {
        return [
          {
            canonicalId: 'model:hf:DeepSeek-AI/DeepSeek-V4.1',
            section: 'models-benchmarks',
            sourceId: 'huggingface_models',
            sourceLabel: 'HuggingFace',
            titleEn: 'DeepSeek-AI/DeepSeek-V4.1',
            rawSummaryEn: 'Open weight reasoning model.',
            url: 'https://huggingface.co/DeepSeek-AI/DeepSeek-V4.1',
            publishedAt: '2026-12-15T00:00:00Z',
            metricKind: 'likes',
            metricValue: 1200,
            nativeDelta24h: 300,
            unitLabel: '♥',
            sourceEntry: {
              label: 'HuggingFace',
              value: '1,200♥',
              url: 'https://huggingface.co/DeepSeek-AI/DeepSeek-V4.1',
              raw_value: 1200,
            },
          },
          {
            canonicalId: 'space:ms:Baidu/Unlimited-SVG',
            section: 'spaces-datasets',
            sourceId: 'modelscope_studios_datasets',
            sourceLabel: '魔搭创空间',
            titleEn: 'Baidu/Unlimited-SVG',
            rawSummaryEn: 'SVG generation studio.',
            url: 'https://modelscope.cn/studios/Baidu/Unlimited-SVG',
            publishedAt: '2026-12-15T00:00:00Z',
            metricKind: 'stars',
            metricValue: 400,
            nativeDelta24h: 50,
            unitLabel: '★',
            sourceEntry: {
              label: '魔搭创空间',
              value: '400★',
              url: 'https://modelscope.cn/studios/Baidu/Unlimited-SVG',
              raw_value: 400,
            },
          },
          {
            canonicalId: 'dataset:ms:Open-R1/Chinese-Math-RLVR',
            section: 'spaces-datasets',
            sourceId: 'modelscope_studios_datasets',
            sourceLabel: '魔搭数据集',
            titleEn: 'Open-R1/Chinese-Math-RLVR',
            rawSummaryEn: 'Math RLVR dataset.',
            url: 'https://modelscope.cn/datasets/Open-R1/Chinese-Math-RLVR',
            publishedAt: '2026-12-15T00:00:00Z',
            metricKind: 'likes',
            metricValue: 200,
            nativeDelta24h: 40,
            unitLabel: '♥',
            sourceEntry: {
              label: '魔搭数据集',
              value: '200♥',
              url: 'https://modelscope.cn/datasets/Open-R1/Chinese-Math-RLVR',
              raw_value: 200,
            },
          },
        ];
      },
    };

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [creatorsLabsAdapter, mixedCaseModelAdapter, hackerNewsAdapter],
      sleep: async () => {},
      env: {},
      httpClient: {
        async request(req) {
          if (req.url.includes('actor=simonwillison.net')) {
            return { status: 200, ok: true, headers: {}, text: bskyFeed };
          }
          if (req.url.startsWith('https://hn.algolia.com/api/v1/search?')) {
            return {
              status: 200,
              ok: true,
              headers: {},
              text: JSON.stringify({
                hits: [
                  {
                    objectID: '900201',
                    title: 'Simon Willison on AI agent sandboxing (Bluesky)',
                    url: 'https://bsky.app/profile/simonwillison.net/post/3Lxyz789',
                    points: 245,
                    num_comments: 80,
                    created_at: '2026-12-16T18:00:00Z',
                  },
                  {
                    objectID: '900202',
                    title: 'DeepSeek-V4.1 weights released on HuggingFace',
                    url: 'https://huggingface.co/deepseek-ai/deepseek-v4.1',
                    points: 510,
                    num_comments: 210,
                    created_at: '2026-12-16T18:30:00Z',
                  },
                ],
              }),
            };
          }
          if (req.url.startsWith('https://hn.algolia.com/api/v1/search_by_date?')) {
            return { status: 200, ok: true, headers: {}, text: JSON.stringify({ hits: [] }) };
          }
          return { status: 404, ok: false, headers: {}, text: 'Not Found' };
        },
      },
    });

    expect(result.aborted).toBe(false);
    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );

    const bskySignals = monthly.signals.filter((s: { id: string }) => s.id.startsWith('bsky:'));
    expect(bskySignals).toHaveLength(1);
    expect(bskySignals[0].id).toBe('bsky:simonwillison.net/3lxyz789');
    expect(bskySignals[0].co_sources).toContain('HN +245');

    const modelSignals = monthly.signals.filter((s: { id: string }) => s.id.startsWith('model:hf:'));
    expect(modelSignals).toHaveLength(1);
    expect(modelSignals[0].id).toBe('model:hf:deepseek-ai/deepseek-v4.1');
    expect(modelSignals[0].co_sources).toContain('HN +510');

    expect(monthly.signals.some((s: { id: string }) => s.id === 'space:ms:baidu/unlimited-svg')).toBe(true);
    expect(
      monthly.signals.some((s: { id: string }) => s.id === 'dataset:ms:open-r1/chinese-math-rlvr'),
    ).toBe(true);
  });
});

describe('Seam 1 (Review Fixes): Cross-day primary-source & metric-kind transitions in rollup', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-fix-rollup-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('upgrades primary_source_id from HN to GitHub Trending and re-anchors baseline/delta without subtracting stars minus HN points', async () => {
    const dataDir = makeTempDir();

    const day1HnOnly: SourceAdapter = {
      id: 'hacker_news',
      name: 'Hacker News',
      section: 'community',
      async fetch() {
        return [
          {
            canonicalId: 'community:hn:88001',
            section: 'community',
            sourceId: 'hacker_news',
            sourceLabel: 'Hacker News',
            titleEn: 'org/upgraded-agent — Fast coding agent runtime',
            rawSummaryEn: 'HN discussion about upgraded-agent.',
            url: 'https://news.ycombinator.com/item?id=88001',
            targetUrl: 'https://github.com/org/upgraded-agent',
            publishedAt: '2025-01-15T00:00:00Z',
            metricKind: 'points',
            metricValue: 300,
            nativeDelta24h: 300,
            unitLabel: 'pts',
            sourceEntry: {
              label: 'Hacker News',
              value: '300 pts',
              url: 'https://news.ycombinator.com/item?id=88001',
              raw_value: 300,
            },
          },
        ];
      },
    };

    const day2GithubTrending: SourceAdapter = {
      id: 'github_trending',
      name: 'GitHub Trending',
      section: 'open-source',
      async fetch() {
        return [
          {
            canonicalId: 'repo:org/upgraded-agent',
            section: 'open-source',
            sourceId: 'github_trending',
            sourceLabel: 'GitHub Trending',
            titleEn: 'org/upgraded-agent — Fast coding agent runtime',
            rawSummaryEn: 'Fast coding agent runtime in Rust.',
            url: 'https://github.com/org/upgraded-agent',
            publishedAt: '2025-01-15T00:00:00Z',
            metricKind: 'stars',
            metricValue: 15_000,
            nativeDelta24h: 450,
            unitLabel: '★',
            sourceEntry: {
              label: 'GitHub Trending',
              value: '15,000★',
              delta: '+450',
              url: 'https://github.com/org/upgraded-agent',
              raw_value: 15_000,
              raw_delta: 450,
            },
          },
        ];
      },
    };

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-10T06:17:00+08:00'),
      adapters: [day1HnOnly],
      sleep: async () => {},
      env: {},
    });

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-11T06:17:00+08:00'),
      adapters: [day2GithubTrending],
      sleep: async () => {},
      env: {},
    });

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const sig = monthly.signals.find((s: { id: string }) => s.id === 'repo:org/upgraded-agent');
    expect(sig).toBeDefined();
    expect(sig.primary_metric).toMatchObject({
      source: 'GitHub Trending',
      kind: 'stars',
      unit_label: '★',
      baseline: 14_550,
      current: 15_000,
      delta_24h: 450,
      delta_month: 450,
    });
    expect(sig.co_sources).toContain('HN +300');
  });

  it('preserves primary carrier metric when a lower-priority secondary source arrives on a later day and re-anchors cleanly on incompatible metric_kind switches (downloads -> stars)', async () => {
    const dataDir = makeTempDir();

    const day1Adapter: SourceAdapter = {
      id: 'github_trending',
      name: 'GitHub Trending',
      section: 'open-source',
      async fetch() {
        return [
          {
            canonicalId: 'repo:org/primary-kept',
            section: 'open-source',
            sourceId: 'github_trending',
            sourceLabel: 'GitHub Trending',
            titleEn: 'org/primary-kept — LLM inference CUDA kernel library',
            rawSummaryEn: 'Fast LLM inference CUDA kernel library.',
            url: 'https://github.com/org/primary-kept',
            publishedAt: '2025-05-01T00:00:00Z',
            metricKind: 'stars',
            metricValue: 5000,
            nativeDelta24h: 200,
            unitLabel: '★',
            sourceEntry: {
              label: 'GitHub Trending',
              value: '5,000★',
              url: 'https://github.com/org/primary-kept',
              raw_value: 5000,
            },
          },
        ];
      },
    };

    const day1MsAdapter: SourceAdapter = {
      id: 'modelscope_models',
      name: '魔搭 ModelScope Models',
      section: 'models-benchmarks',
      async fetch() {
        return [
          {
            canonicalId: 'model:ms:org/metric-switch-model',
            section: 'models-benchmarks',
            sourceId: 'modelscope_models',
            sourceLabel: '魔搭 ModelScope',
            titleEn: 'org/metric-switch-model',
            rawSummaryEn: 'New ModelScope model initially measured by downloads.',
            url: 'https://modelscope.cn/models/org/metric-switch-model',
            publishedAt: '2026-12-09T00:00:00Z',
            metricKind: 'downloads',
            metricValue: 5000,
            nativeDelta24h: 0,
            unitLabel: '下载',
            sourceEntry: {
              label: '魔搭',
              value: '5,000 下载',
              url: 'https://modelscope.cn/models/org/metric-switch-model',
              raw_value: 5000,
            },
          },
        ];
      },
    };

    const day2HnAdapter: SourceAdapter = {
      id: 'hacker_news',
      name: 'Hacker News',
      section: 'community',
      async fetch() {
        return [
          {
            canonicalId: 'community:hn:88002',
            section: 'community',
            sourceId: 'hacker_news',
            sourceLabel: 'Hacker News',
            titleEn: 'org/primary-kept discussed on HN',
            rawSummaryEn: 'HN discussion.',
            url: 'https://news.ycombinator.com/item?id=88002',
            targetUrl: 'https://github.com/org/primary-kept',
            publishedAt: '2026-12-11T00:00:00Z',
            metricKind: 'points',
            metricValue: 350,
            nativeDelta24h: 350,
            unitLabel: 'pts',
            sourceEntry: {
              label: 'Hacker News',
              value: '350 pts',
              url: 'https://news.ycombinator.com/item?id=88002',
              raw_value: 350,
            },
          },
        ];
      },
    };

    const day2MsAdapter: SourceAdapter = {
      id: 'modelscope_models',
      name: '魔搭 ModelScope Models',
      section: 'models-benchmarks',
      async fetch() {
        return [
          {
            canonicalId: 'model:ms:org/metric-switch-model',
            section: 'models-benchmarks',
            sourceId: 'modelscope_models',
            sourceLabel: '魔搭 ModelScope',
            titleEn: 'org/metric-switch-model',
            rawSummaryEn: 'ModelScope model now has stars.',
            url: 'https://modelscope.cn/models/org/metric-switch-model',
            publishedAt: '2026-12-09T00:00:00Z',
            metricKind: 'stars',
            metricValue: 42,
            nativeDelta24h: 0,
            unitLabel: '★',
            sourceEntry: {
              label: '魔搭',
              value: '42★',
              url: 'https://modelscope.cn/models/org/metric-switch-model',
              raw_value: 42,
            },
          },
        ];
      },
    };

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-10T06:17:00+08:00'),
      adapters: [day1Adapter, day1MsAdapter],
      sleep: async () => {},
      env: {},
    });

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-11T06:17:00+08:00'),
      adapters: [day2HnAdapter, day2MsAdapter],
      sleep: async () => {},
      env: {},
    });

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );

    const kept = monthly.signals.find((s: { id: string }) => s.id === 'repo:org/primary-kept');
    expect(kept.primary_metric).toMatchObject({
      source: 'GitHub Trending',
      kind: 'stars',
      unit_label: '★',
      baseline: 4800,
      current: 5000,
      delta_month: 200,
    });
    expect(kept.co_sources).toContain('HN +350');

    const switched = monthly.signals.find(
      (s: { id: string }) => s.id === 'model:ms:org/metric-switch-model',
    );
    expect(switched.primary_metric).toMatchObject({
      kind: 'stars',
      unit_label: '★',
      baseline: 0,
      current: 42,
      delta_24h: 42,
      delta_month: 42,
    });
  });
});

describe('Seam 1 (Review Fixes): Same-day idempotent monthly rollup re-runs without cooldown/daily artifacts', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-fix-idem-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accumulates multi-day deltas accurately across Day-1 delta=0 incumbents and remains idempotent on same-day full re-runs without creating cooldown state', async () => {
    const dataDir = makeTempDir();

    const makeAdapter = (zeroIncumbentStars: number, surgingStars: number, surgingNativeDelta: number): SourceAdapter => ({
      id: 'github_search',
      name: 'GitHub AI Search',
      section: 'open-source',
      async fetch() {
        return [
          {
            canonicalId: 'repo:org/zero-day1-incumbent',
            section: 'open-source',
            sourceId: 'github_search',
            sourceLabel: 'GitHub AI Search',
            titleEn: 'org/zero-day1-incumbent — LLM inference engine',
            rawSummaryEn: 'Established LLM inference engine.',
            url: 'https://github.com/org/zero-day1-incumbent',
            publishedAt: '2024-06-01T00:00:00Z',
            metricKind: 'stars',
            metricValue: zeroIncumbentStars,
            nativeDelta24h: 0,
            unitLabel: '★',
            sourceEntry: {
              label: 'GitHub AI Search',
              value: `${zeroIncumbentStars}★`,
              url: 'https://github.com/org/zero-day1-incumbent',
              raw_value: zeroIncumbentStars,
            },
          },
          {
            canonicalId: 'repo:org/surging-agent',
            section: 'open-source',
            sourceId: 'github_search',
            sourceLabel: 'GitHub AI Search',
            titleEn: 'org/surging-agent — Autonomous coding agent',
            rawSummaryEn: 'Autonomous coding agent.',
            url: 'https://github.com/org/surging-agent',
            publishedAt: '2025-02-01T00:00:00Z',
            metricKind: 'stars',
            metricValue: surgingStars,
            nativeDelta24h: surgingNativeDelta,
            unitLabel: '★',
            sourceEntry: {
              label: 'GitHub AI Search',
              value: `${surgingStars}★`,
              url: 'https://github.com/org/surging-agent',
              raw_value: surgingStars,
            },
          },
        ];
      },
    });

    // Day 1: zero-day1-incumbent has delta_24h = 0; surging-agent has delta_24h = 100
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-10T06:17:00+08:00'),
      adapters: [makeAdapter(5000, 1000, 100)],
      sleep: async () => {},
      env: {},
    });

    // Day 2 Run 1: zero-day1-incumbent gains +300 stars; surging-agent gains +200 stars (total monthly +300)
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-11T06:17:00+08:00'),
      adapters: [makeAdapter(5300, 1200, 200)],
      sleep: async () => {},
      env: {},
    });

    const day2Run1 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(day2Run1.signals.find((s: { id: string }) => s.id === 'repo:org/zero-day1-incumbent')).toMatchObject({
      primary_metric: { baseline: 5000, current: 5300, delta_month: 300 },
    });
    expect(day2Run1.signals.find((s: { id: string }) => s.id === 'repo:org/surging-agent')).toMatchObject({
      primary_metric: { baseline: 900, current: 1200, delta_month: 300 },
    });

    // Day 2 Run 2 (same-day idempotent re-run): monthly deltas stay exact and no cooldown/daily files exist
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-11T14:30:00+08:00'),
      adapters: [makeAdapter(5300, 1200, 200)],
      sleep: async () => {},
      env: {},
    });

    const day2Run2 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(day2Run2.signals.find((s: { id: string }) => s.id === 'repo:org/zero-day1-incumbent')).toMatchObject({
      primary_metric: { baseline: 5000, current: 5300, delta_month: 300 },
    });
    expect(fs.existsSync(path.join(dataDir, 'state/cooldowns.json'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'editions/daily'))).toBe(false);
  });
});

describe('Seam 1 (Review Fixes): Benchmarks same-rank wording & GitHub Releases REST duplicate-tag suppression', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-fix-minor-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('formats same-rank benchmark score improvement as 蝉联第 X 名（得分由 A 升至 B）instead of 排名由第 1 名升至第 1 名', async () => {
    const dataDir = makeTempDir();
    let day = 1;

    const httpClient: HttpClient = {
      async request(req) {
        if (req.url.includes('leaderboards.json')) {
          const score = day === 1 ? 70.2 : 72.8;
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              leaderboards: [
                {
                  name: 'Verified',
                  results: [
                    { name: 'Claude-4.5-Opus', resolved: score, date: '2026-12-10', oss: false },
                    { name: 'GPT-5.2', resolved: 68.0, date: '2026-12-09', oss: false },
                  ],
                },
              ],
            }),
          };
        }
        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      },
    };

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-10T06:17:00+08:00'),
      adapters: [benchmarksAdapter],
      httpClient,
      sleep: async () => {},
      env: {},
    });

    day = 2;
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-11T06:17:00+08:00'),
      adapters: [benchmarksAdapter],
      httpClient,
      sleep: async () => {},
      env: {},
    });

    const monthly2 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const sig = monthly2.signals.find(
      (s: { id: string }) => s.id.startsWith('bench:swebench:') && s.id.endsWith('2026-12-11'),
    );
    expect(sig).toBeDefined();
    expect(sig.summary_zh).toContain('蝉联第 1 名（得分由 70.2% 升至 72.8%');
    expect(sig.summary_zh).not.toContain('排名由第 1 名升至第 1 名');
  });

  it('tolerantly strips legacy releases entries from existing index, prior monthly edition, and monthly rollup during runPipeline without crashing', async () => {
    const dataDir = makeTempDir('jomo-legacy-releases-');
    fs.mkdirSync(path.join(dataDir, 'editions/monthly'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'state/monthly-rollup'), { recursive: true });

    // Seed legacy index.json containing releases section_counts and source_health
    fs.writeFileSync(
      path.join(dataDir, 'editions/index.json'),
      JSON.stringify({
        schema_version: 1,
        updated_at: '2026-12-16T06:20:00+08:00',
        latest_month: '2026-12',
        months: [
          {
            period: '2026-12',
            label: '2026 年 12 月',
            frozen: false,
            total_signals: 12,
            path: 'editions/monthly/2026-12.json',
            section_counts: { 'open-source': 10, releases: 2 },
          },
          {
            period: '2026-11',
            label: '2026 年 11 月',
            frozen: true,
            total_signals: 20,
            path: 'editions/monthly/2026-11.json',
            section_counts: { 'open-source': 15, releases: 5 },
          },
        ],
        source_health: [
          {
            source_id: 'github_releases',
            name: 'GitHub Releases',
            section: 'releases',
            ok: true,
            item_count: 2,
            latency_ms: 100,
            checked_at: '2026-12-16T06:20:00+08:00',
            consecutive_failures: 0,
          },
        ],
      }),
    );

    // Seed legacy monthly rollup containing a stale releases record
    fs.writeFileSync(
      path.join(dataDir, 'state/monthly-rollup/2026-12.json'),
      JSON.stringify({
        schema_version: 1,
        month: '2026-12',
        updated_at: '2026-12-16T06:20:00+08:00',
        frozen: false,
        signals: {
          'release:anthropics/claude-code@v2.4.0': {
            id: 'release:anthropics/claude-code@v2.4.0',
            section: 'releases',
            primary_source_id: 'github_releases',
            primary_source_label: 'GitHub Releases',
            title_en: 'claude-code v2.4.0',
            title_zh: 'claude-code v2.4.0',
            summary_zh: null,
            raw_summary_en: 'Release notes',
            tags: ['Coding Agent'],
            translation_status: 'llm_ok',
            url: 'https://github.com/anthropics/claude-code/releases/tag/v2.4.0',
            published_at: '2026-12-15T00:00:00Z',
            first_seen_at: '2026-12-15',
            last_seen_at: '2026-12-16',
            metric_kind: 'release',
            unit_label: '版本',
            baseline: 0,
            current: 1,
            max_seen_value: 1,
            max_delta_month: 1,
            last_delta_24h: 1,
            delta_kind: 'event',
            is_newborn_month: true,
            is_event_source: true,
            sources: {},
            co_sources: [],
            related_ids: [],
            recent_valid: [],
          },
        },
        packages: { pypi: {}, npm: {} },
      }),
    );

    const stubAdapter: SourceAdapter = {
      id: 'hacker_news',
      name: 'Hacker News',
      section: 'community',
      async fetch() {
        return [
          {
            canonicalId: 'community:hn:999001',
            section: 'community',
            sourceId: 'hacker_news',
            sourceLabel: 'Hacker News',
            titleEn: 'Show HN: Fast local LLM profiler',
            rawSummaryEn: 'Open-source profiler for local LLM inference.',
            url: 'https://news.ycombinator.com/item?id=999001',
            publishedAt: '2026-12-17T01:00:00Z',
            metricKind: 'points',
            metricValue: 180,
            nativeDelta24h: 180,
            unitLabel: 'pts',
            sourceEntry: {
              label: 'Hacker News',
              value: '180 pts',
              url: 'https://news.ycombinator.com/item?id=999001',
              raw_value: 180,
            },
          },
        ];
      },
    };

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [stubAdapter],
      sleep: async () => {},
      env: {},
    });

    expect(result.aborted).toBe(false);
    const updatedIndex = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    );
    const updatedMonthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(updatedMonthly.signals.some((s: { section: string }) => s.section === 'releases')).toBe(false);
    expect('releases' in updatedMonthly.meta.stats.section_counts).toBe(false);
    for (const m of updatedIndex.months) {
      expect('releases' in m.section_counts).toBe(false);
    }
    expect(updatedIndex.source_health.some((h: { section: string }) => h.section === 'releases')).toBe(false);
  });
});

describe('Seam 1 (Review Fixes): YouTube @handle -> channel_id backfill CLI script', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-fix-yt-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves missing youtube_channel_id from youtube_handle and writes backfilled IDs cleanly into creators.yaml', async () => {
    const tmpDir = makeTempDir();
    const tmpCreatorsPath = path.join(tmpDir, 'creators.yaml');
    const ytHandleHtml = fs.readFileSync(path.join(RAW_DIR, 'youtube-handle-page.html'), 'utf-8');

    // Create a temp copy of creators.yaml with one missing youtube_channel_id
    const originalYaml = fs.readFileSync(path.join(CONFIG_DIR, 'creators.yaml'), 'utf-8');
    const modifiedYaml = originalYaml.replace(
      '    youtube_channel_id: "UCswG6FSbgZjbWtdf_hMLaow"\n',
      '',
    );
    fs.writeFileSync(tmpCreatorsPath, modifiedYaml, 'utf-8');

    const requestedUrls: string[] = [];
    const httpClient: HttpClient = {
      async request(req) {
        requestedUrls.push(req.url);
        if (req.url === 'https://www.youtube.com/@mattpocockuk') {
          return { status: 200, ok: true, headers: {}, text: ytHandleHtml };
        }
        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      },
    };

    const result = await backfillYouTubeChannelIds({
      configPath: tmpCreatorsPath,
      httpClient,
    });

    // Only requested the creator missing youtube_channel_id; existing ones skipped!
    expect(requestedUrls).toEqual(['https://www.youtube.com/@mattpocockuk']);
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]).toMatchObject({
      id: 'matt-pocock',
      handle: '@mattpocockuk',
    });
    expect(result.updated[0]!.channelId).toMatch(/^UC[\w-]{10,}$/);
    expect(result.failed).toHaveLength(0);

    // Reload via production config loader and confirm backfilled channel_id persisted cleanly
    const reloaded = loadCreatorsConfig(tmpDir);
    const matt = reloaded.creators.find((c) => c.id === 'matt-pocock');
    expect(matt?.youtube_channel_id).toBe(result.updated[0]!.channelId);

    // package.json exposes resolve:youtube-channels script
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
    expect(pkg.scripts['resolve:youtube-channels']).toContain('resolve-youtube-channels');
  });

  it('supports read-only single-source dry-run diagnostics without mutating data/ or calling LLMs', async () => {
    const trendingHtml = fs.readFileSync(
      path.join(ROOT_DIR, 'fixtures/raw/github-trending-daily.html'),
      'utf-8',
    );
    const requestedUrls: string[] = [];
    const httpClient: HttpClient = {
      async request(req) {
        requestedUrls.push(req.url);
        if (req.url.includes('github.com/trending')) {
          return { status: 200, ok: true, headers: {}, text: trendingHtml };
        }
        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      },
    };

    const diag = await runSingleSourceDryRun({
      sourceId: 'github_trending',
      configDir: CONFIG_DIR,
      httpClient,
      clock: createSeamClock('2026-12-17T06:17:00+08:00'),
      sleep: noopSleep,
      env: {},
    });

    expect(diag.dry_run).toBe(true);
    expect(diag.ok).toBe(true);
    expect(diag.source_id).toBe('github_trending');
    expect(diag.section).toBe('open-source');
    expect(diag.raw_count).toBeGreaterThan(0);
    expect(diag.normalized_count).toBeGreaterThan(0);
    expect(diag.samples.length).toBeGreaterThan(0);
    expect(diag.samples.length).toBeLessThanOrEqual(3);
    expect(requestedUrls.every((u) => u.includes('github.com/trending'))).toBe(true);
  });

  it('sanitizes upgraded title_zh and summary_zh written back into frozen prior-month editions during Day-1..3 grace backfill', async () => {
    const dataDir = makeTempDir('jomo-prior-sanitize-');
    fs.mkdirSync(path.join(dataDir, 'editions/monthly'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'state/monthly-rollup'), { recursive: true });

    const frozenPriorEdition = {
      schema_version: 1,
      type: 'monthly',
      period: '2026-11',
      generated_at: '2026-11-30T23:00:00+08:00',
      frozen: true,
      meta: {
        stats: {
          total_signals: 1,
          published_signals: 1,
          covered_sources: 1,
          healthy_sources: 1,
          total_sources: 1,
          section_counts: { 'open-source': 1 },
        },
      },
      signals: [
        {
          id: 'repo:org/mcp-badge-tool',
          section: 'open-source',
          title_en: 'org/mcp-badge-tool — MCP server for AI agents',
          title_zh: 'org/mcp-badge-tool — MCP server for AI agents',
          summary_zh: null,
          raw_summary_en: 'MCP server for AI agents.',
          tags: ['MCP / Skill'],
          translation_status: 'pending',
          url: 'https://github.com/org/mcp-badge-tool',
          published_at: '2026-11-28T00:00:00Z',
          first_seen_at: '2026-11-28',
          last_seen_at: '2026-11-30',
          primary_metric: {
            source: 'GitHub Trending',
            source_id: 'github_trending',
            kind: 'stars',
            baseline: 100,
            current: 500,
            delta_24h: 40,
            delta_month: 400,
            delta_kind: 'monthly',
            unit_label: '★',
          },
          sources: {
            github_trending: {
              label: 'GitHub Trending',
              value: '500★',
              delta: '+400★',
              url: 'https://github.com/org/mcp-badge-tool',
              raw_value: 500,
              raw_delta: 400,
            },
          },
          co_sources: [],
          related_ids: [],
          is_newborn_month: true,
        },
      ],
      packages: { pypi: [], npm: [] },
    };
    fs.writeFileSync(
      path.join(dataDir, 'editions/monthly/2026-11.json'),
      JSON.stringify(frozenPriorEdition, null, 2),
      'utf-8',
    );

    const httpClient: HttpClient = {
      async request(req) {
        if (req.url.includes('generativelanguage.googleapis.com')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      items: [
                        {
                          id: 'repo:org/mcp-badge-tool',
                          is_ai_related: true,
                          title_zh:
                            '[![Build](https://img.shields.io/badge/ok-green)](https://github.com/org/mcp-badge-tool) <b>MCP 工具</b>',
                          summary_zh:
                            '<!-- meta -- secret --> 面向 AI Agent 的 MCP 服务端 ![Badge](https://glama.ai/b.svg) <!-- dangling',
                          tags_zh: ['MCP / Skill'],
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
          };
        }
        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      },
    };

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      mode: 'backfill-only',
      httpClient,
      clock: createSeamClock('2026-12-02T06:17:00+08:00'),
      sleep: noopSleep,
      env: { GEMINI_API_KEY: 'test-gemini-key' },
    });

    const updatedPrior = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-11.json'), 'utf-8'),
    );
    const sig = updatedPrior.signals[0];
    expect(sig.translation_status).toBe('llm_ok');
    expect(sig.title_zh).toBe('MCP 工具');
    expect(sig.summary_zh).toBe('面向 AI Agent 的 MCP 服务端');
    expect(JSON.stringify(sig)).not.toContain('img.shields.io');
    expect(JSON.stringify(sig)).not.toContain('glama.ai');
    expect(JSON.stringify(sig)).not.toContain('secret');
  });

  it('emits secondary raw_delta for newborn/vote-based co-source entries (e.g. AlphaXiv votes on an HF Daily Papers primary signal)', async () => {
    const dataDir = makeTempDir('jomo-cosource-delta-');

    const hfAdapter: SourceAdapter = {
      id: 'hf_daily_papers',
      name: 'HF Daily Papers',
      section: 'papers',
      async fetch() {
        return [
          {
            canonicalId: 'paper:2612.90001',
            section: 'papers',
            sourceId: 'hf_daily_papers',
            sourceLabel: 'HF Daily Papers',
            titleEn: 'Sparse Co-Source Paper',
            rawSummaryEn: 'Novel sparse attention method.',
            url: 'https://arxiv.org/abs/2612.90001',
            publishedAt: '2026-12-10T00:00:00Z',
            metricKind: 'upvotes',
            metricValue: 180,
            nativeDelta24h: 180,
            unitLabel: '▲',
            sourceEntry: {
              label: 'HF Daily Papers',
              value: '180▲',
              url: 'https://huggingface.co/papers/2612.90001',
              raw_value: 180,
            },
          },
        ];
      },
    };

    const alphaAdapter: SourceAdapter = {
      id: 'alphaxiv',
      name: 'AlphaXiv',
      section: 'papers',
      async fetch() {
        return [
          {
            canonicalId: 'paper:2612.90001',
            section: 'papers',
            sourceId: 'alphaxiv',
            sourceLabel: 'AlphaXiv',
            titleEn: 'Sparse Co-Source Paper',
            rawSummaryEn: 'Novel sparse attention method.',
            url: 'https://arxiv.org/abs/2612.90001',
            publishedAt: '2026-12-10T00:00:00Z',
            metricKind: 'votes',
            metricValue: 3,
            nativeDelta24h: 0, // Even if adapter omits nativeDelta24h, vote-based newborn co-source carries raw_delta
            unitLabel: '▲',
            sourceEntry: {
              label: 'AlphaXiv',
              value: '3 votes',
              url: 'https://www.alphaxiv.org/abs/2612.90001',
              raw_value: 3,
            },
          },
        ];
      },
    };

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createSeamClock('2026-12-12T06:17:00+08:00'),
      adapters: [hfAdapter, alphaAdapter],
      sleep: noopSleep,
      env: {},
    });

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const paper = monthly.signals.find((s: { id: string }) => s.id === 'paper:2612.90001');
    expect(paper).toBeDefined();
    expect(paper.primary_metric.source_id).toBe('hf_daily_papers');
    expect(paper.sources.alphaxiv.raw_value).toBe(3);
    expect(paper.sources.alphaxiv.raw_delta).toBe(3);
  });
});
