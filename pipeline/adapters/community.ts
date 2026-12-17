import { validateLobstersTagsConfig } from '../config-loader';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';
import { matchesLocalAiFilter } from './github-trending';

const DEFAULT_HEADERS = {
  'User-Agent': 'JOMO-AI-Tracker/1.0 (+https://github.com/auulb/jomo-ai)',
  Accept: 'application/json',
};

// ============================================================================
// 1. Hacker News Adapter (Algolia primary + Official Firebase fallback)
// ============================================================================

export interface HnStory {
  id: string;
  title: string;
  url?: string;
  author?: string;
  points: number;
  numComments: number;
  createdAt: string;
}

export function parseHnAlgoliaPayload(
  jsonText: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): HnStory[] {
  const parsed = JSON.parse(jsonText) as { hits?: unknown[] };
  const hits = Array.isArray(parsed?.hits) ? parsed.hits : [];
  const stories: HnStory[] = [];

  for (const raw of hits) {
    if (!raw || typeof raw !== 'object') continue;
    const hit = raw as Record<string, unknown>;
    const idRaw = hit.objectID ?? hit.story_id;
    const id = idRaw !== undefined && idRaw !== null ? String(idRaw).trim() : '';
    const title = typeof hit.title === 'string' ? hit.title.trim() : '';
    if (!id || !title) continue;

    const url = typeof hit.url === 'string' && /^https?:\/\//i.test(hit.url.trim())
      ? hit.url.trim()
      : undefined;
    const points = typeof hit.points === 'number' && Number.isFinite(hit.points) ? hit.points : 0;
    const numComments =
      typeof hit.num_comments === 'number' && Number.isFinite(hit.num_comments)
        ? hit.num_comments
        : 0;
    const createdAt =
      typeof hit.created_at === 'string' && hit.created_at.trim()
        ? hit.created_at.trim()
        : typeof hit.created_at_i === 'number'
          ? new Date(hit.created_at_i * 1000).toISOString()
          : fallbackIso;

    stories.push({
      id,
      title,
      ...(url ? { url } : {}),
      ...(typeof hit.author === 'string' ? { author: hit.author } : {}),
      points,
      numComments,
      createdAt,
    });
  }

  return stories;
}

export function parseHnFirebaseItem(
  jsonText: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): HnStory | null {
  const parsed = JSON.parse(jsonText) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.type !== 'story' || parsed.deleted === true || parsed.dead === true) {
    return null;
  }

  const id = parsed.id !== undefined && parsed.id !== null ? String(parsed.id).trim() : '';
  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  if (!id || !title) return null;

  const url =
    typeof parsed.url === 'string' && /^https?:\/\//i.test(parsed.url.trim())
      ? parsed.url.trim()
      : undefined;
  const points = typeof parsed.score === 'number' && Number.isFinite(parsed.score) ? parsed.score : 0;
  const numComments =
    typeof parsed.descendants === 'number' && Number.isFinite(parsed.descendants)
      ? parsed.descendants
      : 0;
  const createdAt =
    typeof parsed.time === 'number' && Number.isFinite(parsed.time)
      ? new Date(parsed.time * 1000).toISOString()
      : fallbackIso;

  return {
    id,
    title,
    ...(url ? { url } : {}),
    ...(typeof parsed.by === 'string' ? { author: parsed.by } : {}),
    points,
    numComments,
    createdAt,
  };
}

async function fetchHnFromFirebase(
  ctx: AdapterContext,
  nowIso: string,
): Promise<HnStory[]> {
  const topRes = await ctx.httpClient.request({
    url: 'https://hacker-news.firebaseio.com/v0/topstories.json',
    method: 'GET',
    headers: DEFAULT_HEADERS,
    timeoutMs: 15_000,
  });
  if (!topRes.ok) {
    throw new Error(`HN Firebase topstories HTTP ${topRes.status}`);
  }

  const ids = JSON.parse(topRes.text) as unknown[];
  if (!Array.isArray(ids)) {
    throw new Error('HN Firebase topstories returned non-array payload');
  }

  const stories: HnStory[] = [];
  for (const rawId of ids.slice(0, 30)) {
    const id = typeof rawId === 'number' || typeof rawId === 'string' ? String(rawId) : '';
    if (!id) continue;
    try {
      const itemRes = await ctx.httpClient.request({
        url: `https://hacker-news.firebaseio.com/v0/item/${encodeURIComponent(id)}.json`,
        method: 'GET',
        headers: DEFAULT_HEADERS,
        timeoutMs: 10_000,
      });
      if (!itemRes.ok) continue;
      const story = parseHnFirebaseItem(itemRes.text, nowIso);
      if (story) stories.push(story);
    } catch {
      // Skip individual failing Firebase item
    }
  }

  return stories;
}

