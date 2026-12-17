import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateEdition, validateSnapshot } from '@shared/index';
import { githubTrendingAdapter } from '@pipeline/adapters/github-trending';
import {
  githubSearchAdapter,
  parseGitHubSearchResponse,
} from '@pipeline/adapters/github-search';
import {
  githubReleasesAdapter,
  parseGitHubReleaseLatestJson,
  parseGitHubReleasesAtom,
} from '@pipeline/adapters/github-releases';
import {
  cursorChangelogAdapter,
  parseCursorChangelogRss,
} from '@pipeline/adapters/cursor-changelog';
import {
  hfDailyPapersAdapter,
  parseHfDailyPapersResponse,
} from '@pipeline/adapters/hf-daily-papers';
import {
  alphaxivAdapter,
  parseAlphaXivFeedResponse,
} from '@pipeline/adapters/alphaxiv';
import {
  arxivRssAdapter,
  parseArxivQueryAtomXml,
  parseArxivRssXml,
} from '@pipeline/adapters/arxiv-rss';
import { runPipeline } from '@pipeline/run-pipeline';
import type { Clock, HttpClient, HttpRequest, HttpResponse } from '@pipeline/types';

const RAW_DIR = path.resolve(import.meta.dirname, '../fixtures/raw');
const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

const TRENDING_DAILY_HTML = fs.readFileSync(
  path.join(RAW_DIR, 'github-trending-daily.html'),
  'utf-8',
);
const TRENDING_WEEKLY_HTML = fs.readFileSync(
  path.join(RAW_DIR, 'github-trending-weekly.html'),
  'utf-8',
);
const GITHUB_SEARCH_JSON = fs.readFileSync(
  path.join(RAW_DIR, 'github-search-response.json'),
  'utf-8',
);
const GITHUB_RELEASE_LATEST_JSON = fs.readFileSync(
  path.join(RAW_DIR, 'github-release-latest.json'),
  'utf-8',
);
const GITHUB_RELEASES_CODEX_ATOM = fs.readFileSync(
  path.join(RAW_DIR, 'github-releases-codex.atom'),
  'utf-8',
);
const CURSOR_CHANGELOG_XML = fs.readFileSync(
  path.join(RAW_DIR, 'cursor-changelog.xml'),
  'utf-8',
);
const HF_DAILY_PAPERS_JSON = fs.readFileSync(
  path.join(RAW_DIR, 'hf-daily-papers.json'),
  'utf-8',
);
const ALPHAXIV_FEED_JSON = fs.readFileSync(
  path.join(RAW_DIR, 'alphaxiv-feed-v3.json'),
  'utf-8',
);
const ARXIV_RSS_XML = fs.readFileSync(
  path.join(RAW_DIR, 'arxiv-rss.xml'),
  'utf-8',
);
const ARXIV_QUERY_ATOM_XML = fs.readFileSync(
  path.join(RAW_DIR, 'arxiv-query-atom.xml'),
  'utf-8',
);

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

