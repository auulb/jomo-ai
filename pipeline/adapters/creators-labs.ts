import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type { CreatorEntryConfig } from '@shared/index';
import { normalizeUrl, resolveCarrierFromUrl } from '../canonical';
import type { AdapterContext, HttpClient, HttpResponse, RawSourceItem, SourceAdapter } from '../types';
import { matchesLocalAiFilter } from './github-trending';

const DEFAULT_HEADERS = {
  'User-Agent': 'JOMO-AI-Tracker/1.0 (+https://github.com/auulb/jomo-ai)',
  Accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml, application/json, */*',
};

const DEFAULT_YOUTUBE_DELAY_MS = 2200;
const YOUTUBE_MAX_RETRIES = 3;
const RECENCY_WINDOW_DAYS = 30;
const BLUESKY_MIN_ENGAGEMENT = 20;

export interface CreatorsLabsAdapterOptions {
  youtubeDelayMs?: number;
  delayFn?: (ms: number) => Promise<void>;
}

function defaultDelay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripHtmlTags(raw: string): string {
  if (!raw) return '';
  const $ = cheerio.load(`<div>${raw}</div>`);
  return $.text().replace(/\s+/g, ' ').trim();
}

function truncateText(text: string, maxLen = 400): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function parseDateIso(raw: string | undefined, fallbackIso: string): string {
  if (!raw || !raw.trim()) return fallbackIso;
  const ts = Date.parse(raw.trim());
  if (Number.isNaN(ts)) return fallbackIso;
  return new Date(ts).toISOString();
}

function isWithinRecencyWindow(publishedIso: string, now: Date, days = RECENCY_WINDOW_DAYS): boolean {
  const ts = Date.parse(publishedIso);
  if (Number.isNaN(ts)) return true;
  const cutoff = now.getTime() - days * 86_400_000;
  return ts >= cutoff;
}

// ============================================================================
// 1. YouTube UULF Anonymous RSS + @handle Anonymous Channel ID Resolver
// ============================================================================

export interface YouTubeVideoEntry {
  videoId: string;
  channelId: string;
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  description: string;
  views: number;
  likes: number;
}

const YT_CHANNEL_ID_PATTERNS: readonly RegExp[] = [
  /feeds\/videos\.xml\?channel_id=(UC[\w-]{10,})/,
  /youtube\.com\/channel\/(UC[\w-]{10,})/,
  /"externalId"\s*:\s*"(UC[\w-]{10,})"/,
];

export function extractYouTubeChannelIdFromHtml(html: string): string | null {
  for (const pattern of YT_CHANNEL_ID_PATTERNS) {
    const m = html.match(pattern);
    if (m?.[1]) {
      return m[1];
    }
  }
  return null;
}

export async function resolveYouTubeChannelId(
  handle: string,
  httpClient: HttpClient,
): Promise<string | null> {
  const cleanHandle = handle.trim().replace(/^@/, '');
  if (!cleanHandle) return null;

  const res = await httpClient.request({
    url: `https://www.youtube.com/@${encodeURIComponent(cleanHandle)}`,
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
      Accept: 'text/html,application/xhtml+xml',
    },
    timeoutMs: 15_000,
  });
  if (!res.ok) return null;
  return extractYouTubeChannelIdFromHtml(res.text);
}

export function buildYouTubeUulfPlaylistId(channelId: string): string | null {
  const trimmed = channelId.trim();
  if (!trimmed.startsWith('UC') || trimmed.length <= 2) return null;
  return `UULF${trimmed.slice(2)}`;
}

export function parseYouTubeFeedXml(
  xml: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): YouTubeVideoEntry[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const entries: YouTubeVideoEntry[] = [];

  $('entry').each((_, el) => {
    const node = $(el);
    const linkHref =
      node.find('link[rel="alternate"]').first().attr('href')?.trim() ||
      node.find('link').first().attr('href')?.trim() ||
      '';

    // Strictly filter out YouTube Shorts
    if (/\/shorts\//i.test(linkHref)) {
      return;
    }

    const videoId =
      node.find('yt\\:videoId').first().text().trim() ||
      node.find('id').first().text().trim().replace(/^yt:video:/i, '');
    if (!videoId) return;

    const channelId = node.find('yt\\:channelId').first().text().trim();
    const title = node.find('title').first().text().replace(/\s+/g, ' ').trim();
    if (!title) return;

    const author = node.find('author > name').first().text().trim();
    const publishedAt = parseDateIso(
      node.find('published').first().text().trim() || node.find('updated').first().text().trim(),
      fallbackIso,
    );
    const rawDesc = node.find('media\\:description').first().text().trim();
    const description = truncateText(rawDesc, 500);

    const viewsAttr = node.find('media\\:statistics').first().attr('views') ?? '0';
    const likesAttr = node.find('media\\:starRating').first().attr('count') ?? '0';
    const views = Number.parseInt(viewsAttr.replace(/,/g, ''), 10) || 0;
    const likes = Number.parseInt(likesAttr.replace(/,/g, ''), 10) || 0;

    // Never store media:thumbnail (i.ytimg.com) anywhere in output
    const url =
      linkHref && !/\/shorts\//i.test(linkHref)
        ? linkHref
        : `https://www.youtube.com/watch?v=${videoId}`;

    entries.push({
      videoId,
      channelId,
      title,
      url,
      author,
      publishedAt,
      description,
      views,
      likes,
    });
  });

  return entries;
}

async function fetchWithRetry(
  httpClient: HttpClient,
  url: string,
  delayFn: (ms: number) => Promise<void>,
  baseRetryDelayMs: number,
  maxRetries = YOUTUBE_MAX_RETRIES,
): Promise<HttpResponse> {
  let lastResponse: HttpResponse | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await httpClient.request({
        url,
        method: 'GET',
        headers: DEFAULT_HEADERS,
        timeoutMs: 15_000,
      });
      if (res.ok || (res.status !== 503 && res.status !== 429 && res.status < 500)) {
        return res;
      }
      lastResponse = res;
    } catch (err) {
      lastError = err;
    }

    if (attempt < maxRetries) {
      await delayFn(baseRetryDelayMs * (attempt + 1));
    }
  }

  if (lastResponse) return lastResponse;
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

// ============================================================================
// 2. Creator Blogs & Official Engineering Labs RSS / Atom Parser
// ============================================================================

export interface BlogPostEntry {
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
}

export function parseBlogFeedXml(
  xml: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): BlogPostEntry[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const posts: BlogPostEntry[] = [];

  const items = $('item');
  if (items.length > 0) {
    items.each((_, el) => {
      const node = $(el);
      const title = stripHtmlTags(node.find('title').first().text());
      const link =
        node.find('link').first().text().trim() ||
        node.find('link').first().attr('href')?.trim() ||
        node.find('guid[isPermaLink="true"]').first().text().trim();
      if (!title || !link || !/^https?:\/\//i.test(link)) return;
      if (link.includes('raw.githubusercontent.com')) return;

      const pubRaw =
        node.find('pubDate').first().text().trim() ||
        node.find('dc\\:date').first().text().trim() ||
        node.find('updated').first().text().trim();
      const descRaw =
        node.find('description').first().text().trim() ||
        node.find('content\\:encoded').first().text().trim();

      posts.push({
        title,
        url: link,
        publishedAt: parseDateIso(pubRaw, fallbackIso),
        summary: truncateText(stripHtmlTags(descRaw), 400),
      });
    });
    return posts;
  }

  // Atom 1.0 fallback
  $('entry').each((_, el) => {
    const node = $(el);
    const title = stripHtmlTags(node.find('title').first().text());
    const link =
      node.find('link[rel="alternate"]').first().attr('href')?.trim() ||
      node.find('link[href]').first().attr('href')?.trim() ||
      '';
    if (!title || !link || !/^https?:\/\//i.test(link)) return;
    if (link.includes('raw.githubusercontent.com')) return;

    const pubRaw =
      node.find('published').first().text().trim() || node.find('updated').first().text().trim();
    const descRaw =
      node.find('summary').first().text().trim() || node.find('content').first().text().trim();

    posts.push({
      title,
      url: link,
      publishedAt: parseDateIso(pubRaw, fallbackIso),
      summary: truncateText(stripHtmlTags(descRaw), 400),
    });
  });

  return posts;
}

// ============================================================================
// 3. Deep-Dive Podcasts RSS Metadata-Only Parser (NEVER downloads audio)
// ============================================================================

export interface PodcastEpisodeEntry {
  guidHash: string;
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
  duration?: string;
}

export function parsePodcastFeedXml(
  xml: string,
  fallbackIso = '2026-12-17T00:00:00.000Z',
): PodcastEpisodeEntry[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const channelLink = $('channel > link').first().text().trim();
  const episodes: PodcastEpisodeEntry[] = [];

  $('item').each((_, el) => {
    const node = $(el);
    const title = stripHtmlTags(node.find('title').first().text());
    if (!title) return;

    // Strictly use web link metadata; NEVER read or download <enclosure> audio files
    const rawLink = node.find('link').first().text().trim();
    const url =
      rawLink && /^https?:\/\//i.test(rawLink) && !/\.(mp3|m4a|ogg|wav)(\?|$)/i.test(rawLink)
        ? rawLink
        : channelLink && /^https?:\/\//i.test(channelLink)
          ? channelLink
          : '';
    if (!url) return;

    const guid = node.find('guid').first().text().trim() || `${url}#${title}`;
    const guidHash = crypto.createHash('sha256').update(guid).digest('hex').slice(0, 16);
    const pubRaw = node.find('pubDate').first().text().trim();
    const summaryRaw =
      node.find('itunes\\:summary').first().text().trim() ||
      node.find('description').first().text().trim();
    const duration = node.find('itunes\\:duration').first().text().trim() || undefined;

    episodes.push({
      guidHash,
      title,
      url,
      publishedAt: parseDateIso(pubRaw, fallbackIso),
      summary: truncateText(stripHtmlTags(summaryRaw), 400),
      ...(duration ? { duration } : {}),
    });
  });

  return episodes;
}

// ============================================================================
// 4. Bluesky Public AppView Original Posts Parser (likes + reposts >= 20)
// ============================================================================

export interface BlueskyPostEntry {
  did: string;
  rkey: string;
  handle: string;
  text: string;
  url: string;
  createdAt: string;
  likes: number;
  reposts: number;
  engagement: number;
  externalUrl?: string;
}

export function parseBlueskyAuthorFeed(
  jsonText: string,
  minEngagement = BLUESKY_MIN_ENGAGEMENT,
): BlueskyPostEntry[] {
  const parsed = JSON.parse(jsonText) as { feed?: unknown[] };
  const feed = Array.isArray(parsed?.feed) ? parsed.feed : [];
  const posts: BlueskyPostEntry[] = [];

  for (const rawItem of feed) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;

    // Exclude reposts (reason present)
    if (item.reason) continue;

    const post = (item.post && typeof item.post === 'object' ? item.post : null) as Record<
      string,
      unknown
    > | null;
    if (!post) continue;

    const record = (post.record && typeof post.record === 'object'
      ? post.record
      : null) as Record<string, unknown> | null;
    if (!record) continue;

    // Exclude replies (original top-level posts only)
    if (record.reply) continue;

    const likes = typeof post.likeCount === 'number' && Number.isFinite(post.likeCount) ? post.likeCount : 0;
    const reposts =
      typeof post.repostCount === 'number' && Number.isFinite(post.repostCount) ? post.repostCount : 0;
    const engagement = likes + reposts;
    if (engagement < minEngagement) continue;

    const uri = typeof post.uri === 'string' ? post.uri.trim() : '';
    const uriMatch = uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/);
    if (!uriMatch?.[1] || !uriMatch?.[2]) continue;

    const did = uriMatch[1];
    const rkey = uriMatch[2];
    const author = (post.author && typeof post.author === 'object'
      ? post.author
      : {}) as Record<string, unknown>;
    const handle = typeof author.handle === 'string' && author.handle.trim() ? author.handle.trim() : did;
    const text = typeof record.text === 'string' ? record.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) continue;

    const createdAt =
      typeof record.createdAt === 'string' && record.createdAt.trim()
        ? record.createdAt.trim()
        : new Date().toISOString();

    const embed = (post.embed && typeof post.embed === 'object' ? post.embed : null) as Record<
      string,
      unknown
    > | null;
    const ext = (embed?.external && typeof embed.external === 'object'
      ? embed.external
      : null) as Record<string, unknown> | null;
    const externalUrl =
      typeof ext?.uri === 'string' && /^https?:\/\//i.test(ext.uri) ? ext.uri : undefined;

    posts.push({
      did,
      rkey,
      handle,
      text,
      url: `https://bsky.app/profile/${handle}/post/${rkey}`,
      createdAt,
      likes,
      reposts,
      engagement,
      ...(externalUrl ? { externalUrl } : {}),
    });
  }

  return posts;
}

// ============================================================================
// Unified Creators & Official Labs Adapter
// ============================================================================

function getBlogEventPrior(creator: CreatorEntryConfig): 'tier1' | 'tier2' | 'tier3' {
  if (creator.tier === 'watch') return 'tier3';
  if (creator.kind === 'lab') return 'tier1';
  return 'tier2';
}

export function createCreatorsLabsAdapter(options: CreatorsLabsAdapterOptions = {}): SourceAdapter {
  return {
    id: 'creators_labs',
    name: '博主与官方工程（YouTube / 博客 / 播客 / Bluesky）',
    section: 'creators-labs',
    timeoutMs: 120_000,

    async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
      const cfg = ctx.sourcesConfig.sources.creators_labs;
      const quota = cfg?.daily_quota ?? 30;
      const now = ctx.clock.now();
      const nowIso = now.toISOString();

      const envDelay = ctx.env.JOMO_YOUTUBE_DELAY_MS;
      const youtubeDelayMs =
        options.youtubeDelayMs ??
        (envDelay !== undefined && envDelay !== '' && !Number.isNaN(Number(envDelay))
          ? Math.max(0, Number(envDelay))
          : DEFAULT_YOUTUBE_DELAY_MS);
      const delayFn = options.delayFn ?? ctx.sleep ?? defaultDelay;

      const items: RawSourceItem[] = [];
      let attempted = 0;
      let succeeded = 0;
      let lastError: Error | null = null;
      let ytRequestsMade = 0;

      if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error('creators_labs aborted');
      // 1. YouTube Creators & Labs (strictly serial with 2-3s delay + 3 retries + UULF Shorts filter)
      for (const creator of ctx.creatorsConfig.creators) {
        if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error('creators_labs aborted');
        if (!creator.youtube_channel_id && !creator.youtube_handle) continue;
        attempted += 1;

        try {
          if (ytRequestsMade > 0 && youtubeDelayMs > 0) {
            await delayFn(youtubeDelayMs);
          }
          ytRequestsMade += 1;

          let channelId = creator.youtube_channel_id?.trim() || '';
          if (!channelId && creator.youtube_handle) {
            const resolved = await resolveYouTubeChannelId(creator.youtube_handle, ctx.httpClient);
            if (resolved) {
              channelId = resolved;
            }
          }
          if (!channelId) {
            lastError = new Error(
              `Could not resolve YouTube channel_id for ${creator.id} (${creator.youtube_handle ?? ''})`,
            );
            continue;
          }

          const uulfId = buildYouTubeUulfPlaylistId(channelId);
          let feedRes: HttpResponse | null = null;

          if (uulfId) {
            const uulfUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(uulfId)}`;
            feedRes = await fetchWithRetry(
              ctx.httpClient,
              uulfUrl,
              delayFn,
              youtubeDelayMs,
              YOUTUBE_MAX_RETRIES,
            );
          }

          // Fallback to channel_id RSS (still strips /shorts/) if UULF playlist returns 404
          if (!feedRes || !feedRes.ok) {
            const fallbackUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
            feedRes = await fetchWithRetry(
              ctx.httpClient,
              fallbackUrl,
              delayFn,
              youtubeDelayMs,
              YOUTUBE_MAX_RETRIES,
            );
          }

          if (!feedRes.ok) {
            lastError = new Error(`YouTube RSS HTTP ${feedRes.status} for ${creator.id}`);
            continue;
          }

          succeeded += 1;
          const videos = parseYouTubeFeedXml(feedRes.text, nowIso)
            .filter((v) => isWithinRecencyWindow(v.publishedAt, now))
            .slice(0, 5);

          for (const video of videos) {
            if (creator.ai_filter && !matchesLocalAiFilter(`${video.title} ${video.description}`)) {
              continue;
            }

            items.push({
              canonicalId: `video:yt:${video.videoId}`,
              section: 'creators-labs',
              sourceId: 'creators_labs',
              sourceLabel: `${creator.name} (YouTube)`,
              titleEn: `${creator.name}: ${video.title}`,
              rawSummaryEn: video.description || `Long-form video by ${creator.name}`,
              url: video.url,
              publishedAt: video.publishedAt,
              metricKind: 'views',
              metricValue: video.views,
              nativeDelta24h: 0,
              unitLabel: '播放',
              isEventSource: false,
              aiFilterRequired: creator.ai_filter,
              sourceEntry: {
                label: 'YouTube',
                value: `${video.views.toLocaleString('en-US')} 播放`,
                url: video.url,
                raw_value: video.views,
              },
            });
          }
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          lastError = err instanceof Error ? err : new Error(String(err));
        }
      }

      // 2. Blogs & Official Engineering Lab RSS / Atom Feeds
      for (const creator of ctx.creatorsConfig.creators) {
        if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error('creators_labs aborted');
        if (!Array.isArray(creator.blogs) || creator.blogs.length === 0) continue;

        for (const blogEntry of creator.blogs) {
          const blogUrl = typeof blogEntry === 'string' ? blogEntry : blogEntry.url;
          const blogAiFilter =
            typeof blogEntry === 'object' && blogEntry.ai_filter !== undefined
              ? blogEntry.ai_filter
              : creator.ai_filter;

          attempted += 1;
          try {
            const res = await ctx.httpClient.request({
              url: blogUrl,
              method: 'GET',
              headers: DEFAULT_HEADERS,
              timeoutMs: 15_000,
            });
            if (!res.ok) {
              lastError = new Error(`Blog RSS HTTP ${res.status} for ${blogUrl}`);
              continue;
            }
            succeeded += 1;

            const posts = parseBlogFeedXml(res.text, nowIso)
              .filter((p) => isWithinRecencyWindow(p.publishedAt, now))
              .slice(0, 5);

            for (const post of posts) {
              if (blogAiFilter && !matchesLocalAiFilter(`${post.title} ${post.summary}`)) {
                continue;
              }

              const normalizedPostUrl = normalizeUrl(post.url);
              items.push({
                canonicalId: `post:${normalizedPostUrl}`,
                section: 'creators-labs',
                sourceId: 'creators_labs',
                sourceLabel: creator.name,
                titleEn: post.title,
                rawSummaryEn: post.summary || `Article by ${creator.name}`,
                url: post.url,
                publishedAt: post.publishedAt,
                metricKind: 'post',
                metricValue: 1,
                nativeDelta24h: 1,
                unitLabel: '篇',
                badge: creator.kind === 'lab' ? '官方工程' : '深度长文',
                isEventSource: true,
                eventPriorTier: getBlogEventPrior(creator),
                aiFilterRequired: blogAiFilter,
                sourceEntry: {
                  label: creator.name,
                  value: creator.kind === 'lab' ? '官方工程' : '深度长文',
                  url: post.url,
                },
              });
            }
          } catch (err) {
            if (ctx.signal?.aborted) throw err;
            lastError = err instanceof Error ? err : new Error(String(err));
          }
        }
      }

      // 3. 4 Deep-Dive Podcasts (RSS Metadata-Only — NEVER download audio files)
      for (const creator of ctx.creatorsConfig.creators) {
        if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error('creators_labs aborted');
        if (!creator.podcast_rss) continue;
        attempted += 1;
        try {
          const res = await ctx.httpClient.request({
            url: creator.podcast_rss,
            method: 'GET',
            headers: DEFAULT_HEADERS,
            timeoutMs: 15_000,
          });
          if (!res.ok) {
            lastError = new Error(`Podcast RSS HTTP ${res.status} for ${creator.id}`);
            continue;
          }
          succeeded += 1;

          const episodes = parsePodcastFeedXml(res.text, nowIso)
            .filter((ep) => isWithinRecencyWindow(ep.publishedAt, now))
            .slice(0, 3);

          for (const ep of episodes) {
            items.push({
              canonicalId: `podcast:${ep.guidHash}`,
              section: 'creators-labs',
              sourceId: 'creators_labs',
              sourceLabel: creator.name,
              titleEn: `${creator.name}: ${ep.title}`,
              rawSummaryEn: ep.summary || `Podcast episode from ${creator.name}`,
              url: ep.url,
              publishedAt: ep.publishedAt,
              metricKind: 'post',
              metricValue: 1,
              nativeDelta24h: 1,
              unitLabel: '集',
              badge: ep.duration ? `播客 · ${ep.duration}` : '播客',
              isEventSource: true,
              eventPriorTier: 'tier2',
              aiFilterRequired: false,
              sourceEntry: {
                label: creator.name,
                value: ep.duration ? `播客 ${ep.duration}` : '播客单集',
                url: ep.url,
              },
            });
          }
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          lastError = err instanceof Error ? err : new Error(String(err));
        }
      }

      // 4. 6 Verified Bluesky Public AppView Original Posts (likes + reposts >= 20)
      for (const creator of ctx.creatorsConfig.creators) {
        if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error('creators_labs aborted');
        if (!creator.bluesky_handle) continue;
        attempted += 1;
        try {
          const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(creator.bluesky_handle)}&limit=30&filter=posts_no_replies`;
          const res = await ctx.httpClient.request({
            url,
            method: 'GET',
            headers: {
              'User-Agent': DEFAULT_HEADERS['User-Agent'],
              Accept: 'application/json',
            },
            timeoutMs: 15_000,
          });
          if (!res.ok) {
            lastError = new Error(`Bluesky API HTTP ${res.status} for ${creator.bluesky_handle}`);
            continue;
          }
          succeeded += 1;

          const bskyPosts = parseBlueskyAuthorFeed(res.text, BLUESKY_MIN_ENGAGEMENT)
            .filter((p) => isWithinRecencyWindow(p.createdAt, now))
            .slice(0, 3);

          for (const post of bskyPosts) {
            const carrier = post.externalUrl ? resolveCarrierFromUrl(post.externalUrl) : null;
            const relatedIds =
              carrier && carrier.section !== 'package-pulse' ? [carrier.id] : undefined;

            const bskyActor = (post.handle || post.did).toLowerCase();
            items.push({
              canonicalId: `bsky:${bskyActor}/${post.rkey.toLowerCase()}`,
              section: 'creators-labs',
              sourceId: 'creators_labs',
              sourceLabel: `${creator.name} (Bluesky)`,
              titleEn: `${creator.name}: ${truncateText(post.text, 110)}`,
              rawSummaryEn: post.text,
              url: post.url,
              publishedAt: post.createdAt,
              metricKind: 'engagement',
              metricValue: post.engagement,
              nativeDelta24h: post.engagement,
              unitLabel: '互动',
              isEventSource: false,
              aiFilterRequired: creator.ai_filter,
              ...(relatedIds ? { relatedIds } : {}),
              sourceEntry: {
                label: 'Bluesky',
                value: `${post.engagement.toLocaleString('en-US')} 互动`,
                url: post.url,
                raw_value: post.engagement,
              },
            });
          }
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          lastError = err instanceof Error ? err : new Error(String(err));
        }
      }

      if (attempted > 0 && succeeded === 0) {
        throw lastError ?? new Error('creators_labs failed across all creator sources');
      }

      // Sort by newest first and enforce daily quota
      return items
        .sort(
          (a, b) =>
            Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
            b.metricValue - a.metricValue ||
            a.canonicalId.localeCompare(b.canonicalId),
        )
        .slice(0, quota);
    },
  };
}

export const creatorsLabsAdapter: SourceAdapter = createCreatorsLabsAdapter();
