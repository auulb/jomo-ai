import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FORBIDDEN_EXTERNAL_DOMAINS, validateEdition } from '@shared/index';
import {
  awesomeMcpAdapter,
  clawhubAdapter,
  mcpRegistryAdapter,
  parseAwesomeMcpReadme,
  parseClawHubPayload,
  parseMcpRegistryPayload,
  parseSkillsShPayload,
  skillsShAdapter,
} from '@pipeline/adapters/agent-ecosystem';
import {
  hackerNewsAdapter,
  lobstersAdapter,
  parseHnAlgoliaPayload,
  parseHnFirebaseItem,
  parseLobstersTagPayload,
  validateLobstersTags,
} from '@pipeline/adapters/community';
import {
  createCreatorsLabsAdapter,
  extractYouTubeChannelIdFromHtml,
  parseBlogFeedXml,
  parseBlueskyAuthorFeed,
  parsePodcastFeedXml,
  parseYouTubeFeedXml,
} from '@pipeline/adapters/creators-labs';
import { githubTrendingAdapter } from '@pipeline/adapters/github-trending';
import {
  packagePulseAdapter,
  parseNpmDownloadsPayload,
  parsePyPiStatsPayload,
} from '@pipeline/adapters/package-pulse';
import { loadCreatorsConfig, loadSourcesConfig } from '@pipeline/config-loader';
import { runPipeline } from '@pipeline/run-pipeline';
import type { Clock, HttpClient, HttpRequest, HttpResponse } from '@pipeline/types';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CONFIG_DIR = path.join(ROOT_DIR, 'config');
const RAW_DIR = path.join(ROOT_DIR, 'fixtures/raw');

function createStubHttpClient(handler: (req: HttpRequest) => HttpResponse): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      return handler(req);
    },
  };
}

function createFixedClock(isoString: string): Clock {
  return { now: () => new Date(isoString) };
}

describe('Ticket 05 Config Integrity & Banned Source Guardrails', () => {
  const tempDirs: string[] = [];

  function makeTempConfigDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-cfg-t05-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads production config/sources.yaml with complete 10 PyPI + 6 npm packages, enabled Ticket 05 sources, valid Lobste.rs tags, and zero retired sources', () => {
    const cfg = loadSourcesConfig(CONFIG_DIR);

    // Ticket 05 sources enabled
    for (const id of [
      'skills_sh',
      'clawhub',
      'mcp_registry',
      'awesome_mcp',
      'package_pulse',
      'creators_labs',
      'hacker_news',
      'lobsters',
    ]) {
      expect(cfg.sources[id]?.enabled, `source ${id} should be enabled`).toBe(true);
    }

    // Exact 10 PyPI + 6 npm packages from spec
    expect(cfg.package_pulse.pypi.map((p) => p.name)).toEqual([
      'openai',
      'anthropic',
      'google-genai',
      'mcp',
      'langgraph',
      'pydantic-ai',
      'vllm',
      'sglang',
      'litellm',
      'transformers',
    ]);
    expect(cfg.package_pulse.npm.map((p) => p.name)).toEqual([
      'ai',
      '@modelcontextprotocol/sdk',
      '@anthropic-ai/claude-code',
      '@openai/codex',
      '@google/gemini-cli',
      'openai',
    ]);

    // Lobste.rs explicitly subscribes to the 3 AI tags and NEVER t/ml
    expect(cfg.sources.lobsters?.tags).toEqual([
      'ai',
      'vibecoding',
      'building-ai-tooling',
    ]);
    expect(cfg.sources.lobsters?.tags).not.toContain('ml');
    expect(cfg.sources.lobsters?.tags).not.toContain('t/ml');
  });

  it('loads production config/creators.yaml with all 15 independent creators, 2 watch ai_filter creators, 8 labs (Cursor Changelog owned by releases), 4 podcasts, and 6 Bluesky handles', () => {
    const cfg = loadCreatorsConfig(CONFIG_DIR);

    const coreCreators = cfg.creators.filter((c) => c.kind === 'creator' && c.tier === 'core');
    const watchCreators = cfg.creators.filter(
      (c) => c.kind === 'creator' && c.tier === 'watch' && c.ai_filter === true,
    );
    const labs = cfg.creators.filter((c) => c.kind === 'lab');
    const podcasts = cfg.creators.filter((c) => Boolean(c.podcast_rss));
    const blueskyHandles = cfg.creators
      .map((c) => c.bluesky_handle)
      .filter((h): h is string => Boolean(h));

    expect(coreCreators).toHaveLength(15);
    expect(watchCreators.map((c) => c.id).sort()).toEqual(['fireship', 'theo-t3gg']);
    expect(labs).toHaveLength(8);
    expect(podcasts).toHaveLength(4);
    expect(blueskyHandles.sort()).toEqual([
      'emollick.bsky.social',
      'hamel.bsky.social',
      'mattpocock.com',
      'natolambert.bsky.social',
      'rasbt.bsky.social',
      'simonwillison.net',
    ]);

    // Anthropic Engineering uses Olshansk/rss-feeds mirror and YouTube handle
    const anthropic = labs.find((l) => l.id === 'anthropic-engineering');
    expect(anthropic?.youtube_handle).toBe('@anthropic-ai');
    const anthropicBlogs = (anthropic?.blogs ?? []).map((b) => (typeof b === 'string' ? b : b.url));
    expect(anthropicBlogs.some((u) => u.includes('Olshansk/rss-feeds'))).toBe(true);

    // Cursor Changelog is exclusively owned by releases (cursor_changelog adapter), not duplicated in creators.yaml
    expect(labs.find((l) => l.id === 'cursor-changelog')).toBeUndefined();

    // Matt Pocock Total TypeScript blog carries per-blog ai_filter: true
    const matt = coreCreators.find((c) => c.id === 'matt-pocock');
    const totalTsBlog = (matt?.blogs ?? []).find(
      (b) => typeof b === 'object' && b.url.includes('totaltypescript.com'),
    );
    expect(totalTsBlog).toEqual({
      url: 'https://www.totaltypescript.com/rss.xml',
      ai_filter: true,
    });
  });

  it('rejects Lobste.rs t/ml subscription and any banned/retired source in config validation', () => {
    const tmpDir = makeTempConfigDir();
    const baseSourcesYaml = fs.readFileSync(path.join(CONFIG_DIR, 'sources.yaml'), 'utf-8');
    const baseCreatorsYaml = fs.readFileSync(path.join(CONFIG_DIR, 'creators.yaml'), 'utf-8');

    // 1. Forbid Lobste.rs t/ml
    fs.writeFileSync(
      path.join(tmpDir, 'sources.yaml'),
      baseSourcesYaml.replace(
        '- building-ai-tooling',
        '- building-ai-tooling\n      - ml',
      ),
    );
    expect(() => loadSourcesConfig(tmpDir)).toThrow(/t\/ml/i);

    // 2. Forbid banned/retired sources in sources.yaml
    for (const banned of [
      'reddit',
      'smithery',
      'pulsemcp',
      'glama',
      'civitai',
      'product_hunt',
      'dev_to',
      'openvsx',
    ]) {
      const injected = `${baseSourcesYaml}\n  ${banned}:\n    enabled: true\n    name: ${banned}\n    section: community\n`;
      // Insert right under `sources:` by appending before `github_releases_repos:`
      const withBanned = baseSourcesYaml.replace(
        '\ngithub_releases_repos:',
        `\n  ${banned}:\n    enabled: true\n    name: ${banned}\n    section: community\n\ngithub_releases_repos:`,
      );
      expect(withBanned).not.toBe(injected);
      fs.writeFileSync(path.join(tmpDir, 'sources.yaml'), withBanned);
      expect(() => loadSourcesConfig(tmpDir), `should reject banned source ${banned}`).toThrow(
        /banned|retired|forbidden/i,
      );
    }

    // 3. Forbid Lex Fridman podcast or banned domains in creators.yaml
    fs.writeFileSync(
      path.join(tmpDir, 'creators.yaml'),
      `${baseCreatorsYaml}\n  - id: lex-fridman\n    name: Lex Fridman Podcast\n    tier: core\n    kind: podcast\n    ai_filter: false\n    podcast_rss: https://lexfridman.com/feed/podcast/\n`,
    );
    expect(() => loadCreatorsConfig(tmpDir)).toThrow(/banned|retired|forbidden/i);
  });
});