describe('Ticket 03 — Pure recorded fixture parsers', () => {
  it('parses recorded GitHub Search API JSON payload cleanly', () => {
    const repos = parseGitHubSearchResponse(GITHUB_SEARCH_JSON);
    expect(repos).toHaveLength(4);
    expect(repos[0]).toMatchObject({
      fullName: 'anthropics/claude-agent-sandbox',
      htmlUrl: 'https://github.com/anthropics/claude-agent-sandbox',
      stargazersCount: 11420,
      forksCount: 912,
      language: 'TypeScript',
      createdAt: '2026-12-03T16:00:00Z',
      fork: false,
      archived: false,
    });
    expect(repos[1]).toMatchObject({
      fullName: 'iuiuJaon/Lorikeet',
      stargazersCount: 640,
      createdAt: '2026-12-13T08:00:00Z',
    });
  });

  it('parses recorded GitHub Releases REST JSON, Atom feed, and Cursor Changelog RSS payloads', () => {
    const latest = parseGitHubReleaseLatestJson(
      GITHUB_RELEASE_LATEST_JSON,
      'anthropics/claude-code',
    );
    expect(latest).toMatchObject({
      repoSlug: 'anthropics/claude-code',
      tagName: 'v3.0.0',
      htmlUrl: 'https://github.com/anthropics/claude-code/releases/tag/v3.0.0',
      publishedAt: '2026-12-16T23:15:14Z',
      prerelease: false,
      draft: false,
    });

    const codexAtom = parseGitHubReleasesAtom(GITHUB_RELEASES_CODEX_ATOM, 'openai/codex');
    expect(codexAtom).toHaveLength(3);
    expect(codexAtom[0]?.tagName).toBe('rust-v0.179.0-alpha.5.1');
    expect(codexAtom[2]).toMatchObject({
      repoSlug: 'openai/codex',
      tagName: 'rust-v0.178.0',
      htmlUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.178.0',
    });

    const cursorEntries = parseCursorChangelogRss(CURSOR_CHANGELOG_XML);
    expect(cursorEntries).toHaveLength(2);
    expect(cursorEntries[0]).toMatchObject({
      title: 'Cursor 2.4 — Background Agent Sandboxing & Multi-Repo Context',
      link: 'https://cursor.com/changelog#2-4',
    });
    expect(cursorEntries[0]?.publishedAt.startsWith('2026-12-16')).toBe(true);
    expect(cursorEntries[0]?.summary).toContain('Isolated cloud sandboxes');
  });

  it('parses recorded HF Daily Papers, AlphaXiv Feed v3, arXiv RSS, and arXiv Query Atom payloads', () => {
    const hfPapers = parseHfDailyPapersResponse(HF_DAILY_PAPERS_JSON);
    expect(hfPapers).toHaveLength(2);
    expect(hfPapers[0]).toMatchObject({
      arxivId: '2612.26249',
      upvotes: 42,
      githubRepo: 'https://github.com/iuiuJaon/Lorikeet',
    });
    expect(hfPapers[1]?.arxivId).toBe('2612.21970');

    const alphaPapers = parseAlphaXivFeedResponse(ALPHAXIV_FEED_JSON);
    // Filters out source_name === "alphaXiv" editorial blog post
    expect(alphaPapers).toHaveLength(2);
    expect(alphaPapers[0]).toMatchObject({
      arxivId: '2612.21970',
      sourceName: 'arXiv',
      publicVotes: 76,
      githubUrl: 'https://github.com/berkeley-rl/artrl',
    });

    const rssEntries = parseArxivRssXml(ARXIV_RSS_XML);
    expect(rssEntries).toHaveLength(5);
    expect(rssEntries[0]).toMatchObject({
      arxivId: '2612.21970',
      announceType: 'new',
    });
    expect(rssEntries[2]?.announceType).toBe('replace');
    expect(rssEntries[3]?.announceType).toBe('replace-cross');

    const queryEntries = parseArxivQueryAtomXml(ARXIV_QUERY_ATOM_XML);
    expect(queryEntries).toHaveLength(1);
    expect(queryEntries[0]).toMatchObject({
      arxivId: '2612.28888',
      primaryCategory: 'cs.CL',
    });
    expect(queryEntries[0]?.comment).toContain('ICLR 2027');
    expect(queryEntries[0]?.comment).toContain('https://github.com/tsinghua-ai/sparse-kv-agent');
  });
});

