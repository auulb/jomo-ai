import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTROLLED_TAG_SET,
  validateEdition,
  validateEditionIndex,
  validateSnapshot,
} from '@shared/index';
import { githubTrendingAdapter } from '@pipeline/adapters/github-trending';
import { runPipeline } from '@pipeline/run-pipeline';
import type {
  Clock,
  HttpClient,
  HttpRequest,
  HttpResponse,
  RawSourceItem,
  SourceAdapter,
} from '@pipeline/types';

const RAW_FIXTURE = fs.readFileSync(
  path.resolve(import.meta.dirname, '../fixtures/raw/github-trending-daily.html'),
  'utf-8',
);
const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function createStubHttpClient(handler: (req: HttpRequest) => HttpResponse): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      return handler(req);
    },
  };
}

function createFixedClock(isoString: string): Clock {
  return {
    now: () => new Date(isoString),
  };
}

describe('Seam 1: Top-level daily pipeline end-to-end', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam1-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ingests GitHub Trending HTML into valid Day-1 Snapshot, EditionIndex, Monthly Edition, and Daily Edition', async () => {
    const dataDir = makeTempDataDir();
    const requestedUrls: string[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      requestedUrls.push(req.url);
      if (req.url.startsWith('https://github.com/trending')) {
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          text: RAW_FIXTURE,
        };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      mode: 'full',
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [githubTrendingAdapter],
    });

    expect(result.aborted).toBe(false);
    expect(result.date).toBe('2026-12-17');
    expect(result.month).toBe('2026-12');
    expect(requestedUrls.some((u) => u.includes('github.com/trending?since=daily'))).toBe(true);

    // 1. Validate persisted Snapshot
    const snapshotRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-17.json'), 'utf-8'),
    );
    const snapshotCheck = validateSnapshot(snapshotRaw);
    expect(snapshotCheck.ok, snapshotCheck.errors.join('; ')).toBe(true);
    expect(snapshotRaw.signals.map((s: { id: string }) => s.id)).toContain(
      'repo:anthropics/claude-agent-sandbox',
    );
    // Non-AI repository filtered out by ai_filter: true
    expect(snapshotRaw.signals.map((s: { id: string }) => s.id)).not.toContain(
      'repo:example-org/recipe-manager',
    );
    expect(snapshotRaw.signals).toHaveLength(5);

    // 2. Validate global EditionIndex
    const indexRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    );
    const indexCheck = validateEditionIndex(indexRaw);
    expect(indexCheck.ok, indexCheck.errors.join('; ')).toBe(true);
    expect(indexRaw.latest_month).toBe('2026-12');
    expect(indexRaw.latest_daily).toBe('2026-12-17');
    expect(indexRaw.months).toEqual([
      expect.objectContaining({
        period: '2026-12',
        frozen: false,
        path: 'editions/monthly/2026-12.json',
      }),
    ]);
    expect(indexRaw.source_health).toEqual([
      expect.objectContaining({
        source_id: 'github_trending',
        ok: true,
        item_count: 5,
        consecutive_failures: 0,
      }),
    ]);

    // 3. Validate Monthly Edition
    const monthlyRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const monthlyCheck = validateEdition(monthlyRaw);
    expect(monthlyCheck.ok, monthlyCheck.errors.join('; ')).toBe(true);
    expect(monthlyRaw.type).toBe('monthly');
    expect(monthlyRaw.period).toBe('2026-12');
    expect(monthlyRaw.signals).toHaveLength(5);

    // Sorted descending by jomo_score
    for (let i = 1; i < monthlyRaw.signals.length; i += 1) {
      expect(monthlyRaw.signals[i - 1].jomo_score).toBeGreaterThanOrEqual(
        monthlyRaw.signals[i].jomo_score,
      );
    }

    // Top item is anthropics/claude-agent-sandbox (+1180 stars/day)
    expect(monthlyRaw.signals[0]).toMatchObject({
      id: 'repo:anthropics/claude-agent-sandbox',
      section: 'open-source',
      url: 'https://github.com/anthropics/claude-agent-sandbox',
      primary_metric: {
        source: 'GitHub Trending',
        kind: 'stars',
        current: 11420,
        delta_24h: 1180,
        unit_label: '★',
      },
    });

    // Every signal tag obeys the 20 controlled Tag whitelist
    for (const signal of monthlyRaw.signals) {
      expect(signal.tags.length).toBeGreaterThanOrEqual(1);
      expect(signal.tags.length).toBeLessThanOrEqual(3);
      for (const tag of signal.tags) {
        expect(CONTROLLED_TAG_SET.has(tag)).toBe(true);
      }
    }

    // 4. Validate Daily Edition & latest.json copy
    const dailyRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-17.json'), 'utf-8'),
    );
    const latestDailyRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/latest.json'), 'utf-8'),
    );
    expect(validateEdition(dailyRaw).ok).toBe(true);
    expect(validateEdition(latestDailyRaw).ok).toBe(true);
    expect(latestDailyRaw.period).toBe('2026-12-17');
  });

  it('triggers circuit breaker and preserves existing published editions when >70% of enabled sources fail', async () => {
    const dataDir = makeTempDataDir();

    // Day 1: healthy run
    const okClient = createStubHttpClient(() => ({
      status: 200,
      ok: true,
      headers: {},
      text: RAW_FIXTURE,
    }));

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: okClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [githubTrendingAdapter],
    });

    const day1Monthly = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );

    // Day 2: GitHub Trending returns 503 (100% of enabled sources fail > 70% threshold)
    const failingClient = createStubHttpClient(() => ({
      status: 503,
      ok: false,
      headers: {},
      text: 'Service Unavailable',
    }));

    const day2Result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: failingClient,
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      adapters: [githubTrendingAdapter],
    });

    expect(day2Result.aborted).toBe(true);
    expect(day2Result.sourceHealth[0]).toMatchObject({
      source_id: 'github_trending',
      ok: false,
      consecutive_failures: 1,
    });

    // Previous day's published Monthly Edition remains intact!
    const preservedMonthly = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    expect(preservedMonthly).toBe(day1Monthly);
  });

  it('merges cross-source observations across all 9 canonical namespaces with carrier precedence, bidirectional related_ids, and package-pulse isolation', async () => {
    const dataDir = makeTempDataDir();

    const makeAdapter = (
      id: string,
      name: string,
      section: RawSourceItem['section'],
      items: RawSourceItem[],
    ): SourceAdapter => ({
      id,
      name,
      section,
      async fetch() {
        return items;
      },
    });

    const adapters: SourceAdapter[] = [
      makeAdapter('hf_daily_papers', 'HuggingFace Daily Papers', 'papers', [
        {
          canonicalId: 'paper:2612.04192v2',
          section: 'papers',
          sourceId: 'hf_daily_papers',
          sourceLabel: 'HF Daily Papers',
          titleEn: 'Native Sparse Decoding with FP8 KV-Cache',
          rawSummaryEn: 'Block-quantized sparse attention for 1M context reasoning.',
          url: 'https://arxiv.org/abs/2612.04192v2',
          publishedAt: '2026-12-05T18:00:00Z',
          metricKind: 'upvotes',
          metricValue: 220,
          nativeDelta24h: 85,
          unitLabel: '▲',
          sourceEntry: {
            label: 'HF Daily Papers',
            value: '220▲',
            delta: '+85▲/24h',
            url: 'https://huggingface.co/papers/2612.04192',
            raw_value: 220,
            raw_delta: 85,
          },
          relatedIds: ['repo:DeepSeek-AI/Flash-MLA-v3'],
        },
      ]),
      makeAdapter('alphaxiv', 'AlphaXiv', 'papers', [
        {
          canonicalId: 'paper:2612.04192',
          section: 'papers',
          sourceId: 'alphaxiv',
          sourceLabel: 'AlphaXiv',
          titleEn: 'Native Sparse Decoding with FP8 KV-Cache',
          rawSummaryEn: 'Discussion on AlphaXiv.',
          url: 'https://www.alphaxiv.org/abs/2612.04192',
          publishedAt: '2026-12-05T18:00:00Z',
          metricKind: 'votes',
          metricValue: 160,
          nativeDelta24h: 40,
          unitLabel: '▲',
          sourceEntry: {
            label: 'AlphaXiv',
            value: '160 votes',
            url: 'https://www.alphaxiv.org/abs/2612.04192',
            raw_value: 160,
          },
        },
      ]),
      makeAdapter('github_trending', 'GitHub Trending', 'open-source', [
        {
          canonicalId: 'repo:DeepSeek-AI/Flash-MLA-v3',
          section: 'open-source',
          sourceId: 'github_trending',
          sourceLabel: 'GitHub Trending',
          titleEn: 'deepseek-ai/flash-mla-v3 — FP8 sparse attention CUDA kernels',
          rawSummaryEn: 'Open-source FP8 sparse attention kernels.',
          url: 'https://github.com/deepseek-ai/flash-mla-v3',
          publishedAt: '2026-12-06T09:00:00Z',
          metricKind: 'stars',
          metricValue: 4200,
          nativeDelta24h: 900,
          unitLabel: '★',
          sourceEntry: {
            label: 'GitHub Trending',
            value: '4,200★',
            delta: '+900★/24h',
            url: 'https://github.com/deepseek-ai/flash-mla-v3',
            raw_value: 4200,
            raw_delta: 900,
          },
        },
        {
          canonicalId: 'repo:anthropics/claude-code',
          section: 'open-source',
          sourceId: 'github_trending',
          sourceLabel: 'GitHub Trending',
          titleEn: 'anthropics/claude-code — Agentic coding CLI',
          rawSummaryEn: 'Terminal coding agent.',
          url: 'https://github.com/anthropics/claude-code',
          publishedAt: '2025-02-24T00:00:00Z',
          metricKind: 'stars',
          metricValue: 32000,
          nativeDelta24h: 650,
          unitLabel: '★',
          sourceEntry: {
            label: 'GitHub Trending',
            value: '32,000★',
            delta: '+650★/24h',
            url: 'https://github.com/anthropics/claude-code',
            raw_value: 32000,
            raw_delta: 650,
          },
        },
      ]),
      makeAdapter('github_releases', 'GitHub Releases', 'releases', [
        {
          canonicalId: 'release:anthropics/claude-code@v2.4.0',
          section: 'releases',
          sourceId: 'github_releases',
          sourceLabel: 'GitHub Releases',
          titleEn: 'anthropics/claude-code v2.4.0',
          rawSummaryEn: 'Worktree subagents and MCP permission hooks.',
          url: 'https://github.com/anthropics/claude-code/releases/tag/v2.4.0',
          publishedAt: '2026-12-16T20:00:00Z',
          metricKind: 'release',
          metricValue: 1,
          nativeDelta24h: 1,
          unitLabel: '版本',
          badge: 'v2.4.0',
          isEventSource: true,
          eventPriorTier: 'tier1',
          sourceEntry: {
            label: 'GitHub Releases',
            value: 'v2.4.0',
            url: 'https://github.com/anthropics/claude-code/releases/tag/v2.4.0',
          },
        },
        {
          canonicalId: 'changelog:cursor@2026-12-16',
          section: 'releases',
          sourceId: 'cursor_changelog',
          sourceLabel: 'Cursor Changelog',
          titleEn: 'Cursor Changelog 2026-12-16 — Background Agent sandboxing',
          rawSummaryEn: 'Updated background agent execution.',
          url: 'https://cursor.com/changelog',
          publishedAt: '2026-12-16T12:00:00Z',
          metricKind: 'release',
          metricValue: 1,
          nativeDelta24h: 1,
          unitLabel: '更新',
          badge: 'Changelog',
          isEventSource: true,
          eventPriorTier: 'tier2',
          sourceEntry: {
            label: 'Cursor Changelog',
            value: '2026-12-16',
            url: 'https://cursor.com/changelog',
          },
        },
      ]),
      makeAdapter('huggingface_models', 'HuggingFace Models', 'models-benchmarks', [
        {
          canonicalId: 'model:hf:deepseek-ai/DeepSeek-V4.1-Flash',
          section: 'models-benchmarks',
          sourceId: 'huggingface_models',
          sourceLabel: 'HuggingFace Models',
          titleEn: 'deepseek-ai/DeepSeek-V4.1-Flash',
          rawSummaryEn: 'Open-weight multimodal reasoning model.',
          url: 'https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash',
          publishedAt: '2026-12-14T10:00:00Z',
          metricKind: 'likes',
          metricValue: 640,
          nativeDelta24h: 120,
          unitLabel: '♥',
          sourceEntry: {
            label: 'HuggingFace',
            value: '640♥',
            url: 'https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash',
            raw_value: 640,
          },
        },
        {
          canonicalId: 'bench:swebench:verified-2026-12',
          section: 'models-benchmarks',
          sourceId: 'benchmarks',
          sourceLabel: 'SWE-bench',
          titleEn: 'SWE-bench Verified Dec 2026 Refresh',
          rawSummaryEn: 'Top-5 open-weight models cross 72%.',
          url: 'https://www.swebench.com/',
          publishedAt: '2026-12-15T10:00:00Z',
          metricKind: 'benchmark',
          metricValue: 72,
          nativeDelta24h: 1,
          unitLabel: '%',
          badge: 'Top 5 刷新',
          isEventSource: true,
          eventPriorTier: 'tier1',
          sourceEntry: {
            label: 'SWE-bench',
            value: '72.4%',
            url: 'https://www.swebench.com/',
          },
        },
      ]),
      makeAdapter('skills_sh', 'skills.sh & MCP', 'agent-ecosystem', [
        {
          canonicalId: 'skill:skillssh:anthropics/tdd-vertical-slice',
          section: 'agent-ecosystem',
          sourceId: 'skills_sh',
          sourceLabel: 'skills.sh',
          titleEn: 'anthropics/tdd-vertical-slice',
          rawSummaryEn: 'Reusable TDD skill.',
          url: 'https://skills.sh/anthropics/tdd-vertical-slice',
          publishedAt: '2026-12-12T08:00:00Z',
          metricKind: 'installs',
          metricValue: 1800,
          nativeDelta24h: 350,
          unitLabel: '安装',
          sourceEntry: {
            label: 'skills.sh',
            value: '1,800 安装',
            url: 'https://skills.sh/anthropics/tdd-vertical-slice',
            raw_value: 1800,
          },
        },
        {
          canonicalId: 'mcp:modelcontextprotocol/server-postgres',
          section: 'agent-ecosystem',
          sourceId: 'mcp_registry',
          sourceLabel: 'Official MCP Registry',
          titleEn: 'server-postgres MCP server',
          rawSummaryEn: 'Read-only PostgreSQL schema inspection MCP server.',
          url: 'https://registry.modelcontextprotocol.io/',
          publishedAt: '2026-12-16T08:00:00Z',
          metricKind: 'event',
          metricValue: 1,
          nativeDelta24h: 1,
          unitLabel: '收录',
          badge: 'MCP 新增',
          isEventSource: true,
          eventPriorTier: 'tier3',
          sourceEntry: {
            label: 'MCP Registry',
            value: '最新收录',
            url: 'https://registry.modelcontextprotocol.io/',
          },
        },
      ]),
      makeAdapter('huggingface_spaces_datasets', 'HF Spaces & Datasets', 'spaces-datasets', [
        {
          canonicalId: 'space:hf:harness-hub/harness-leaderboard',
          section: 'spaces-datasets',
          sourceId: 'huggingface_spaces_datasets',
          sourceLabel: 'HF Spaces',
          titleEn: 'harness-hub/harness-leaderboard',
          rawSummaryEn: 'Interactive Agent harness benchmark.',
          url: 'https://huggingface.co/spaces/harness-hub/harness-leaderboard',
          publishedAt: '2026-12-10T06:00:00Z',
          metricKind: 'likes',
          metricValue: 410,
          nativeDelta24h: 65,
          unitLabel: '♥',
          sourceEntry: {
            label: 'HF Spaces',
            value: '410♥',
            url: 'https://huggingface.co/spaces/harness-hub/harness-leaderboard',
            raw_value: 410,
          },
        },
        {
          canonicalId: 'dataset:hf:open-r1/verifiable-code-tasks',
          section: 'spaces-datasets',
          sourceId: 'huggingface_spaces_datasets',
          sourceLabel: 'HF Datasets',
          titleEn: 'open-r1/verifiable-code-tasks',
          rawSummaryEn: 'Verifiable coding RLVR dataset.',
          url: 'https://huggingface.co/datasets/open-r1/verifiable-code-tasks',
          publishedAt: '2026-12-11T06:00:00Z',
          metricKind: 'likes',
          metricValue: 290,
          nativeDelta24h: 55,
          unitLabel: '♥',
          sourceEntry: {
            label: 'HF Datasets',
            value: '290♥',
            url: 'https://huggingface.co/datasets/open-r1/verifiable-code-tasks',
            raw_value: 290,
          },
        },
      ]),
      makeAdapter('creators_labs', 'Creators & Labs', 'creators-labs', [
        {
          canonicalId: 'video:yt:dQw4w9WgXcQ',
          section: 'creators-labs',
          sourceId: 'creators_labs',
          sourceLabel: 'YouTube',
          titleEn: 'Andrej Karpathy: Deep Dive into Agent Loops',
          rawSummaryEn: 'Long-form technical walkthrough of agent loops.',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          publishedAt: '2026-12-15T16:00:00Z',
          metricKind: 'views',
          metricValue: 120000,
          nativeDelta24h: 45000,
          unitLabel: '播放',
          sourceEntry: {
            label: 'YouTube',
            value: '120,000 播放',
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            raw_value: 120000,
          },
        },
        {
          canonicalId: 'post:https://www.anthropic.com/engineering/effective-context-engineering/',
          section: 'creators-labs',
          sourceId: 'creators_labs',
          sourceLabel: 'Anthropic Engineering',
          titleEn: 'Effective Context Engineering for Long-Running AI Agents',
          rawSummaryEn: 'Compaction, structured notes, and progressive tool disclosure.',
          url: 'https://www.anthropic.com/engineering/effective-context-engineering/',
          publishedAt: '2026-12-14T16:00:00Z',
          metricKind: 'post',
          metricValue: 1,
          nativeDelta24h: 1,
          unitLabel: '篇',
          badge: '官方工程',
          isEventSource: true,
          eventPriorTier: 'tier1',
          sourceEntry: {
            label: 'Anthropic Engineering',
            value: '工程长文',
            url: 'https://www.anthropic.com/engineering/effective-context-engineering/',
          },
        },
        {
          canonicalId: 'podcast:latentspace-ep192',
          section: 'creators-labs',
          sourceId: 'creators_labs',
          sourceLabel: 'Latent Space Podcast',
          titleEn: 'Latent Space: Inside Context Engineering',
          rawSummaryEn: 'Deep technical podcast episode metadata.',
          url: 'https://www.latent.space/p/ep192',
          publishedAt: '2026-12-15T10:00:00Z',
          metricKind: 'post',
          metricValue: 1,
          nativeDelta24h: 1,
          unitLabel: '集',
          badge: '播客',
          isEventSource: true,
          eventPriorTier: 'tier2',
          sourceEntry: {
            label: 'Latent Space',
            value: '播客单集',
            url: 'https://www.latent.space/p/ep192',
          },
        },
        {
          canonicalId: 'bsky:did:plc:abc123/3lxyz',
          section: 'creators-labs',
          sourceId: 'creators_labs',
          sourceLabel: 'Bluesky',
          titleEn: 'Simon Willison on SQLite + LLM tooling workflows',
          rawSummaryEn: 'Original Bluesky technical thread.',
          url: 'https://bsky.app/profile/simonwillison.net/post/3lxyz',
          publishedAt: '2026-12-16T10:00:00Z',
          metricKind: 'engagement',
          metricValue: 180,
          nativeDelta24h: 180,
          unitLabel: '互动',
          sourceEntry: {
            label: 'Bluesky',
            value: '180 互动',
            url: 'https://bsky.app/profile/simonwillison.net/post/3lxyz',
            raw_value: 180,
          },
        },
      ]),
      makeAdapter('hacker_news', 'Hacker News', 'community', [
        // HN pointing to the arXiv paper -> must merge into paper:2612.04192
        {
          canonicalId: 'community:hn:900001',
          section: 'community',
          sourceId: 'hacker_news',
          sourceLabel: 'Hacker News',
          titleEn: 'Native Sparse Decoding with FP8 KV-Cache (arxiv.org)',
          rawSummaryEn: 'HN thread discussing sparse decoding.',
          url: 'https://news.ycombinator.com/item?id=900001',
          targetUrl: 'https://arxiv.org/abs/2612.04192v2?utm_source=hn',
          publishedAt: '2026-12-16T08:00:00Z',
          metricKind: 'points',
          metricValue: 310,
          nativeDelta24h: 310,
          unitLabel: 'pts',
          sourceEntry: {
            label: 'Hacker News',
            value: '310 pts',
            url: 'https://news.ycombinator.com/item?id=900001',
            raw_value: 310,
          },
        },
        // HN pointing to Anthropic blog post -> must merge into creators-labs post
        {
          canonicalId: 'community:hn:900002',
          section: 'community',
          sourceId: 'hacker_news',
          sourceLabel: 'Hacker News',
          titleEn: 'Effective Context Engineering for Long-Running AI Agents',
          rawSummaryEn: 'HN thread discussing Anthropic context engineering.',
          url: 'https://news.ycombinator.com/item?id=900002',
          targetUrl:
            'https://www.anthropic.com/engineering/effective-context-engineering?utm_medium=social',
          publishedAt: '2026-12-16T09:00:00Z',
          metricKind: 'points',
          metricValue: 420,
          nativeDelta24h: 420,
          unitLabel: 'pts',
          sourceEntry: {
            label: 'Hacker News',
            value: '420 pts',
            url: 'https://news.ycombinator.com/item?id=900002',
            raw_value: 420,
          },
        },
        // Independent Ask HN -> stays in community
        {
          canonicalId: 'community:hn:900003',
          section: 'community',
          sourceId: 'hacker_news',
          sourceLabel: 'Hacker News',
          titleEn: 'Ask HN: Deterministic eval setups in production AI apps?',
          rawSummaryEn: 'Engineers share deterministic CI eval practices.',
          url: 'https://news.ycombinator.com/item?id=900003',
          publishedAt: '2026-12-16T19:00:00Z',
          metricKind: 'points',
          metricValue: 260,
          nativeDelta24h: 260,
          unitLabel: 'pts',
          sourceEntry: {
            label: 'Hacker News',
            value: '260 pts',
            url: 'https://news.ycombinator.com/item?id=900003',
            raw_value: 260,
          },
        },
      ]),
      makeAdapter('package_pulse', 'Package Pulse', 'package-pulse', [
        {
          canonicalId: 'pkg:pypi:openai',
          section: 'package-pulse',
          sourceId: 'package_pulse',
          sourceLabel: 'PyPI',
          titleEn: 'openai',
          rawSummaryEn: 'OpenAI Python SDK',
          url: 'https://pypi.org/project/openai/',
          publishedAt: '2026-12-17T00:00:00Z',
          metricKind: 'downloads',
          metricValue: 2480000,
          nativeDelta24h: 2480000,
          unitLabel: '/d',
          sourceEntry: { label: 'PyPI', value: '2,480,000/d', raw_value: 2480000 },
          packagePulse: {
            registry: 'pypi',
            name: 'openai',
            descZh: 'OpenAI 官方 Python SDK',
            dailyDownloads: 2480000,
          },
        },
        {
          canonicalId: 'pkg:npm:ai',
          section: 'package-pulse',
          sourceId: 'package_pulse',
          sourceLabel: 'npm',
          titleEn: 'ai',
          rawSummaryEn: 'Vercel AI SDK',
          url: 'https://www.npmjs.com/package/ai',
          publishedAt: '2026-12-17T00:00:00Z',
          metricKind: 'downloads',
          metricValue: 412000,
          nativeDelta24h: 412000,
          unitLabel: '/d',
          sourceEntry: { label: 'npm', value: '412,000/d', raw_value: 412000 },
          packagePulse: {
            registry: 'npm',
            name: 'ai',
            descZh: 'Vercel AI SDK（TypeScript 全栈 AI 编排）',
            dailyDownloads: 412000,
          },
        },
      ]),
    ];

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters,
    });

    expect(result.aborted).toBe(false);

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(monthly).ok).toBe(true);

    const byId = new Map<string, (typeof monthly.signals)[number]>(
      monthly.signals.map((s: { id: string }) => [s.id, s]),
    );

    // 1. Paper normalized (v2 stripped), merged across HF Papers + AlphaXiv + HN, auto Papers.cool URL
    const paper = byId.get('paper:2612.04192');
    expect(paper).toBeDefined();
    expect(paper.section).toBe('papers');
    expect(paper.papers_cool_url).toBe('https://papers.cool/arxiv/2612.04192');
    expect(Object.keys(paper.sources).sort()).toEqual([
      'alphaxiv',
      'hacker_news',
      'hf_daily_papers',
    ]);
    expect(paper.co_sources.length).toBeGreaterThanOrEqual(2);
    // Paper and its repo stay separate & linked bidirectionally
    expect(paper.related_ids).toContain('repo:deepseek-ai/flash-mla-v3');
    const repo = byId.get('repo:deepseek-ai/flash-mla-v3');
    expect(repo).toBeDefined();
    expect(repo.section).toBe('open-source');
    expect(repo.related_ids).toContain('paper:2612.04192');

    // 2. Repo and Release stay independent and link bidirectionally via related_ids
    const claudeRepo = byId.get('repo:anthropics/claude-code');
    const claudeRelease = byId.get('release:anthropics/claude-code@v2.4.0');
    expect(claudeRepo).toBeDefined();
    expect(claudeRelease).toBeDefined();
    expect(claudeRepo.section).toBe('open-source');
    expect(claudeRelease.section).toBe('releases');
    expect(claudeRepo.related_ids).toContain('release:anthropics/claude-code@v2.4.0');
    expect(claudeRelease.related_ids).toContain('repo:anthropics/claude-code');

    // 3. HN discussion of Anthropic post merged into creators-labs post, NOT duplicated in community
    const post = byId.get(
      'post:https://www.anthropic.com/engineering/effective-context-engineering',
    );
    expect(post).toBeDefined();
    expect(post.section).toBe('creators-labs');
    expect(post.sources.hacker_news).toBeDefined();
    expect(byId.has('community:hn:900001')).toBe(false);
    expect(byId.has('community:hn:900002')).toBe(false);

    // 4. Independent Ask HN remains in community
    expect(byId.get('community:hn:900003')?.section).toBe('community');

    // 5. All remaining namespaces present in their exact primary sections
    expect(byId.get('changelog:cursor@2026-12-16')?.section).toBe('releases');
    expect(byId.get('model:hf:deepseek-ai/deepseek-v4.1-flash')?.section).toBe('models-benchmarks');
    expect(byId.get('bench:swebench:verified-2026-12')?.section).toBe('models-benchmarks');
    expect(byId.get('skill:skillssh:anthropics/tdd-vertical-slice')?.section).toBe(
      'agent-ecosystem',
    );
    expect(byId.get('mcp:modelcontextprotocol/server-postgres')?.section).toBe('agent-ecosystem');
    expect(byId.get('space:hf:harness-hub/harness-leaderboard')?.section).toBe('spaces-datasets');
    expect(byId.get('dataset:hf:open-r1/verifiable-code-tasks')?.section).toBe('spaces-datasets');
    expect(byId.get('video:yt:dQw4w9WgXcQ')?.section).toBe('creators-labs');
    expect(byId.get('podcast:latentspace-ep192')?.section).toBe('creators-labs');
    expect(byId.get('bsky:did:plc:abc123/3lxyz')?.section).toBe('creators-labs');

    // 6. package-pulse is NEVER mixed into signals[] (no JOMO Score mix-in), routed to packages{}
    expect(monthly.signals.some((s: { section: string }) => s.section === 'package-pulse')).toBe(
      false,
    );
    expect(monthly.packages.pypi).toEqual([
      expect.objectContaining({ name: 'openai', daily_avg: 2480000 }),
    ]);
    expect(monthly.packages.npm).toEqual([
      expect.objectContaining({ name: 'ai', daily_avg: 412000 }),
    ]);
  });

  it('computes multi-day Heat Delta with Newborn 0 baseline, incumbent first-seen baseline, mid-month drop-off peak freeze, and single-day 0-value guard', async () => {
    const dataDir = makeTempDataDir();

    const makeRepoItem = (
      slug: string,
      publishedAt: string,
      stars: number,
      nativeDelta24h: number,
    ): RawSourceItem => ({
      canonicalId: `repo:${slug}`,
      section: 'open-source',
      sourceId: 'github_trending',
      sourceLabel: 'GitHub Trending',
      titleEn: `${slug} — AI repo`,
      rawSummaryEn: 'AI repository summary.',
      url: `https://github.com/${slug}`,
      publishedAt,
      metricKind: 'stars',
      metricValue: stars,
      nativeDelta24h,
      unitLabel: '★',
      sourceEntry: {
        label: 'GitHub Trending',
        value: `${stars}★`,
        delta: `+${nativeDelta24h}★/24h`,
        url: `https://github.com/${slug}`,
        raw_value: stars,
        raw_delta: nativeDelta24h,
      },
    });

    const runDay = async (dateIso: string, items: RawSourceItem[]) => {
      const adapter: SourceAdapter = {
        id: 'github_trending',
        name: 'GitHub Trending',
        section: 'open-source',
        async fetch() {
          return items;
        },
      };
      return runPipeline({
        dataDir,
        configDir: CONFIG_DIR,
        clock: createFixedClock(dateIso),
        adapters: [adapter],
      });
    };

    // Day 1 (2026-12-10):
    // - newborn: created 2026-12-09 -> baseline MUST be 0, delta_month = 2500, is_newborn_month = true
    // - incumbent: created 2023-03-10 -> first_seen 90000, native 24h 500 -> baseline = 89500, delta_month = 500
    // - glitchy: created 2026-12-08 -> stars = 1000
    await runDay('2026-12-10T06:17:00+08:00', [
      makeRepoItem('org/newborn-agent', '2026-12-09T10:00:00Z', 2500, 900),
      makeRepoItem('ggml-org/llama.cpp', '2023-03-10T00:00:00Z', 90000, 500),
      makeRepoItem('org/glitchy-model', '2026-12-08T10:00:00Z', 1000, 300),
    ]);

    // Day 2 (2026-12-11):
    // - newborn grows to 3800 (+1300)
    // - incumbent grows to 90700 (+700, delta_month = 1200)
    // - glitchy grows to 1400 (+400)
    await runDay('2026-12-11T06:17:00+08:00', [
      makeRepoItem('org/newborn-agent', '2026-12-09T10:00:00Z', 3800, 1300),
      makeRepoItem('ggml-org/llama.cpp', '2023-03-10T00:00:00Z', 90700, 700),
      makeRepoItem('org/glitchy-model', '2026-12-08T10:00:00Z', 1400, 400),
    ]);

    // Day 3 (2026-12-12):
    // - incumbent DROPS OFF trending completely -> must keep frozen peak delta_month = 1200 in Monthly Edition
    // - glitchy API returns 0 (anomaly!) -> must carry forward 1400 (delta_24h = 0, NOT 0 current)
    // - newborn stays at 4100 (+300)
    await runDay('2026-12-12T06:17:00+08:00', [
      makeRepoItem('org/newborn-agent', '2026-12-09T10:00:00Z', 4100, 300),
      makeRepoItem('org/glitchy-model', '2026-12-08T10:00:00Z', 0, 0),
    ]);

    const day3Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const day3ById = new Map<string, (typeof day3Monthly.signals)[number]>(
      day3Monthly.signals.map((s: { id: string }) => [s.id, s]),
    );

    // Newborn baseline = 0, full monthly delta preserved
    expect(day3ById.get('repo:org/newborn-agent')).toMatchObject({
      is_newborn_month: true,
      primary_metric: {
        baseline: 0,
        current: 4100,
        delta_month: 4100,
        delta_24h: 300,
      },
    });

    // Incumbent dropped off on Day 3 -> frozen peak delta_month = 1200 preserved in Monthly Edition!
    expect(day3ById.get('repo:ggml-org/llama.cpp')).toMatchObject({
      is_newborn_month: false,
      last_seen_at: '2026-12-11',
      primary_metric: {
        baseline: 89500,
        current: 90700,
        delta_month: 1200,
      },
    });

    // Glitchy 0-value on Day 3 carried forward last valid observation (1400), delta_24h = 0
    expect(day3ById.get('repo:org/glitchy-model')).toMatchObject({
      primary_metric: {
        baseline: 0,
        current: 1400,
        delta_month: 1400,
        delta_24h: 0,
      },
    });

    // Day 4 (2026-12-13):
    // - glitchy API recovers to 1600 -> delta_24h MUST be 1600 - 1400 = 200 (NOT fake +1600 pulse!)
    await runDay('2026-12-13T06:17:00+08:00', [
      makeRepoItem('org/glitchy-model', '2026-12-08T10:00:00Z', 1600, 200),
    ]);

    const day4Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const day4Glitchy = day4Monthly.signals.find(
      (s: { id: string }) => s.id === 'repo:org/glitchy-model',
    );
    expect(day4Glitchy).toMatchObject({
      primary_metric: {
        baseline: 0,
        current: 1600,
        delta_24h: 200,
        delta_month: 1600,
      },
    });

    // Verify full internal monthly rollup ledger exists and contains all 3 signals
    const rollupPath = path.join(dataDir, 'state/monthly-rollup/2026-12.json');
    expect(fs.existsSync(rollupPath)).toBe(true);
    const rollup = JSON.parse(fs.readFileSync(rollupPath, 'utf-8'));
    expect(Object.keys(rollup.signals)).toHaveLength(3);
  });

  it('computes deterministic JOMO Score with dual-window anchors, 3-tier event priors with Daily decay, co-occurrence + secondary community +5 bonus, and package-pulse growth', async () => {
    const dataDir = makeTempDataDir();

    const makeDayAdapters = (pkgDownloads: number): SourceAdapter[] => [
      {
        id: 'github_trending',
        name: 'GitHub Trending',
        section: 'open-source',
        async fetch() {
          return [
            {
              canonicalId: 'repo:org/anchor-hit',
              section: 'open-source',
              sourceId: 'github_trending',
              sourceLabel: 'GitHub Trending',
              titleEn: 'org/anchor-hit — Hits daily & monthly anchors',
              rawSummaryEn: 'Agent sandbox hitting anchor.',
              url: 'https://github.com/org/anchor-hit',
              publishedAt: '2026-12-01T00:00:00Z',
              metricKind: 'stars',
              metricValue: 10000,
              nativeDelta24h: 1000,
              unitLabel: '★',
              sourceEntry: {
                label: 'GitHub Trending',
                value: '10,000★',
                url: 'https://github.com/org/anchor-hit',
                raw_value: 10000,
              },
            },
            {
              canonicalId: 'repo:org/mid-growth',
              section: 'open-source',
              sourceId: 'github_trending',
              sourceLabel: 'GitHub Trending',
              titleEn: 'org/mid-growth — Moderate growth repo',
              rawSummaryEn: 'Inference kernel repo.',
              url: 'https://github.com/org/mid-growth',
              publishedAt: '2026-12-16T00:00:00Z',
              metricKind: 'stars',
              metricValue: 100,
              nativeDelta24h: 100,
              unitLabel: '★',
              sourceEntry: {
                label: 'GitHub Trending',
                value: '100★',
                url: 'https://github.com/org/mid-growth',
                raw_value: 100,
              },
            },
          ];
        },
      },
      {
        id: 'hacker_news',
        name: 'Hacker News',
        section: 'community',
        async fetch() {
          return [
            {
              canonicalId: 'community:hn:7001',
              section: 'community',
              sourceId: 'hacker_news',
              sourceLabel: 'Hacker News',
              titleEn: 'org/anchor-hit on HN',
              rawSummaryEn: 'High engagement HN discussion.',
              url: 'https://news.ycombinator.com/item?id=7001',
              targetUrl: 'https://github.com/org/anchor-hit',
              publishedAt: '2026-12-17T01:00:00Z',
              metricKind: 'points',
              metricValue: 300, // >= 50% of 400 -> triggers +5 bonus
              nativeDelta24h: 300,
              unitLabel: 'pts',
              sourceEntry: {
                label: 'Hacker News',
                value: '300 pts',
                url: 'https://news.ycombinator.com/item?id=7001',
                raw_value: 300,
              },
            },
            {
              canonicalId: 'community:hn:7002',
              section: 'community',
              sourceId: 'hacker_news',
              sourceLabel: 'Hacker News',
              titleEn: 'org/mid-growth on HN',
              rawSummaryEn: 'Moderate HN discussion.',
              url: 'https://news.ycombinator.com/item?id=7002',
              targetUrl: 'https://github.com/org/mid-growth',
              publishedAt: '2026-12-17T01:00:00Z',
              metricKind: 'points',
              metricValue: 120, // < 200 -> NO +5 bonus
              nativeDelta24h: 120,
              unitLabel: 'pts',
              sourceEntry: {
                label: 'Hacker News',
                value: '120 pts',
                url: 'https://news.ycombinator.com/item?id=7002',
                raw_value: 120,
              },
            },
          ];
        },
      },
      {
        id: 'lobsters',
        name: 'Lobste.rs',
        section: 'community',
        async fetch() {
          return [
            {
              canonicalId: 'community:lobsters:abc99',
              section: 'community',
              sourceId: 'lobsters',
              sourceLabel: 'Lobste.rs',
              titleEn: 'org/anchor-hit on Lobsters',
              rawSummaryEn: 'Lobsters discussion.',
              url: 'https://lobste.rs/s/abc99',
              targetUrl: 'https://github.com/org/anchor-hit',
              publishedAt: '2026-12-17T02:00:00Z',
              metricKind: 'score',
              metricValue: 25, // >= 50% of 40
              nativeDelta24h: 25,
              unitLabel: 'pts',
              sourceEntry: {
                label: 'Lobste.rs',
                value: '25 pts',
                url: 'https://lobste.rs/s/abc99',
                raw_value: 25,
              },
            },
          ];
        },
      },
      {
        id: 'benchmarks',
        name: 'Benchmarks & Events',
        section: 'models-benchmarks',
        async fetch() {
          return [
            {
              canonicalId: 'bench:swebench:verified-dec',
              section: 'models-benchmarks',
              sourceId: 'benchmarks',
              sourceLabel: 'SWE-bench',
              titleEn: 'SWE-bench Verified Top 5 Refresh',
              rawSummaryEn: 'Major benchmark update.',
              url: 'https://www.swebench.com/',
              publishedAt: '2026-12-15T06:00:00Z', // 2 days old on Dec 17
              metricKind: 'benchmark',
              metricValue: 1,
              nativeDelta24h: 1,
              unitLabel: '刷新',
              badge: 'Top 5 刷新',
              isEventSource: true,
              eventPriorTier: 'tier1',
              sourceEntry: { label: 'SWE-bench', value: 'Top 5' },
            },
            {
              canonicalId: 'podcast:dwarkesh-ep99',
              section: 'creators-labs',
              sourceId: 'creators_labs',
              sourceLabel: 'Dwarkesh Podcast',
              titleEn: 'Dwarkesh Podcast Ep 99',
              rawSummaryEn: 'Deep technical interview.',
              url: 'https://www.dwarkeshpatel.com/p/ep99',
              publishedAt: '2026-12-17T00:00:00Z',
              metricKind: 'post',
              metricValue: 1,
              nativeDelta24h: 1,
              unitLabel: '集',
              badge: '播客',
              isEventSource: true,
              eventPriorTier: 'tier2',
              sourceEntry: { label: 'Dwarkesh', value: '播客单集' },
            },
            {
              canonicalId: 'mcp:org/postgres-readonly',
              section: 'agent-ecosystem',
              sourceId: 'mcp_registry',
              sourceLabel: 'Official MCP Registry',
              titleEn: 'postgres-readonly MCP server',
              rawSummaryEn: 'New MCP registry addition.',
              url: 'https://registry.modelcontextprotocol.io/',
              publishedAt: '2026-12-17T00:00:00Z',
              metricKind: 'event',
              metricValue: 1,
              nativeDelta24h: 1,
              unitLabel: '收录',
              badge: 'MCP 新增',
              isEventSource: true,
              eventPriorTier: 'tier3',
              sourceEntry: { label: 'MCP Registry', value: '新增' },
            },
          ];
        },
      },
      {
        id: 'package_pulse',
        name: 'Package Pulse',
        section: 'package-pulse',
        async fetch() {
          return [
            {
              canonicalId: 'pkg:pypi:mcp',
              section: 'package-pulse',
              sourceId: 'package_pulse',
              sourceLabel: 'PyPI',
              titleEn: 'mcp',
              rawSummaryEn: 'MCP Python SDK',
              url: 'https://pypi.org/project/mcp/',
              publishedAt: '2026-12-17T00:00:00Z',
              metricKind: 'downloads',
              metricValue: pkgDownloads,
              nativeDelta24h: pkgDownloads,
              unitLabel: '/d',
              sourceEntry: { label: 'PyPI', value: `${pkgDownloads}/d`, raw_value: pkgDownloads },
              packagePulse: {
                registry: 'pypi',
                name: 'mcp',
                dailyDownloads: pkgDownloads,
              },
            },
          ];
        },
      },
    ];

    // Day 1 (only package pulse baseline so Day 2 has growth)
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-16T06:17:00+08:00'),
      adapters: [makeDayAdapters(100000)[4]!],
    });

    // Day 2: full scoring test
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: makeDayAdapters(120000),
    });

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const daily = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-17.json'), 'utf-8'),
    );

    const mById = new Map<string, (typeof monthly.signals)[number]>(
      monthly.signals.map((s: { id: string }) => [s.id, s]),
    );
    const dById = new Map<string, (typeof daily.signals)[number]>(
      daily.signals.map((s: { id: string }) => [s.id, s]),
    );

    // 1. Anchor hit + 2 extra sources (cap +20) + high secondary community (+5) = 75 + 25 = 100
    expect(mById.get('repo:org/anchor-hit')).toMatchObject({
      jomo_score: 100,
      score_breakdown: { base: 75, co_occurrence: 25 },
    });
    expect(dById.get('repo:org/anchor-hit')).toMatchObject({
      jomo_score: 100,
      score_breakdown: { base: 75, co_occurrence: 25 },
    });

    // 2. Dual-window anchors: same delta=100 scores higher Base in Daily (55) than Monthly (45),
    // and HN 120 pts (<200) adds only +12 (not +17)
    expect(dById.get('repo:org/mid-growth')).toMatchObject({
      jomo_score: 67,
      score_breakdown: { base: 55, co_occurrence: 12 },
    });
    expect(mById.get('repo:org/mid-growth')).toMatchObject({
      jomo_score: 57,
      score_breakdown: { base: 45, co_occurrence: 12 },
    });

    // 3. 3-tier event priors in Monthly + mild age decay in Daily
    const mTier1 = mById.get('bench:swebench:verified-dec');
    const dTier1 = dById.get('bench:swebench:verified-dec');
    expect(mTier1.score_breakdown.base).toBeGreaterThanOrEqual(68);
    expect(mTier1.score_breakdown.base).toBeLessThanOrEqual(72);
    expect(dTier1.score_breakdown.base).toBeLessThan(mTier1.score_breakdown.base);
    expect(dTier1.score_breakdown.base).toBeGreaterThanOrEqual(60);

    const mTier2 = mById.get('podcast:dwarkesh-ep99');
    expect(mTier2.score_breakdown.base).toBeGreaterThanOrEqual(58);
    expect(mTier2.score_breakdown.base).toBeLessThanOrEqual(65);

    const mTier3 = mById.get('mcp:org/postgres-readonly');
    expect(mTier3.score_breakdown.base).toBeGreaterThanOrEqual(44);
    expect(mTier3.score_breakdown.base).toBeLessThanOrEqual(54);

    // 4. package-pulse computes daily_avg = 110000 and growth_pct = 20%, excluded from signals[]
    expect(monthly.signals.some((s: { section: string }) => s.section === 'package-pulse')).toBe(
      false,
    );
    expect(monthly.packages.pypi).toEqual([
      expect.objectContaining({
        name: 'mcp',
        daily_avg: 110000,
        growth_pct: 20,
      }),
    ]);
  });

  it('enforces Daily 3-day cooldown with 1.5x surge cooldown break, release exemption, and never cools Monthly Edition', async () => {
    const dataDir = makeTempDataDir();

    const makeRepo = (slug: string, stars: number, delta24h: number): RawSourceItem => ({
      canonicalId: `repo:${slug}`,
      section: 'open-source',
      sourceId: 'github_trending',
      sourceLabel: 'GitHub Trending',
      titleEn: `${slug} — AI repo`,
      rawSummaryEn: 'Agent tooling repo.',
      url: `https://github.com/${slug}`,
      publishedAt: '2026-12-01T00:00:00Z',
      metricKind: 'stars',
      metricValue: stars,
      nativeDelta24h: delta24h,
      unitLabel: '★',
      sourceEntry: { label: 'GitHub Trending', value: `${stars}★`, raw_value: stars },
    });

    const releaseItem: RawSourceItem = {
      canonicalId: 'release:org/tool@v2.0.0',
      section: 'releases',
      sourceId: 'github_releases',
      sourceLabel: 'GitHub Releases',
      titleEn: 'org/tool v2.0.0',
      rawSummaryEn: 'Major release.',
      url: 'https://github.com/org/tool/releases/tag/v2.0.0',
      publishedAt: '2026-12-10T00:00:00Z',
      metricKind: 'release',
      metricValue: 1,
      nativeDelta24h: 1,
      unitLabel: '版本',
      badge: 'v2.0.0',
      isEventSource: true,
      eventPriorTier: 'tier1',
      sourceEntry: { label: 'GitHub Releases', value: 'v2.0.0' },
    };

    const runDay = async (dateIso: string, items: RawSourceItem[]) =>
      runPipeline({
        dataDir,
        configDir: CONFIG_DIR,
        clock: createFixedClock(dateIso),
        adapters: [
          {
            id: 'multi_test',
            name: 'Multi Test',
            section: 'open-source',
            async fetch() {
              return items;
            },
          },
        ],
      });

    // Day 1 (2026-12-10): all 3 featured in Daily
    await runDay('2026-12-10T06:17:00+08:00', [
      makeRepo('org/steady-hot', 2000, 400),
      makeRepo('org/surge-break', 1500, 300),
      releaseItem,
    ]);

    const cooldownPath = path.join(dataDir, 'state/cooldowns.json');
    expect(fs.existsSync(cooldownPath)).toBe(true);

    const day1Daily = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-10.json'), 'utf-8'),
    );
    expect(day1Daily.signals.map((s: { id: string }) => s.id)).toContain('repo:org/steady-hot');
    expect(day1Daily.signals.map((s: { id: string }) => s.id)).toContain('repo:org/surge-break');
    expect(day1Daily.meta.stats.cooldown_hidden_count).toBe(0);

    // Day 2 (2026-12-11):
    // - steady-hot: +500 (< 1.5 * 400 = 600) -> HIDDEN in Daily, visible in Monthly!
    // - surge-break: +450 (>= 1.5 * 300 = 450) -> BREAKS cooldown (`cooldown_break: true`)!
    // - release: exempt from cooldown -> stays visible in Daily!
    await runDay('2026-12-11T06:17:00+08:00', [
      makeRepo('org/steady-hot', 2500, 500),
      makeRepo('org/surge-break', 1950, 450),
      releaseItem,
    ]);

    const day2Daily = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-11.json'), 'utf-8'),
    );
    const day2Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );

    expect(day2Daily.meta.stats.cooldown_hidden_count).toBe(1);
    expect(day2Daily.signals.map((s: { id: string }) => s.id)).not.toContain('repo:org/steady-hot');
    expect(day2Daily.signals.find((s: { id: string }) => s.id === 'repo:org/surge-break')).toMatchObject({
      cooldown_break: true,
    });
    expect(day2Daily.signals.map((s: { id: string }) => s.id)).toContain('release:org/tool@v2.0.0');

    // Monthly Edition NEVER cools down
    expect(day2Monthly.meta.stats.cooldown_hidden_count).toBe(0);
    expect(day2Monthly.signals.map((s: { id: string }) => s.id)).toContain('repo:org/steady-hot');

    // Day 4 (2026-12-13, daysSince = 3 <= 3): steady-hot (+400 < 600) STILL hidden in Daily
    await runDay('2026-12-13T06:17:00+08:00', [makeRepo('org/steady-hot', 2900, 400)]);
    const day4Daily = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-13.json'), 'utf-8'),
    );
    expect(day4Daily.meta.stats.cooldown_hidden_count).toBe(1);
    expect(day4Daily.signals).toHaveLength(0);

    // Day 5 (2026-12-14, daysSince = 4 > 3): steady-hot cooldown expired -> re-appears normally!
    await runDay('2026-12-14T06:17:00+08:00', [makeRepo('org/steady-hot', 3200, 300)]);
    const day5Daily = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-14.json'), 'utf-8'),
    );
    expect(day5Daily.meta.stats.cooldown_hidden_count).toBe(0);
    expect(day5Daily.signals).toEqual([
      expect.objectContaining({
        id: 'repo:org/steady-hot',
        cooldown_break: false,
      }),
    ]);
  });

  it('enforces ADR 0002 tiered storage: Top-60 slim Monthly Edition with full KPI counts, month rollover freeze, 45-day snapshot pruning, 6-month rollup pruning, and 7-day rolling Daily Editions', async () => {
    const dataDir = makeTempDataDir();

    // Seed old snapshots (46 days before 2026-12-31 = 2026-11-15 -> prune; 44 days = 2026-11-17 -> keep)
    const snapsDir = path.join(dataDir, 'state/snapshots');
    fs.mkdirSync(snapsDir, { recursive: true });
    fs.writeFileSync(
      path.join(snapsDir, '2026-11-15.json'),
      JSON.stringify({ schema_version: 1, date: '2026-11-15', generated_at: '2026-11-15T06:17:00+08:00', source_health: [], signals: [] }),
    );
    fs.writeFileSync(
      path.join(snapsDir, '2026-11-17.json'),
      JSON.stringify({ schema_version: 1, date: '2026-11-17', generated_at: '2026-11-17T06:17:00+08:00', source_health: [], signals: [] }),
    );

    // Seed 7-month-old frozen internal rollup (should be pruned) + its permanent public Monthly Edition (must stay!)
    const rollupDir = path.join(dataDir, 'state/monthly-rollup');
    const monthlyDir = path.join(dataDir, 'editions/monthly');
    fs.mkdirSync(rollupDir, { recursive: true });
    fs.mkdirSync(monthlyDir, { recursive: true });
    fs.writeFileSync(
      path.join(rollupDir, '2026-05.json'),
      JSON.stringify({ schema_version: 1, month: '2026-05', updated_at: '2026-06-01T06:17:00+08:00', frozen: true, signals: {}, packages: { pypi: {}, npm: {} } }),
    );
    fs.writeFileSync(
      path.join(monthlyDir, '2026-05.json'),
      JSON.stringify({ schema_version: 1, type: 'monthly', period: '2026-05', generated_at: '2026-06-01T06:17:00+08:00', frozen: true, meta: { stats: { total_signals: 10, published_signals: 10, top_jomo_score: 80, top_signal_title: 'Archive', healthy_sources: 1, total_sources: 1, cooldown_hidden_count: 0, section_counts: {} } }, signals: [], packages: { pypi: [], npm: [] } }),
    );

    // Build 68 open-source repos + 2 papers = 70 total signals in 2026-12
    const bulkItems: RawSourceItem[] = [];
    for (let i = 1; i <= 68; i += 1) {
      bulkItems.push({
        canonicalId: `repo:org/ai-project-${String(i).padStart(2, '0')}`,
        section: 'open-source',
        sourceId: 'github_trending',
        sourceLabel: 'GitHub Trending',
        titleEn: `org/ai-project-${i} — AI tooling repo`,
        rawSummaryEn: 'Agent framework.',
        url: `https://github.com/org/ai-project-${i}`,
        publishedAt: '2026-12-05T00:00:00Z',
        metricKind: 'stars',
        metricValue: 100 + i * 50,
        nativeDelta24h: 10 + i * 5,
        unitLabel: '★',
        sourceEntry: { label: 'GitHub Trending', value: `${100 + i * 50}★`, raw_value: 100 + i * 50 },
      });
    }
    for (let i = 1; i <= 2; i += 1) {
      bulkItems.push({
        canonicalId: `paper:2612.0000${i}`,
        section: 'papers',
        sourceId: 'hf_daily_papers',
        sourceLabel: 'HF Daily Papers',
        titleEn: `Frontier Paper ${i}`,
        rawSummaryEn: 'Sparse decoding paper.',
        url: `https://arxiv.org/abs/2612.0000${i}`,
        publishedAt: '2026-12-10T00:00:00Z',
        metricKind: 'upvotes',
        metricValue: 120 + i * 20,
        nativeDelta24h: 30,
        unitLabel: '▲',
        sourceEntry: { label: 'HF Daily Papers', value: `${120 + i * 20}▲`, raw_value: 120 + i * 20 },
      });
    }

    const bulkAdapter: SourceAdapter = {
      id: 'bulk_test',
      name: 'Bulk Test',
      section: 'open-source',
      async fetch() {
        return bulkItems;
      },
    };

    // Run 7 days in late December (2026-12-25 .. 2026-12-31)
    for (let day = 25; day <= 31; day += 1) {
      await runPipeline({
        dataDir,
        configDir: CONFIG_DIR,
        clock: createFixedClock(`2026-12-${day}T06:17:00+08:00`),
        adapters: [bulkAdapter],
      });
    }

    // 1. Internal rollup keeps 100% (70 signals), slim Monthly Edition caps open-source to Top 60 (62 published)
    const decRollup = JSON.parse(fs.readFileSync(path.join(rollupDir, '2026-12.json'), 'utf-8'));
    expect(Object.keys(decRollup.signals)).toHaveLength(70);

    const decMonthly = JSON.parse(fs.readFileSync(path.join(monthlyDir, '2026-12.json'), 'utf-8'));
    expect(decMonthly.frozen).toBe(false);
    expect(decMonthly.signals.filter((s: { section: string }) => s.section === 'open-source')).toHaveLength(60);
    expect(decMonthly.signals.filter((s: { section: string }) => s.section === 'papers')).toHaveLength(2);
    expect(decMonthly.meta.stats.published_signals).toBe(62);
    expect(decMonthly.meta.stats.total_signals).toBe(70);
    expect(decMonthly.meta.stats.section_counts['open-source']).toBe(68);
    expect(decMonthly.meta.stats.section_counts.papers).toBe(2);

    // 2. 45-day snapshot retention & 6-month frozen rollup pruning (public edition preserved)
    expect(fs.existsSync(path.join(snapsDir, '2026-11-15.json'))).toBe(false);
    expect(fs.existsSync(path.join(snapsDir, '2026-11-17.json'))).toBe(true);
    expect(fs.existsSync(path.join(rollupDir, '2026-05.json'))).toBe(false);
    expect(fs.existsSync(path.join(monthlyDir, '2026-05.json'))).toBe(true);

    // 3. Month rollover on 2027-01-01 freezes 2026-12 and enforces 7-day rolling Daily Editions on disk
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2027-01-01T06:17:00+08:00'),
      adapters: [
        {
          id: 'jan_test',
          name: 'Jan Test',
          section: 'open-source',
          async fetch() {
            return [
              {
                canonicalId: 'repo:org/jan-newborn',
                section: 'open-source',
                sourceId: 'github_trending',
                sourceLabel: 'GitHub Trending',
                titleEn: 'org/jan-newborn — First repo of 2027',
                rawSummaryEn: 'Fresh 2027 AI agent.',
                url: 'https://github.com/org/jan-newborn',
                publishedAt: '2027-01-01T01:00:00Z',
                metricKind: 'stars',
                metricValue: 320,
                nativeDelta24h: 320,
                unitLabel: '★',
                sourceEntry: { label: 'GitHub Trending', value: '320★', raw_value: 320 },
              },
            ];
          },
        },
      ],
    });

    // 2026-12 is now permanently frozen in both public edition and internal rollup
    const frozenDecMonthly = JSON.parse(fs.readFileSync(path.join(monthlyDir, '2026-12.json'), 'utf-8'));
    const frozenDecRollup = JSON.parse(fs.readFileSync(path.join(rollupDir, '2026-12.json'), 'utf-8'));
    expect(frozenDecMonthly.frozen).toBe(true);
    expect(frozenDecRollup.frozen).toBe(true);

    // Index reflects 2027-01 (active) + 2026-12 (frozen) + 7 rolling daily dates
    const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'));
    expect(index.latest_month).toBe('2027-01');
    expect(index.latest_daily).toBe('2027-01-01');
    expect(index.months.find((m: { period: string }) => m.period === '2027-01')).toMatchObject({
      frozen: false,
    });
    expect(index.months.find((m: { period: string }) => m.period === '2026-12')).toMatchObject({
      frozen: true,
      total_signals: 70,
    });
    expect(index.daily_dates).toHaveLength(7);

    // On-disk editions/daily/ pruned to 7 dated files + latest.json (2026-12-25.json removed!)
    const dailyFiles = fs
      .readdirSync(path.join(dataDir, 'editions/daily'))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();
    expect(dailyFiles).toHaveLength(7);
    expect(dailyFiles).not.toContain('2026-12-25.json');
    expect(dailyFiles[dailyFiles.length - 1]).toBe('2027-01-01.json');
    expect(fs.existsSync(path.join(dataDir, 'editions/daily/latest.json'))).toBe(true);
  });
});