describe('Seam 1 (Ticket 05 Slice 2): agent-ecosystem parsers & end-to-end ingestion', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-t05-agent-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses recorded raw fixtures for skills.sh, ClawHub, Official MCP Registry, and Awesome MCP README', () => {
    const skills = parseSkillsShPayload(
      fs.readFileSync(path.join(RAW_DIR, 'skills-sh-hot.json'), 'utf-8'),
    );
    expect(skills).toHaveLength(5);
    expect(skills[0]).toMatchObject({
      source: 'lllllllama/rigorpilot-skills',
      skillId: 'ai-research-reproduction',
      installs: 237,
      change: 237,
    });

    const clawhub = parseClawHubPayload(
      fs.readFileSync(path.join(RAW_DIR, 'clawhub-trending.json'), 'utf-8'),
    );
    expect(clawhub).toHaveLength(2);
    expect(clawhub[0]).toMatchObject({
      ownerHandle: 'pskoett',
      slug: 'self-improving-agent',
      stars: 4029,
      installs: 18576,
    });

    const mcp = parseMcpRegistryPayload(
      fs.readFileSync(path.join(RAW_DIR, 'mcp-registry-servers.json'), 'utf-8'),
    );
    expect(mcp.servers).toHaveLength(4);
    expect(mcp.servers[1]).toMatchObject({
      name: 'io.github.modelcontextprotocol/server-postgres',
      isLatest: true,
      status: 'active',
      repositoryUrl: 'https://github.com/modelcontextprotocol/server-postgres',
    });

    const awesome = parseAwesomeMcpReadme(
      fs.readFileSync(path.join(RAW_DIR, 'awesome-mcp-readme.md'), 'utf-8'),
    );
    expect(awesome).toHaveLength(3);
    expect(awesome[1]).toMatchObject({
      name: 'anthropics/mcp-code-sandbox',
      url: 'https://github.com/anthropics/mcp-code-sandbox',
    });
  });

  it('runs agent-ecosystem end-to-end with skills.sh per-repo max-2 folding & >=50 installs, ClawHub >=10 stars, MCP Registry isLatest + namespace filter, and Awesome MCP Day-2 README diff', async () => {
    const dataDir = makeTempDataDir();
    const skillsHotJson = fs.readFileSync(path.join(RAW_DIR, 'skills-sh-hot.json'), 'utf-8');
    const clawhubJson = fs.readFileSync(path.join(RAW_DIR, 'clawhub-trending.json'), 'utf-8');
    const mcpJson = fs.readFileSync(path.join(RAW_DIR, 'mcp-registry-servers.json'), 'utf-8');
    const awesomeDay1 = fs.readFileSync(path.join(RAW_DIR, 'awesome-mcp-readme.md'), 'utf-8');
    const awesomeDay2 = `${awesomeDay1}\n- [vercel/mcp-edge-debugger](https://github.com/vercel/mcp-edge-debugger) - Inspect Edge Functions live via MCP.\n`;

    const requestedUrls: string[] = [];
    let currentAwesomeReadme = awesomeDay1;

    const httpClient = createStubHttpClient((req) => {
      requestedUrls.push(req.url);
      if (req.url.startsWith('https://skills.sh/api/skills/hot/0')) {
        return { status: 200, ok: true, headers: {}, text: skillsHotJson };
      }
      if (req.url.startsWith('https://skills.sh/api/skills/trending/0')) {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify({ skills: [] }) };
      }
      if (req.url.startsWith('https://skills.sh/api/skills/all-time/0')) {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify({ skills: [] }) };
      }
      if (req.url.startsWith('https://clawhub.ai/api/v1/skills')) {
        return { status: 200, ok: true, headers: {}, text: clawhubJson };
      }
      if (req.url.startsWith('https://registry.modelcontextprotocol.io/v0.1/servers')) {
        return { status: 200, ok: true, headers: {}, text: mcpJson };
      }
      if (req.url.includes('punkpeye/awesome-mcp-servers')) {
        return { status: 200, ok: true, headers: {}, text: currentAwesomeReadme };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const adapters = [skillsShAdapter, clawhubAdapter, mcpRegistryAdapter, awesomeMcpAdapter];

    // Day 1
    const day1Res = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters,
    });
    expect(day1Res.aborted).toBe(false);

    // Verified endpoints called (skills.sh hot/trending/all-time + MCP updated_since)
    expect(requestedUrls.some((u) => u.includes('/api/skills/hot/0'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/api/skills/trending/0'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/api/skills/all-time/0'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('updated_since='))).toBe(true);

    const day1Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(day1Monthly).ok).toBe(true);
    const idsDay1 = day1Monthly.signals.map((s: { id: string }) => s.id);

    // skills.sh: >=50 installs kept, max 2 per repo (beltsh/superpowers keeps top 2, drops 3rd)
    expect(idsDay1).toContain('skill:skillssh:lllllllama/rigorpilot-skills/ai-research-reproduction');
    expect(idsDay1).toContain('skill:skillssh:beltsh/superpowers/tdd-vertical-slice');
    expect(idsDay1).toContain('skill:skillssh:beltsh/superpowers/code-review-gate');
    expect(idsDay1).not.toContain('skill:skillssh:beltsh/superpowers/commit-hygiene');
    expect(idsDay1).not.toContain('skill:skillssh:tiny-dev/noisy-skill/below-threshold');

    // Verify native 24h change preserved on skills.sh signal
    const tddSkill = day1Monthly.signals.find(
      (s: { id: string }) => s.id === 'skill:skillssh:beltsh/superpowers/tdd-vertical-slice',
    );
    expect(tddSkill.primary_metric.delta_24h).toBe(620);
    expect(tddSkill.primary_metric.current).toBe(1820);

    // ClawHub: >=10 stars kept, 4-star skill rejected
    expect(idsDay1).toContain('skill:clawhub:pskoett/self-improving-agent');
    expect(idsDay1).not.toContain('skill:clawhub:lowstar-user/spam-promo-skill');

    // MCP Registry: only isLatest=true & GitHub/known vendor kept; commercial ac.compare dropped
    expect(idsDay1).toContain('mcp:io.github.modelcontextprotocol/server-postgres');
    expect(idsDay1).toContain('mcp:com.cloudflare/mcp-workers-observability');
    expect(idsDay1).not.toContain('mcp:ac.compare/air-conditioners');

    // Day 2: Awesome MCP README adds 1 new entry -> Day 2 Daily Edition emits ONLY the newly added Awesome MCP entry
    currentAwesomeReadme = awesomeDay2;
    const day2Res = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      adapters: [awesomeMcpAdapter],
    });
    expect(day2Res.aborted).toBe(false);

    const day2Snapshot = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-18.json'), 'utf-8'),
    );
    expect(day2Snapshot.signals.map((s: { id: string }) => s.id)).toEqual([
      'mcp:awesome/vercel/mcp-edge-debugger',
    ]);
    // Never leaks raw.githubusercontent.com into published signal URL
    expect(day2Snapshot.signals[0].url).toBe('https://github.com/vercel/mcp-edge-debugger');
  });
});

