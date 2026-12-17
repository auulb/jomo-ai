import * as cheerio from 'cheerio';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export const OLLAMA_LIBRARY_URL = 'https://ollama.com/library?sort=newest';

export interface OllamaModelRecord {
  slug: string;
  name: string;
  url: string;
  description: string;
  sizes: string[];
  capabilities: string[];
  pullCount: number;
  tagCount: number;
  updatedText: string;
}

export function parseCompactNumber(raw: string): number {
  const cleaned = raw.replace(/,/g, '').trim();
  const match = cleaned.match(/^([\d.]+)\s*([kmb])?$/i);
  if (!match) {
    const digits = cleaned.match(/\d+/)?.[0];
    return digits ? Number.parseInt(digits, 10) : 0;
  }
  const base = Number.parseFloat(match[1]!);
  if (!Number.isFinite(base)) return 0;
  const suffix = (match[2] ?? '').toLowerCase();
  if (suffix === 'k') return Math.round(base * 1_000);
  if (suffix === 'm') return Math.round(base * 1_000_000);
  if (suffix === 'b') return Math.round(base * 1_000_000_000);
  return Math.round(base);
}

export function estimateUpdatedIso(updatedText: string, now: Date): string {
  const lower = updatedText.toLowerCase().trim();
  const m = lower.match(/(\d+)\s*(minute|hour|day|week|month|year)s?\s*ago/);
  if (!m) {
    return now.toISOString();
  }
  const amount = Number.parseInt(m[1]!, 10);
  const unit = m[2]!;
  const msMap: Record<string, number> = {
    minute: 60_000,
    hour: 3_600_000,
    day: 86_400_000,
    week: 7 * 86_400_000,
    month: 30 * 86_400_000,
    year: 365 * 86_400_000,
  };
  const offsetMs = amount * (msMap[unit] ?? 0);
  return new Date(now.getTime() - offsetMs).toISOString();
}

export function parseOllamaLibraryHtml(html: string): OllamaModelRecord[] {
  const $ = cheerio.load(html);
  const models: OllamaModelRecord[] = [];
  const seenSlugs = new Set<string>();

  const rows = $('li[x-test-model]');
  const elements = rows.length > 0 ? rows : $('a[href^="/library/"]').closest('li');

  elements.each((_, el) => {
    const row = $(el);
    const link = row.find('a[href^="/library/"]').first();
    const href = link.attr('href')?.trim();
    if (!href) return;

    const slugMatch = href.match(/^\/library\/([^/?#]+)/i);
    const slug = slugMatch?.[1]?.trim().toLowerCase();
    if (!slug || seenSlugs.has(slug)) return;
    seenSlugs.add(slug);

    const name =
      row.find('[x-test-search-response-title]').first().text().trim() ||
      row.find('h2').first().text().replace(/\s+/g, ' ').trim() ||
      slug;

    const description = row
      .find('p')
      .filter((__, p) => $(p).find('[x-test-pull-count]').length === 0)
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    const sizes: string[] = [];
    row.find('[x-test-size]').each((__, s) => {
      const txt = $(s).text().trim();
      if (txt) sizes.push(txt);
    });

    const capabilities: string[] = [];
    row.find('[x-test-capability]').each((__, c) => {
      const txt = $(c).text().trim();
      if (txt) capabilities.push(txt);
    });

    const pullText = row.find('[x-test-pull-count]').first().text().trim();
    const tagText = row.find('[x-test-tag-count]').first().text().trim();
    const updatedText = row.find('[x-test-updated]').first().text().replace(/\s+/g, ' ').trim();

    models.push({
      slug,
      name,
      url: `https://ollama.com/library/${slug}`,
      description,
      sizes,
      capabilities,
      pullCount: parseCompactNumber(pullText),
      tagCount: parseCompactNumber(tagText),
      updatedText,
    });
  });

  return models;
}

function formatCompactPulls(pulls: number): string {
  if (pulls >= 1_000_000) return `${(pulls / 1_000_000).toFixed(1)}M`;
  if (pulls >= 1_000) return `${(pulls / 1_000).toFixed(1)}K`;
  return String(pulls);
}

export const ollamaLibraryAdapter: SourceAdapter = {
  id: 'ollama_library',
  name: 'Ollama Library',
  section: 'models-benchmarks',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.ollama_library;
    const quota = sourceCfg?.daily_quota ?? 15;
    const now = ctx.clock.now();

    const res = await ctx.httpClient.request({
      url: OLLAMA_LIBRARY_URL,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      throw new Error(`Ollama Library HTTP ${res.status}`);
    }

    const models = parseOllamaLibraryHtml(res.text);
    if (models.length === 0) {
      throw new Error('Ollama Library HTML parsed 0 models');
    }

    const items: RawSourceItem[] = [];
    for (const model of models.slice(0, quota)) {
      const publishedAt = estimateUpdatedIso(model.updatedText, now);
      const sizeLabel = model.sizes.length > 0 ? model.sizes.slice(0, 3).join('/') : 'local';
      const capLabel = model.capabilities.length > 0 ? ` [${model.capabilities.join(', ')}]` : '';
      const rawSummaryEn = [
        model.description,
        model.sizes.length > 0 ? `Sizes: ${model.sizes.join(', ')}` : '',
        model.capabilities.length > 0 ? `Capabilities: ${model.capabilities.join(', ')}` : '',
        model.pullCount > 0 ? `Pulls: ${formatCompactPulls(model.pullCount)}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      items.push({
        canonicalId: `model:ollama:${model.slug}`,
        section: 'models-benchmarks',
        sourceId: 'ollama_library',
        sourceLabel: 'Ollama Library',
        titleEn: `ollama.com/library/${model.slug} (${sizeLabel})${capLabel}`,
        rawSummaryEn: rawSummaryEn || `Local runnable model ${model.slug} on Ollama Library.`,
        url: model.url,
        publishedAt,
        publishedAtIsEstimated: !model.updatedText,
        metricKind: 'event',
        metricValue: model.pullCount > 0 ? model.pullCount : 1,
        nativeDelta24h: 1,
        unitLabel: '拉取',
        badge: 'Ollama',
        isEventSource: true,
        eventPriorTier: 'tier2',
        sourceEntry: {
          label: 'Ollama',
          value: model.sizes.length > 0 ? model.sizes.slice(0, 2).join('/') : '本地运行',
          ...(model.pullCount > 0 ? { delta: `${formatCompactPulls(model.pullCount)} pulls` } : {}),
          url: model.url,
          raw_value: model.pullCount,
        },
      });
    }

    return items;
  },
};
