import * as cheerio from 'cheerio';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';
import { buildPapersCoolUrl, extractBareArxivId, extractGitHubRepoIds } from './paper-utils';

export interface ArxivRssEntry {
  arxivId: string;
  title: string;
  link: string;
  abstract: string;
  authors: string[];
  categories: string[];
  announceType: string;
  publishedAt: string;
}

export interface ArxivQueryEntry {
  arxivId: string;
  title: string;
  summary: string;
  publishedAt: string;
  comment: string;
  primaryCategory: string;
  pdfUrl?: string;
}

const ARXIV_COMPOUND_RSS_URL = 'https://rss.arxiv.org/rss/cs.AI+cs.CL+cs.LG+cs.SE';
const ARXIV_QUERY_API_URL = 'https://export.arxiv.org/api/query';
export const ARXIV_MIN_DELAY_MS = 3_000;

const CURATED_ARXIV_INSTITUTION_OR_TOPIC_REGEX =
  /\b(anthropic|openai|deepmind|deepseek|qwen|alibaba|meta ai|google research|microsoft research|nvidia|stanford|berkeley|uc berkeley|mit|cmu|carnegie mellon|tsinghua|peking university|princeton|eth zurich|iclr|neurips|icml|acl|emnlp|cvpr|osdi|sosp|coding agent|agentic|swe-?bench|model context protocol|mcp|sparse attention|flash-?attention|kv-?cache|speculative decoding|rlvr|grpo|test-time scaling|reasoning model|multimodal agent|vllm|sglang|fp8|mixture-of-experts|moe|long-context|1m-context|world model|embodied agent|computer use|tool-use|verifiable reward)\b/i;

function cleanArxivDescription(raw: string): string {
  const withoutPrefix = raw
    .replace(/^arXiv:[^\n]*Announce Type:[^\n]*\n?/i, '')
    .replace(/^Abstract:\s*/i, '');
  return withoutPrefix.replace(/\s+/g, ' ').trim();
}

export function parseArxivRssXml(xmlText: string): ArxivRssEntry[] {
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const entries: ArxivRssEntry[] = [];

  $('item').each((_, elem) => {
    const item = $(elem);
    const link = item.find('link').first().text().trim();
    const guid = item.find('guid').first().text().trim();
    const arxivId = extractBareArxivId(link) ?? extractBareArxivId(guid);
    if (!arxivId) return;

    const title = item.find('title').first().text().replace(/\s+/g, ' ').trim();
    if (!title) return;

    const descriptionRaw = item.find('description').first().text().trim();
    const announceTag =
      item.find('arxiv\\:announce_type').first().text().trim() ||
      item.find('announce_type').first().text().trim();
    const announceFromDesc =
      descriptionRaw.match(/Announce Type:\s*([a-z-]+)/i)?.[1]?.trim() ?? '';
    const announceType = (announceTag || announceFromDesc || '').toLowerCase();

    const authorsRaw =
      item.find('dc\\:creator').first().text().trim() ||
      item.find('creator').first().text().trim();
    const authors = authorsRaw
      ? authorsRaw
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean)
      : [];

    const categories: string[] = [];
    item.find('category').each((__, cat) => {
      const c = $(cat).text().trim();
      if (c) categories.push(c);
    });

    const pubDateRaw = item.find('pubDate').first().text().trim();
    const parsedTs = Date.parse(pubDateRaw);
    const publishedAt = Number.isNaN(parsedTs) ? '' : new Date(parsedTs).toISOString();

    entries.push({
      arxivId,
      title,
      link: `https://arxiv.org/abs/${arxivId}`,
      abstract: cleanArxivDescription(descriptionRaw),
      authors,
      categories,
      announceType,
      publishedAt,
    });
  });

  return entries;
}

export function parseArxivQueryAtomXml(xmlText: string): ArxivQueryEntry[] {
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const entries: ArxivQueryEntry[] = [];

  $('entry').each((_, elem) => {
    const entry = $(elem);
    const idText = entry.find('id').first().text().trim();
    const arxivId = extractBareArxivId(idText);
    if (!arxivId) return;

    const title = entry.find('title').first().text().replace(/\s+/g, ' ').trim();
    const summary = entry.find('summary').first().text().replace(/\s+/g, ' ').trim();
    const publishedAt = entry.find('published').first().text().trim();
    const comment = (
      entry.find('arxiv\\:comment').first().text() ||
      entry.find('comment').first().text()
    )
      .replace(/\s+/g, ' ')
      .trim();
    const primaryCategory =
      entry.find('arxiv\\:primary_category').first().attr('term')?.trim() ||
      entry.find('primary_category').first().attr('term')?.trim() ||
      '';
    const pdfUrl =
      entry.find('link[title="pdf"]').first().attr('href')?.trim() || undefined;

    entries.push({
      arxivId,
      title,
      summary,
      publishedAt,
      comment,
      primaryCategory,
      ...(pdfUrl ? { pdfUrl } : {}),
    });
  });

  return entries;
}

export function matchesCuratedArxivFilter(entry: ArxivRssEntry): boolean {
  const text = `${entry.title} ${entry.abstract} ${entry.authors.join(' ')}`;
  return CURATED_ARXIV_INSTITUTION_OR_TOPIC_REGEX.test(text);
}

