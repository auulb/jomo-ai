import { normalizeRepoSlug } from '../canonical';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export interface GitHubSearchRepo {
  fullName: string;
  htmlUrl: string;
  description: string;
  language?: string;
  topics: string[];
  stargazersCount: number;
  forksCount: number;
  openIssuesCount: number;
  createdAt: string;
  pushedAt: string;
  fork: boolean;
  archived: boolean;
}

interface RawGitHubSearchItem {
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  language?: unknown;
  topics?: unknown;
  stargazers_count?: unknown;
  forks_count?: unknown;
  open_issues_count?: unknown;
  created_at?: unknown;
  pushed_at?: unknown;
  fork?: unknown;
  archived?: unknown;
}

interface RawGitHubSearchResponse {
  items?: RawGitHubSearchItem[];
}

const SEARCH_API_BASE = 'https://api.github.com/search/repositories';
const SEARCH_PACING_MS = 2_500;

function formatUtcDateDaysAgo(now: Date, daysAgo: number): string {
  const dt = new Date(now.getTime() - daysAgo * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export function parseGitHubSearchResponse(jsonText: string): GitHubSearchRepo[] {
  const parsed = JSON.parse(jsonText) as RawGitHubSearchResponse;
  if (!parsed || !Array.isArray(parsed.items)) {
    return [];
  }

  const repos: GitHubSearchRepo[] = [];
  for (const item of parsed.items) {
    if (!item || typeof item.full_name !== 'string' || !item.full_name.includes('/')) {
      continue;
    }
    const fullName = item.full_name.trim();
    const htmlUrl =
      typeof item.html_url === 'string' && item.html_url.trim()
        ? item.html_url.trim()
        : `https://github.com/${fullName}`;
    const description =
      typeof item.description === 'string' ? item.description.replace(/\s+/g, ' ').trim() : '';
    const language =
      typeof item.language === 'string' && item.language.trim() ? item.language.trim() : undefined;
    const topics = Array.isArray(item.topics)
      ? item.topics.filter((t): t is string => typeof t === 'string')
      : [];
    const stargazersCount =
      typeof item.stargazers_count === 'number' && Number.isFinite(item.stargazers_count)
        ? Math.max(0, Math.round(item.stargazers_count))
        : 0;
    const forksCount =
      typeof item.forks_count === 'number' && Number.isFinite(item.forks_count)
        ? Math.max(0, Math.round(item.forks_count))
        : 0;
    const openIssuesCount =
      typeof item.open_issues_count === 'number' && Number.isFinite(item.open_issues_count)
        ? Math.max(0, Math.round(item.open_issues_count))
        : 0;
    const createdAt =
      typeof item.created_at === 'string' && item.created_at.trim() ? item.created_at.trim() : '';
    const pushedAt =
      typeof item.pushed_at === 'string' && item.pushed_at.trim() ? item.pushed_at.trim() : '';

    repos.push({
      fullName,
      htmlUrl,
      description,
      ...(language ? { language } : {}),
      topics,
      stargazersCount,
      forksCount,
      openIssuesCount,
      createdAt,
      pushedAt,
      fork: item.fork === true,
      archived: item.archived === true,
    });
  }

  return repos;
}

export function buildGitHubSearchBucketUrls(now: Date): string[] {
  const since7d = formatUtcDateDaysAgo(now, 7);
  const since14d = formatUtcDateDaysAgo(now, 14);
  const since30d = formatUtcDateDaysAgo(now, 30);

  const queries = [
    `(agent OR mcp OR skill OR llm) created:>${since7d}`,
    `(llm OR agent OR inference OR reasoning) created:>${since30d} stars:>=50`,
    `(topic:mcp-server OR topic:ai-agent OR topic:agent-skills OR topic:claude-code) pushed:>${since14d}`,
  ];

  return queries.map((q) => {
    const params = new URLSearchParams({
      q,
      sort: 'stars',
      order: 'desc',
      per_page: '30',
    });
    return `${SEARCH_API_BASE}?${params.toString()}`;
  });
}

export const githubSearchAdapter: SourceAdapter = {
  id: 'github_search',
  name: 'GitHub AI Search',
  section: 'open-source',
  timeoutMs: 40_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.github_search;
    const minStars = sourceCfg?.thresholds?.min_stars ?? 20;
    const quota = sourceCfg?.daily_quota ?? 30;
    const now = ctx.clock.now();
    const nowMs = now.getTime();
    const token = ctx.env.GITHUB_TOKEN?.trim();

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'JOMO-AI-Tracker/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const urls = buildGitHubSearchBucketUrls(now);
    const deduped = new Map<string, GitHubSearchRepo>();
    let successBuckets = 0;
    let lastError: Error | null = null;

    for (let i = 0; i < urls.length; i += 1) {
      if (i > 0 && ctx.sleep) {
        await ctx.sleep(SEARCH_PACING_MS);
      }

      try {
        const res = await ctx.httpClient.request({
          url: urls[i]!,
          method: 'GET',
          headers,
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          throw new Error(`GitHub Search HTTP ${res.status}`);
        }
        const repos = parseGitHubSearchResponse(res.text);
        successBuckets += 1;
        for (const repo of repos) {
          if (repo.fork || repo.archived || repo.stargazersCount < minStars) {
            continue;
          }
          const slug = normalizeRepoSlug(repo.fullName);
          const existing = deduped.get(slug);
          if (!existing || repo.stargazersCount > existing.stargazersCount) {
            deduped.set(slug, repo);
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (successBuckets === 0) {
      throw lastError ?? new Error('GitHub Search failed for all buckets');
    }

    const scored = [...deduped.entries()].map(([slug, repo]) => {
      const createdMs = Date.parse(repo.createdAt);
      const ageDays = Number.isNaN(createdMs)
        ? 365
        : Math.max(1, (nowMs - createdMs) / 86_400_000);
      const isRecentRepo = ageDays <= 30;
      const estimatedDailyDelta = isRecentRepo
        ? Math.max(1, Math.round(repo.stargazersCount / ageDays))
        : 0;

      return { slug, repo, estimatedDailyDelta };
    });

    scored.sort(
      (a, b) =>
        b.estimatedDailyDelta - a.estimatedDailyDelta ||
        b.repo.stargazersCount - a.repo.stargazersCount ||
        a.slug.localeCompare(b.slug),
    );

    return scored.slice(0, quota).map(({ slug, repo, estimatedDailyDelta }) => {
      const titleEn = repo.description
        ? `${repo.fullName} — ${repo.description}`
        : repo.fullName;

      return {
        canonicalId: `repo:${slug}`,
        section: 'open-source',
        sourceId: 'github_search',
        sourceLabel: 'GitHub AI Search',
        titleEn,
        rawSummaryEn: repo.description || `AI repository ${repo.fullName}`,
        url: repo.htmlUrl,
        publishedAt: repo.createdAt || now.toISOString(),
        publishedAtIsEstimated: !repo.createdAt,
        metricKind: 'stars',
        metricValue: repo.stargazersCount,
        nativeDelta24h: estimatedDailyDelta,
        unitLabel: '★',
        ...(repo.language ? { language: repo.language } : {}),
        sourceEntry: {
          label: 'GitHub AI Search',
          value: `${formatNumber(repo.stargazersCount)}★`,
          ...(estimatedDailyDelta > 0
            ? { delta: `+${formatNumber(estimatedDailyDelta)}★/d` }
            : {}),
          url: repo.htmlUrl,
          raw_value: repo.stargazersCount,
          ...(estimatedDailyDelta > 0 ? { raw_delta: estimatedDailyDelta } : {}),
        },
        aiFilterRequired: sourceCfg?.ai_filter ?? false,
      };
    });
  },
};
