import * as cheerio from 'cheerio';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export interface CursorChangelogEntry {
  title: string;
  link: string;
  publishedAt: string;
  dateStr: string;
  summary: string;
  guid: string;
}

const CURSOR_CHANGELOG_RSS_URL = 'https://cursor.com/changelog/rss.xml';

function stripHtml(raw: string): string {
  if (!raw) return '';
  const $ = cheerio.load(raw);
  return $.text().replace(/\s+/g, ' ').trim();
}

export function parseCursorChangelogRss(xmlText: string): CursorChangelogEntry[] {
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const entries: CursorChangelogEntry[] = [];

  $('item').each((_, elem) => {
    const item = $(elem);
    const title = item.find('title').first().text().replace(/\s+/g, ' ').trim();
    const link =
      item.find('link').first().text().trim() || 'https://cursor.com/changelog';
    const pubDateRaw =
      item.find('pubDate').first().text().trim() ||
      item.find('dc\\:date').first().text().trim();
    const guid = item.find('guid').first().text().trim() || link;
    const descriptionRaw =
      item.find('description').first().text().trim() ||
      item.find('content\\:encoded').first().text().trim();

    if (!title) return;

    const parsedTs = Date.parse(pubDateRaw);
    const publishedAt = Number.isNaN(parsedTs) ? '' : new Date(parsedTs).toISOString();
    const dateStr = publishedAt ? publishedAt.slice(0, 10) : '';

    entries.push({
      title,
      link,
      publishedAt,
      dateStr,
      summary: stripHtml(descriptionRaw).slice(0, 800),
      guid,
    });
  });

  return entries;
}

export const cursorChangelogAdapter: SourceAdapter = {
  id: 'cursor_changelog',
  name: 'Cursor Changelog',
  section: 'releases',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.cursor_changelog;
    const quota = sourceCfg?.daily_quota ?? 10;
    const maxAgeDays = sourceCfg?.thresholds?.max_age_days ?? 30;
    const now = ctx.clock.now();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const res = await ctx.httpClient.request({
      url: CURSOR_CHANGELOG_RSS_URL,
      method: 'GET',
      headers: {
        Accept: 'application/rss+xml,application/xml,text/xml',
        'User-Agent': 'JOMO-AI-Tracker/1.0',
      },
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      throw new Error(`Cursor Changelog RSS HTTP ${res.status}`);
    }

    const parsed = parseCursorChangelogRss(res.text);
    const seenDates = new Map<string, number>();
    const items: RawSourceItem[] = [];

    for (const entry of parsed) {
      if (entry.publishedAt) {
        const ts = Date.parse(entry.publishedAt);
        if (!Number.isNaN(ts) && (nowMs - ts) / 86_400_000 > maxAgeDays) {
          continue;
        }
      }

      const dateKey = entry.dateStr || nowIso.slice(0, 10);
      const dupCount = seenDates.get(dateKey) ?? 0;
      seenDates.set(dateKey, dupCount + 1);
      const idSuffix = dupCount === 0 ? dateKey : `${dateKey}-${dupCount + 1}`;

      items.push({
        canonicalId: `changelog:cursor@${idSuffix}`,
        section: 'releases',
        sourceId: 'cursor_changelog',
        sourceLabel: 'Cursor Changelog',
        titleEn: entry.title,
        rawSummaryEn: entry.summary || entry.title,
        url: entry.link,
        publishedAt: entry.publishedAt || nowIso,
        metricKind: 'release',
        metricValue: 1,
        nativeDelta24h: 1,
        unitLabel: '更新',
        badge: 'Changelog',
        isEventSource: true,
        eventPriorTier: 'tier2',
        eventPriorScore: 62,
        sourceEntry: {
          label: 'Cursor Changelog',
          value: dateKey,
          url: entry.link,
        },
        aiFilterRequired: sourceCfg?.ai_filter ?? false,
      });
    }

    return items.slice(0, quota);
  },
};
