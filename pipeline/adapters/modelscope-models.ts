import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';
import {
  buildModelScopePublicUrl,
  epochToIsoString,
  requestModelScopeWithFallback,
} from './modelscope-client';

export const MODELSCOPE_MODELS_PATH = '/api/v1/dolphin/models';

export interface ModelScopeModelRecord {
  id: string;
  path: string;
  name: string;
  chineseName?: string;
  description?: string;
  stars: number;
  downloads: number;
  license?: string;
  tasks: string[];
  createdAt?: string;
  lastUpdatedAt?: string;
  url: string;
}

function toSafeNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return 0;
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

export function parseModelScopeModelsJson(jsonText: string): ModelScopeModelRecord[] {
  const parsed = JSON.parse(jsonText) as {
    Data?: {
      Model?: { Models?: unknown[] };
      Models?: unknown[];
    };
  };
  const rawModels = parsed?.Data?.Model?.Models ?? parsed?.Data?.Models;
  if (!Array.isArray(rawModels)) {
    throw new Error('ModelScope Models payload missing Data.Model.Models array');
  }

  const results: ModelScopeModelRecord[] = [];
  for (const entry of rawModels as Array<Record<string, unknown>>) {
    const ownerPath = typeof entry?.Path === 'string' ? entry.Path.trim() : '';
    const name = typeof entry?.Name === 'string' ? entry.Name.trim() : '';
    if (!ownerPath || !name) continue;

    const fullId = `${ownerPath}/${name}`;
    const chineseName =
      typeof entry.ChineseName === 'string' && entry.ChineseName.trim()
        ? entry.ChineseName.trim()
        : undefined;
    const description =
      typeof entry.Description === 'string' && entry.Description.trim()
        ? entry.Description.replace(/\s+/g, ' ').trim()
        : undefined;
    const license =
      typeof entry.License === 'string' && entry.License.trim() ? entry.License.trim() : undefined;
    const tasks: string[] = [];
    if (Array.isArray(entry.Tasks)) {
      for (const task of entry.Tasks as Array<Record<string, unknown>>) {
        const tName = typeof task?.Name === 'string' ? task.Name.trim() : '';
        if (tName) tasks.push(tName);
      }
    }
    const createdAt = epochToIsoString(entry.CreatedTime);
    const lastUpdatedAt = epochToIsoString(entry.LastUpdatedTime);

    results.push({
      id: fullId,
      path: ownerPath,
      name,
      ...(chineseName ? { chineseName } : {}),
      ...(description ? { description } : {}),
      stars: toSafeNumber(entry.Stars),
      downloads: toSafeNumber(entry.Downloads),
      ...(license ? { license } : {}),
      tasks,
      ...(createdAt ? { createdAt } : {}),
      ...(lastUpdatedAt ? { lastUpdatedAt } : {}),
      url: buildModelScopePublicUrl('models', fullId),
    });
  }

  return results;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export const modelScopeModelsAdapter: SourceAdapter = {
  id: 'modelscope_models',
  name: '魔搭 ModelScope Models',
  section: 'models-benchmarks',
  timeoutMs: 30_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.modelscope_models;
    const quota = sourceCfg?.daily_quota ?? 20;
    const nowIso = ctx.clock.now().toISOString();

    const { response } = await requestModelScopeWithFallback(
      ctx.httpClient,
      MODELSCOPE_MODELS_PATH,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          PageSize: 30,
          PageNumber: 1,
          SortBy: 'Default',
          Target: '',
          SingleCriterion: [],
        }),
      },
    );

    const models = parseModelScopeModelsJson(response.text);
    const items: RawSourceItem[] = [];

    for (const model of models.slice(0, quota)) {
      const useDownloads = model.stars === 0 && model.downloads > 0;
      const metricKind = useDownloads ? 'downloads' : 'stars';
      const metricValue = useDownloads ? model.downloads : model.stars;
      const unitLabel = useDownloads ? '下载' : '★';
      const publishedAt = model.createdAt ?? model.lastUpdatedAt ?? nowIso;
      const publishedAtIsEstimated = !model.createdAt && !model.lastUpdatedAt;

      const summaryParts = [
        model.description ?? '',
        model.tasks.length > 0 ? `Tasks: ${model.tasks.join(', ')}` : '',
        model.license ? `License: ${model.license}` : '',
        model.downloads > 0 ? `Downloads: ${formatNumber(model.downloads)}` : '',
      ].filter(Boolean);

      const titleZh =
        model.chineseName && hasCjk(model.chineseName)
          ? model.chineseName.includes(model.name)
            ? model.chineseName
            : `${model.id}：${model.chineseName}`
          : undefined;

      items.push({
        canonicalId: `model:ms:${model.id}`,
        section: 'models-benchmarks',
        sourceId: 'modelscope_models',
        sourceLabel: '魔搭 ModelScope',
        titleEn: model.tasks[0] ? `${model.id} (${model.tasks[0]})` : model.id,
        ...(titleZh ? { titleZh } : {}),
        rawSummaryEn: summaryParts.join(' | ') || `Trending ModelScope model ${model.id}`,
        url: model.url,
        publishedAt,
        ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
        metricKind,
        metricValue,
        nativeDelta24h: 0,
        unitLabel,
        sourceEntry: {
          label: '魔搭',
          value: useDownloads ? `${formatNumber(model.downloads)} 下载` : `${formatNumber(model.stars)}★`,
          ...(model.downloads > 0 && !useDownloads
            ? { delta: `${formatNumber(model.downloads)} 下载` }
            : {}),
          url: model.url,
          raw_value: metricValue,
        },
      });
    }

    return items;
  },
};
