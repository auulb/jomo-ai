import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export const HF_SPACES_API_URL =
  'https://huggingface.co/api/spaces?sort=trendingScore&direction=-1&limit=30';
export const HF_DATASETS_API_URL =
  'https://huggingface.co/api/datasets?sort=trendingScore&direction=-1&limit=30';

export interface HuggingFaceSpaceRecord {
  id: string;
  likes: number;
  trendingScore: number;
  sdk?: string;
  tags: string[];
  createdAt?: string;
  lastModified?: string;
}

export interface HuggingFaceDatasetRecord {
  id: string;
  author?: string;
  likes: number;
  trendingScore: number;
  downloads: number;
  description?: string;
  tags: string[];
  gated: boolean;
  createdAt?: string;
  lastModified?: string;
}

function toSafeNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

export function parseHuggingFaceSpacesJson(jsonText: string): HuggingFaceSpaceRecord[] {
  const parsed = JSON.parse(jsonText) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('HuggingFace Spaces payload must be a JSON array');
  }

  const results: HuggingFaceSpaceRecord[] = [];
  for (const raw of parsed as Array<Record<string, unknown>>) {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;

    const sdk = typeof raw.sdk === 'string' && raw.sdk.trim() ? raw.sdk.trim() : undefined;
    const createdAt =
      typeof raw.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt.trim() : undefined;
    const lastModified =
      typeof raw.lastModified === 'string' && raw.lastModified.trim()
        ? raw.lastModified.trim()
        : undefined;
    const tags = Array.isArray(raw.tags)
      ? raw.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];

    results.push({
      id,
      likes: toSafeNumber(raw.likes),
      trendingScore: toSafeNumber(raw.trendingScore),
      ...(sdk ? { sdk } : {}),
      tags,
      ...(createdAt ? { createdAt } : {}),
      ...(lastModified ? { lastModified } : {}),
    });
  }

  return results;
}