export const arxivRssAdapter: SourceAdapter = {
  id: 'arxiv_rss',
  name: 'arXiv RSS (cs.AI+cs.CL+cs.LG+cs.SE)',
  section: 'papers',
  timeoutMs: 40_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.arxiv_rss;
    const quota = sourceCfg?.daily_quota ?? 25;
    const minDelayMs = Math.max(ARXIV_MIN_DELAY_MS, sourceCfg?.thresholds?.min_delay_ms ?? ARXIV_MIN_DELAY_MS);
    const maxQueryEnrich = sourceCfg?.thresholds?.max_query_enrich ?? 15;
    const queryBatchSize = Math.max(1, sourceCfg?.thresholds?.query_batch_size ?? 10);
    const nowIso = ctx.clock.now().toISOString();

    const rssRes = await ctx.httpClient.request({
      url: ARXIV_COMPOUND_RSS_URL,
      method: 'GET',
      headers: {
        Accept: 'application/rss+xml,application/xml,text/xml',
        'User-Agent': 'JOMO-AI-Tracker/1.0 (https://github.com/auulb/jomo-ai)',
      },
      timeoutMs: 15_000,
    });

    if (!rssRes.ok) {
      throw new Error(`arXiv RSS HTTP ${rssRes.status}`);
    }

    // Identify papers already surfaced by HF Daily Papers / AlphaXiv earlier in the run
    const communityPaperIds = new Set<string>();
    for (const item of ctx.collectedItems ?? []) {
      if (
        item.canonicalId.startsWith('paper:') &&
        (item.sourceId === 'hf_daily_papers' || item.sourceId === 'alphaxiv')
      ) {
        communityPaperIds.add(item.canonicalId.slice('paper:'.length));
      }
    }

    const allRssEntries = parseArxivRssXml(rssRes.text);
    const converged: Array<{ entry: ArxivRssEntry; hitCommunity: boolean }> = [];
    const seenIds = new Set<string>();

    for (const entry of allRssEntries) {
      if (entry.announceType !== 'new') continue;
      if (seenIds.has(entry.arxivId)) continue;

      const hitCommunity = communityPaperIds.has(entry.arxivId);
      if (!hitCommunity && !matchesCuratedArxivFilter(entry)) {
        continue;
      }

      seenIds.add(entry.arxivId);
      converged.push({ entry, hitCommunity });
    }

    // Prioritize community-overlapping papers first, then curated standalone papers
    converged.sort(
      (a, b) => Number(b.hitCommunity) - Number(a.hitCommunity) || a.entry.arxivId.localeCompare(b.entry.arxivId),
    );
    const kept = converged.slice(0, quota);

    // On-demand low-frequency arXiv Query API enrichment for curated papers not covered by HF/AlphaXiv
    const enrichIds = kept
      .filter((k) => !k.hitCommunity)
      .slice(0, maxQueryEnrich)
      .map((k) => k.entry.arxivId);
    const enrichedById = new Map<string, ArxivQueryEntry>();

    if (enrichIds.length > 0) {
      for (let offset = 0; offset < enrichIds.length; offset += queryBatchSize) {
        // Strictly obey arXiv Terms of Use: single serial connection, >= 3 seconds between requests
        if (ctx.sleep) {
          await ctx.sleep(minDelayMs);
        }

        const batchIds = enrichIds.slice(offset, offset + queryBatchSize);
        const queryUrl = `${ARXIV_QUERY_API_URL}?id_list=${encodeURIComponent(batchIds.join(','))}&max_results=${batchIds.length}`;
        try {
          const queryRes = await ctx.httpClient.request({
            url: queryUrl,
            method: 'GET',
            headers: {
              Accept: 'application/atom+xml,application/xml,text/xml',
              'User-Agent': 'JOMO-AI-Tracker/1.0 (https://github.com/auulb/jomo-ai)',
            },
            timeoutMs: 15_000,
          });
          if (queryRes.ok) {
            for (const qEntry of parseArxivQueryAtomXml(queryRes.text)) {
              enrichedById.set(qEntry.arxivId, qEntry);
            }
          }
        } catch {
          // On-demand enrichment failure degrades gracefully without dropping RSS candidates
        }
      }
    }

    return kept.map(({ entry }) => {
      const enriched = enrichedById.get(entry.arxivId);
      const primaryCategory = enriched?.primaryCategory || entry.categories[0] || 'arXiv';
      const commentSuffix = enriched?.comment ? ` [${enriched.comment}]` : '';
      const summaryEn = `${enriched?.summary || entry.abstract || entry.title}${commentSuffix}`.trim();
      const relatedIds = extractGitHubRepoIds([entry.abstract, enriched?.summary, enriched?.comment]);

      return {
        canonicalId: `paper:${entry.arxivId}`,
        section: 'papers',
        sourceId: 'arxiv_rss',
        sourceLabel: 'arXiv',
        titleEn: enriched?.title || entry.title,
        rawSummaryEn: summaryEn.slice(0, 800),
        url: entry.link,
        papersCoolUrl: buildPapersCoolUrl(entry.arxivId),
        publishedAt: enriched?.publishedAt || entry.publishedAt || nowIso,
        metricKind: 'event',
        metricValue: 1,
        nativeDelta24h: 1,
        unitLabel: '篇',
        badge: primaryCategory,
        isEventSource: true,
        eventPriorTier: 'tier3',
        eventPriorScore: 48,
        sourceEntry: {
          label: 'arXiv',
          value: primaryCategory,
          url: entry.link,
        },
        ...(relatedIds.length > 0 ? { relatedIds } : {}),
        aiFilterRequired: sourceCfg?.ai_filter ?? false,
      };
    });
  },
};
