import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  validateEdition,
  validateEditionIndex,
  type Edition,
  type EditionIndex,
} from '@shared/index';
import type { HttpClient, HttpRequest, HttpResponse } from '@pipeline/types';
import { runLegacyBackfill } from '@pipeline/backfill';
import { createFixedClock, noopSleep } from './helpers/pipeline-seam';

const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function writeText(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
}

function writeJson(filePath: string, data: unknown): void {
  writeText(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function createStubHttpClient(
  handler: (req: HttpRequest) => HttpResponse | Promise<HttpResponse>,
): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      return handler(req);
    },
  };
}

describe('Seam 3: Legacy GitHub backfill cleaning, metadata cache, dedup-before-translation, and 2026-12 merge', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses all 4 heterogeneous jwj330 formats + todayJob, rejects 2025-12-29 fake deltas, malformed slugs, NSFW, non-AI, demo/job posts, and naturally skips missing 2026-09', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-');
    const todayJobDir = makeTempDir('jomo-todayjob-');
    const dataDir = makeTempDir('jomo-backfill-data-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    // 1. jwj330 Format 1: 2025-12 language Top 10 Markdown (2025-12-03 & 2025-12-28)
    writeText(
      path.join(jwj330Dir, 'content/post/github20251203/index.md'),
      [
        '---',
        'title: "GitHub各编程语言Stars Top 10仓库20251203"',
        '---',
        '## PYTHON 语言Top 10仓库',
        '',
        '| 排名 | 仓库名称 | Stars数 | 描述 | 更新时间 |',
        '|------|----------|---------|------|----------|',
        '| 1 | [public-apis/public-apis](https://github.com/public-apis/public-apis) | 382,477 | A collective list of free APIs | 2025-12-03 |',
        '| 2 | [huggingface/transformers](https://github.com/huggingface/transformers) | 153,380 | Transformers: machine learning framework for LLMs and multimodal models | 2025-12-03 |',
        '| 3 | [nsfw-org/ai-porn-generator](https://github.com/nsfw-org/ai-porn-generator) | 19,200 | NSFW uncensored porn AI image generator | 2025-12-03 |',
        '| 4 | [broken-slug-only](https://github.com/broken-slug-only) | 99,999 | AI broken repo name without slash | 2025-12-03 |',
      ].join('\n'),
    );
    writeText(
      path.join(jwj330Dir, 'content/post/github20251228/index.md'),
      [
        '## PYTHON 语言Top 10仓库',
        '| 排名 | 仓库名称 | Stars数 | 描述 | 更新时间 |',
        '|------|----------|---------|------|----------|',
        '| 1 | [huggingface/transformers](https://github.com/huggingface/transformers) | 155,100 | Transformers: machine learning framework for LLMs and multimodal models | 2025-12-28 |',
      ].join('\n'),
    );

    // Dirty data: anagithub20251229 Day-1 full-baseline fake deltas (+452,853 & +155,120) — MUST be rejected!
    writeText(
      path.join(jwj330Dir, 'content/post/anagithub20251229/index.md'),
      [
        '# GitHub Top500增长榜20251229',
        '| 排名 | 仓库 | Stars | 增长 | 创建时间 | 最后更新 |',
        '|------|------|-------|------|----------|----------|',
        '| 1 | [codecrafters-io/build-your-own-x](https://github.com/codecrafters-io/build-your-own-x) | 452,853 | +452,853 | 2018-05-09 | 2025-12-26 |',
        '| 2 | [huggingface/transformers](https://github.com/huggingface/transformers) | 155,120 | +155,120 | 2018-10-29 | 2025-12-29 |',
        '| 3 | [fake-day1/ai-agent-old](https://github.com/fake-day1/ai-agent-old) | 88,000 | +88,000 | 2022-01-01 | 2025-12-29 |',
      ].join('\n'),
    );

    // Non-data Hugo demo post — MUST be ignored
    writeText(
      path.join(jwj330Dir, 'content/post/markdown-syntax/index.md'),
      '# Markdown Syntax Guide\n| A | B |\n|---|---|\n| [demo/ai-llm-fake](https://github.com/demo/ai-llm-fake) | 50,000 |',
    );

    // 2. jwj330 Format 2: github_top_1000 snapshots (2025-12-29..31 & 2026-01-01..31, no description)
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_1000_20251229.json'), [
      { id: 1, full_name: 'huggingface/transformers', stars: 155120, forks: 31000, created_at: '2018-10-29', offertime: '2025-12-29' },
      { id: 2, full_name: 'codecrafters-io/build-your-own-x', stars: 452853, forks: 42478, created_at: '2018-05-09', offertime: '2025-12-29' },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_1000_20251231.json'), [
      { id: 1, full_name: 'huggingface/transformers', stars: 155380, forks: 31050, created_at: '2018-10-29', offertime: '2025-12-31' },
      { id: 2, full_name: 'codecrafters-io/build-your-own-x', stars: 453200, forks: 42500, created_at: '2018-05-09', offertime: '2025-12-31' },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_1000_20260101.json'), [
      { id: 3, full_name: 'vllm-project/vllm', stars: 41000, forks: 6000, created_at: '2023-02-09', offertime: '2026-01-01' },
      { id: 4, full_name: 'facebook/react', stars: 241000, forks: 49000, created_at: '2013-05-24', offertime: '2026-01-01' },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_1000_20260131.json'), [
      { id: 3, full_name: 'vllm-project/vllm', stars: 44200, forks: 6400, created_at: '2023-02-09', offertime: '2026-01-31' },
      { id: 4, full_name: 'facebook/react', stars: 242500, forks: 49200, created_at: '2013-05-24', offertime: '2026-01-31' },
    ]);

    // 3. jwj330 Format 3: gharchive_growth_past_month JSON (2026-03)
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260331.json'), [
      {
        id: '1103012935',
        full_name: 'openclaw/openclaw',
        growth: 23618,
        stars: 224760,
        forks: 4799,
        description: 'Your own personal AI assistant and autonomous agent platform.',
        html_url: 'https://github.com/openclaw/openclaw',
        offertime: '2026-03-31',
      },
      {
        id: '999001',
        full_name: 'torvalds/linux',
        growth: 5200,
        stars: 215000,
        forks: 60000,
        description: 'Linux kernel source tree',
        html_url: 'https://github.com/torvalds/linux',
        offertime: '2026-03-31',
      },
    ]);

    // 4. jwj330 Format 4: anagithub embedded ECharts JS supplementing a month with no scriptData JSON (2026-04)
    writeText(
      path.join(jwj330Dir, 'content/post/anagithub20260430/index.md'),
      [
        '---',
        'title: "2026-04-30 GitHub增长趋势报告"',
        '---',
        '<script type="text/javascript">',
        'var dataMap = {',
        `  'daily': {"categories": ["karpathy/autoresearch"], "data": [190]},`,
        `  'weekly': {"categories": ["karpathy/autoresearch"], "data": [1200]},`,
        `  'monthly': {"categories": ["karpathy/autoresearch", "vuejs/vue"], "data": [12119, 980]}`,
        '};',
        '</script>',
      ].join('\n'),
    );

    // 5. jwj330 Format 2b: github_top_5000 JSON for 2026-10 (notice 2026-09 is deliberately absent!)
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_5000_20261011.json'), [
      {
        id: 501,
        full_name: 'anthropics/claude-code',
        stars: 60000,
        forks: 4000,
        description: 'Agentic coding CLI powered by Claude LLM',
        html_url: 'https://github.com/anthropics/claude-code',
        created_at: '2025-02-24T00:00:00Z',
      },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_5000_20261031.json'), [
      {
        id: 501,
        full_name: 'anthropics/claude-code',
        stars: 66500,
        forks: 4500,
        description: 'Agentic coding CLI powered by Claude LLM',
        html_url: 'https://github.com/anthropics/claude-code',
        created_at: '2025-02-24T00:00:00Z',
      },
    ]);

    // 6. todayJob: 2026-11 Trending post + 51job post that MUST be ignored
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-11-10/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 55,000 | TypeScript | 2026-11-10 23:44 |',
        '| [dream-num/univer](https://github.com/dream-num/univer) | 25,333 | TypeScript | 2026-11-10 23:44 |',
      ].join('\n'),
    );
    writeText(
      path.join(todayJobDir, 'content/post/51job-2026-11-10/index.md'),
      [
        '# 每日招聘 51job',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [fake-job/ai-engineer-hiring](https://github.com/fake-job/ai-engineer-hiring) | 99,999 | Python | 2026-11-10 10:00 |',
      ].join('\n'),
    );

    const mockGitHubRepos: Record<
      string,
      {
        full_name: string;
        description: string;
        topics: string[];
        language: string;
        stargazers_count: number;
        created_at: string;
        archived: boolean;
      }
    > = {
      'huggingface/transformers': {
        full_name: 'huggingface/transformers',
        description: 'Transformers: machine learning framework for LLMs and multimodal models',
        topics: ['llm', 'transformers', 'machine-learning'],
        language: 'Python',
        stargazers_count: 155380,
        created_at: '2018-10-29T13:56:00Z',
        archived: false,
      },
      'codecrafters-io/build-your-own-x': {
        full_name: 'codecrafters-io/build-your-own-x',
        description: 'Master programming by recreating your favorite technologies from scratch.',
        topics: ['tutorials', 'programming'],
        language: 'Markdown',
        stargazers_count: 453200,
        created_at: '2018-05-09T12:03:18Z',
        archived: false,
      },
      'vllm-project/vllm': {
        full_name: 'vllm-project/vllm',
        description: 'A high-throughput and memory-efficient inference and serving engine for LLMs',
        topics: ['llm', 'inference', 'cuda'],
        language: 'Python',
        stargazers_count: 44200,
        created_at: '2023-02-09T00:00:00Z',
        archived: false,
      },
      'facebook/react': {
        full_name: 'facebook/react',
        description: 'The library for web and native user interfaces.',
        topics: ['javascript', 'ui', 'react'],
        language: 'JavaScript',
        stargazers_count: 242500,
        created_at: '2013-05-24T16:15:54Z',
        archived: false,
      },
      'openclaw/openclaw': {
        full_name: 'openclaw/openclaw',
        description: 'Your own personal AI assistant and autonomous agent platform.',
        topics: ['ai', 'agent', 'assistant'],
        language: 'TypeScript',
        stargazers_count: 224760,
        created_at: '2025-11-24T00:00:00Z',
        archived: false,
      },
      'karpathy/autoresearch': {
        full_name: 'karpathy/autoresearch',
        description: 'Autonomous AI research agent iterating on LLM training experiments.',
        topics: ['llm', 'agent', 'research'],
        language: 'Python',
        stargazers_count: 28500,
        created_at: '2026-03-10T00:00:00Z',
        archived: false,
      },
      'vuejs/vue': {
        full_name: 'vuejs/vue',
        description: 'A progressive JavaScript framework for building UI on the web.',
        topics: ['javascript', 'frontend'],
        language: 'TypeScript',
        stargazers_count: 209800,
        created_at: '2013-07-29T03:24:51Z',
        archived: false,
      },
      'anthropics/claude-code': {
        full_name: 'anthropics/claude-code',
        description: 'Agentic coding CLI powered by Claude LLM',
        topics: ['claude', 'coding-agent', 'ai'],
        language: 'TypeScript',
        stargazers_count: 66500,
        created_at: '2025-02-24T00:00:00Z',
        archived: false,
      },
      'chromedevtools/chrome-devtools-mcp': {
        full_name: 'ChromeDevTools/chrome-devtools-mcp',
        description: 'Chrome DevTools Model Context Protocol (MCP) server for AI coding agents',
        topics: ['mcp', 'ai', 'agent'],
        language: 'TypeScript',
        stargazers_count: 55000,
        created_at: '2026-01-15T00:00:00Z',
        archived: false,
      },
      'dream-num/univer': {
        full_name: 'dream-num/univer',
        description: 'Full-stack spreadsheet and document suite for web apps',
        topics: ['spreadsheet', 'canvas', 'typescript'],
        language: 'TypeScript',
        stargazers_count: 25333,
        created_at: '2022-05-01T00:00:00Z',
        archived: false,
      },
    };

    const httpClient = createStubHttpClient((req): HttpResponse => {
      const match = req.url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/?#]+)/i);
      if (match?.[1]) {
        const key = match[1].toLowerCase();
        const repo = mockGitHubRepos[key];
        if (repo) {
          return {
            status: 200,
            ok: true,
            headers: { 'x-ratelimit-remaining': '4999' },
            text: JSON.stringify(repo),
          };
        }
        return {
          status: 404,
          ok: false,
          headers: {},
          text: JSON.stringify({ message: 'Not Found' }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: '' };
    });

    const result = await runLegacyBackfill({
      jwj330Dir,
      todayJobDir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
    });

    // Naturally skips missing 2026-09; includes 2025-12, 2026-01, 2026-03, 2026-04, 2026-10, 2026-11
    expect(result.monthsWritten).toEqual([
      '2026-11',
      '2026-10',
      '2026-04',
      '2026-03',
      '2026-01',
      '2025-12',
    ]);
    expect(result.monthsWritten).not.toContain('2026-09');
    expect(fs.existsSync(path.join(dataDir, 'editions/monthly/2026-09.json'))).toBe(false);

    // Validate editions/index.json
    const indexJson = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    ) as EditionIndex;
    expect(validateEditionIndex(indexJson)).toMatchObject({ ok: true, errors: [] });
    expect(indexJson.months.map((m) => m.period)).toEqual([
      '2026-11',
      '2026-10',
      '2026-04',
      '2026-03',
      '2026-01',
      '2025-12',
    ]);

    // Validate 2025-12: real snapshot diff (155,380 - 153,380 = +2,000), NOT +155,120 fake Day-1 delta!
    const dec2025 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2025-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(dec2025)).toMatchObject({ ok: true, errors: [] });
    expect(dec2025.frozen).toBe(true);
    expect(dec2025.signals.map((s) => s.id)).toEqual(['repo:huggingface/transformers']);
    expect(dec2025.signals[0]!.primary_metric.delta_month).toBe(2000);
    expect(dec2025.signals[0]!.primary_metric.current).toBe(155380);
    expect(dec2025.signals[0]!.primary_metric.delta_kind).toBe('monthly');

    // Validate 2026-01: vllm (+3,200) kept, facebook/react dropped
    const jan2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-01.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(jan2026)).toMatchObject({ ok: true, errors: [] });
    expect(jan2026.signals.map((s) => s.id)).toEqual(['repo:vllm-project/vllm']);
    expect(jan2026.signals[0]!.primary_metric.delta_month).toBe(3200);

    // Validate 2026-03: gharchive_growth openclaw (+23,618) kept, torvalds/linux dropped
    const mar2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-03.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(mar2026)).toMatchObject({ ok: true, errors: [] });
    expect(mar2026.signals.map((s) => s.id)).toEqual(['repo:openclaw/openclaw']);
    expect(mar2026.signals[0]!.primary_metric.delta_month).toBe(23618);

    // Validate 2026-04: ECharts JS fallback karpathy/autoresearch (+12,119) kept, vuejs/vue dropped
    const apr2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-04.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(apr2026)).toMatchObject({ ok: true, errors: [] });
    expect(apr2026.signals.map((s) => s.id)).toEqual(['repo:karpathy/autoresearch']);
    expect(apr2026.signals[0]!.primary_metric.delta_month).toBe(12119);
    expect(apr2026.signals[0]!.primary_metric.current).toBe(28500);

    // Validate 2026-10: github_top_5000 claude-code (+6,500)
    const oct2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-10.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(oct2026)).toMatchObject({ ok: true, errors: [] });
    expect(oct2026.signals.map((s) => s.id)).toEqual(['repo:anthropics/claude-code']);
    expect(oct2026.signals[0]!.primary_metric.delta_month).toBe(6500);

    // Validate 2026-11: chrome-devtools-mcp kept (total_only), univer & 51job ignored
    const nov2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-11.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(nov2026)).toMatchObject({ ok: true, errors: [] });
    expect(nov2026.signals.map((s) => s.id)).toEqual(['repo:chromedevtools/chrome-devtools-mcp']);
    expect(nov2026.signals[0]!.primary_metric.delta_kind).toBe('total_only');
    expect(nov2026.signals[0]!.primary_metric.appearances).toBe(1);
    expect(nov2026.signals[0]!.primary_metric.delta_month).toBe(0);
  });

  it('enforces zero-fabrication observed_diff vs total_only on todayJob and prefers exact jwj330 snapshot diff when merging 2026-10', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-s2-');
    const todayJobDir = makeTempDir('jomo-todayjob-s2-');
    const dataDir = makeTempDir('jomo-data-s2-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    // 2026-10 jwj330 snapshots: shared repo gains +4,500 over 20 days
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_5000_20261011.json'), [
      {
        id: 1,
        full_name: 'vercel-labs/agent-browser',
        stars: 40000,
        forks: 2000,
        description: 'Headless browser CLI built for AI coding agents',
        created_at: '2026-02-01T00:00:00Z',
      },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_5000_20261031.json'), [
      {
        id: 1,
        full_name: 'vercel-labs/agent-browser',
        stars: 44500,
        forks: 2200,
        description: 'Headless browser CLI built for AI coding agents',
        created_at: '2026-02-01T00:00:00Z',
      },
    ]);

    // 2026-10 todayJob: overlapping vercel-labs/agent-browser (+600 over 2 days) + todayJob-only AI repo
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-10-22/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) | 43,200 | Rust | 2026-10-22 23:44 |',
        '| [ag-ui-protocol/ag-ui](https://github.com/ag-ui-protocol/ag-ui) | 12,000 | TypeScript | 2026-10-22 23:44 |',
      ].join('\n'),
    );
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-10-28/index.md'),
      [
        '## 周榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) | 43,800 | Rust | 2026-10-28 23:44 |',
        '| [ag-ui-protocol/ag-ui](https://github.com/ag-ui-protocol/ag-ui) | 13,500 | TypeScript | 2026-10-28 23:44 |',
      ].join('\n'),
    );

    // 2026-11 todayJob:
    // - repo A (multi-day positive diff across 3 distinct days, duplicated across 日榜+周榜 on 11-12)
    // - repo B (2 distinct days with non-positive jitter diff: 22000 -> 21980 -> MUST downgrade to total_only)
    // - repo C (1 distinct day appearing in both 日榜 and 月榜 -> total_only with appearances: 1)
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-11-05/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [org-a/llm-router](https://github.com/org-a/llm-router) | 15,000 | Python | 2026-11-05 23:44 |',
        '| [org-b/mcp-gateway](https://github.com/org-b/mcp-gateway) | 22,000 | Go | 2026-11-05 23:44 |',
      ].join('\n'),
    );
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-11-12/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [org-a/llm-router](https://github.com/org-a/llm-router) | 16,400 | Python | 2026-11-12 23:44 |',
        '## 周榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [org-a/llm-router](https://github.com/org-a/llm-router) | 16,450 | Python | 2026-11-12 23:44 |',
        '| [org-b/mcp-gateway](https://github.com/org-b/mcp-gateway) | 21,980 | Go | 2026-11-12 23:44 |',
      ].join('\n'),
    );
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-11-20/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [org-a/llm-router](https://github.com/org-a/llm-router) | 18,500 | Python | 2026-11-20 23:44 |',
        '| [org-c/rag-studio](https://github.com/org-c/rag-studio) | 72,100 | TypeScript | 2026-11-20 23:44 |',
        '## 月榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [org-c/rag-studio](https://github.com/org-c/rag-studio) | 72,100 | TypeScript | 2026-11-20 23:44 |',
      ].join('\n'),
    );

    const metaBySlug: Record<string, { full_name: string; description: string; topics: string[]; language: string; stargazers_count: number; created_at: string; archived: boolean }> = {
      'vercel-labs/agent-browser': {
        full_name: 'vercel-labs/agent-browser',
        description: 'Headless browser CLI built for AI coding agents',
        topics: ['ai', 'agent', 'browser'],
        language: 'Rust',
        stargazers_count: 44500,
        created_at: '2026-02-01T00:00:00Z',
        archived: false,
      },
      'ag-ui-protocol/ag-ui': {
        full_name: 'ag-ui-protocol/ag-ui',
        description: 'Agent-User Interaction Protocol for AI agents and frontend apps',
        topics: ['agent', 'ai', 'protocol'],
        language: 'TypeScript',
        stargazers_count: 13500,
        created_at: '2026-05-10T00:00:00Z',
        archived: false,
      },
      'org-a/llm-router': {
        full_name: 'org-a/llm-router',
        description: 'High-performance LLM gateway and inference router',
        topics: ['llm', 'inference'],
        language: 'Python',
        stargazers_count: 18500,
        created_at: '2025-08-01T00:00:00Z',
        archived: false,
      },
      'org-b/mcp-gateway': {
        full_name: 'org-b/mcp-gateway',
        description: 'Unified Model Context Protocol server gateway for autonomous agents',
        topics: ['mcp', 'agent'],
        language: 'Go',
        stargazers_count: 22000,
        created_at: '2025-11-01T00:00:00Z',
        archived: false,
      },
      'org-c/rag-studio': {
        full_name: 'org-c/rag-studio',
        description: 'Visual RAG pipeline and vector search workbench for LLMs',
        topics: ['rag', 'llm'],
        language: 'TypeScript',
        stargazers_count: 72100,
        created_at: '2024-06-01T00:00:00Z',
        archived: false,
      },
    };

    const httpClient = createStubHttpClient((req) => {
      const m = req.url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/?#]+)/i);
      const repo = m?.[1] ? metaBySlug[m[1].toLowerCase()] : undefined;
      if (repo) {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify(repo) };
      }
      return { status: 404, ok: false, headers: {}, text: '{}' };
    });

    await runLegacyBackfill({
      jwj330Dir,
      todayJobDir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
    });

    // Check 2026-10 merge
    const oct2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-10.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(oct2026)).toMatchObject({ ok: true, errors: [] });
    expect(oct2026.signals.map((s) => s.id)).toEqual([
      'repo:vercel-labs/agent-browser',
      'repo:ag-ui-protocol/ag-ui',
    ]);
    const mergedAgentBrowser = oct2026.signals[0]!;
    expect(mergedAgentBrowser.primary_metric).toMatchObject({
      source_id: 'github_archive',
      delta_kind: 'monthly',
      delta_month: 4500,
      current: 44500,
      baseline: 40000,
    });
    expect(Object.keys(mergedAgentBrowser.sources).sort()).toEqual([
      'github_archive',
      'github_trending',
    ]);

    const agUi = oct2026.signals[1]!;
    expect(agUi.primary_metric).toMatchObject({
      source_id: 'github_trending',
      delta_kind: 'observed_diff',
      delta_month: 1500,
      baseline: 12000,
      current: 13500,
      appearances: 2,
    });

    // Check 2026-11 zero-fabrication metrics and ordering
    const nov2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-11.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(nov2026)).toMatchObject({ ok: true, errors: [] });
    expect(nov2026.signals.map((s) => s.id)).toEqual([
      'repo:org-a/llm-router',
      'repo:org-b/mcp-gateway',
      'repo:org-c/rag-studio',
    ]);

    // Multi-day positive diff (3 distinct days, deduping same-day 日榜+周榜)
    expect(nov2026.signals[0]!.primary_metric).toMatchObject({
      delta_kind: 'observed_diff',
      baseline: 15000,
      current: 18500,
      delta_month: 3500,
      appearances: 3,
    });

    // Multi-day non-positive jitter diff -> honestly downgraded to total_only
    expect(nov2026.signals[1]!.primary_metric).toMatchObject({
      delta_kind: 'total_only',
      delta_month: 0,
      current: 22000,
      appearances: 2,
    });

    // Single-day appearance (even across 日榜+月榜) -> total_only with appearances: 1
    expect(nov2026.signals[2]!.primary_metric).toMatchObject({
      delta_kind: 'total_only',
      delta_month: 0,
      current: 72100,
      appearances: 1,
    });
  });

  it('persists GitHub metadata cache (including topics, archived, 404) so reruns make zero API requests, rescues AI repos via topics, and truncates each month to Top 60', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-s3-');
    const dataDir = makeTempDir('jomo-data-s3-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    // 2026-02: 3 repos without descriptions (1 vague-name rescued by topics, 1 archived AI repo, 1 deleted 404 repo)
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_1000_20260201.json'), [
      { id: 1, full_name: 'fast-org/bolt-engine', stars: 5000, forks: 300, created_at: '2025-10-01', offertime: '2026-02-01' },
      { id: 2, full_name: 'old-org/legacy-llm-kit', stars: 8000, forks: 400, created_at: '2024-01-01', offertime: '2026-02-01' },
      { id: 3, full_name: 'gone-org/deleted-repo', stars: 9000, forks: 100, created_at: '2025-01-01', offertime: '2026-02-01' },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_1000_20260228.json'), [
      { id: 1, full_name: 'fast-org/bolt-engine', stars: 8500, forks: 450, created_at: '2025-10-01', offertime: '2026-02-28' },
      { id: 2, full_name: 'old-org/legacy-llm-kit', stars: 9200, forks: 420, created_at: '2024-01-01', offertime: '2026-02-28' },
      { id: 3, full_name: 'gone-org/deleted-repo', stars: 9900, forks: 100, created_at: '2025-01-01', offertime: '2026-02-28' },
    ]);

    // 2026-06: 72 AI repos with descriptions -> MUST truncate to Top 60 descending by growth
    const juneRepos = Array.from({ length: 72 }, (_, idx) => {
      const rank = idx + 1;
      const growth = (73 - rank) * 100;
      return {
        id: String(1000 + rank),
        full_name: `ai-lab/agent-tool-${String(rank).padStart(2, '0')}`,
        growth,
        stars: 10000 + growth,
        forks: 200,
        description: `Open-source AI agent workflow engine #${rank}`,
        html_url: `https://github.com/ai-lab/agent-tool-${String(rank).padStart(2, '0')}`,
        offertime: '2026-06-30',
      };
    });
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260630.json'), juneRepos);

    const apiCalls: string[] = [];
    const httpClient = createStubHttpClient((req) => {
      const m = req.url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/?#]+)/i);
      if (m?.[1]) {
        const slug = m[1].toLowerCase();
        apiCalls.push(slug);
        if (slug === 'fast-org/bolt-engine') {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              full_name: 'fast-org/bolt-engine',
              description: 'Fast local runtime written in Rust', // vague description; rescued ONLY by topics!
              topics: ['llm', 'inference'],
              language: 'Rust',
              stargazers_count: 8500,
              created_at: '2025-10-01T00:00:00Z',
              archived: false,
            }),
          };
        }
        if (slug === 'old-org/legacy-llm-kit') {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              full_name: 'old-org/legacy-llm-kit',
              description: 'Archived LLM fine-tuning toolkit',
              topics: ['llm', 'fine-tuning'],
              language: 'Python',
              stargazers_count: 9200,
              created_at: '2024-01-01T00:00:00Z',
              archived: true,
            }),
          };
        }
        if (slug === 'gone-org/deleted-repo') {
          return { status: 404, ok: false, headers: {}, text: JSON.stringify({ message: 'Not Found' }) };
        }
        // June AI repos
        if (slug.startsWith('ai-lab/agent-tool-')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              full_name: slug,
              description: `Open-source AI agent workflow engine`,
              topics: ['ai', 'agent'],
              language: 'Python',
              stargazers_count: 15000,
              created_at: '2026-01-01T00:00:00Z',
              archived: false,
            }),
          };
        }
      }
      return { status: 404, ok: false, headers: {}, text: '{}' };
    });

    // Run 1: fetches metadata from GitHub API and writes cache to disk
    const run1 = await runLegacyBackfill({
      jwj330Dir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
    });

    expect(apiCalls.length).toBeGreaterThan(0);
    expect(run1.uniqueReposEnrichedFromApi).toBe(apiCalls.length);
    expect(fs.existsSync(metadataCachePath)).toBe(true);

    const savedCache = JSON.parse(fs.readFileSync(metadataCachePath, 'utf-8')) as {
      repos: Record<string, { topics: string[]; archived: boolean; not_found: boolean }>;
    };
    expect(savedCache.repos['fast-org/bolt-engine']?.topics).toEqual(['llm', 'inference']);
    expect(savedCache.repos['old-org/legacy-llm-kit']?.archived).toBe(true);
    expect(savedCache.repos['gone-org/deleted-repo']?.not_found).toBe(true);

    // 2026-02: bolt-engine rescued via topics, archived repo kept, 404 repo excluded
    const feb2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-02.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(feb2026)).toMatchObject({ ok: true, errors: [] });
    expect(feb2026.signals.map((s) => s.id)).toEqual([
      'repo:fast-org/bolt-engine',
      'repo:old-org/legacy-llm-kit',
    ]);

    // 2026-06: strictly truncated to Top 60 ordered by real monthly delta
    const jun2026 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-06.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(jun2026)).toMatchObject({ ok: true, errors: [] });
    expect(jun2026.signals).toHaveLength(60);
    expect(jun2026.meta.stats.published_signals).toBe(60);
    expect(jun2026.meta.stats.total_signals).toBe(72);
    expect(jun2026.meta.stats.section_counts['open-source']).toBe(60);
    expect(jun2026.signals[0]!.id).toBe('repo:ai-lab/agent-tool-01');
    expect(jun2026.signals[59]!.id).toBe('repo:ai-lab/agent-tool-60');

    // Run 2: ZERO GitHub API requests because every slug hits persisted disk cache!
    const apiCallsBeforeRun2 = apiCalls.length;
    const run2 = await runLegacyBackfill({
      jwj330Dir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T11:00:00+08:00'),
      env: {},
      sleep: noopSleep,
    });

    expect(apiCalls.length).toBe(apiCallsBeforeRun2);
    expect(run2.uniqueReposEnrichedFromApi).toBe(0);
    expect(run2.uniqueReposFromMetadataCache).toBe(apiCallsBeforeRun2);
  });

  it('filters & caps Top 60 FIRST, globally deduplicates across months, reuses translation-cache.json, translates each uncached unique AI repo ONCE, and backfills all months', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-s4-');
    const dataDir = makeTempDir('jomo-data-s4-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    // Pre-populate metadata cache so this test focuses purely on dedup-before-translation
    const cachedRepos: Record<string, unknown> = {
      'openclaw/openclaw': {
        full_name: 'openclaw/openclaw',
        description: 'Autonomous personal AI agent platform',
        topics: ['ai', 'agent'],
        language: 'TypeScript',
        stargazers_count: 250000,
        created_at: '2025-11-24T00:00:00Z',
        archived: false,
        not_found: false,
        fetched_at: '2026-12-18T00:00:00Z',
      },
      'cached-org/cached-llm': {
        full_name: 'cached-org/cached-llm',
        description: 'Open-source LLM serving runtime with FP8 kernels',
        topics: ['llm', 'inference'],
        language: 'Python',
        stargazers_count: 52000,
        created_at: '2024-05-01T00:00:00Z',
        archived: false,
        not_found: false,
        fetched_at: '2026-12-18T00:00:00Z',
      },
      'facebook/react': {
        full_name: 'facebook/react',
        description: 'The library for web and native user interfaces.',
        topics: ['javascript', 'ui'],
        language: 'JavaScript',
        stargazers_count: 242000,
        created_at: '2013-05-24T00:00:00Z',
        archived: false,
        not_found: false,
        fetched_at: '2026-12-18T00:00:00Z',
      },
    };
    for (let i = 1; i <= 60; i += 1) {
      const slug = `ai-org/may-agent-${String(i).padStart(2, '0')}`;
      cachedRepos[slug] = {
        full_name: slug,
        description: `AI coding agent utility #${i}`,
        topics: ['ai', 'agent'],
        language: 'Python',
        stargazers_count: 10000 + i * 10,
        created_at: '2026-01-01T00:00:00Z',
        archived: false,
        not_found: false,
        fetched_at: '2026-12-18T00:00:00Z',
      };
    }
    writeJson(metadataCachePath, {
      schema_version: 1,
      updated_at: '2026-12-18T00:00:00Z',
      repos: cachedRepos,
    });

    // Pre-populate state/translation-cache.json with cached-org/cached-llm already llm_ok
    writeJson(path.join(dataDir, 'state/translation-cache.json'), {
      schema_version: 1,
      updated_at: '2026-12-17T06:00:00+08:00',
      entries: {
        'repo:cached-org/cached-llm': {
          canonical_id: 'repo:cached-org/cached-llm',
          content_hash: 'pre-existing-hash',
          title_zh: 'cached-llm：已有缓存的 FP8 大模型推理引擎',
          summary_zh: '直接复用历史翻译缓存的中文看点，不应重复触发免费翻译接口调用。',
          tags: ['推理优化', '大语言模型'],
          translation_status: 'llm_ok',
          provider: 'cloudflare:qwen',
          translated_at: '2026-12-10T06:00:00+08:00',
          last_used_at: '2026-12-17',
        },
      },
    });

    // 2026-03: openclaw (+23,000), cached-llm (+6,000), facebook/react (non-AI -> MUST NOT reach LLM)
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260331.json'), [
      { id: '1', full_name: 'openclaw/openclaw', growth: 23000, stars: 224000, description: 'Autonomous personal AI agent platform', offertime: '2026-03-31' },
      { id: '2', full_name: 'cached-org/cached-llm', growth: 6000, stars: 48000, description: 'Open-source LLM serving runtime with FP8 kernels', offertime: '2026-03-31' },
      { id: '3', full_name: 'facebook/react', growth: 3500, stars: 242000, description: 'The library for web and native user interfaces.', offertime: '2026-03-31' },
    ]);

    // 2026-04: openclaw again (+14,000) + cached-llm again (+4,000)
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260430.json'), [
      { id: '1', full_name: 'openclaw/openclaw', growth: 14000, stars: 238000, description: 'Autonomous personal AI agent platform', offertime: '2026-04-30' },
      { id: '2', full_name: 'cached-org/cached-llm', growth: 4000, stars: 52000, description: 'Open-source LLM serving runtime with FP8 kernels', offertime: '2026-04-30' },
    ]);

    // 2026-05: openclaw (+9,500) + 60 other AI repos -> total 61 AI repos, so may-agent-60 (lowest) MUST be truncated at #61 and NEVER sent to LLM!
    const mayList = [
      { id: '1', full_name: 'openclaw/openclaw', growth: 9500, stars: 247500, description: 'Autonomous personal AI agent platform', offertime: '2026-05-31' },
      ...Array.from({ length: 60 }, (_, idx) => {
        const rank = idx + 1;
        return {
          id: String(100 + rank),
          full_name: `ai-org/may-agent-${String(rank).padStart(2, '0')}`,
          growth: (61 - rank) * 50, // may-agent-01 = 3000 ... may-agent-60 = 50 (rank #61 overall!)
          stars: 10000 + rank * 10,
          description: `AI coding agent utility #${rank}`,
          offertime: '2026-05-31',
        };
      }),
    ];
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260531.json'), mayList);

    const llmSentIds: string[] = [];
    const httpClient = createStubHttpClient((req) => {
      if (req.url.includes('api.cloudflare.com/client/v4/accounts/')) {
        const body = JSON.parse(req.body ?? '{}') as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userMsg = body.messages?.find((m) => m.role === 'user')?.content ?? '{}';
        const payload = JSON.parse(userMsg) as { items?: Array<{ id: string; title_en: string }> };
        const items = payload.items ?? [];
        for (const item of items) {
          llmSentIds.push(item.id);
        }
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            success: true,
            result: {
              response: JSON.stringify({
                items: items.map((item) => ({
                  id: item.id,
                  is_ai_related: true,
                  title_zh: `${item.id.replace('repo:', '')}：中文译介标题`,
                  summary_zh: `面向开发者的开源 AI 项目 ${item.id}，提供高可用推理与 Agent 工作流能力。`,
                  tags_zh: ['Agent', '生态与工具链'],
                })),
              }),
            },
          }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: '{}' };
    });

    const env = {
      CF_AI_API_TOKEN: 'test-cf-token',
      CLOUDFLARE_ACCOUNT_ID: 'test-account',
    };

    const run1 = await runLegacyBackfill({
      jwj330Dir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env,
      sleep: noopSleep,
    });

    // openclaw appeared in 3 months, MUST be sent to LLM strictly ONCE!
    expect(llmSentIds.filter((id) => id === 'repo:openclaw/openclaw')).toHaveLength(1);
    // Pre-cached repo, non-AI repo, and truncated #61 repo MUST NEVER be sent to LLM!
    expect(llmSentIds).not.toContain('repo:cached-org/cached-llm');
    expect(llmSentIds).not.toContain('repo:facebook/react');
    expect(llmSentIds).not.toContain('repo:ai-org/may-agent-60');
    // Total unique uncached AI repos translated = openclaw (1) + may-agent-01..59 (59) = 60
    expect(llmSentIds).toHaveLength(60);
    expect(run1.uniqueReposTranslatedViaLlm).toBe(60);
    expect(run1.uniqueReposReusedFromTranslationCache).toBe(1);

    // Verify translation was backfilled identically across all 3 months while keeping each month's real delta
    const mar = JSON.parse(fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-03.json'), 'utf-8')) as Edition;
    const apr = JSON.parse(fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-04.json'), 'utf-8')) as Edition;
    const may = JSON.parse(fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-05.json'), 'utf-8')) as Edition;

    const marOpenclaw = mar.signals.find((s) => s.id === 'repo:openclaw/openclaw')!;
    const aprOpenclaw = apr.signals.find((s) => s.id === 'repo:openclaw/openclaw')!;
    const mayOpenclaw = may.signals.find((s) => s.id === 'repo:openclaw/openclaw')!;
    expect(marOpenclaw.translation_status).toBe('llm_ok');
    expect(marOpenclaw.title_zh).toBe('openclaw/openclaw：中文译介标题');
    expect(aprOpenclaw.title_zh).toBe(marOpenclaw.title_zh);
    expect(mayOpenclaw.title_zh).toBe(marOpenclaw.title_zh);
    expect(marOpenclaw.primary_metric.delta_month).toBe(23000);
    expect(aprOpenclaw.primary_metric.delta_month).toBe(14000);
    expect(mayOpenclaw.primary_metric.delta_month).toBe(9500);

    // Pre-cached translation reused cleanly across both 2026-03 and 2026-04
    expect(mar.signals.find((s) => s.id === 'repo:cached-org/cached-llm')?.title_zh).toBe(
      'cached-llm：已有缓存的 FP8 大模型推理引擎',
    );
    expect(apr.signals.find((s) => s.id === 'repo:cached-org/cached-llm')?.title_zh).toBe(
      'cached-llm：已有缓存的 FP8 大模型推理引擎',
    );

    // Run 2: ZERO additional LLM calls because all 60 newly translated repos were persisted to translation-cache.json!
    const llmCallsBeforeRun2 = llmSentIds.length;
    const run2 = await runLegacyBackfill({
      jwj330Dir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T11:00:00+08:00'),
      env,
      sleep: noopSleep,
    });
    expect(llmSentIds.length).toBe(llmCallsBeforeRun2);
    expect(run2.uniqueReposTranslatedViaLlm).toBe(0);
    expect(run2.uniqueReposReusedFromTranslationCache).toBe(61);
  });

  it('honestly preserves English summary and pending status when LLM quota is exhausted, then resumes cleanly on rerun', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-s4b-');
    const dataDir = makeTempDir('jomo-data-s4b-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    writeJson(metadataCachePath, {
      schema_version: 1,
      updated_at: '2026-12-18T00:00:00Z',
      repos: {
        'deepseek-ai/flash-mla': {
          full_name: 'deepseek-ai/flash-mla',
          description: 'Efficient MLA decoding kernels for Hopper GPUs',
          topics: ['cuda', 'llm', 'inference'],
          language: 'C++',
          stargazers_count: 35000,
          created_at: '2026-02-20T00:00:00Z',
          archived: false,
          not_found: false,
          fetched_at: '2026-12-18T00:00:00Z',
        },
      },
    });
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260731.json'), [
      {
        id: '777',
        full_name: 'deepseek-ai/flash-mla',
        growth: 8400,
        stars: 35000,
        description: 'Efficient MLA decoding kernels for Hopper GPUs',
        offertime: '2026-07-31',
      },
    ]);

    let quotaExhausted = true;
    const httpClient = createStubHttpClient((req) => {
      if (req.url.includes('api.cloudflare.com')) {
        if (quotaExhausted) {
          return { status: 429, ok: false, headers: {}, text: 'Rate limit exceeded' };
        }
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    id: 'repo:deepseek-ai/flash-mla',
                    is_ai_related: true,
                    title_zh: 'FlashMLA：Hopper GPU 高效多头潜在注意力解码内核',
                    summary_zh: '针对长上下文大模型推理优化显存带宽利用率，显著提升 Hopper GPU 解码吞吐。',
                    tags_zh: ['推理优化', '算力与硬件'],
                  },
                ],
              }),
            },
          }),
        };
      }
      return { status: 404, ok: false, headers: {}, text: '{}' };
    });

    const env = {
      CF_AI_API_TOKEN: 'test-cf-token',
      CLOUDFLARE_ACCOUNT_ID: 'test-account',
    };

    // Run 1: Quota exhausted -> honest English fallback + pending
    await runLegacyBackfill({
      jwj330Dir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env,
      sleep: noopSleep,
    });

    const julPending = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-07.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(julPending)).toMatchObject({ ok: true, errors: [] });
    expect(julPending.signals[0]!.translation_status).toBe('pending');
    expect(julPending.signals[0]!.summary_zh).toBeNull();
    expect(julPending.signals[0]!.raw_summary_en).toBe('Efficient MLA decoding kernels for Hopper GPUs');

    // Run 2: Quota restored -> pending repo is translated cleanly
    quotaExhausted = false;
    const run2 = await runLegacyBackfill({
      jwj330Dir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T11:00:00+08:00'),
      env,
      sleep: noopSleep,
    });

    expect(run2.uniqueReposTranslatedViaLlm).toBe(1);
    const julTranslated = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-07.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(julTranslated)).toMatchObject({ ok: true, errors: [] });
    expect(julTranslated.signals[0]!.translation_status).toBe('llm_ok');
    expect(julTranslated.signals[0]!.title_zh).toBe('FlashMLA：Hopper GPU 高效多头潜在注意力解码内核');
  });

  it('losslessly merges todayJob 2026-12 into existing live 2026-12 monthly edition preserving exact deltas, co-occurrences, and non-GitHub sections while freezing earlier months', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-s5-');
    const todayJobDir = makeTempDir('jomo-todayjob-s5-');
    const dataDir = makeTempDir('jomo-data-s5-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    // Seed existing live 2026-12 monthly edition + editions/index.json
    const existingDec2026: Edition = {
      schema_version: 1,
      type: 'monthly',
      period: '2026-12',
      generated_at: '2026-12-18T06:15:00+08:00',
      frozen: false,
      meta: {
        stats: {
          total_signals: 2,
          published_signals: 2,
          covered_sources: 4,
          healthy_sources: 22,
          total_sources: 22,
          section_counts: {
            'open-source': 1,
            releases: 0,
            'models-benchmarks': 0,
            papers: 1,
            'agent-ecosystem': 0,
            'spaces-datasets': 0,
            'creators-labs': 0,
            community: 0,
            'package-pulse': 1,
          },
        },
      },
      signals: [
        {
          id: 'repo:anthropics/claude-agent-sandbox',
          section: 'open-source',
          title_en: 'anthropics/claude-agent-sandbox — Zero-config microVM sandbox for autonomous coding agents',
          title_zh: 'claude-agent-sandbox：零配置轻量级 Coding Agent 微虚拟机沙盒',
          summary_zh: '提供 120ms 冷启动的本地隔离运行环境，解决 Agent 执行终端命令时的宿主机越权风险。',
          tags: ['Coding Agent', '安全与对齐'],
          translation_status: 'llm_ok',
          url: 'https://github.com/anthropics/claude-agent-sandbox',
          published_at: '2026-12-01T10:00:00Z',
          first_seen_at: '2026-12-08',
          last_seen_at: '2026-12-18',
          primary_metric: {
            source: 'GitHub Trending',
            source_id: 'github_trending',
            kind: 'stars',
            baseline: 0,
            current: 11420,
            delta_24h: 1180,
            delta_month: 11420,
            delta_kind: 'monthly',
            unit_label: '★',
          },
          sources: {
            github_trending: {
              label: 'GitHub Trending',
              value: '11,420★',
              delta: '+11,420★',
              url: 'https://github.com/anthropics/claude-agent-sandbox',
              raw_value: 11420,
              raw_delta: 11420,
            },
            hacker_news: {
              label: 'Hacker News',
              value: '684 pts',
              url: 'https://news.ycombinator.com/item?id=491021',
              raw_value: 684,
            },
          },
          co_sources: ['HN +684'],
          related_ids: ['release:anthropics/claude-code@v2.4.0'],
          is_newborn_month: true,
        },
        {
          id: 'paper:2612.04192',
          section: 'papers',
          title_en: 'Native Sparse Attention for 1M Context LLMs',
          title_zh: '面向百万上下文大模型的原生稀疏注意力架构',
          summary_zh: '通过硬件对齐的分块稀疏机制在 1M 上下文推理中实现 4.3 倍端到端加速。',
          tags: ['长上下文', '推理优化'],
          translation_status: 'llm_ok',
          url: 'https://arxiv.org/abs/2612.04192',
          papers_cool_url: 'https://papers.cool/arxiv/2612.04192',
          published_at: '2026-12-05T00:00:00Z',
          first_seen_at: '2026-12-06',
          last_seen_at: '2026-12-18',
          primary_metric: {
            source: 'HF Daily Papers',
            source_id: 'hf_daily_papers',
            kind: 'upvotes',
            baseline: 0,
            current: 312,
            delta_24h: 24,
            delta_month: 312,
            delta_kind: 'monthly',
            unit_label: '▲',
          },
          sources: {
            hf_daily_papers: {
              label: 'HF Daily Papers',
              value: '312▲',
              url: 'https://huggingface.co/papers/2612.04192',
              raw_value: 312,
            },
          },
          co_sources: [],
          related_ids: [],
          is_newborn_month: true,
        },
      ],
      packages: {
        pypi: [
          {
            name: 'openai',
            registry: 'pypi',
            desc_zh: 'OpenAI 官方 Python SDK',
            daily_avg: 1850000,
            growth_pct: 12.4,
            url: 'https://pypi.org/project/openai/',
          },
        ],
        npm: [],
      },
    };
    writeJson(path.join(dataDir, 'editions/monthly/2026-12.json'), existingDec2026);
    writeJson(path.join(dataDir, 'editions/index.json'), {
      schema_version: 1,
      updated_at: '2026-12-18T06:15:00+08:00',
      latest_month: '2026-12',
      months: [
        {
          period: '2026-12',
          label: '2026 年 12 月',
          frozen: false,
          total_signals: 2,
          path: 'editions/monthly/2026-12.json',
          section_counts: existingDec2026.meta.stats.section_counts,
        },
      ],
      source_health: [
        {
          source_id: 'github_trending',
          name: 'GitHub Trending',
          section: 'open-source',
          ok: true,
          item_count: 25,
          latency_ms: 820,
          checked_at: '2026-12-18T06:15:00+08:00',
          consecutive_failures: 0,
        },
      ],
    });

    // Historical jwj330 month 2025-12
    writeText(
      path.join(jwj330Dir, 'content/post/github20251203/index.md'),
      [
        '## PYTHON 语言Top 10仓库',
        '| 排名 | 仓库名称 | Stars数 | 描述 | 更新时间 |',
        '|------|----------|---------|------|----------|',
        '| 1 | [langflow-ai/langflow](https://github.com/langflow-ai/langflow) | 140,000 | Langflow visual builder for AI agents and workflows | 2025-12-03 |',
      ].join('\n'),
    );
    writeText(
      path.join(jwj330Dir, 'content/post/github20251228/index.md'),
      [
        '## PYTHON 语言Top 10仓库',
        '| 排名 | 仓库名称 | Stars数 | 描述 | 更新时间 |',
        '|------|----------|---------|------|----------|',
        '| 1 | [langflow-ai/langflow](https://github.com/langflow-ai/langflow) | 142,400 | Langflow visual builder for AI agents and workflows | 2025-12-28 |',
      ].join('\n'),
    );

    // todayJob 2026-12-01..12-12: overlapping anthropics/claude-agent-sandbox + 2 new December AI repos
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-12-01/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [anthropics/claude-agent-sandbox](https://github.com/anthropics/claude-agent-sandbox) | 3,000 | Rust | 2026-12-01 23:44 |',
        '| [new-org/dec-mcp-agent](https://github.com/new-org/dec-mcp-agent) | 4,000 | TypeScript | 2026-12-01 23:44 |',
      ].join('\n'),
    );
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-12-12/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [anthropics/claude-agent-sandbox](https://github.com/anthropics/claude-agent-sandbox) | 8,500 | Rust | 2026-12-12 23:44 |',
        '| [new-org/dec-mcp-agent](https://github.com/new-org/dec-mcp-agent) | 5,200 | TypeScript | 2026-12-12 23:44 |',
        '| [one-day/ai-eval-kit](https://github.com/one-day/ai-eval-kit) | 9,100 | Python | 2026-12-12 23:44 |',
      ].join('\n'),
    );

    writeJson(metadataCachePath, {
      schema_version: 1,
      updated_at: '2026-12-18T00:00:00Z',
      repos: {
        'langflow-ai/langflow': {
          full_name: 'langflow-ai/langflow',
          description: 'Langflow visual builder for AI agents and workflows',
          topics: ['ai', 'agent'],
          language: 'Python',
          stargazers_count: 142400,
          created_at: '2023-02-01T00:00:00Z',
          archived: false,
          not_found: false,
          fetched_at: '2026-12-18T00:00:00Z',
        },
        'anthropics/claude-agent-sandbox': {
          full_name: 'anthropics/claude-agent-sandbox',
          description: 'Zero-config microVM sandbox for autonomous coding agents',
          topics: ['coding-agent', 'sandbox'],
          language: 'Rust',
          stargazers_count: 11420,
          created_at: '2026-12-01T10:00:00Z',
          archived: false,
          not_found: false,
          fetched_at: '2026-12-18T00:00:00Z',
        },
        'new-org/dec-mcp-agent': {
          full_name: 'new-org/dec-mcp-agent',
          description: 'Autonomous MCP coding agent orchestrator',
          topics: ['mcp', 'agent'],
          language: 'TypeScript',
          stargazers_count: 5200,
          created_at: '2026-11-28T00:00:00Z',
          archived: false,
          not_found: false,
          fetched_at: '2026-12-18T00:00:00Z',
        },
        'one-day/ai-eval-kit': {
          full_name: 'one-day/ai-eval-kit',
          description: 'Automated LLM evaluation harness for coding benchmarks',
          topics: ['llm-evaluation', 'benchmark'],
          language: 'Python',
          stargazers_count: 9100,
          created_at: '2026-09-01T00:00:00Z',
          archived: false,
          not_found: false,
          fetched_at: '2026-12-18T00:00:00Z',
        },
      },
    });

    await runLegacyBackfill({
      jwj330Dir,
      todayJobDir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient: createStubHttpClient(() => ({ status: 404, ok: false, headers: {}, text: '{}' })),
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
    });

    // Verify 2026-12 lossless merge
    const mergedDec = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(mergedDec)).toMatchObject({ ok: true, errors: [] });
    expect(mergedDec.frozen).toBe(false);

    // Non-GitHub sections & packages preserved untouched
    expect(mergedDec.signals.find((s) => s.id === 'paper:2612.04192')).toBeDefined();
    expect(mergedDec.packages.pypi.map((p) => p.name)).toEqual(['openai']);

    // Existing open-source repo preserved its exact monthly delta, co-occurrence, and translation
    const sandbox = mergedDec.signals.find((s) => s.id === 'repo:anthropics/claude-agent-sandbox')!;
    expect(sandbox.primary_metric).toMatchObject({
      delta_kind: 'monthly',
      delta_month: 11420,
      current: 11420,
      appearances: 2,
    });
    expect(sandbox.first_seen_at).toBe('2026-12-01');
    expect(sandbox.co_sources).toEqual(['HN +684']);
    expect(sandbox.sources.hacker_news?.raw_value).toBe(684);
    expect(sandbox.related_ids).toEqual(['release:anthropics/claude-code@v2.4.0']);
    expect(sandbox.translation_status).toBe('llm_ok');

    // New December todayJob repos added cleanly without duplicates
    const openSourceIds = mergedDec.signals
      .filter((s) => s.section === 'open-source')
      .map((s) => s.id);
    expect(openSourceIds).toEqual([
      'repo:anthropics/claude-agent-sandbox',
      'repo:new-org/dec-mcp-agent',
      'repo:one-day/ai-eval-kit',
    ]);
    expect(
      mergedDec.signals.find((s) => s.id === 'repo:new-org/dec-mcp-agent')?.primary_metric,
    ).toMatchObject({
      delta_kind: 'observed_diff',
      delta_month: 1200,
      appearances: 2,
    });
    expect(
      mergedDec.signals.find((s) => s.id === 'repo:one-day/ai-eval-kit')?.primary_metric,
    ).toMatchObject({
      delta_kind: 'total_only',
      delta_month: 0,
      current: 9100,
      appearances: 1,
    });

    // Verify editions/index.json sorted descending with accurate section_counts and frozen flags
    const idx = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    ) as EditionIndex;
    expect(validateEditionIndex(idx)).toMatchObject({ ok: true, errors: [] });
    expect(idx.latest_month).toBe('2026-12');
    expect(idx.months.map((m) => ({ period: m.period, frozen: m.frozen }))).toEqual([
      { period: '2026-12', frozen: false },
      { period: '2025-12', frozen: true },
    ]);
    expect(idx.months[0]!.section_counts['open-source']).toBe(3);
    expect(idx.months[0]!.section_counts.papers).toBe(1);
    expect(idx.months[0]!.section_counts['package-pulse']).toBe(1);
    expect(idx.months[1]!.section_counts['open-source']).toBe(1);
    expect(idx.months[1]!.section_counts.papers).toBe(0);
    expect(idx.source_health).toHaveLength(1);
  });

  it('always enriches description-less todayJob repos even in large snapshot months and sanitizes pre-ADR-0004 live 2026-12 editions on merge', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-s6-');
    const todayJobDir = makeTempDir('jomo-todayjob-s6-');
    const dataDir = makeTempDir('jomo-data-s6-');
    const metadataCachePath = path.join(dataDir, 'state/legacy-github-metadata-cache.json');

    // Simulate a pre-ADR-0004 2026-12.json missing source_id & covered_sources
    writeJson(path.join(dataDir, 'editions/monthly/2026-12.json'), {
      schema_version: 1,
      type: 'monthly',
      period: '2026-12',
      generated_at: '2026-12-18T06:00:00+08:00',
      frozen: false,
      meta: {
        stats: {
          total_signals: 1,
          published_signals: 1,
          healthy_sources: 22,
          total_sources: 22,
          section_counts: { 'open-source': 1 },
        },
      },
      signals: [
        {
          id: 'repo:ggml-org/llama.cpp',
          section: 'open-source',
          title_en: 'ggml-org/llama.cpp — LLM inference in C/C++',
          title_zh: 'llama.cpp：C/C++ 本地大模型推理引擎',
          summary_zh: '支持 Apple Silicon 与 CUDA 本地高效推理。',
          tags: ['本地与端侧部署', '推理优化'],
          translation_status: 'llm_ok',
          url: 'https://github.com/ggml-org/llama.cpp',
          published_at: '2023-03-10T00:00:00Z',
          first_seen_at: '2026-12-01',
          last_seen_at: '2026-12-18',
          primary_metric: {
            source: 'GitHub Trending',
            kind: 'stars',
            baseline: 90000,
            current: 94000,
            delta_24h: 250,
            delta_month: 4000,
            unit_label: '★',
          },
          sources: {
            github_trending: {
              label: 'GitHub Trending',
              value: '94,000★',
              delta: '+4,000★',
              url: 'https://github.com/ggml-org/llama.cpp',
              raw_value: 94000,
              raw_delta: 4000,
            },
          },
          co_sources: [],
          related_ids: [],
          is_newborn_month: false,
        },
      ],
      packages: { pypi: [], npm: [] },
    });

    // 2026-10: 3 large snapshot repos with descriptions + 1 todayJob repo WITHOUT description
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_5000_20261011.json'), [
      { id: 1, full_name: 'org/non-ai-a', stars: 200000, description: 'Generic CSS utility framework' },
      { id: 2, full_name: 'org/non-ai-b', stars: 190000, description: 'Database migration tool' },
      { id: 3, full_name: 'org/ai-snap', stars: 50000, description: 'Open-source LLM agent SDK' },
    ]);
    writeJson(path.join(jwj330Dir, 'scriptData/github_top_5000_20261031.json'), [
      { id: 1, full_name: 'org/non-ai-a', stars: 210000, description: 'Generic CSS utility framework' },
      { id: 2, full_name: 'org/non-ai-b', stars: 198000, description: 'Database migration tool' },
      { id: 3, full_name: 'org/ai-snap', stars: 52000, description: 'Open-source LLM agent SDK' },
    ]);
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-10-25/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [stealth-org/nova-core](https://github.com/stealth-org/nova-core) | 4,200 | Rust | 2026-10-25 23:44 |',
      ].join('\n'),
    );
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-12-10/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | 93,100 | C++ | 2026-12-10 23:44 |',
      ].join('\n'),
    );

    const httpClient = createStubHttpClient((req) => {
      const m = req.url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/?#]+)/i);
      const slug = m?.[1]?.toLowerCase() ?? '';
      if (slug === 'stealth-org/nova-core') {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            full_name: 'stealth-org/nova-core',
            description: 'High-speed CUDA LLM inference engine with FP8 quantization',
            topics: ['llm', 'inference'],
            language: 'Rust',
            stargazers_count: 4200,
            created_at: '2026-10-10T00:00:00Z',
            archived: false,
          }),
        };
      }
      if (slug === 'ggml-org/llama.cpp') {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            full_name: 'ggml-org/llama.cpp',
            description: 'LLM inference in C/C++',
            topics: ['llm', 'gguf'],
            language: 'C++',
            stargazers_count: 94000,
            created_at: '2023-03-10T00:00:00Z',
            archived: false,
          }),
        };
      }
      return {
        status: 200,
        ok: true,
        headers: {},
        text: JSON.stringify({
          full_name: slug,
          description: '',
          topics: [],
          language: 'TypeScript',
          stargazers_count: 1000,
          created_at: '2020-01-01T00:00:00Z',
          archived: false,
        }),
      };
    });

    // Even with maxCandidatesPerMonthBeforeFilter = 1, description-less todayJob repo MUST be enriched!
    await runLegacyBackfill({
      jwj330Dir,
      todayJobDir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
      maxCandidatesPerMonthBeforeFilter: 1,
    });

    const oct = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-10.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(oct)).toMatchObject({ ok: true, errors: [] });
    expect(oct.signals.map((s) => s.id)).toEqual([
      'repo:org/ai-snap',
      'repo:stealth-org/nova-core',
    ]);

    const dec = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(dec)).toMatchObject({ ok: true, errors: [] });
    expect(dec.signals[0]!.primary_metric.source_id).toBe('github_trending');
  });

  it('does not abort metadata enrichment on per-repo HTTP 403 DMCA block and deduplicates renamed GitHub repos within the same month', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-rename-403-');
    const todayJobDir = makeTempDir('jomo-todayjob-rename-403-');
    const dataDir = makeTempDir('jomo-data-rename-403-');
    const metadataCachePath = path.join(dataDir, 'state/github-metadata-cache.json');

    // 2026-02 has a DMCA-blocked repo + two historical aliases of the same renamed repo (clawdbot/clawdbot -> openclaw/openclaw)
    writeJson(path.join(jwj330Dir, 'scriptData/gharchive_growth_past_month_20260228.json'), [
      {
        id: '1',
        full_name: 'dmca-org/blocked-repo',
        growth: 9000,
        stars: 12000,
        forks: 500,
        description: 'Blocked LLM mirror repository',
        offertime: '2026-02-28',
      },
      {
        id: '2',
        full_name: 'clawdbot/clawdbot',
        growth: 69701,
        stars: 224760,
        forks: 8000,
        description: 'Your own personal AI assistant. Any OS.',
        offertime: '2026-02-28',
      },
      {
        id: '3',
        full_name: 'openclaw/openclaw',
        growth: 51824,
        stars: 224760,
        forks: 8000,
        description: 'The AI that really does things. Any OS.',
        offertime: '2026-02-28',
      },
    ]);

    // 2026-11 todayJob has a description-less repo that MUST still be enriched even if 2026-02 encounters a 403 DMCA block
    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-11-15/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) | 22,592 | TypeScript | 2026-11-15 23:44 |',
      ].join('\n'),
    );

    const requestedSlugs: string[] = [];
    const httpClient = createStubHttpClient((req) => {
      const m = req.url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/?#]+)/i);
      const slug = m?.[1]?.toLowerCase() ?? '';
      requestedSlugs.push(slug);

      if (slug === 'dmca-org/blocked-repo') {
        return {
          status: 403,
          ok: false,
          headers: { 'x-ratelimit-remaining': '4850' },
          text: JSON.stringify({ message: 'Repository access blocked' }),
        };
      }
      if (slug === 'clawdbot/clawdbot' || slug === 'openclaw/openclaw') {
        return {
          status: 200,
          ok: true,
          headers: { 'x-ratelimit-remaining': '4849' },
          text: JSON.stringify({
            full_name: 'openclaw/openclaw',
            description: 'The AI that really does things. Any OS.',
            topics: ['ai', 'agent', 'openclaw'],
            language: 'TypeScript',
            stargazers_count: 396373,
            created_at: '2025-11-24T10:16:47Z',
            archived: false,
          }),
        };
      }
      if (slug === 'vercel-labs/agent-desktop') {
        return {
          status: 200,
          ok: true,
          headers: { 'x-ratelimit-remaining': '4848' },
          text: JSON.stringify({
            full_name: 'vercel-labs/agent-desktop',
            description: 'Desktop automation sandbox built for autonomous AI agents',
            topics: ['ai', 'agent', 'desktop'],
            language: 'TypeScript',
            stargazers_count: 22592,
            created_at: '2026-10-20T00:00:00Z',
            archived: false,
          }),
        };
      }
      return { status: 404, ok: false, headers: { 'x-ratelimit-remaining': '4847' }, text: '{}' };
    });

    await runLegacyBackfill({
      jwj330Dir,
      todayJobDir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
      maxConcurrency: 1,
    });

    // 1. Description-less todayJob repo MUST be prioritized first AND NOT aborted by the 403 DMCA repo
    expect(requestedSlugs[0]).toBe('vercel-labs/agent-desktop');
    const nov = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-11.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(nov)).toMatchObject({ ok: true, errors: [] });
    expect(nov.signals).toHaveLength(1);
    expect(nov.signals[0]!.title_en).toContain('Desktop automation sandbox built for autonomous AI agents');

    // 2. 2026-02 MUST drop the DMCA-blocked repo and merge clawdbot/clawdbot + openclaw/openclaw into ONE canonical repo:openclaw/openclaw
    const feb = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-02.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(feb)).toMatchObject({ ok: true, errors: [] });
    expect(feb.signals.map((s) => s.id)).toEqual(['repo:openclaw/openclaw']);
    expect(feb.signals[0]!.url).toBe('https://github.com/openclaw/openclaw');
    expect(feb.signals[0]!.primary_metric.delta_month).toBe(69701);
  });

  it('strips embedded HTML tracking iframes and forbidden external asset URLs from existing live 2026-12 summaries during merge', async () => {
    const jwj330Dir = makeTempDir('jomo-jwj330-sanitize-');
    const todayJobDir = makeTempDir('jomo-todayjob-sanitize-');
    const dataDir = makeTempDir('jomo-data-sanitize-');
    const metadataCachePath = path.join(dataDir, 'state/github-metadata-cache.json');

    writeJson(path.join(dataDir, 'editions/monthly/2026-12.json'), {
      schema_version: 1,
      type: 'monthly',
      period: '2026-12',
      generated_at: '2026-12-18T00:00:00Z',
      frozen: false,
      meta: {
        stats: {
          total_signals: 2,
          published_signals: 2,
          covered_sources: 2,
          healthy_sources: 2,
          total_sources: 2,
          section_counts: { releases: 1, 'creators-labs': 1 },
        },
      },
      signals: [
        {
          id: 'post:https://hamel.dev/blog/posts/benchmarks',
          section: 'creators-labs',
          title_en: 'LLM Benchmarks',
          title_zh: 'LLM Benchmarks',
          summary_zh: null,
          raw_summary_en:
            '<iframe src="https://www.googletagmanager.com/ns.html?id=GTM-123" height="0" width="0"></iframe> Practical benchmark guidance for LLMs.',
          tags: ['评测基准'],
          translation_status: 'pending',
          url: 'https://hamel.dev/blog/posts/benchmarks',
          published_at: '2026-12-15T00:00:00Z',
          first_seen_at: '2026-12-15',
          last_seen_at: '2026-12-18',
          primary_metric: {
            source: 'Hamel Husain',
            source_id: 'creators_blog',
            kind: 'event',
            baseline: 0,
            current: 0,
            delta_24h: 0,
            delta_month: 0,
            delta_kind: 'event',
            unit_label: '发布',
          },
          sources: {
            creators_blog: {
              label: 'Hamel Husain',
              value: '2026-12-15',
              url: 'https://hamel.dev/blog/posts/benchmarks',
            },
          },
          co_sources: [],
          related_ids: [],
          is_newborn_month: true,
        },
        {
          id: 'release:openclaw/openclaw@v2026.12.14',
          section: 'releases',
          title_en: 'OpenClaw v2026.12.14',
          title_zh: 'OpenClaw v2026.12.14',
          summary_zh: null,
          raw_summary_en:
            '<!-- release-meta --> See [Changelog](https://raw.githubusercontent.com/openclaw/openclaw/main/CHANGELOG.md) for details.',
          tags: ['Agent'],
          translation_status: 'pending',
          url: 'https://github.com/openclaw/openclaw/releases/tag/v2026.12.14',
          published_at: '2026-12-14T00:00:00Z',
          first_seen_at: '2026-12-14',
          last_seen_at: '2026-12-18',
          primary_metric: {
            source: 'GitHub Releases',
            source_id: 'github_releases',
            kind: 'release',
            baseline: 0,
            current: 0,
            delta_24h: 0,
            delta_month: 0,
            delta_kind: 'event',
            unit_label: 'v2026.12.14',
          },
          sources: {
            github_releases: {
              label: 'GitHub Releases',
              value: 'v2026.12.14',
              url: 'https://github.com/openclaw/openclaw/releases/tag/v2026.12.14',
            },
          },
          co_sources: [],
          related_ids: [],
          is_newborn_month: true,
        },
      ],
      packages: { pypi: [], npm: [] },
    });

    writeText(
      path.join(todayJobDir, 'content/post/github-trending-2026-12-10/index.md'),
      [
        '## 日榜',
        '| 仓库名 | Stars | 标签 | 时间 |',
        '| --- | ---: | --- | --- |',
        '| [openclaw/openclaw](https://github.com/openclaw/openclaw) | 396,000 | TypeScript | 2026-12-10 23:44 |',
      ].join('\n'),
    );

    const httpClient = createStubHttpClient(() => ({
      status: 200,
      ok: true,
      headers: {},
      text: JSON.stringify({
        full_name: 'openclaw/openclaw',
        description: 'Open-source personal AI assistant and autonomous agent platform',
        topics: ['ai', 'agent'],
        language: 'TypeScript',
        stargazers_count: 396000,
        created_at: '2025-11-24T00:00:00Z',
        archived: false,
      }),
    }));

    await runLegacyBackfill({
      jwj330Dir,
      todayJobDir,
      dataDir,
      metadataCachePath,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T10:00:00+08:00'),
      env: {},
      sleep: noopSleep,
    });

    const dec = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(dec)).toMatchObject({ ok: true, errors: [] });
    const serialized = JSON.stringify(dec);
    expect(serialized).not.toContain('googletagmanager.com');
    expect(serialized).not.toContain('raw.githubusercontent.com');
    expect(serialized).not.toContain('<iframe');
    const post = dec.signals.find((s) => s.id === 'post:https://hamel.dev/blog/posts/benchmarks');
    expect(post?.raw_summary_en).toContain('Practical benchmark guidance for LLMs.');
    const rel = dec.signals.find((s) => s.id === 'release:openclaw/openclaw@v2026.12.14');
    expect(rel?.raw_summary_en).toContain('Changelog');
  });
});