describe('Seam 1 (Ticket 05 Slice 3): package-pulse parsers & multi-day PyPI + npm pulse', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-t05-pkg-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses recorded PyPIStats recent and npm last-day download fixtures', () => {
    const pypi = parsePyPiStatsPayload(
      fs.readFileSync(path.join(RAW_DIR, 'pypistats-recent.json'), 'utf-8'),
    );
    expect(pypi).toEqual({
      packageName: 'openai',
      lastDay: 2520000,
      lastWeek: 17500000,
      lastMonth: 66000000,
    });

    const npm = parseNpmDownloadsPayload(
      fs.readFileSync(path.join(RAW_DIR, 'npm-downloads-last-day.json'), 'utf-8'),
    );
    expect(npm).toEqual({
      packageName: '@modelcontextprotocol/sdk',
      downloads: 388000,
    });
  });

  it('tracks all 10 PyPI and 6 npm packages across days with daily_avg, growth_pct, static Chinese descriptions, and zero leakage into signals[]', async () => {
    const dataDir = makeTempDataDir();
    let dayMultiplier = 1;

    const httpClient = createStubHttpClient((req) => {
      const pypiMatch = req.url.match(/^https:\/\/pypistats\.org\/api\/packages\/([^/]+)\/recent$/);
      if (pypiMatch?.[1]) {
        const name = decodeURIComponent(pypiMatch[1]);
        const base = name === 'openai' ? 2000000 : 100000;
        const lastDay = Math.round(base * dayMultiplier);
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            package: name,
            type: 'recent_downloads',
            data: {
              last_day: lastDay,
              last_week: lastDay * 7,
              last_month: Math.round(base * 25),
            },
          }),
        };
      }

      const npmMatch = req.url.match(/^https:\/\/api\.npmjs\.org\/downloads\/point\/last-day\/(.+)$/);
      if (npmMatch?.[1]) {
        const name = decodeURIComponent(npmMatch[1]);
        const base = name === 'openai' ? 800000 : 200000;
        const downloads = Math.round(base * dayMultiplier);
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            package: name,
            downloads,
            start: '2026-12-16',
            end: '2026-12-16',
          }),
        };
      }

      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    // Day 1: baseline
    const day1 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-16T06:17:00+08:00'),
      adapters: [packagePulseAdapter],
    });
    expect(day1.aborted).toBe(false);

    const day1Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(day1Monthly.packages.pypi).toHaveLength(10);
    expect(day1Monthly.packages.npm).toHaveLength(6);
    // Day 1 PyPI uses 7d-vs-30d fallback growth instead of flat 0%
    const day1Openai = day1Monthly.packages.pypi.find(
      (p: { name: string }) => p.name === 'openai',
    );
    expect(day1Openai.growth_pct).toBeCloseTo(20, 0);

    // Day 2: +20% surge across all packages
    dayMultiplier = 1.2;
    const day2 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [packagePulseAdapter],
    });
    expect(day2.aborted).toBe(false);

    const day2Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(day2Monthly).ok).toBe(true);
    expect(day2Monthly.signals).toHaveLength(0);
    expect(day2Monthly.packages.pypi).toHaveLength(10);
    expect(day2Monthly.packages.npm).toHaveLength(6);
    expect(day2Monthly.meta.stats.section_counts['package-pulse']).toBe(16);

    const pypiOpenai = day2Monthly.packages.pypi.find(
      (p: { name: string }) => p.name === 'openai',
    );
    expect(pypiOpenai).toMatchObject({
      name: 'openai',
      registry: 'pypi',
      desc_zh: 'OpenAI 官方 Python SDK',
      daily_avg: 2200000,
      growth_pct: 20,
      url: 'https://pypi.org/project/openai/',
    });

    const npmMcp = day2Monthly.packages.npm.find(
      (p: { name: string }) => p.name === '@modelcontextprotocol/sdk',
    );
    expect(npmMcp).toMatchObject({
      name: '@modelcontextprotocol/sdk',
      registry: 'npm',
      desc_zh: 'Model Context Protocol 官方 TypeScript SDK',
      daily_avg: 220000,
      growth_pct: 20,
      url: 'https://www.npmjs.com/package/@modelcontextprotocol/sdk',
    });
  });
});