export const hackerNewsAdapter: SourceAdapter = {
  id: 'hacker_news',
  name: 'Hacker News',
  section: 'community',
  timeoutMs: 60_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const cfg = ctx.sourcesConfig.sources.hacker_news;
    const minPoints = cfg?.thresholds?.min_points ?? 50;
    const aiFilterEnabled = cfg?.ai_filter ?? true;
    const quota = cfg?.daily_quota ?? 20;
    const now = ctx.clock.now();
    const nowIso = now.toISOString();
    const sinceUnix = Math.floor((now.getTime() - 48 * 3600 * 1000) / 1000);

    const algoliaEndpoints = [
      'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30',
      `https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=${encodeURIComponent(`created_at_i>${sinceUnix},points>=${minPoints}`)}&hitsPerPage=100`,
    ];

    const byId = new Map<string, HnStory>();
    let algoliaOk = false;

    for (const url of algoliaEndpoints) {
      try {
        const res = await ctx.httpClient.request({
          url,
          method: 'GET',
          headers: DEFAULT_HEADERS,
          timeoutMs: 15_000,
        });
        if (!res.ok) continue;
        algoliaOk = true;
        for (const story of parseHnAlgoliaPayload(res.text, nowIso)) {
          const prev = byId.get(story.id);
          if (!prev || story.points > prev.points) {
            byId.set(story.id, story);
          }
        }
      } catch {
        // Handled by fallback check below
      }
    }

    // Automatic fallback to HN Official Firebase API if Algolia failed completely
    if (!algoliaOk) {
      const firebaseStories = await fetchHnFromFirebase(ctx, nowIso);
      for (const story of firebaseStories) {
        const prev = byId.get(story.id);
        if (!prev || story.points > prev.points) {
          byId.set(story.id, story);
        }
      }
    }

    const filtered = [...byId.values()]
      .filter((story) => story.points >= minPoints)
      .filter((story) => !aiFilterEnabled || matchesLocalAiFilter(`${story.title} ${story.url ?? ''}`))
      .sort((a, b) => b.points - a.points || b.numComments - a.numComments || a.id.localeCompare(b.id))
      .slice(0, quota);

    return filtered.map((story) => {
      const discussionUrl = `https://news.ycombinator.com/item?id=${story.id}`;
      return {
        canonicalId: `community:hn:${story.id}`,
        section: 'community',
        sourceId: 'hacker_news',
        sourceLabel: 'Hacker News',
        titleEn: story.title,
        rawSummaryEn: `Hacker News discussion (${story.points.toLocaleString('en-US')} points, ${story.numComments.toLocaleString('en-US')} comments)`,
        url: discussionUrl,
        ...(story.url ? { targetUrl: story.url } : {}),
        publishedAt: story.createdAt,
        metricKind: 'points',
        metricValue: story.points,
        nativeDelta24h: story.points,
        unitLabel: 'pts',
        aiFilterRequired: aiFilterEnabled,
        sourceEntry: {
          label: 'Hacker News',
          value: `${story.points.toLocaleString('en-US')} pts`,
          url: discussionUrl,
          raw_value: story.points,
        },
      };
    });
  },
};

// ============================================================================
// 2. Lobste.rs Adapter (t/ai, t/vibecoding, t/building-ai-tooling; FORBIDS t/ml)
// ============================================================================

export const DEFAULT_LOBSTERS_TAGS = ['ai', 'vibecoding', 'building-ai-tooling'] as const;

export function validateLobstersTags(tags: readonly string[]): void {
  validateLobstersTagsConfig(tags);
}

export interface LobstersStory {
  shortId: string;
  title: string;
  url?: string;
  commentsUrl: string;
  createdAt: string;
  score: number;
  flags: number;
  commentCount: number;
  submitterUser?: string;
  tags: string[];
}

