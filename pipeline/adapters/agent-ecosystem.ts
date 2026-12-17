import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../storage';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

const DEFAULT_HEADERS = {
  'User-Agent': 'JOMO-AI-Tracker/1.0 (+https://github.com/auulb/jomo-ai)',
  Accept: 'application/json, text/plain, */*',
};

function formatNum(n: number): string {
  return n.toLocaleString('en-US');
}

function extractGitHubRepoSlug(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.hostname.toLowerCase().replace(/^www\./, '') !== 'github.com') return null;
    const parts = u.pathname
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`.toLowerCase();
    }
  } catch {
    // Ignore invalid URL
  }
  return null;
}

// ============================================================================
// 1. skills.sh Adapter (/api/skills/{hot,trending,all-time}/0)
// ============================================================================

export interface SkillsShEntry {
  source: string;
  skillId: string;
  name: string;
  installs: number;
  installsYesterday?: number;
  change?: number;
  weeklyInstalls?: number[];
  isOfficial?: boolean;
  description?: string;
}

export function parseSkillsShPayload(jsonText: string): SkillsShEntry[] {
  const parsed = JSON.parse(jsonText) as { skills?: unknown[] } | unknown[];
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.skills) ? parsed.skills : [];
  const entries: SkillsShEntry[] = [];

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const source = typeof obj.source === 'string' ? obj.source.trim() : '';
    const skillId = typeof obj.skillId === 'string' ? obj.skillId.trim() : '';
    if (!source || !skillId) continue;

    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : skillId;
    const installs = typeof obj.installs === 'number' && Number.isFinite(obj.installs) ? obj.installs : 0;
    const installsYesterday =
      typeof obj.installsYesterday === 'number' && Number.isFinite(obj.installsYesterday)
        ? obj.installsYesterday
        : undefined;
    const change =
      typeof obj.change === 'number' && Number.isFinite(obj.change) ? obj.change : undefined;
    const weeklyInstalls = Array.isArray(obj.weeklyInstalls)
      ? obj.weeklyInstalls.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      : undefined;
    const isOfficial = typeof obj.isOfficial === 'boolean' ? obj.isOfficial : undefined;
    const description =
      typeof obj.description === 'string' && obj.description.trim()
        ? obj.description.trim()
        : undefined;

    entries.push({
      source,
      skillId,
      name,
      installs,
      ...(installsYesterday !== undefined ? { installsYesterday } : {}),
      ...(change !== undefined ? { change } : {}),
      ...(weeklyInstalls ? { weeklyInstalls } : {}),
      ...(isOfficial !== undefined ? { isOfficial } : {}),
      ...(description ? { description } : {}),
    });
  }

  return entries;
}

const SKILLS_SH_ENDPOINTS = [
  'https://skills.sh/api/skills/hot/0',
  'https://skills.sh/api/skills/trending/0',
  'https://skills.sh/api/skills/all-time/0',
] as const;

export const skillsShAdapter: SourceAdapter = {
  id: 'skills_sh',
  name: 'skills.sh',
  section: 'agent-ecosystem',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const cfg = ctx.sourcesConfig.sources.skills_sh;
    const minInstalls = cfg?.thresholds?.min_installs ?? 50;
    const maxPerRepo = cfg?.thresholds?.max_per_repo ?? 2;
    const quota = cfg?.daily_quota ?? 20;
    const nowIso = ctx.clock.now().toISOString();

    const merged = new Map<string, SkillsShEntry>();
    let anySuccess = false;
    let lastError: Error | null = null;

    for (const url of SKILLS_SH_ENDPOINTS) {
      try {
        const res = await ctx.httpClient.request({
          url,
          method: 'GET',
          headers: DEFAULT_HEADERS,
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          lastError = new Error(`skills.sh HTTP ${res.status} for ${url}`);
          continue;
        }
        anySuccess = true;
        const parsed = parseSkillsShPayload(res.text);
        for (const entry of parsed) {
          const key = `${entry.source.toLowerCase()}/${entry.skillId.toLowerCase()}`;
          const prev = merged.get(key);
          if (!prev) {
            merged.set(key, entry);
          } else {
            merged.set(key, {
              ...prev,
              installs: Math.max(prev.installs, entry.installs),
              ...(prev.installsYesterday !== undefined
                ? { installsYesterday: prev.installsYesterday }
                : entry.installsYesterday !== undefined
                  ? { installsYesterday: entry.installsYesterday }
                  : {}),
              ...(prev.change !== undefined
                ? { change: Math.max(prev.change, entry.change ?? 0) }
                : entry.change !== undefined
                  ? { change: entry.change }
                  : {}),
              ...(entry.weeklyInstalls ? { weeklyInstalls: entry.weeklyInstalls } : {}),
              ...(entry.isOfficial !== undefined ? { isOfficial: entry.isOfficial } : {}),
              ...(prev.description || entry.description
                ? { description: prev.description || entry.description }
                : {}),
            });
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!anySuccess) {
      throw lastError ?? new Error('skills.sh failed across all endpoints');
    }

    // Filter installs >= minInstalls and sort by native 24h change desc, then installs desc
    const qualified = [...merged.values()]
      .filter((entry) => entry.installs >= minInstalls)
      .sort(
        (a, b) =>
          (b.change ?? 0) - (a.change ?? 0) ||
          b.installs - a.installs ||
          a.skillId.localeCompare(b.skillId),
      );

    // Fold same-repo spam: at most `maxPerRepo` skills per GitHub repository per day
    const perRepoCount = new Map<string, number>();
    const items: RawSourceItem[] = [];

    for (const entry of qualified) {
      const repoKey = entry.source.toLowerCase();
      const count = perRepoCount.get(repoKey) ?? 0;
      if (count >= maxPerRepo) continue;
      perRepoCount.set(repoKey, count + 1);

      const key = `${repoKey}/${entry.skillId.toLowerCase()}`;
      const skillUrl = `https://skills.sh/${entry.source}/${entry.skillId}`;
      const delta24h = Math.max(0, entry.change ?? 0);
      const isFreshNew = entry.installsYesterday === 0 && delta24h === entry.installs;
      const relatedIds = entry.source.includes('/') ? [`repo:${repoKey}`] : undefined;

      items.push({
        canonicalId: `skill:skillssh:${key}`,
        section: 'agent-ecosystem',
        sourceId: 'skills_sh',
        sourceLabel: 'skills.sh',
        titleEn: `${entry.source}/${entry.name}`,
        rawSummaryEn:
          entry.description ||
          `Agent Skill from ${entry.source} (${formatNum(entry.installs)} installs${delta24h > 0 ? `, +${formatNum(delta24h)} in 24h` : ''})`,
        url: skillUrl,
        publishedAt: nowIso,
        publishedAtIsEstimated: !isFreshNew,
        metricKind: 'installs',
        metricValue: entry.installs,
        nativeDelta24h: delta24h,
        unitLabel: '安装',
        ...(relatedIds ? { relatedIds } : {}),
        sourceEntry: {
          label: 'skills.sh',
          value: `${formatNum(entry.installs)} 安装`,
          ...(delta24h > 0 ? { delta: `+${formatNum(delta24h)}/24h` } : {}),
          url: skillUrl,
          raw_value: entry.installs,
          raw_delta: delta24h,
        },
      });

      if (items.length >= quota) break;
    }

    return items;
  },
};

