import { normalizeArxivId } from '../canonical';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';
import { buildPapersCoolUrl, extractGitHubRepoIds } from './paper-utils';

export interface AlphaXivPaperEntry {
  arxivId: string;
  sourceName: string;
  title: string;
  abstract: string;
  publicVotes: number;
  totalVotes: number;
  visits7d: number;
  githubUrl?: string;
  githubStars?: number;
  publishedAt: string;
  organizations: string[];
}

interface RawAlphaXivPaper {
  universal_paper_id?: unknown;
  source_name?: unknown;
  title?: unknown;
  abstract?: unknown;
  summary?: unknown;
  metrics?: {
    public_total_votes?: unknown;
    total_votes?: unknown;
    visits_count?: {
      last_7_days?: unknown;
      all?: unknown;
    };
  };
  github_url?: unknown;
  github_stars?: unknown;
  first_publication_date?: unknown;
  publication_date?: unknown;
  organization_info?: Array<{
    name?: unknown;
    organization?: { short_name?: unknown };
  }>;
}

const ALPHAXIV_FEED_URL =
  'https://api.alphaxiv.org/papers/v3/feed?sort=Hot&interval=3%20Days&pageSize=30&pageNum=0';

export function parseAlphaXivFeedResponse(jsonText: string): AlphaXivPaperEntry[] {
  const parsed = JSON.parse(jsonText) as unknown;
  const rawList: RawAlphaXivPaper[] = Array.isArray(parsed)
    ? (parsed as RawAlphaXivPaper[])
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { papers?: unknown }).papers)
      ? ((parsed as { papers: RawAlphaXivPaper[] }).papers)
      : [];

  const entries: AlphaXivPaperEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item.universal_paper_id !== 'string') continue;

    // Strictly filter to arXiv academic papers (skip alphaXiv editorial/blog posts)
    const sourceName = typeof item.source_name === 'string' ? item.source_name.trim() : '';
    if (sourceName.toLowerCase() !== 'arxiv') {
      continue;
    }

    const arxivId = normalizeArxivId(item.universal_paper_id);
    if (!/^\d{4}\.\d{4,5}$/.test(arxivId)) {
      continue;
    }

    const title =
      typeof item.title === 'string' ? item.title.replace(/\s+/g, ' ').trim() : '';
    if (!title) continue;

    const abstractRaw =
      (typeof item.abstract === 'string' && item.abstract) ||
      (typeof item.summary === 'string' && item.summary) ||
      '';
    const abstract = abstractRaw.replace(/\s+/g, ' ').trim();

    const publicVotes =
      typeof item.metrics?.public_total_votes === 'number' &&
      Number.isFinite(item.metrics.public_total_votes)
        ? Math.max(0, Math.round(item.metrics.public_total_votes))
        : 0;
    const totalVotes =
      typeof item.metrics?.total_votes === 'number' && Number.isFinite(item.metrics.total_votes)
        ? Math.max(0, Math.round(item.metrics.total_votes))
        : 0;
    const visits7d =
      typeof item.metrics?.visits_count?.last_7_days === 'number' &&
      Number.isFinite(item.metrics.visits_count.last_7_days)
        ? Math.max(0, Math.round(item.metrics.visits_count.last_7_days))
        : 0;

    const githubUrl =
      typeof item.github_url === 'string' && item.github_url.trim()
        ? item.github_url.trim()
        : undefined;
    const githubStars =
      typeof item.github_stars === 'number' && Number.isFinite(item.github_stars)
        ? Math.max(0, Math.round(item.github_stars))
        : undefined;
    const publishedAt =
      (typeof item.first_publication_date === 'string' && item.first_publication_date.trim()) ||
      (typeof item.publication_date === 'string' && item.publication_date.trim()) ||
      '';

    const organizations: string[] = [];
    if (Array.isArray(item.organization_info)) {
      for (const org of item.organization_info) {
        const label =
          (typeof org?.organization?.short_name === 'string' &&
            org.organization.short_name.trim()) ||
          (typeof org?.name === 'string' && org.name.trim()) ||
          '';
        if (label) organizations.push(label);
      }
    }

    entries.push({
      arxivId,
      sourceName,
      title,
      abstract,
      publicVotes,
      totalVotes,
      visits7d,
      ...(githubUrl ? { githubUrl } : {}),
      ...(githubStars !== undefined ? { githubStars } : {}),
      publishedAt,
      organizations,
    });
  }

  return entries;
}

export const alphaxivAdapter: SourceAdapter = {
  id: 'alphaxiv',
  name: 'AlphaXiv Feed v3',
  section: 'papers',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.alphaxiv;
    const quota = sourceCfg?.daily_quota ?? 25;
    const minVotes = sourceCfg?.thresholds?.min_votes ?? 1;
    const nowIso = ctx.clock.now().toISOString();

    const res = await ctx.httpClient.request({
      url: ALPHAXIV_FEED_URL,
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'JOMO-AI-Tracker/1.0',
      },
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      throw new Error(`AlphaXiv Feed v3 HTTP ${res.status}`);
    }

    const parsed = parseAlphaXivFeedResponse(res.text)
      .map((entry) => ({
        entry,
        votes: Math.max(entry.publicVotes, entry.totalVotes),
      }))
      .filter(({ votes }) => votes >= minVotes)
      .sort((a, b) => b.votes - a.votes || a.entry.arxivId.localeCompare(b.entry.arxivId));

    return parsed.slice(0, quota).map(({ entry, votes }) => {
      const arxivUrl = `https://arxiv.org/abs/${entry.arxivId}`;
      const alphaUrl = `https://www.alphaxiv.org/abs/${entry.arxivId}`;
      const relatedIds = extractGitHubRepoIds([entry.githubUrl, entry.abstract]);
      const orgPrefix =
        entry.organizations.length > 0 ? `[${entry.organizations.slice(0, 3).join(', ')}] ` : '';

      return {
        canonicalId: `paper:${entry.arxivId}`,
        section: 'papers',
        sourceId: 'alphaxiv',
        sourceLabel: 'AlphaXiv',
        titleEn: entry.title,
        rawSummaryEn: `${orgPrefix}${entry.abstract || entry.title}`.trim(),
        url: arxivUrl,
        papersCoolUrl: buildPapersCoolUrl(entry.arxivId),
        publishedAt: entry.publishedAt || nowIso,
        metricKind: 'votes',
        metricValue: votes,
        nativeDelta24h: votes,
        unitLabel: '▲',
        sourceEntry: {
          label: 'AlphaXiv',
          value: `${votes.toLocaleString('en-US')} votes`,
          url: alphaUrl,
          raw_value: votes,
        },
        ...(relatedIds.length > 0 ? { relatedIds } : {}),
        aiFilterRequired: sourceCfg?.ai_filter ?? false,
      };
    });
  },
};