export function parseLobstersTagPayload(
  jsonText: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): LobstersStory[] {
  const parsed = JSON.parse(jsonText) as unknown[];
  if (!Array.isArray(parsed)) return [];
  const stories: LobstersStory[] = [];

  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const shortId = typeof item.short_id === 'string' ? item.short_id.trim() : '';
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!shortId || !title) continue;

    const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined;
    const commentsUrl =
      typeof item.comments_url === 'string' && /^https?:\/\//i.test(item.comments_url.trim())
        ? item.comments_url.trim()
        : typeof item.short_id_url === 'string' && /^https?:\/\//i.test(item.short_id_url.trim())
          ? item.short_id_url.trim()
          : `https://lobste.rs/s/${shortId}`;

    const createdAtRaw = typeof item.created_at === 'string' ? item.created_at.trim() : '';
    const createdAtTs = Date.parse(createdAtRaw);
    const createdAt = Number.isNaN(createdAtTs) ? fallbackIso : new Date(createdAtTs).toISOString();

    const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : 0;
    const flags = typeof item.flags === 'number' && Number.isFinite(item.flags) ? item.flags : 0;
    const commentCount =
      typeof item.comment_count === 'number' && Number.isFinite(item.comment_count)
        ? item.comment_count
        : 0;
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((t): t is string => typeof t === 'string')
      : [];

    stories.push({
      shortId,
      title,
      ...(url ? { url } : {}),
      commentsUrl,
      createdAt,
      score,
      flags,
      commentCount,
      ...(typeof item.submitter_user === 'string' ? { submitterUser: item.submitter_user } : {}),
      tags,
    });
  }

  return stories;
}

export const lobstersAdapter: SourceAdapter = {
  id: 'lobsters',
  name: 'Lobste.rs (t/ai, t/vibecoding, t/building-ai-tooling)',
  section: 'community',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const cfg = ctx.sourcesConfig.sources.lobsters;
    const minScore = cfg?.thresholds?.min_score ?? 5;
    const maxFlagRatio = cfg?.thresholds?.max_flag_ratio ?? 0.3;
    const quota = cfg?.daily_quota ?? 15;
    const nowIso = ctx.clock.now().toISOString();

    const tags =
      Array.isArray(cfg?.tags) && cfg.tags.length > 0 ? cfg.tags : [...DEFAULT_LOBSTERS_TAGS];

    // Runtime guard: strictly forbid t/ml (OCaml/MetaLanguage)
    validateLobstersTags(tags);

    const byShortId = new Map<string, LobstersStory>();
    let anySuccess = false;
    let lastError: Error | null = null;

    for (const rawTag of tags) {
      const cleanTag = rawTag
        .trim()
        .toLowerCase()
        .replace(/^t\//, '')
        .replace(/\.json$/, '');
      if (!cleanTag) continue;

      try {
        const res = await ctx.httpClient.request({
          url: `https://lobste.rs/t/${encodeURIComponent(cleanTag)}.json`,
          method: 'GET',
          headers: DEFAULT_HEADERS,
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          lastError = new Error(`Lobste.rs HTTP ${res.status} for t/${cleanTag}`);
          continue;
        }
        anySuccess = true;
        for (const story of parseLobstersTagPayload(res.text, nowIso)) {
          const prev = byShortId.get(story.shortId);
          if (!prev || story.score > prev.score) {
            byShortId.set(story.shortId, story);
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!anySuccess) {
      throw lastError ?? new Error('Lobste.rs failed across all subscribed tags');
    }

    const filtered = [...byShortId.values()]
      .filter((s) => s.score >= minScore && s.flags < s.score * maxFlagRatio)
      .sort((a, b) => b.score - a.score || b.commentCount - a.commentCount || a.shortId.localeCompare(b.shortId))
      .slice(0, quota);

    return filtered.map((story) => {
      const isSelfPost = !story.url || story.url.startsWith('https://lobste.rs/');
      return {
        canonicalId: `community:lobsters:${story.shortId.toLowerCase()}`,
        section: 'community',
        sourceId: 'lobsters',
        sourceLabel: 'Lobste.rs',
        titleEn: story.title,
        rawSummaryEn: `Lobste.rs discussion [${story.tags.join(', ')}] (${story.score} score, ${story.commentCount} comments)`,
        url: story.commentsUrl,
        ...(!isSelfPost && story.url ? { targetUrl: story.url } : {}),
        publishedAt: story.createdAt,
        metricKind: 'score',
        metricValue: story.score,
        nativeDelta24h: story.score,
        unitLabel: 'pts',
        sourceEntry: {
          label: 'Lobste.rs',
          value: `${story.score.toLocaleString('en-US')} pts`,
          url: story.commentsUrl,
          raw_value: story.score,
        },
      };
    });
  },
};