describe('Seam 1 (Ticket 05 Slice 4): creators-labs parsers, YouTube UULF/@handle/retry/delay, metadata-only podcasts, Bluesky, and ai_filter', () => {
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

  it('parses recorded fixtures for YouTube UULF XML (filtering Shorts), @handle HTML, blog RSS, metadata-only podcast RSS, and Bluesky original posts', () => {
    const ytEntries = parseYouTubeFeedXml(
      fs.readFileSync(path.join(RAW_DIR, 'youtube-uulf-mattpocock.xml'), 'utf-8'),
    );
    // Shorts entry must be filtered out, leaving only the 1 long-form video
    expect(ytEntries).toHaveLength(1);
    expect(ytEntries[0]).toMatchObject({
      videoId: 'jVBlkOF8sHk',
      channelId: 'UCswG6FSbgZjbWtdf_hMLaow',
      views: 509185,
      likes: 6775,
      url: 'https://www.youtube.com/watch?v=jVBlkOF8sHk',
    });
    expect(JSON.stringify(ytEntries)).not.toContain('ytimg.com');

    const resolvedId = extractYouTubeChannelIdFromHtml(
      fs.readFileSync(path.join(RAW_DIR, 'youtube-handle-page.html'), 'utf-8'),
    );
    expect(resolvedId).toBe('UC9998887776665554443332');

    const blogPosts = parseBlogFeedXml(
      fs.readFileSync(path.join(RAW_DIR, 'blog-anthropic-engineering.xml'), 'utf-8'),
    );
    expect(blogPosts).toHaveLength(1);
    expect(blogPosts[0]).toMatchObject({
      title: 'Effective Context Engineering for Long-Running AI Agents',
      url: 'https://www.anthropic.com/engineering/effective-context-engineering',
    });

    const episodes = parsePodcastFeedXml(
      fs.readFileSync(path.join(RAW_DIR, 'podcast-latent-space.xml'), 'utf-8'),
    );
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      title: 'Inside Context Engineering and Agent Harnesses',
      url: 'https://www.latent.space/p/context-engineering-harnesses',
      duration: '1:14:20',
    });
    expect(JSON.stringify(episodes)).not.toContain('.mp3');

    const bskyPosts = parseBlueskyAuthorFeed(
      fs.readFileSync(path.join(RAW_DIR, 'bluesky-author-feed.json'), 'utf-8'),
      20,
    );
    // Keeps ONLY the 1 original post with likes+reposts >= 20 (drops low engagement, repost, reply)
    expect(bskyPosts).toHaveLength(1);
    expect(bskyPosts[0]).toMatchObject({
      did: 'did:plc:simonwillison123',
      rkey: '3lxyz789',
      engagement: 187,
      url: 'https://bsky.app/profile/simonwillison.net/post/3lxyz789',
    });
  });

  it('runs creators-labs end-to-end with UULF RSS, @handle channel_id resolution, 503 retry + serial delay hook, ai_filter on watch creators/blogs, and zero audio/video downloads', async () => {
    const dataDir = makeTempDir('jomo-t05-creators-data-');
    const customConfigDir = makeTempDir('jomo-t05-creators-cfg-');

    // Copy production sources.yaml and create a focused creators.yaml exercising every path:
    // 1. Matt Pocock (pre-resolved UULF + 503 retry + aihero.dev + totaltypescript ai_filter: true)
    // 2. New creator with BLANK youtube_channel_id (forces anonymous @handle HTML resolution!)
    // 3. Fireship (watch + ai_filter: true -> keeps AI video, drops non-AI video)
    // 4. Anthropic Engineering (Olshansk/rss-feeds mirror)
    // 5. Latent Space (podcast metadata-only)
    // 6. Simon Willison (Bluesky original posts)
    fs.copyFileSync(path.join(CONFIG_DIR, 'sources.yaml'), path.join(customConfigDir, 'sources.yaml'));
    fs.writeFileSync(
      path.join(customConfigDir, 'creators.yaml'),
      `schema_version: 1
creators:
  - id: matt-pocock
    name: Matt Pocock
    tier: core
    kind: creator
    ai_filter: false
    youtube_handle: "@mattpocockuk"
    youtube_channel_id: "UCswG6FSbgZjbWtdf_hMLaow"
    blogs:
      - url: https://www.totaltypescript.com/rss.xml
        ai_filter: true
  - id: blank-yt-creator
    name: Fresh AI Creator
    tier: core
    kind: creator
    ai_filter: false
    youtube_handle: "@freshAiCreator"
  - id: fireship
    name: Fireship
    tier: watch
    kind: creator
    ai_filter: true
    youtube_handle: "@Fireship"
    youtube_channel_id: "UCsBjURrPoezykLs9EqgamOA"
  - id: anthropic-engineering
    name: Anthropic Engineering
    tier: core
    kind: lab
    ai_filter: false
    blogs:
      - https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_engineering.xml
  - id: latent-space
    name: Latent Space
    tier: core
    kind: creator
    ai_filter: false
    podcast_rss: https://api.substack.com/feed/podcast/1084089.rss
  - id: simon-willison
    name: Simon Willison
    tier: core
    kind: creator
    ai_filter: false
    bluesky_handle: simonwillison.net
`,
    );

    const ytMattXml = fs.readFileSync(path.join(RAW_DIR, 'youtube-uulf-mattpocock.xml'), 'utf-8');
    const ytHandleHtml = fs.readFileSync(path.join(RAW_DIR, 'youtube-handle-page.html'), 'utf-8');
    const anthropicXml = fs.readFileSync(
      path.join(RAW_DIR, 'blog-anthropic-engineering.xml'),
      'utf-8',
    );
    const podcastXml = fs.readFileSync(path.join(RAW_DIR, 'podcast-latent-space.xml'), 'utf-8');
    const bskyJson = fs.readFileSync(path.join(RAW_DIR, 'bluesky-author-feed.json'), 'utf-8');

    const fireshipXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <yt:videoId>fireAi101</yt:videoId>
    <yt:channelId>UCsBjURrPoezykLs9EqgamOA</yt:channelId>
    <title>Claude Code Agent Skills in 100 Seconds</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=fireAi101"/>
    <published>2026-12-16T15:00:00Z</published>
    <media:group>
      <media:description>Deep dive into MCP and AI coding agents.</media:description>
      <media:community><media:statistics views="420000"/></media:community>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>fireCss202</yt:videoId>
    <yt:channelId>UCsBjURrPoezykLs9EqgamOA</yt:channelId>
    <title>CSS Grid Subgrid Layout in 100 Seconds</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=fireCss202"/>
    <published>2026-12-16T14:00:00Z</published>
    <media:group>
      <media:description>Pure CSS layout styling tutorial for web pages.</media:description>
      <media:community><media:statistics views="300000"/></media:community>
    </media:group>
  </entry>
</feed>`;

    const freshCreatorXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <yt:videoId>freshVid77</yt:videoId>
    <yt:channelId>UC9998887776665554443332</yt:channelId>
    <title>Building Local RAG with Ollama and SQLite</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=freshVid77"/>
    <published>2026-12-16T11:00:00Z</published>
    <media:group>
      <media:description>End-to-end local retrieval pipeline.</media:description>
      <media:community><media:statistics views="85000"/></media:community>
    </media:group>
  </entry>
</feed>`;

    const totalTsRss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Total TypeScript</title>
  <item>
    <title>Type-safe MCP Tool Definitions in TypeScript</title>
    <link>https://www.totaltypescript.com/mcp-tool-definitions</link>
    <pubDate>Wed, 16 Dec 2026 09:00:00 GMT</pubDate>
    <description>Building AI Agent MCP servers with Zod and TypeScript.</description>
  </item>
  <item>
    <title>Understanding TypeScript Mapped Types</title>
    <link>https://www.totaltypescript.com/mapped-types</link>
    <pubDate>Wed, 16 Dec 2026 08:00:00 GMT</pubDate>
    <description>Pure TypeScript generic type gymnastics without any ML.</description>
  </item>
</channel></rss>`;

    const requestedUrls: string[] = [];
    const recordedDelays: number[] = [];
    let mattAttempts = 0;

    const httpClient = createStubHttpClient((req) => {
      requestedUrls.push(req.url);
      if (req.url.includes('playlist_id=UULFswG6FSbgZjbWtdf_hMLaow')) {
        mattAttempts += 1;
        // Simulate transient HTTP 503 on first attempt -> adapter retries and recovers!
        if (mattAttempts === 1) {
          return { status: 503, ok: false, headers: {}, text: 'Service Unavailable' };
        }
        return { status: 200, ok: true, headers: {}, text: ytMattXml };
      }
      if (req.url === 'https://www.youtube.com/@freshAiCreator') {
        return { status: 200, ok: true, headers: {}, text: ytHandleHtml };
      }
      if (req.url.includes('playlist_id=UULF9998887776665554443332')) {
        return { status: 200, ok: true, headers: {}, text: freshCreatorXml };
      }
      if (req.url.includes('playlist_id=UULFsBjURrPoezykLs9EqgamOA')) {
        return { status: 200, ok: true, headers: {}, text: fireshipXml };
      }
      if (req.url === 'https://www.totaltypescript.com/rss.xml') {
        return { status: 200, ok: true, headers: {}, text: totalTsRss };
      }
      if (req.url.includes('feed_anthropic_engineering.xml')) {
        return { status: 200, ok: true, headers: {}, text: anthropicXml };
      }
      if (req.url.includes('feed/podcast/1084089.rss')) {
        return { status: 200, ok: true, headers: {}, text: podcastXml };
      }
      if (req.url.includes('public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed')) {
        return { status: 200, ok: true, headers: {}, text: bskyJson };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const adapter = createCreatorsLabsAdapter({
      youtubeDelayMs: 2200,
      delayFn: async (ms: number) => {
        recordedDelays.push(ms);
      },
    });

    const res = await runPipeline({
      dataDir,
      configDir: customConfigDir,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [adapter],
    });
    expect(res.aborted).toBe(false);

    // Verified serial delay hook (2-3s between YouTube requests) and 503 retry recovery
    expect(mattAttempts).toBe(2);
    expect(recordedDelays.some((ms) => ms >= 2000 && ms <= 3000)).toBe(true);

    // Strictly NEVER downloaded any audio/video file or YouTube thumbnail
    expect(requestedUrls.some((u) => /\.(mp3|m4a|mp4|webm)(\?|$)/i.test(u))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('ytimg.com'))).toBe(false);

    const monthlyRawText = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    const monthly = JSON.parse(monthlyRawText);
    expect(validateEdition(monthly).ok).toBe(true);
    expect(monthlyRawText).not.toContain('ytimg.com');
    expect(monthlyRawText).not.toContain('raw.githubusercontent.com');

    const ids = monthly.signals.map((s: { id: string }) => s.id);
    // Matt Pocock UULF long video kept, Shorts filtered
    expect(ids).toContain('video:yt:jVBlkOF8sHk');
    expect(ids).not.toContain('video:yt:shortClip99');
    // Blank youtube_channel_id resolved anonymously via @handle -> UULF feed ingested!
    expect(ids).toContain('video:yt:freshVid77');
    // Fireship ai_filter: true keeps AI video and drops pure CSS video
    expect(ids).toContain('video:yt:fireAi101');
    expect(ids).not.toContain('video:yt:fireCss202');
    // Total TypeScript per-blog ai_filter: true keeps MCP post and drops pure TS post
    expect(ids).toContain('post:https://www.totaltypescript.com/mcp-tool-definitions');
    expect(ids).not.toContain('post:https://www.totaltypescript.com/mapped-types');
    // Anthropic Engineering mirror -> canonical anthropic.com URL
    expect(ids).toContain('post:https://www.anthropic.com/engineering/effective-context-engineering');
    // Podcast metadata-only
    expect(ids.some((id: string) => id.startsWith('podcast:'))).toBe(true);
    // Bluesky original high-engagement post only (lowercase handle/rkey canonical ID)
    expect(ids).toContain('bsky:simonwillison.net/3lxyz789');
    expect(ids).not.toContain('bsky:simonwillison.net/3llowengage');
    expect(ids).not.toContain('bsky:otheruser.bsky.social/3lrepost01');
    expect(ids).not.toContain('bsky:simonwillison.net/3lreply01');
  });
});

describe('Seam 1 (Ticket 05 Slice 5): community (HN Algolia + Firebase fallback, Lobste.rs t/ml guard) & cross-section co-occurrence merge', () => {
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

  it('parses recorded HN Algolia, HN Firebase, and Lobste.rs fixtures and explicitly forbids t/ml at runtime', () => {
    const algolia = parseHnAlgoliaPayload(
      fs.readFileSync(path.join(RAW_DIR, 'hn-algolia-frontpage.json'), 'utf-8'),
    );
    expect(algolia).toHaveLength(5);
    expect(algolia[1]).toMatchObject({
      id: '50925001',
      points: 412,
      url: 'https://github.com/anthropics/claude-agent-sandbox',
    });

    const firebase = parseHnFirebaseItem(
      fs.readFileSync(path.join(RAW_DIR, 'hn-firebase-item.json'), 'utf-8'),
    );
    expect(firebase).toMatchObject({
      id: '50926100',
      points: 210,
      numComments: 64,
    });

    const lobstersAi = parseLobstersTagPayload(
      fs.readFileSync(path.join(RAW_DIR, 'lobsters-t-ai.json'), 'utf-8'),
    );
    expect(lobstersAi).toHaveLength(4);
    expect(lobstersAi[0]).toMatchObject({
      shortId: 'e4plbx',
      score: 28,
      flags: 1,
    });

    // Runtime prohibition of t/ml
    expect(() => validateLobstersTags(['ai', 'ml'])).toThrow(/t\/ml/i);
    expect(() => validateLobstersTags(['t/ml'])).toThrow(/t\/ml/i);
    expect(() => validateLobstersTags(['ai', 'vibecoding', 'building-ai-tooling'])).not.toThrow();
  });

  it('merges HN & Lobste.rs posts pointing to GitHub repos and Creator blog posts into primary carrier co-occurrence badges without duplicating community slots', async () => {
    const dataDir = makeTempDir('jomo-t05-comm-data-');
    const customConfigDir = makeTempDir('jomo-t05-comm-cfg-');

    fs.copyFileSync(path.join(CONFIG_DIR, 'sources.yaml'), path.join(customConfigDir, 'sources.yaml'));
    fs.writeFileSync(
      path.join(customConfigDir, 'creators.yaml'),
      `schema_version: 1
creators:
  - id: anthropic-engineering
    name: Anthropic Engineering
    tier: core
    kind: lab
    ai_filter: false
    blogs:
      - https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_engineering.xml
`,
    );

    const ghHtml = fs.readFileSync(path.join(RAW_DIR, 'github-trending-daily.html'), 'utf-8');
    const anthropicXml = fs.readFileSync(
      path.join(RAW_DIR, 'blog-anthropic-engineering.xml'),
      'utf-8',
    );
    const hnFrontJson = fs.readFileSync(path.join(RAW_DIR, 'hn-algolia-frontpage.json'), 'utf-8');
    const lobstersAiJson = fs.readFileSync(path.join(RAW_DIR, 'lobsters-t-ai.json'), 'utf-8');
    const lobstersVibeJson = fs.readFileSync(
      path.join(RAW_DIR, 'lobsters-t-vibecoding.json'),
      'utf-8',
    );

    const requestedUrls: string[] = [];
    const httpClient = createStubHttpClient((req) => {
      requestedUrls.push(req.url);
      if (req.url.startsWith('https://github.com/trending')) {
        return { status: 200, ok: true, headers: {}, text: ghHtml };
      }
      if (req.url.includes('feed_anthropic_engineering.xml')) {
        return { status: 200, ok: true, headers: {}, text: anthropicXml };
      }
      if (req.url.startsWith('https://hn.algolia.com/api/v1/search?')) {
        return { status: 200, ok: true, headers: {}, text: hnFrontJson };
      }
      if (req.url.startsWith('https://hn.algolia.com/api/v1/search_by_date?')) {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify({ hits: [] }) };
      }
      if (req.url === 'https://lobste.rs/t/ai.json') {
        return { status: 200, ok: true, headers: {}, text: lobstersAiJson };
      }
      if (req.url === 'https://lobste.rs/t/vibecoding.json') {
        return { status: 200, ok: true, headers: {}, text: lobstersVibeJson };
      }
      if (req.url === 'https://lobste.rs/t/building-ai-tooling.json') {
        return { status: 200, ok: true, headers: {}, text: '[]' };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const res = await runPipeline({
      dataDir,
      configDir: customConfigDir,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [
        githubTrendingAdapter,
        createCreatorsLabsAdapter({ youtubeDelayMs: 0 }),
        hackerNewsAdapter,
        lobstersAdapter,
      ],
    });
    expect(res.aborted).toBe(false);

    // Lobste.rs strictly requested the 3 AI tags and NEVER t/ml
    expect(requestedUrls).toContain('https://lobste.rs/t/ai.json');
    expect(requestedUrls).toContain('https://lobste.rs/t/vibecoding.json');
    expect(requestedUrls).toContain('https://lobste.rs/t/building-ai-tooling.json');
    expect(requestedUrls.some((u) => u.includes('/t/ml'))).toBe(false);

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(validateEdition(monthly).ok).toBe(true);

    const byId = new Map<string, (typeof monthly.signals)[number]>(
      monthly.signals.map((s: { id: string }) => [s.id, s]),
    );

    // 1. HN + Lobste.rs pointing to anthropics/claude-agent-sandbox merged into open-source repo!
    const sandboxRepo = byId.get('repo:anthropics/claude-agent-sandbox');
    expect(sandboxRepo).toBeDefined();
    expect(sandboxRepo.section).toBe('open-source');
    expect(sandboxRepo.sources.hacker_news).toBeDefined();
    expect(sandboxRepo.sources.lobsters).toBeDefined();
    expect(sandboxRepo.co_sources).toContain('HN +412');
    expect(sandboxRepo.co_sources).toContain('Lobste.rs +28');
    expect(sandboxRepo.sources.hacker_news).toMatchObject({ raw_value: 412 });
    expect(sandboxRepo.sources.lobsters).toMatchObject({ raw_value: 28 });
    expect(byId.has('community:hn:50925001')).toBe(false);
    expect(byId.has('community:lobsters:e4plbx')).toBe(false);

    // 2. HN pointing to Anthropic Engineering post merged into creators-labs post!
    const anthropicPost = byId.get(
      'post:https://www.anthropic.com/engineering/effective-context-engineering',
    );
    expect(anthropicPost).toBeDefined();
    expect(anthropicPost.section).toBe('creators-labs');
    expect(anthropicPost.sources.hacker_news).toBeDefined();
    expect(anthropicPost.co_sources).toContain('HN +325');
    expect(byId.has('community:hn:50925002')).toBe(false);

    // 3. Independent community discussions stay in community; non-AI/low-score/flagged filtered out!
    const communityIds = monthly.signals
      .filter((s: { section: string }) => s.section === 'community')
      .map((s: { id: string }) => s.id)
      .sort();
    expect(communityIds).toEqual([
      'community:hn:50925003',
      'community:lobsters:indep1',
      'community:lobsters:vibe01',
    ]);
    // Anna's Archive (non-AI), 28-pt HN (<50), 3-pt Lobste.rs (<5), 3/10 flagged Lobste.rs all dropped
    expect(byId.has('community:hn:50924202')).toBe(false);
    expect(byId.has('community:hn:50925004')).toBe(false);
    expect(byId.has('community:lobsters:lowsc1')).toBe(false);
    expect(byId.has('community:lobsters:flgd01')).toBe(false);
  });

  it('automatically falls back to HN Official Firebase API when Algolia Search API fails', async () => {
    const dataDir = makeTempDir('jomo-t05-hnfb-');
    const firebaseItemJson = fs.readFileSync(
      path.join(RAW_DIR, 'hn-firebase-item.json'),
      'utf-8',
    );
    const requestedUrls: string[] = [];

    const httpClient = createStubHttpClient((req) => {
      requestedUrls.push(req.url);
      if (req.url.startsWith('https://hn.algolia.com/')) {
        return { status: 503, ok: false, headers: {}, text: 'Algolia Down' };
      }
      if (req.url === 'https://hacker-news.firebaseio.com/v0/topstories.json') {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify([50926100]) };
      }
      if (req.url === 'https://hacker-news.firebaseio.com/v0/item/50926100.json') {
        return { status: 200, ok: true, headers: {}, text: firebaseItemJson };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const res = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [hackerNewsAdapter],
    });
    expect(res.aborted).toBe(false);
    expect(requestedUrls).toContain('https://hacker-news.firebaseio.com/v0/topstories.json');

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(monthly.signals.map((s: { id: string }) => s.id)).toEqual(['community:hn:50926100']);
  });

  it('auto-discovers all registered Ticket 05 adapters from production config/sources.yaml + config/creators.yaml in a single default runPipeline call with zero forbidden external domains', async () => {
    const dataDir = makeTempDir('jomo-t05-default-');

    const ghHtml = fs.readFileSync(path.join(RAW_DIR, 'github-trending-daily.html'), 'utf-8');
    const skillsHotJson = fs.readFileSync(path.join(RAW_DIR, 'skills-sh-hot.json'), 'utf-8');
    const clawhubJson = fs.readFileSync(path.join(RAW_DIR, 'clawhub-trending.json'), 'utf-8');
    const mcpJson = fs.readFileSync(path.join(RAW_DIR, 'mcp-registry-servers.json'), 'utf-8');
    const awesomeMd = fs.readFileSync(path.join(RAW_DIR, 'awesome-mcp-readme.md'), 'utf-8');
    const ytMattXml = fs.readFileSync(path.join(RAW_DIR, 'youtube-uulf-mattpocock.xml'), 'utf-8');
    const anthropicXml = fs.readFileSync(
      path.join(RAW_DIR, 'blog-anthropic-engineering.xml'),
      'utf-8',
    );
    const podcastXml = fs.readFileSync(path.join(RAW_DIR, 'podcast-latent-space.xml'), 'utf-8');
    const bskyJson = fs.readFileSync(path.join(RAW_DIR, 'bluesky-author-feed.json'), 'utf-8');
    const hnFrontJson = fs.readFileSync(path.join(RAW_DIR, 'hn-algolia-frontpage.json'), 'utf-8');
    const lobstersAiJson = fs.readFileSync(path.join(RAW_DIR, 'lobsters-t-ai.json'), 'utf-8');
    const lobstersVibeJson = fs.readFileSync(
      path.join(RAW_DIR, 'lobsters-t-vibecoding.json'),
      'utf-8',
    );

    const httpClient = createStubHttpClient((req) => {
      if (req.url.startsWith('https://github.com/trending')) {
        return { status: 200, ok: true, headers: {}, text: ghHtml };
      }
      if (req.url.startsWith('https://skills.sh/api/skills/hot/0')) {
        return { status: 200, ok: true, headers: {}, text: skillsHotJson };
      }
      if (req.url.startsWith('https://skills.sh/api/skills/')) {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify({ skills: [] }) };
      }
      if (req.url.startsWith('https://clawhub.ai/api/v1/skills')) {
        return { status: 200, ok: true, headers: {}, text: clawhubJson };
      }
      if (req.url.startsWith('https://registry.modelcontextprotocol.io/v0.1/servers')) {
        return { status: 200, ok: true, headers: {}, text: mcpJson };
      }
      if (req.url.includes('punkpeye/awesome-mcp-servers')) {
        return { status: 200, ok: true, headers: {}, text: awesomeMd };
      }
      const pypiMatch = req.url.match(/^https:\/\/pypistats\.org\/api\/packages\/([^/]+)\/recent$/);
      if (pypiMatch?.[1]) {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({
            package: decodeURIComponent(pypiMatch[1]),
            data: { last_day: 250000, last_week: 1750000, last_month: 6600000 },
          }),
        };
      }
      const npmMatch = req.url.match(/^https:\/\/api\.npmjs\.org\/downloads\/point\/last-day\/(.+)$/);
      if (npmMatch?.[1]) {
        return {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({ package: decodeURIComponent(npmMatch[1]), downloads: 180000 }),
        };
      }
      if (req.url.includes('youtube.com/feeds/videos.xml')) {
        return { status: 200, ok: true, headers: {}, text: ytMattXml };
      }
      if (req.url.includes('feed_anthropic_engineering.xml')) {
        return { status: 200, ok: true, headers: {}, text: anthropicXml };
      }
      if (req.url.includes('feed/podcast/1084089.rss')) {
        return { status: 200, ok: true, headers: {}, text: podcastXml };
      }
      if (req.url.includes('public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed')) {
        return { status: 200, ok: true, headers: {}, text: bskyJson };
      }
      if (req.url.startsWith('https://hn.algolia.com/api/v1/search?')) {
        return { status: 200, ok: true, headers: {}, text: hnFrontJson };
      }
      if (req.url.startsWith('https://hn.algolia.com/api/v1/search_by_date?')) {
        return { status: 200, ok: true, headers: {}, text: JSON.stringify({ hits: [] }) };
      }
      if (req.url === 'https://lobste.rs/t/ai.json') {
        return { status: 200, ok: true, headers: {}, text: lobstersAiJson };
      }
      if (req.url === 'https://lobste.rs/t/vibecoding.json') {
        return { status: 200, ok: true, headers: {}, text: lobstersVibeJson };
      }
      if (req.url === 'https://lobste.rs/t/building-ai-tooling.json') {
        return { status: 200, ok: true, headers: {}, text: '[]' };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      sleep: async () => {},
      env: {},
    });

    expect(result.aborted).toBe(false);
    const expectedOkSources = [
      'github_trending',
      'skills_sh',
      'clawhub',
      'mcp_registry',
      'awesome_mcp',
      'package_pulse',
      'creators_labs',
      'hacker_news',
      'lobsters',
    ];
    for (const sourceId of expectedOkSources) {
      expect(
        result.sourceHealth.find((h) => h.source_id === sourceId),
        `expected ${sourceId} to be auto-discovered and healthy`,
      ).toMatchObject({ source_id: sourceId, ok: true });
    }

    const monthlyText = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    for (const domain of FORBIDDEN_EXTERNAL_DOMAINS) {
      expect(monthlyText, `Forbidden domain ${domain} leaked into Monthly Edition`).not.toContain(
        domain,
      );
    }

    const monthly = JSON.parse(monthlyText);
    expect(validateEdition(monthly).ok).toBe(true);
    expect(monthly.meta.stats.section_counts['agent-ecosystem']).toBeGreaterThan(0);
    expect(monthly.meta.stats.section_counts['creators-labs']).toBeGreaterThan(0);
    expect(monthly.meta.stats.section_counts.community).toBeGreaterThan(0);
    expect(monthly.meta.stats.section_counts['package-pulse']).toBe(16);
    expect(monthly.packages.pypi).toHaveLength(10);
    expect(monthly.packages.npm).toHaveLength(6);
  });
});
