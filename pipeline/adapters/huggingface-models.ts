import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export const HF_MODELS_API_URL =
  'https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=30';

export interface HuggingFaceModelRecord {
  id: string;
  likes: number;
  trendingScore: number;
  downloads: number;
  pipelineTag?: string;
  libraryName?: string;
  tags: string[];
  createdAt?: string;
  lastModified?: string;
}

interface RawHfModel {
  id?: unknown;
  modelId?: unknown;
  likes?: unknown;
  trendingScore?: unknown;
  downloads?: unknown;
  pipeline_tag?: unknown;
  library_name?: unknown;
  tags?: unknown;
  createdAt?: unknown;
  lastModified?: unknown;
}

function toSafeNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

export function parseHuggingFaceModelsJson(jsonText: string): HuggingFaceModelRecord[] {
  const parsed = JSON.parse(jsonText) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('HuggingFace Models payload must be a JSON array');
  }

  const results: HuggingFaceModelRecord[] = [];
  for (const raw of parsed as RawHfModel[]) {
    const id =
      typeof raw?.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : typeof raw?.modelId === 'string' && raw.modelId.trim()
          ? raw.modelId.trim()
          : '';
    if (!id) continue;

    const pipelineTag =
      typeof raw.pipeline_tag === 'string' && raw.pipeline_tag.trim()
        ? raw.pipeline_tag.trim()
        : undefined;
    const libraryName =
      typeof raw.library_name === 'string' && raw.library_name.trim()
        ? raw.library_name.trim()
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
      likes: toSafeNumber(raw.likes),
      trendingScore: toSafeNumber(raw.trendingScore),
      downloads: toSafeNumber(raw.downloads),
      ...(pipelineTag ? { pipelineTag } : {}),
      ...(libraryName ? { libraryName } : {}),
      tags,
      ...(createdAt ? { createdAt } : {}),
      ...(lastModified ? { lastModified } : {}),
    });
  }

  return results;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function buildModelSummary(model: HuggingFaceModelRecord): string {
  const parts: string[] = [];
  if (model.pipelineTag) parts.push(`Task: ${model.pipelineTag}`);
  if (model.libraryName) parts.push(`Library: ${model.libraryName}`);
  const licenseTag = model.tags.find((t) => t.startsWith('license:'));
  if (licenseTag) parts.push(`License: ${licenseTag.slice('license:'.length)}`);
  if (model.downloads > 0) parts.push(`Downloads: ${formatNumber(model.downloads)}`);
  if (model.trendingScore > 0) parts.push(`HF Trending Score: ${formatNumber(model.trendingScore)}`);
  const informativeTags = model.tags
    .filter((t) => !t.startsWith('license:') && !t.startsWith('region:') && !t.startsWith('arxiv:'))
    .slice(0, 4);
  if (informativeTags.length > 0) parts.push(`Tags: ${informativeTags.join(', ')}`);
  return parts.join(' | ') || `Trending HuggingFace model ${model.id}`;
}

function extractArxivRelatedIds(tags: readonly string[]): string[] {
  const related: string[] = [];
  for (const tag of tags) {
    const m = tag.match(/^arxiv:(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
    if (m?.[1]) {
      related.push(`paper:${m[1]}`);
    }
  }
  return related;
}

export const huggingFaceModelsAdapter: SourceAdapter = {
  id: 'huggingface_models',
  name: 'HuggingFace Models',
  section: 'models-benchmarks',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.huggingface_models;
    const quota = sourceCfg?.daily_quota ?? 25;
    const nowIso = ctx.clock.now().toISOString();

    const res = await ctx.httpClient.request({
      url: HF_MODELS_API_URL,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
        Accept: 'application/json',
      },
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      throw new Error(`HuggingFace Models HTTP ${res.status}`);
    }

    const models = parseHuggingFaceModelsJson(res.text);
    const items: RawSourceItem[] = [];

    for (const model of models.slice(0, quota)) {
      const url = `https://huggingface.co/${model.id}`;
      const publishedAt = model.createdAt ?? model.lastModified ?? nowIso;
      const publishedAtIsEstimated = !model.createdAt && !model.lastModified;
      const relatedIds = extractArxivRelatedIds(model.tags);

      items.push({
        canonicalId: `model:hf:${model.id}`,
        section: 'models-benchmarks',
        sourceId: 'huggingface_models',
        sourceLabel: 'HuggingFace Models',
        titleEn: model.pipelineTag ? `${model.id} (${model.pipelineTag})` : model.id,
        rawSummaryEn: buildModelSummary(model),
        url,
        publishedAt,
        ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
        metricKind: 'likes',
        metricValue: model.likes,
        nativeDelta24h: model.trendingScore > 0 ? Math.min(model.likes, model.trendingScore) : 0,
        unitLabel: '♥',
        sourceEntry: {
          label: 'HuggingFace',
          value: `${formatNumber(model.likes)}♥`,
          ...(model.trendingScore > 0 ? { delta: `热度 ${formatNumber(model.trendingScore)}` } : {}),
          url,
          raw_value: model.likes,
          raw_delta: model.trendingScore,
        },
        ...(relatedIds.length > 0 ? { relatedIds } : {}),
      });
    }

    return items;
  },
};