describe('Ticket 03 — Seam 1 E2E: open-source, releases, papers', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-t03-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fuses GitHub Trending (daily + weekly) with ai_filter and bucketed GitHub Search using GITHUB_TOKEN', async () => {
    const dataDir = makeTempDataDir();
    const requests: HttpRequest[] = [];
    const sleepCalls: number[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      requests.push(req);
      if (req.url === 'https://github.com/trending?since=daily') {
        return { status: 200, ok: true, headers: {}, text: TRENDING_DAILY_HTML };
      }
      if (req.url === 'https://github.com/trending?since=weekly') {
        return { status: 200, ok: true, headers: {}, text: TRENDING_WEEKLY_HTML };
      }
      if (req.url.startsWith('https://api.github.com/search/repositories')) {
        return { status: 200, ok: true, headers: {}, text: GITHUB_SEARCH_JSON };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: { GITHUB_TOKEN: 'ghs_test_builtin_token' },
      sleep: async (ms: number) => {
        sleepCalls.push(ms);
      },
      adapters: [githubTrendingAdapter, githubSearchAdapter],
    });

    expect(result.aborted).toBe(false);

    // Must fetch both daily and weekly GitHub Trending, and bucketed GitHub Search with Bearer token
    expect(requests.some((r) => r.url === 'https://github.com/trending?since=daily')).toBe(true);
    expect(requests.some((r) => r.url === 'https://github.com/trending?since=weekly')).toBe(true);
    const searchReqs = requests.filter((r) =>
      r.url.startsWith('https://api.github.com/search/repositories'),
    );
    expect(searchReqs.length).toBeGreaterThanOrEqual(2);
    for (const sr of searchReqs) {
      expect(sr.headers?.Authorization).toBe('Bearer ghs_test_builtin_token');
    }
    // Never calls deprecated third-party Trending APIs
    for (const r of requests) {
      expect(r.url).not.toContain('gitterapp.com');
      expect(r.url).not.toContain('ossinsight.io');
    }

    const snapshot = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-17.json'), 'utf-8'),
    );
    expect(validateSnapshot(snapshot).ok).toBe(true);

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(monthly).ok).toBe(true);

    const byId = new Map<string, (typeof monthly.signals)[number]>(
      monthly.signals.map((s: { id: string }) => [s.id, s]),
    );

    // 1. Overlapping repo merges cleanly: keeps daily stars_today (1180) AND real created_at from GitHub Search (newborn baseline = 0!)
    const sandbox = byId.get('repo:anthropics/claude-agent-sandbox');
    expect(sandbox).toBeDefined();
    expect(sandbox.is_newborn_month).toBe(true);
    expect(sandbox.published_at).toBe('2026-12-03T16:00:00Z');
    expect(sandbox.primary_metric).toMatchObject({
      baseline: 0,
      current: 11420,
      delta_24h: 1180,
      delta_month: 11420,
    });
    // Both sources belong to platform group "github" -> no inflated co-occurrence bonus
    expect(sandbox.score_breakdown.co_occurrence).toBe(0);

    // 2. Weekly-only AI repo (sgl-project/sglang) is included with estimated daily delta (2100/7 = 300)
    const sglang = byId.get('repo:sgl-project/sglang');
    expect(sglang).toBeDefined();
    expect(sglang.primary_metric.delta_24h).toBe(300);

    // 3. GitHub Search newborn repo (iuiuJaon/Lorikeet) included with newborn baseline 0
    const lorikeet = byId.get('repo:iuiujaon/lorikeet');
    expect(lorikeet).toBeDefined();
    expect(lorikeet.is_newborn_month).toBe(true);
    expect(lorikeet.primary_metric.baseline).toBe(0);
    expect(lorikeet.primary_metric.delta_month).toBe(640);

    // 4. Non-AI trending repos (daily & weekly) filtered out by ai_filter: true
    expect(byId.has('repo:example-org/recipe-manager')).toBe(false);
    expect(byId.has('repo:example-org/css-button-gallery')).toBe(false);

    // 5. Forked & low-star search noise filtered out
    expect(byId.has('repo:noise-org/tiny-agent-fork')).toBe(false);
    expect(byId.has('repo:noise-org/low-star-mcp')).toBe(false);
  });

  it('tracks 18 configured GitHub Releases (ETag/304, Atom route for heavy repos, prerelease filtering, major/minor/patch priors) and Cursor Changelog RSS', async () => {
    const dataDir = makeTempDataDir();
    const day1Requests: HttpRequest[] = [];
    const day2Requests: HttpRequest[] = [];
    let isDay2 = false;

    const httpClient = createStubHttpClient((req): HttpResponse => {
      (isDay2 ? day2Requests : day1Requests).push(req);

      // Cursor Changelog RSS
      if (req.url === 'https://cursor.com/changelog/rss.xml') {
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/rss+xml' },
          text: CURSOR_CHANGELOG_XML,
        };
      }

      // Heavy-asset repo openai/codex -> Atom feed directly
      if (req.url === 'https://github.com/openai/codex/releases.atom') {
        if (isDay2 && req.headers?.['If-None-Match'] === '"codex-atom-etag-1"') {
          return { status: 304, ok: false, headers: { etag: '"codex-atom-etag-1"' }, text: '' };
        }
        return {
          status: 200,
          ok: true,
          headers: { etag: '"codex-atom-etag-1"' },
          text: GITHUB_RELEASES_CODEX_ATOM,
        };
      }

      // anthropics/claude-code -> Major release v3.0.0 via /releases/latest with ETag
      if (req.url === 'https://api.github.com/repos/anthropics/claude-code/releases/latest') {
        if (isDay2 && req.headers?.['If-None-Match'] === '"claude-etag-v3"') {
          return { status: 304, ok: false, headers: { etag: '"claude-etag-v3"' }, text: '' };
        }
        return {
          status: 200,
          ok: true,
          headers: { etag: '"claude-etag-v3"' },
          text: GITHUB_RELEASE_LATEST_JSON,
        };
      }

      // langchain-ai/langgraph -> Patch release 1.3.4 via /releases/latest
      if (req.url === 'https://api.github.com/repos/langchain-ai/langgraph/releases/latest') {
        return {
          status: 200,
          ok: true,
          headers: { etag: '"lg-etag-1"' },
          text: JSON.stringify({
            tag_name: '1.3.4',
            name: 'langgraph==1.3.4',
            html_url: 'https://github.com/langchain-ai/langgraph/releases/tag/1.3.4',
            published_at: '2026-12-16T17:53:02Z',
            prerelease: false,
            draft: false,
            body: 'Bug fixes for checkpoint serializer.',
          }),
        };
      }

      // vllm-project/vllm -> Canary prerelease MUST be filtered out!
      if (req.url === 'https://api.github.com/repos/vllm-project/vllm/releases/latest') {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            tag_name: 'v0.10.0-canary.3',
            name: 'v0.10.0-canary.3',
            html_url: 'https://github.com/vllm-project/vllm/releases/tag/v0.10.0-canary.3',
            published_at: '2026-12-16T20:00:00Z',
            prerelease: false,
            draft: false,
            body: 'Canary build.',
          }),
        };
      }

      // cline/cline -> Beta prerelease MUST be filtered out!
      if (req.url === 'https://api.github.com/repos/cline/cline/releases/latest') {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            tag_name: 'v4.0.0-beta.1',
            name: 'v4.0.0-beta.1',
            html_url: 'https://github.com/cline/cline/releases/tag/v4.0.0-beta.1',
            published_at: '2026-12-16T19:00:00Z',
            prerelease: true,
            draft: false,
            body: 'Beta build.',
          }),
        };
      }

      // All other configured repos return 404 (not released recently)
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    // Day 1: fresh fetch
    const day1Result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: { GITHUB_TOKEN: 'ghs_release_token' },
      sleep: async () => {},
      adapters: [githubReleasesAdapter, cursorChangelogAdapter],
    });
    expect(day1Result.aborted).toBe(false);

    // Must NOT call bloated REST endpoint for openai/codex; uses Atom directly
    expect(
      day1Requests.some((r) => r.url === 'https://github.com/openai/codex/releases.atom'),
    ).toBe(true);
    expect(
      day1Requests.some(
        (r) => r.url === 'https://api.github.com/repos/openai/codex/releases/latest',
      ),
    ).toBe(false);
    // Must check all 18 configured repos
    const releaseRepoHits = new Set(
      day1Requests
        .map((r) => {
          const m = r.url.match(/(?:api\.github\.com\/repos|github\.com)\/([^/]+\/[^/]+)\/releases/);
          return m?.[1]?.toLowerCase();
        })
        .filter(Boolean),
    );
    expect(releaseRepoHits.size).toBe(18);

    const day1Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(day1Monthly).ok).toBe(true);
    const byId = new Map<string, (typeof day1Monthly.signals)[number]>(
      day1Monthly.signals.map((s: { id: string }) => [s.id, s]),
    );

    // Formal releases kept; alpha/beta/rc/canary prereleases rejected
    const claudeMajor = byId.get('release:anthropics/claude-code@v3.0.0');
    const codexMinor = byId.get('release:openai/codex@rust-v0.178.0');
    const langgraphPatch = byId.get('release:langchain-ai/langgraph@1.3.4');
    const cursorRecent = byId.get('changelog:cursor@2026-12-16');

    expect(claudeMajor).toBeDefined();
    expect(codexMinor).toBeDefined();
    expect(langgraphPatch).toBeDefined();
    expect(cursorRecent).toBeDefined();

    expect(byId.has('release:openai/codex@rust-v0.179.0-alpha.5.1')).toBe(false);
    expect(byId.has('release:openai/codex@rust-v0.178.0-rc.2')).toBe(false);
    expect(byId.has('release:vllm-project/vllm@v0.10.0-canary.3')).toBe(false);
    expect(byId.has('release:cline/cline@v4.0.0-beta.1')).toBe(false);
    // Old Cursor changelog entry (> 30 days) excluded
    expect(byId.has('changelog:cursor@2026-11-01')).toBe(false);

    // Event prior scoring hierarchy: Major (tier1: 68..72) > Cursor Changelog (tier2: 58..65) > Minor (tier3 upper) > Patch (tier3 lower)
    expect(claudeMajor.score_breakdown.base).toBeGreaterThanOrEqual(68);
    expect(claudeMajor.score_breakdown.base).toBeLessThanOrEqual(72);
    expect(cursorRecent.score_breakdown.base).toBeGreaterThanOrEqual(58);
    expect(cursorRecent.score_breakdown.base).toBeLessThanOrEqual(65);
    expect(codexMinor.score_breakdown.base).toBeGreaterThan(langgraphPatch.score_breakdown.base);
    expect(codexMinor.score_breakdown.base).toBeGreaterThanOrEqual(44);
    expect(codexMinor.score_breakdown.base).toBeLessThanOrEqual(54);
    expect(langgraphPatch.score_breakdown.base).toBeGreaterThanOrEqual(44);

    // Day 2: ETag / If-None-Match conditional request returns 304 -> zero new Daily noise while Monthly retains release
    isDay2 = true;
    const day2Result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      env: { GITHUB_TOKEN: 'ghs_release_token' },
      sleep: async () => {},
      adapters: [githubReleasesAdapter],
    });
    expect(day2Result.aborted).toBe(false);

    const claudeDay2Req = day2Requests.find(
      (r) => r.url === 'https://api.github.com/repos/anthropics/claude-code/releases/latest',
    );
    expect(claudeDay2Req?.headers?.['If-None-Match']).toBe('"claude-etag-v3"');

    const day2Daily = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-18.json'), 'utf-8'),
    );
    const day2Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    // 304 Not Modified did not re-emit unchanged release into Day 2 Daily
    expect(
      day2Daily.signals.some(
        (s: { id: string }) => s.id === 'release:anthropics/claude-code@v3.0.0',
      ),
    ).toBe(false);
    // Monthly archive still preserves Day 1's release!
    expect(
      day2Monthly.signals.some(
        (s: { id: string }) => s.id === 'release:anthropics/claude-code@v3.0.0',
      ),
    ).toBe(true);
  });

  it('merges HF Daily Papers, AlphaXiv v3 (pageNum=0 & arXiv only), arXiv RSS + paced Query API (>=3s), links GitHub repos bidirectionally without swallowing, and computes multi-day paper deltas', async () => {
    const dataDir = makeTempDataDir();
    const requests: HttpRequest[] = [];
    const sleepCalls: number[] = [];
    let isDay2 = false;

    const day2HfJson = JSON.stringify(
      JSON.parse(HF_DAILY_PAPERS_JSON).map((entry: { paper: { id: string; upvotes: number } }) =>
        entry.paper.id === '2612.26249'
          ? { ...entry, paper: { ...entry.paper, upvotes: 78 } }
          : entry,
      ),
    );

    const httpClient = createStubHttpClient((req): HttpResponse => {
      requests.push(req);
      if (req.url.startsWith('https://huggingface.co/api/daily_papers')) {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: isDay2 ? day2HfJson : HF_DAILY_PAPERS_JSON,
        };
      }
      if (req.url.startsWith('https://api.alphaxiv.org/papers/v3/feed')) {
        return { status: 200, ok: true, headers: {}, text: ALPHAXIV_FEED_JSON };
      }
      if (req.url === 'https://rss.arxiv.org/rss/cs.AI+cs.CL+cs.LG+cs.SE') {
        return { status: 200, ok: true, headers: {}, text: ARXIV_RSS_XML };
      }
      if (req.url.startsWith('https://export.arxiv.org/api/query')) {
        return { status: 200, ok: true, headers: {}, text: ARXIV_QUERY_ATOM_XML };
      }
      if (req.url.startsWith('https://api.github.com/search/repositories')) {
        return { status: 200, ok: true, headers: {}, text: GITHUB_SEARCH_JSON };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const resultDay1 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: { GITHUB_TOKEN: 'ghs_paper_test' },
      sleep: async (ms: number) => {
        sleepCalls.push(ms);
      },
      adapters: [githubSearchAdapter, hfDailyPapersAdapter, alphaxivAdapter, arxivRssAdapter],
    });
    expect(resultDay1.aborted).toBe(false);

    // 1. AlphaXiv Feed v3 explicitly passes pageNum=0
    const alphaReq = requests.find((r) =>
      r.url.startsWith('https://api.alphaxiv.org/papers/v3/feed'),
    );
    expect(alphaReq).toBeDefined();
    expect(new URL(alphaReq!.url).searchParams.get('pageNum')).toBe('0');

    // 2. arXiv Query API invoked on demand for curated non-HF/AlphaXiv paper AND strictly paced >= 3000ms
    const arxivQueryReq = requests.find((r) =>
      r.url.startsWith('https://export.arxiv.org/api/query'),
    );
    expect(arxivQueryReq).toBeDefined();
    expect(arxivQueryReq!.url).toContain('2612.28888');
    expect(sleepCalls.some((ms) => ms >= 3000)).toBe(true);

    // 3. Never calls banned Semantic Scholar anonymous endpoint
    for (const r of requests) {
      expect(r.url).not.toContain('semanticscholar.org');
    }

    const monthlyDay1 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(monthlyDay1).ok).toBe(true);
    const byId = new Map<string, (typeof monthlyDay1.signals)[number]>(
      monthlyDay1.signals.map((s: { id: string }) => [s.id, s]),
    );

    // 4. 3-way bare arXiv ID merge (HF v2 + AlphaXiv + arXiv RSS v1) -> single paper:2612.21970
    const artRl = byId.get('paper:2612.21970');
    expect(artRl).toBeDefined();
    expect(artRl.section).toBe('papers');
    expect(artRl.papers_cool_url).toBe('https://papers.cool/arxiv/2612.21970');
    expect(Object.keys(artRl.sources).sort()).toEqual([
      'alphaxiv',
      'arxiv_rss',
      'hf_daily_papers',
    ]);
    expect(artRl.related_ids).toContain('repo:berkeley-rl/artrl');
    expect(artRl.score_breakdown.co_occurrence).toBeGreaterThanOrEqual(20);

    // 5. Bidirectional paper <-> repo related_ids without swallowing each other!
    const lorikeetPaper = byId.get('paper:2612.26249');
    const lorikeetRepo = byId.get('repo:iuiujaon/lorikeet');
    expect(lorikeetPaper).toBeDefined();
    expect(lorikeetRepo).toBeDefined();
    expect(lorikeetPaper.section).toBe('papers');
    expect(lorikeetRepo.section).toBe('open-source');
    expect(lorikeetPaper.papers_cool_url).toBe('https://papers.cool/arxiv/2612.26249');
    expect(lorikeetPaper.related_ids).toContain('repo:iuiujaon/lorikeet');
    expect(lorikeetRepo.related_ids).toContain('paper:2612.26249');

    // 6. Curated arXiv RSS paper enriched via Query API gets GitHub repo extracted from <arxiv:comment>
    const sparsePaper = byId.get('paper:2612.28888');
    expect(sparsePaper).toBeDefined();
    expect(sparsePaper.section).toBe('papers');
    expect(sparsePaper.papers_cool_url).toBe('https://papers.cool/arxiv/2612.28888');
    expect(sparsePaper.related_ids).toContain('repo:tsinghua-ai/sparse-kv-agent');

    // 7. Noise filtered out: AlphaXiv site post, arXiv replace/replace-cross, non-curated finite-fields note
    expect(byId.has('paper:top-100-ai-papers-2026')).toBe(false);
    expect(byId.has('paper:2612.11111')).toBe(false);
    expect(byId.has('paper:2612.11112')).toBe(false);
    expect(byId.has('paper:2612.29999')).toBe(false);

    // 8. Day 2 delta calculation: Lorikeet upvotes 42 -> 78 (+36 in 24h, 78 monthly)
    isDay2 = true;
    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      env: { GITHUB_TOKEN: 'ghs_paper_test' },
      sleep: async () => {},
      adapters: [hfDailyPapersAdapter],
    });
    const monthlyDay2 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const lorikeetDay2 = monthlyDay2.signals.find(
      (s: { id: string }) => s.id === 'paper:2612.26249',
    );
    expect(lorikeetDay2.primary_metric).toMatchObject({
      baseline: 0,
      current: 78,
      delta_24h: 36,
      delta_month: 78,
    });
  });

  it('runs all 7 Ticket 03 sources via default REGISTERED_ADAPTERS and config/sources.yaml across open-source, releases, and papers', async () => {
    const dataDir = makeTempDataDir();

    const httpClient = createStubHttpClient((req): HttpResponse => {
      if (req.url === 'https://github.com/trending?since=daily') {
        return { status: 200, ok: true, headers: {}, text: TRENDING_DAILY_HTML };
      }
      if (req.url === 'https://github.com/trending?since=weekly') {
        return { status: 200, ok: true, headers: {}, text: TRENDING_WEEKLY_HTML };
      }
      if (req.url.startsWith('https://api.github.com/search/repositories')) {
        return { status: 200, ok: true, headers: {}, text: GITHUB_SEARCH_JSON };
      }
      if (req.url === 'https://api.github.com/repos/anthropics/claude-code/releases/latest') {
        return {
          status: 200,
          ok: true,
          headers: { etag: '"claude-v3"' },
          text: GITHUB_RELEASE_LATEST_JSON,
        };
      }
      if (req.url === 'https://github.com/openai/codex/releases.atom') {
        return {
          status: 200,
          ok: true,
          headers: { etag: '"codex-atom"' },
          text: GITHUB_RELEASES_CODEX_ATOM,
        };
      }
      if (req.url === 'https://cursor.com/changelog/rss.xml') {
        return { status: 200, ok: true, headers: {}, text: CURSOR_CHANGELOG_XML };
      }
      if (req.url.startsWith('https://huggingface.co/api/daily_papers')) {
        return { status: 200, ok: true, headers: {}, text: HF_DAILY_PAPERS_JSON };
      }
      if (req.url.startsWith('https://api.alphaxiv.org/papers/v3/feed')) {
        return { status: 200, ok: true, headers: {}, text: ALPHAXIV_FEED_JSON };
      }
      if (req.url === 'https://rss.arxiv.org/rss/cs.AI+cs.CL+cs.LG+cs.SE') {
        return { status: 200, ok: true, headers: {}, text: ARXIV_RSS_XML };
      }
      if (req.url.startsWith('https://export.arxiv.org/api/query')) {
        return { status: 200, ok: true, headers: {}, text: ARXIV_QUERY_ATOM_XML };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    // Omit `adapters` to verify real config/sources.yaml + default REGISTERED_ADAPTERS wiring
    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      env: { GITHUB_TOKEN: 'ghs_default_wiring_token' },
      sleep: async () => {},
    });

    expect(result.aborted).toBe(false);

    const healthyIds = result.sourceHealth.filter((h) => h.ok).map((h) => h.source_id);
    expect(healthyIds).toEqual(
      expect.arrayContaining([
        'github_trending',
        'github_search',
        'github_releases',
        'cursor_changelog',
        'hf_daily_papers',
        'alphaxiv',
        'arxiv_rss',
      ]),
    );

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(monthly).ok).toBe(true);
    expect(monthly.meta.stats.section_counts['open-source']).toBeGreaterThanOrEqual(6);
    expect(monthly.meta.stats.section_counts.releases).toBeGreaterThanOrEqual(3);
    expect(monthly.meta.stats.section_counts.papers).toBeGreaterThanOrEqual(4);
  });
});
