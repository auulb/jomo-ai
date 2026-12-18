import {
  SECTION_MAP,
  SITE_ORIGIN,
  isSectionId,
  type SectionId,
  type Signal,
} from '@shared/index';
import { formatSignalMetric, sortSignalsForSource } from '@src/lib/signals-view';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { requireProAccount } from './auth-guard';
import { errorResponse } from './http';

const DEFAULT_RSS_LIMIT = 50;
const MAX_RSS_LIMIT = 100;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toRfc822Date(isoString: string, fallback: Date): string {
  const parsed = Date.parse(isoString);
  return new Date(Number.isFinite(parsed) ? parsed : fallback.getTime()).toUTCString();
}

function parseLimit(raw: string | null): number {
  if (!raw) return DEFAULT_RSS_LIMIT;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_RSS_LIMIT;
  return Math.min(parsed, MAX_RSS_LIMIT);
}

function renderRssItem(sig: Signal, period: string, fallbackNow: Date): string {
  const metric = formatSignalMetric(sig);
  const sectionName = SECTION_MAP[sig.section].name;
  const title = sig.title_zh || sig.title_en;
  const descParts = [
    `[${sectionName}] ${metric.main} (${metric.sourceLabel} · ${metric.sub})`,
    sig.summary_zh ?? sig.raw_summary_en ?? '',
    sig.tags.length > 0 ? `Tags: ${sig.tags.join(', ')}` : '',
  ].filter(Boolean);

  return [
    '    <item>',
    `      <title>${escapeXml(title)}</title>`,
    `      <link>${escapeXml(sig.url)}</link>`,
    `      <guid isPermaLink="false">${escapeXml(`${period}:${sig.id}`)}</guid>`,
    `      <pubDate>${escapeXml(toRfc822Date(sig.published_at, fallbackNow))}</pubDate>`,
    `      <category>${escapeXml(sectionName)}</category>`,
    `      <description>${escapeXml(descParts.join('\n'))}</description>`,
    '    </item>',
  ].join('\n');
}

export async function handleRss(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const guard = await requireProAccount(request, deps, {
    allowQueryToken: true,
    proRequiredMessage: '个人专属 RSS 订阅源仅限有效 Pro 会员使用',
  });
  if (!guard.ok) {
    return guard.response;
  }

  const url = new URL(request.url);
  const rawSection = (url.searchParams.get('section') ?? 'all').trim();
  let section: SectionId | 'all';
  if (rawSection === '' || rawSection === 'all') {
    section = 'all';
  } else if (isSectionId(rawSection)) {
    section = rawSection;
  } else {
    return errorResponse(400, `无效的栏目 ID: ${rawSection}`, 'INVALID_SECTION');
  }

  const limit = parseLimit(url.searchParams.get('limit'));
  const index = await deps.archiveRepo.getIndex();
  const edition = await deps.archiveRepo.getEdition(index.latest_month);
  const now = deps.clock.now();

  const rawSignals = edition
    ? section === 'all'
      ? edition.signals
      : edition.signals.filter((sig) => sig.section === section)
    : [];
  const rankedSignals = sortSignalsForSource(rawSignals, 'delta', null).slice(0, limit);

  const siteUrl = deps.siteUrl?.trim() || url.origin || SITE_ORIGIN;
  const channelTitle =
    section === 'all'
      ? `JOMO AI 动态 — Pro 专属订阅 (${index.latest_month})`
      : `JOMO AI 动态 · ${SECTION_MAP[section].name} (${index.latest_month})`;
  const channelDescription =
    section === 'all'
      ? '面向 AI 开发者的每日高信噪比开源项目、模型评测、论文与社区动态（真实 Native Metric）'
      : SECTION_MAP[section].desc;

  const itemsXml = rankedSignals
    .map((sig) => renderRssItem(sig, edition?.period ?? index.latest_month, now))
    .join('\n');

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    `    <title>${escapeXml(channelTitle)}</title>`,
    `    <link>${escapeXml(siteUrl)}</link>`,
    `    <description>${escapeXml(channelDescription)}</description>`,
    '    <language>zh-CN</language>',
    `    <lastBuildDate>${escapeXml(toRfc822Date(index.updated_at, now))}</lastBuildDate>`,
    itemsXml,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}