export function parseHuggingFaceDatasetsJson(jsonText: string): HuggingFaceDatasetRecord[] {
  const parsed = JSON.parse(jsonText) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('HuggingFace Datasets payload must be a JSON array');
  }

  const results: HuggingFaceDatasetRecord[] = [];
  for (const raw of parsed as Array<Record<string, unknown>>) {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;

    const author =
      typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : undefined;
    const description =
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.replace(/\s+/g, ' ').trim()
        : undefined;
    const createdAt =
      typeof raw.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt.trim() : undefined;
    const lastModified =
      typeof raw.lastModified === 'string' && raw.lastModified.trim()
        ? raw.lastModified.trim()
        : undefined;
    const tags = Array.isArray(raw.tags)
      ? raw.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];

    results.push({
      id,
      ...(author ? { author } : {}),
      likes: toSafeNumber(raw.likes),
      trendingScore: toSafeNumber(raw.trendingScore),
      downloads: toSafeNumber(raw.downloads),
      ...(description ? { description } : {}),
      tags,
      gated: Boolean(raw.gated),
      ...(createdAt ? { createdAt } : {}),
      ...(lastModified ? { lastModified } : {}),
    });
  }

  return results;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export const huggingFaceSpacesDatasetsAdapter: SourceAdapter = {
  id: 'huggingface_spaces_datasets',
  name: 'HuggingFace Spaces & Datasets',
  section: 'spaces-datasets',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.huggingface_spaces_datasets;
    const quota = sourceCfg?.daily_quota ?? 20;
    const halfQuota = Math.max(1, Math.ceil(quota / 2));
    const nowIso = ctx.clock.now().toISOString();

    const errors: string[] = [];
    let spaces: HuggingFaceSpaceRecord[] = [];
    let datasets: HuggingFaceDatasetRecord[] = [];

    try {
      const spacesRes = await ctx.httpClient.request({
        url: HF_SPACES_API_URL,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
          Accept: 'application/json',
        },
        timeoutMs: 15_000,
      });
      if (!spacesRes.ok) {
        throw new Error(`HTTP ${spacesRes.status}`);
      }
      spaces = parseHuggingFaceSpacesJson(spacesRes.text);
    } catch (err) {
      errors.push(`HF Spaces: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const datasetsRes = await ctx.httpClient.request({
        url: HF_DATASETS_API_URL,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
          Accept: 'application/json',
        },
        timeoutMs: 15_000,
      });
      if (!datasetsRes.ok) {
        throw new Error(`HTTP ${datasetsRes.status}`);
      }
      datasets = parseHuggingFaceDatasetsJson(datasetsRes.text);
    } catch (err) {
      errors.push(`HF Datasets: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (spaces.length === 0 && datasets.length === 0 && errors.length === 2) {
      throw new Error(`HuggingFace Spaces & Datasets failed: ${errors.join('; ')}`);
    }

    const spaceItems: RawSourceItem[] = spaces.slice(0, halfQuota).map((space) => {
      const url = `https://huggingface.co/spaces/${space.id}`;
      const publishedAt = space.createdAt ?? space.lastModified ?? nowIso;
      const publishedAtIsEstimated = !space.createdAt && !space.lastModified;
      const summaryParts = [
        space.sdk ? `SDK: ${space.sdk}` : '',
        space.trendingScore > 0 ? `HF Trending Score: ${formatNumber(space.trendingScore)}` : '',
        space.tags.length > 0
          ? `Tags: ${space.tags.filter((t) => !t.startsWith('region:')).slice(0, 4).join(', ')}`
          : '',
      ].filter(Boolean);

      return {
        canonicalId: `space:hf:${space.id}`,
        section: 'spaces-datasets',
        sourceId: 'huggingface_spaces_datasets',
        sourceLabel: 'HF Spaces',
        titleEn: space.sdk ? `${space.id} (${space.sdk} Space)` : space.id,
        rawSummaryEn: summaryParts.join(' | ') || `Trending HuggingFace Space ${space.id}`,
        url,
        publishedAt,
        ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
        metricKind: 'likes',
        metricValue: space.likes,
        nativeDelta24h: space.trendingScore > 0 ? Math.min(space.likes, space.trendingScore) : 0,
        unitLabel: '♥',
        badge: 'Space',
        sourceEntry: {
          label: 'HF Spaces',
          value: `${formatNumber(space.likes)}♥`,
          ...(space.trendingScore > 0 ? { delta: `热度 ${formatNumber(space.trendingScore)}` } : {}),
          url,
          raw_value: space.likes,
          raw_delta: space.trendingScore,
        },
      };
    });

    const datasetQuota = Math.max(1, quota - spaceItems.length);
    const datasetItems: RawSourceItem[] = datasets.slice(0, datasetQuota).map((ds) => {
      const url = `https://huggingface.co/datasets/${ds.id}`;
      const publishedAt = ds.createdAt ?? ds.lastModified ?? nowIso;
      const publishedAtIsEstimated = !ds.createdAt && !ds.lastModified;
      const metaParts = [
        ds.downloads > 0 ? `Downloads: ${formatNumber(ds.downloads)}` : '',
        ds.trendingScore > 0 ? `HF Trending Score: ${formatNumber(ds.trendingScore)}` : '',
      ].filter(Boolean);
      const rawSummaryEn = ds.description
        ? `${ds.description}${metaParts.length > 0 ? ` (${metaParts.join(', ')})` : ''}`
        : metaParts.join(' | ') || `Trending HuggingFace Dataset ${ds.id}`;

      return {
        canonicalId: `dataset:hf:${ds.id}`,
        section: 'spaces-datasets',
        sourceId: 'huggingface_spaces_datasets',
        sourceLabel: 'HF Datasets',
        titleEn: ds.id,
        rawSummaryEn,
        url,
        publishedAt,
        ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
        metricKind: 'likes',
        metricValue: ds.likes,
        nativeDelta24h: ds.trendingScore > 0 ? Math.min(ds.likes, ds.trendingScore) : 0,
        unitLabel: '♥',
        badge: 'Dataset',
        sourceEntry: {
          label: 'HF Datasets',
          value: `${formatNumber(ds.likes)}♥`,
          ...(ds.downloads > 0 ? { delta: `${formatNumber(ds.downloads)} 下载` } : {}),
          url,
          raw_value: ds.likes,
          raw_delta: ds.trendingScore,
        },
      };
    });

    return [...spaceItems, ...datasetItems].slice(0, quota);
  },
};
