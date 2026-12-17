import { normalizeArxivId } from '../canonical';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';
import { buildPapersCoolUrl, extractGitHubRepoIds } from './paper-utils';

export interface HfDailyPaperEntry {
  arxivId: string;
  title: string;
  upvotes: number;
  numComments: number;
  githubRepo?: string;
  githubStars?: number;
  summary: string;
  keywords: string[];
  publishedAt: string;
}

interface RawHfDailyPaperWrapper {
  publishedAt?: unknown;
  numComments?: unknown;
  summary?: unknown;
  title?: unknown;
  paper?: {
    id?: unknown;
    title?: unknown;
    upvotes?: unknown;
    githubRepo?: unknown;
    githubStars?: unknown;
    ai_summary?: unknown;
    summary?: unknown;
    ai_keywords?: unknown;
    publishedAt?: unknown;
    submittedOnDailyAt?: unknown;
  };
}

const HF_DAILY_PAPERS_URL = 'https://huggingface.co/api/daily_papers?limit=50';

export function parseHfDailyPapersResponse(jsonText: string): HfDailyPaperEntry[] {
  const parsed = JSON.parse(jsonText) as unknown;
  if (!Array.isArray(parsed)) {
    return [];
  }

  const entries: HfDailyPaperEntry[] = [];
  for (const raw of parsed as RawHfDailyPaperWrapper[]) {
    const paper = raw?.paper;
    if (!paper || typeof paper.id !== 'string' || !paper.id.trim()) {
      continue;
    }

    const arxivId = normalizeArxivId(paper.id);
    const titleRaw =
      (typeof paper.title === 'string' && paper.title) ||
      (typeof raw.title === 'string' && raw.title) ||
      '';
    const title = titleRaw.replace(/\s+/g, ' ').trim();
    if (!title) continue;

    const upvotes =
      typeof paper.upvotes === 'number' && Number.isFinite(paper.upvotes)
        ? Math.max(0, Math.round(paper.upvotes))
        : 0;
    const numComments =
      typeof raw.numComments === 'number' && Number.isFinite(raw.numComments)
        ? Math.max(0, Math.round(raw.numComments))
        : 0;
    const githubRepo =
      typeof paper.githubRepo === 'string' && paper.githubRepo.trim()
        ? paper.githubRepo.trim()
        : undefined;
    const githubStars =
      typeof paper.githubStars === 'number' && Number.isFinite(paper.githubStars)
        ? Math.max(0, Math.round(paper.githubStars))
        : undefined;
    const summaryRaw =
      (typeof paper.ai_summary === 'string' && paper.ai_summary) ||
      (typeof paper.summary === 'string' && paper.summary) ||
      (typeof raw.summary === 'string' && raw.summary) ||
      '';
    const summary = summaryRaw.replace(/\s+/g, ' ').trim();
    const keywords = Array.isArray(paper.ai_keywords)
      ? paper.ai_keywords.filter((k): k is string => typeof k === 'string')
      : [];
    const publishedAt =
      (typeof paper.publishedAt === 'string' && paper.publishedAt.trim()) ||
      (typeof raw.publishedAt === 'string' && raw.publishedAt.trim()) ||
      (typeof paper.submittedOnDailyAt === 'string' && paper.submittedOnDailyAt.trim()) ||
      '';

    entries.push({
      arxivId,
      title,
      upvotes,
      numComments,
      ...(githubRepo ? { githubRepo } : {}),
      ...(githubStars !== undefined ? { githubStars } : {}),
      summary,
      keywords,
      publishedAt,
    });
  }

  return entries;
}

export const hfDailyPapersAdapter: SourceAdapter = {
  id: 'hf_daily_papers',
  name: 'HuggingFace Daily Papers',
  section: 'papers',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.hf_daily_papers;
    const quota = sourceCfg?.daily_quota ?? 30;
    const minUpvotes = sourceCfg?.thresholds?.min_upvotes ?? 1;
    const nowIso = ctx.clock.now().toISOString();

    const res = await ctx.httpClient.request({
      url: HF_DAILY_PAPERS_URL,
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'JOMO-AI-Tracker/1.0',
      },
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      throw new Error(`HuggingFace Daily Papers HTTP ${res.status}`);
    }

    const parsed = parseHfDailyPapersResponse(res.text)
      .filter((entry) => entry.upvotes >= minUpvotes)
      .sort((a, b) => b.upvotes - a.upvotes || a.arxivId.localeCompare(b.arxivId));

    return parsed.slice(0, quota).map((entry) => {
      const arxivUrl = `https://arxiv.org/abs/${entry.arxivId}`;
      const hfPaperUrl = `https://huggingface.co/papers/${entry.arxivId}`;
      const relatedIds = extractGitHubRepoIds([entry.githubRepo, entry.summary]);

      return {
        canonicalId: `paper:${entry.arxivId}`,
        section: 'papers',
        sourceId: 'hf_daily_papers',
        sourceLabel: 'HF Daily Papers',
        titleEn: entry.title,
        rawSummaryEn: entry.summary || entry.title,
        url: arxivUrl,
        papersCoolUrl: buildPapersCoolUrl(entry.arxivId),
        publishedAt: entry.publishedAt || nowIso,
        metricKind: 'upvotes',
        metricValue: entry.upvotes,
        nativeDelta24h: entry.upvotes,
        unitLabel: '▲',
        sourceEntry: {
          label: 'HF Daily Papers',
          value: `${entry.upvotes.toLocaleString('en-US')}▲`,
          url: hfPaperUrl,
          raw_value: entry.upvotes,
        },
        ...(relatedIds.length > 0 ? { relatedIds } : {}),
        aiFilterRequired: sourceCfg?.ai_filter ?? false,
      };
    });
  },
};