// ============================================================================
// 2. ClawHub Adapter (stars >= 10)
// ============================================================================

export interface ClawHubSkill {
  ownerHandle: string;
  slug: string;
  displayName: string;
  summary: string;
  categories: string[];
  topics: string[];
  downloads: number;
  installs: number;
  stars: number;
  comments: number;
  createdAtIso: string;
  updatedAtIso?: string;
}

function toIsoTimestamp(value: unknown, fallbackIso: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

export function parseClawHubPayload(
  jsonText: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): ClawHubSkill[] {
  const parsed = JSON.parse(jsonText) as
    | unknown[]
    | { skills?: unknown[]; items?: unknown[]; data?: unknown[] };
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.skills)
      ? parsed.skills
      : Array.isArray(parsed?.items)
        ? parsed.items
        : Array.isArray(parsed?.data)
          ? parsed.data
          : [];

  const results: ClawHubSkill[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const ownerHandle = typeof obj.ownerHandle === 'string' ? obj.ownerHandle.trim() : '';
    const slug = typeof obj.slug === 'string' ? obj.slug.trim() : '';
    if (!ownerHandle || !slug) continue;

    const displayName =
      typeof obj.displayName === 'string' && obj.displayName.trim()
        ? obj.displayName.trim()
        : slug;
    const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
    const stats = (obj.stats && typeof obj.stats === 'object' ? obj.stats : {}) as Record<
      string,
      unknown
    >;

    results.push({
      ownerHandle,
      slug,
      displayName,
      summary,
      categories: Array.isArray(obj.categories)
        ? obj.categories.filter((c): c is string => typeof c === 'string')
        : [],
      topics: Array.isArray(obj.topics)
        ? obj.topics.filter((t): t is string => typeof t === 'string')
        : [],
      downloads: typeof stats.downloads === 'number' ? stats.downloads : 0,
      installs: typeof stats.installs === 'number' ? stats.installs : 0,
      stars: typeof stats.stars === 'number' ? stats.stars : 0,
      comments: typeof stats.comments === 'number' ? stats.comments : 0,
      createdAtIso: toIsoTimestamp(obj.createdAt, fallbackIso),
      ...(obj.updatedAt !== undefined
        ? { updatedAtIso: toIsoTimestamp(obj.updatedAt, fallbackIso) }
        : {}),
    });
  }

  return results;
}

const CLAWHUB_ENDPOINTS = [
  'https://clawhub.ai/api/v1/skills?limit=30&sort=trending',
  'https://clawhub.ai/api/v1/skills?limit=30&sort=downloads',
] as const;

export const clawhubAdapter: SourceAdapter = {
  id: 'clawhub',
  name: 'ClawHub',
  section: 'agent-ecosystem',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const cfg = ctx.sourcesConfig.sources.clawhub;
    const minStars = cfg?.thresholds?.min_stars ?? 10;
    const quota = cfg?.daily_quota ?? 20;
    const nowIso = ctx.clock.now().toISOString();

    const byKey = new Map<string, ClawHubSkill>();
    let anySuccess = false;
    let lastError: Error | null = null;

    for (const url of CLAWHUB_ENDPOINTS) {
      try {
        const res = await ctx.httpClient.request({
          url,
          method: 'GET',
          headers: DEFAULT_HEADERS,
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          lastError = new Error(`ClawHub HTTP ${res.status} for ${url}`);
          continue;
        }
        anySuccess = true;
        for (const skill of parseClawHubPayload(res.text, nowIso)) {
          const key = `${skill.ownerHandle.toLowerCase()}/${skill.slug.toLowerCase()}`;
          const prev = byKey.get(key);
          if (!prev || skill.installs > prev.installs || skill.stars > prev.stars) {
            byKey.set(key, skill);
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!anySuccess) {
      throw lastError ?? new Error('ClawHub failed across all endpoints');
    }

    const filtered = [...byKey.values()]
      .filter((s) => s.stars >= minStars)
      .sort((a, b) => b.installs - a.installs || b.stars - a.stars || a.slug.localeCompare(b.slug))
      .slice(0, quota);

    return filtered.map((skill) => {
      const key = `${skill.ownerHandle.toLowerCase()}/${skill.slug.toLowerCase()}`;
      const url = `https://clawhub.ai/${skill.ownerHandle}/${skill.slug}`;
      const metricValue = skill.installs > 0 ? skill.installs : skill.downloads;

      return {
        canonicalId: `skill:clawhub:${key}`,
        section: 'agent-ecosystem',
        sourceId: 'clawhub',
        sourceLabel: 'ClawHub',
        titleEn: `${skill.ownerHandle}/${skill.slug} — ${skill.displayName}`,
        rawSummaryEn:
          skill.summary || `OpenClaw skill (${formatNum(skill.installs)} installs, ${formatNum(skill.stars)} stars)`,
        url,
        publishedAt: skill.createdAtIso,
        metricKind: 'installs',
        metricValue,
        nativeDelta24h: 0,
        unitLabel: '安装',
        sourceEntry: {
          label: 'ClawHub',
          value: `${formatNum(metricValue)} 安装 · ${formatNum(skill.stars)}★`,
          url,
          raw_value: metricValue,
        },
      };
    });
  },
};

// ============================================================================
// 3. Official MCP Registry Adapter (updated_since, isLatest=true, GitHub/vendor filter)
// ============================================================================

export interface McpRegistryServer {
  name: string;
  title?: string;
  description: string;
  version?: string;
  websiteUrl?: string;
  repositoryUrl?: string;
  status: string;
  isLatest: boolean;
  publishedAt?: string;
  updatedAt?: string;
}

export interface McpRegistryPage {
  servers: McpRegistryServer[];
  nextCursor?: string;
}

const KNOWN_MCP_VENDOR_PREFIXES: readonly string[] = [
  'io.github.',
  'io.modelcontextprotocol.',
  'com.anthropic.',
  'com.anthropic/',
  'com.openai.',
  'com.openai/',
  'com.cloudflare.',
  'com.cloudflare/',
  'com.stripe.',
  'com.stripe/',
  'com.vercel.',
  'com.vercel/',
  'com.supabase.',
  'com.supabase/',
  'com.github.',
  'com.github/',
  'com.microsoft.',
  'com.microsoft/',
  'com.google.',
  'com.google/',
  'com.notion.',
  'com.notion/',
  'com.linear.',
  'com.linear/',
  'com.figma.',
  'com.figma/',
  'com.sentry.',
  'com.sentry/',
  'com.datadog.',
  'com.datadog/',
  'com.slack.',
  'com.slack/',
  'com.atlassian.',
  'com.atlassian/',
  'ai.langchain.',
  'ai.langchain/',
  'ai.huggingface.',
  'ai.huggingface/',
  'dev.prisma.',
  'dev.prisma/',
  'org.postgresql.',
  'org.postgresql/',
];

export function isTrustedMcpServer(server: McpRegistryServer): boolean {
  if (!server.isLatest || server.status.toLowerCase() !== 'active') {
    return false;
  }
  if (extractGitHubRepoSlug(server.repositoryUrl) !== null) {
    return true;
  }
  const lowerName = server.name.toLowerCase();
  return KNOWN_MCP_VENDOR_PREFIXES.some((prefix) => lowerName.startsWith(prefix));
}

export function parseMcpRegistryPayload(jsonText: string): McpRegistryPage {
  const parsed = JSON.parse(jsonText) as {
    servers?: unknown[];
    metadata?: { nextCursor?: unknown };
  };
  const rawList = Array.isArray(parsed?.servers) ? parsed.servers : [];
  const servers: McpRegistryServer[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const wrapper = item as Record<string, unknown>;
    const srv = (wrapper.server && typeof wrapper.server === 'object'
      ? wrapper.server
      : wrapper) as Record<string, unknown>;
    const name = typeof srv.name === 'string' ? srv.name.trim() : '';
    if (!name) continue;

    const metaRoot = (wrapper._meta && typeof wrapper._meta === 'object'
      ? wrapper._meta
      : {}) as Record<string, unknown>;
    const officialMeta = (metaRoot['io.modelcontextprotocol.registry/official'] &&
    typeof metaRoot['io.modelcontextprotocol.registry/official'] === 'object'
      ? metaRoot['io.modelcontextprotocol.registry/official']
      : {}) as Record<string, unknown>;

    const repoObj = (srv.repository && typeof srv.repository === 'object'
      ? srv.repository
      : undefined) as Record<string, unknown> | undefined;
    const repositoryUrl =
      typeof repoObj?.url === 'string' && repoObj.url.trim() ? repoObj.url.trim() : undefined;

    servers.push({
      name,
      ...(typeof srv.title === 'string' && srv.title.trim() ? { title: srv.title.trim() } : {}),
      description: typeof srv.description === 'string' ? srv.description.trim() : '',
      ...(typeof srv.version === 'string' && srv.version.trim()
        ? { version: srv.version.trim() }
        : {}),
      ...(typeof srv.websiteUrl === 'string' && srv.websiteUrl.trim()
        ? { websiteUrl: srv.websiteUrl.trim() }
        : {}),
      ...(repositoryUrl ? { repositoryUrl } : {}),
      status: typeof officialMeta.status === 'string' ? officialMeta.status : 'unknown',
      isLatest: officialMeta.isLatest === true,
      ...(typeof officialMeta.publishedAt === 'string'
        ? { publishedAt: officialMeta.publishedAt }
        : {}),
      ...(typeof officialMeta.updatedAt === 'string' ? { updatedAt: officialMeta.updatedAt } : {}),
    });
  }

  const nextCursor =
    typeof parsed?.metadata?.nextCursor === 'string' && parsed.metadata.nextCursor.trim()
      ? parsed.metadata.nextCursor.trim()
      : undefined;

  return { servers, ...(nextCursor ? { nextCursor } : {}) };
}

export const mcpRegistryAdapter: SourceAdapter = {
  id: 'mcp_registry',
  name: 'Official MCP Registry',
  section: 'agent-ecosystem',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const cfg = ctx.sourcesConfig.sources.mcp_registry;
    const quota = cfg?.daily_quota ?? 20;
    const now = ctx.clock.now();
    const nowIso = now.toISOString();
    const sinceIso = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();

    const byName = new Map<string, McpRegistryServer>();
    let cursor: string | undefined;
    const seenCursors = new Set<string>();

    for (let page = 0; page < 3; page += 1) {
      const params = new URLSearchParams({
        limit: '100',
        updated_since: sinceIso,
      });
      if (cursor) {
        params.set('cursor', cursor);
      }

      const url = `https://registry.modelcontextprotocol.io/v0.1/servers?${params.toString()}`;
      const res = await ctx.httpClient.request({
        url,
        method: 'GET',
        headers: DEFAULT_HEADERS,
        timeoutMs: 15_000,
      });
      if (!res.ok) {
        if (page === 0) {
          throw new Error(`Official MCP Registry HTTP ${res.status}`);
        }
        break;
      }

      const parsedPage = parseMcpRegistryPayload(res.text);
      for (const srv of parsedPage.servers) {
        if (!isTrustedMcpServer(srv)) continue;
        const key = srv.name.toLowerCase();
        if (!byName.has(key)) {
          byName.set(key, srv);
        }
      }

      if (!parsedPage.nextCursor || seenCursors.has(parsedPage.nextCursor)) {
        break;
      }
      seenCursors.add(parsedPage.nextCursor);
      cursor = parsedPage.nextCursor;
    }

    const items: RawSourceItem[] = [];
    for (const [key, srv] of byName) {
      const targetUrl =
        srv.repositoryUrl || srv.websiteUrl || 'https://registry.modelcontextprotocol.io/';
      const repoSlug = extractGitHubRepoSlug(srv.repositoryUrl);
      const badge = srv.version ? `v${srv.version}` : 'MCP 新增';

      items.push({
        canonicalId: `mcp:${key}`,
        section: 'agent-ecosystem',
        sourceId: 'mcp_registry',
        sourceLabel: 'Official MCP Registry',
        titleEn: srv.title ? `${srv.name} — ${srv.title}` : srv.name,
        rawSummaryEn: srv.description || `Official MCP Registry server ${srv.name}`,
        url: targetUrl,
        publishedAt: srv.publishedAt || srv.updatedAt || nowIso,
        metricKind: 'event',
        metricValue: 1,
        nativeDelta24h: 1,
        unitLabel: '收录',
        badge,
        isEventSource: true,
        eventPriorTier: 'tier3',
        ...(repoSlug ? { relatedIds: [`repo:${repoSlug}`] } : {}),
        sourceEntry: {
          label: 'MCP Registry',
          value: badge,
          url: targetUrl,
        },
      });

      if (items.length >= quota) break;
    }

    return items;
  },
};

// ============================================================================
// 4. Awesome MCP Servers README Diff Adapter
// ============================================================================

export interface AwesomeMcpEntry {
  key: string;
  name: string;
  url: string;
  description: string;
  repoSlug?: string;
}

export function parseAwesomeMcpReadme(markdown: string): AwesomeMcpEntry[] {
  const entries: AwesomeMcpEntry[] = [];
  const seen = new Set<string>();
  const lineRegex = /^\s*[-*]\s+\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)(.*)$/;

  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(lineRegex);
    if (!match) continue;

    const name = match[1]!.trim();
    const url = match[2]!.trim();
    const rest = match[3] ?? '';

    // Skip navigation anchors or badge-only links
    if (!name || url.includes('raw.githubusercontent.com')) continue;
    const repoSlug = extractGitHubRepoSlug(url) ?? undefined;
    const key = repoSlug ? repoSlug : url.toLowerCase().replace(/\/+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);

    // Strip leading emojis / markers and hyphen separator before description
    const description = rest
      .replace(/^[^A-Za-z0-9\u4e00-\u9fa5]*-\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();

    entries.push({
      key,
      name,
      url,
      description,
      ...(repoSlug ? { repoSlug } : {}),
    });
  }

  return entries;
}

const AWESOME_MCP_README_URL =
  'https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md';

interface AwesomeMcpSeenState {
  schema_version: 1;
  updated_at: string;
  seen_keys: string[];
}

function loadAwesomeMcpSeen(dataDir: string | undefined): Set<string> | null {
  if (!dataDir) return null;
  const statePath = path.join(dataDir, 'state/awesome-mcp-seen.json');
  if (!fs.existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as AwesomeMcpSeenState;
    if (Array.isArray(parsed.seen_keys)) {
      return new Set(parsed.seen_keys);
    }
  } catch {
    // Corrupt state treated as fresh seed
  }
  return null;
}

function saveAwesomeMcpSeen(
  dataDir: string | undefined,
  keys: Iterable<string>,
  updatedAt: string,
): void {
  if (!dataDir) return;
  const statePath = path.join(dataDir, 'state/awesome-mcp-seen.json');
  const payload: AwesomeMcpSeenState = {
    schema_version: 1,
    updated_at: updatedAt,
    seen_keys: [...new Set(keys)].sort(),
  };
  writeJsonAtomic(statePath, payload);
}

export const awesomeMcpAdapter: SourceAdapter = {
  id: 'awesome_mcp',
  name: 'Awesome MCP Servers Diff',
  section: 'agent-ecosystem',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const cfg = ctx.sourcesConfig.sources.awesome_mcp;
    const quota = cfg?.daily_quota ?? 15;
    const nowIso = ctx.clock.now().toISOString();

    const res = await ctx.httpClient.request({
      url: AWESOME_MCP_README_URL,
      method: 'GET',
      headers: {
        'User-Agent': DEFAULT_HEADERS['User-Agent'],
        Accept: 'text/plain, text/markdown',
      },
      timeoutMs: 15_000,
    });
    if (!res.ok) {
      throw new Error(`Awesome MCP Servers README HTTP ${res.status}`);
    }

    const parsed = parseAwesomeMcpReadme(res.text);
    const prevSeen = loadAwesomeMcpSeen(ctx.dataDir);
    const allKeys = new Set<string>(prevSeen ?? []);
    for (const entry of parsed) {
      allKeys.add(entry.key);
    }
    saveAwesomeMcpSeen(ctx.dataDir, allKeys, nowIso);

    const emitted = prevSeen ? parsed.filter((e) => !prevSeen.has(e.key)) : parsed;

    return emitted.slice(0, quota).map((entry) => {
      const slugId = entry.repoSlug
        ? `awesome/${entry.repoSlug}`
        : `awesome/${entry.name.toLowerCase().replace(/[^a-z0-9/_-]+/g, '-')}`;
      return {
        canonicalId: `mcp:${slugId}`,
        section: 'agent-ecosystem',
        sourceId: 'awesome_mcp',
        sourceLabel: 'Awesome MCP',
        titleEn: entry.description ? `${entry.name} — ${entry.description}` : entry.name,
        rawSummaryEn: entry.description || `Added to Awesome MCP Servers: ${entry.name}`,
        url: entry.url,
        publishedAt: nowIso,
        metricKind: 'event',
        metricValue: 1,
        nativeDelta24h: 1,
        unitLabel: '收录',
        badge: 'Awesome MCP 新增',
        isEventSource: true,
        eventPriorTier: 'tier3',
        ...(entry.repoSlug ? { relatedIds: [`repo:${entry.repoSlug}`] } : {}),
        sourceEntry: {
          label: 'Awesome MCP',
          value: 'README 新增',
          url: entry.url,
        },
      };
    });
  },
};
