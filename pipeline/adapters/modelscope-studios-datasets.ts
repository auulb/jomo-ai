import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';
import {
  buildModelScopePublicUrl,
  epochToIsoString,
  requestModelScopeWithFallback,
} from './modelscope-client';

export const MODELSCOPE_STUDIO_RANKS_PATH = '/api/v1/studios/ranks/monthly?type=app&limit=10';
export const MODELSCOPE_STUDIOS_PATH = '/api/v1/dolphin/studios';
export const MODELSCOPE_DATASETS_PATH = '/api/v1/dolphin/datasets?PageSize=30&PageNumber=1&Target=';

export interface ModelScopeStudioRankRecord {
  rankNo: number;
  period?: string;
  subject: string;
  chineseName?: string;
  score: number;
  stars: number;
  visits: number;
  createdAt?: string;
  url: string;
}

export interface ModelScopeStudioRecord {
  id: string;
  path: string;
  name: string;
  chineseName?: string;
  description?: string;
  stars: number;
  visits: number;
  uniqueVisitors: number;
  createdAt?: string;
  lastUpdatedAt?: string;
  url: string;
}

export interface ModelScopeDatasetRecord {
  id: string;
  namespace: string;
  name: string;
  chineseName?: string;
  description?: string;
  likes: number;
  downloads: number;
  license?: string;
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

export function parseModelScopeStudioRanksJson(jsonText: string): ModelScopeStudioRankRecord[] {
  const parsed = JSON.parse(jsonText) as { Data?: unknown };
  if (!Array.isArray(parsed?.Data)) {
    throw new Error('ModelScope Studio Ranks payload missing Data array');
  }

  const results: ModelScopeStudioRankRecord[] = [];
  for (const entry of parsed.Data as Array<Record<string, unknown>>) {
    const subject = typeof entry?.Subject === 'string' ? entry.Subject.trim() : '';
    if (!subject || !subject.includes('/')) continue;

    const chineseName =
      typeof entry.ChineseName === 'string' && entry.ChineseName.trim()
        ? entry.ChineseName.trim()
        : undefined;
    const period =
      typeof entry.Period === 'string' && entry.Period.trim() ? entry.Period.trim() : undefined;
    const createdAt = epochToIsoString(entry.GmtCreated);

    results.push({
      rankNo: toSafeNumber(entry.RankNo),
      ...(period ? { period } : {}),
      subject,
      ...(chineseName ? { chineseName } : {}),
      score: toSafeNumber(entry.Score),
      stars: toSafeNumber(entry.Stars),
      visits: toSafeNumber(entry.Visits),
      ...(createdAt ? { createdAt } : {}),
      url: buildModelScopePublicUrl('studios', subject),
    });
  }

  return results;
}

export function parseModelScopeStudiosJson(jsonText: string): ModelScopeStudioRecord[] {
  const parsed = JSON.parse(jsonText) as { Data?: { Studios?: unknown } };
  if (!Array.isArray(parsed?.Data?.Studios)) {
    throw new Error('ModelScope Studios payload missing Data.Studios array');
  }

  const results: ModelScopeStudioRecord[] = [];
  for (const entry of parsed.Data.Studios as Array<Record<string, unknown>>) {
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
    const createdAt = epochToIsoString(entry.CreatedTime);
    const lastUpdatedAt = epochToIsoString(entry.LastUpdatedTime);

    results.push({
      id: fullId,
      path: ownerPath,
      name,
      ...(chineseName ? { chineseName } : {}),
      ...(description ? { description } : {}),
      stars: toSafeNumber(entry.Stars),
      visits: toSafeNumber(entry.Visits),
      uniqueVisitors: toSafeNumber(entry.UniqueVisitors),
      ...(createdAt ? { createdAt } : {}),
      ...(lastUpdatedAt ? { lastUpdatedAt } : {}),
      url: buildModelScopePublicUrl('studios', fullId),
    });
  }

  return results;
}

export function parseModelScopeDatasetsJson(jsonText: string): ModelScopeDatasetRecord[] {
  const parsed = JSON.parse(jsonText) as { Data?: unknown };
  if (!Array.isArray(parsed?.Data)) {
    throw new Error('ModelScope Datasets payload missing Data array');
  }

  const results: ModelScopeDatasetRecord[] = [];
  for (const entry of parsed.Data as Array<Record<string, unknown>>) {
    const namespace = typeof entry?.Namespace === 'string' ? entry.Namespace.trim() : '';
    const name = typeof entry?.Name === 'string' ? entry.Name.trim() : '';
    if (!namespace || !name) continue;

    const fullId = `${namespace}/${name}`;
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
    const createdAt = epochToIsoString(entry.GmtCreate);
    const lastUpdatedAt = epochToIsoString(entry.GmtModified);

    results.push({
      id: fullId,
      namespace,
      name,
      ...(chineseName ? { chineseName } : {}),
      ...(description ? { description } : {}),
      likes: toSafeNumber(entry.Likes),
      downloads: toSafeNumber(entry.Downloads),
      ...(license ? { license } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(lastUpdatedAt ? { lastUpdatedAt } : {}),
      url: buildModelScopePublicUrl('datasets', fullId),
    });
  }

  return results;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export const modelScopeStudiosDatasetsAdapter: SourceAdapter = {
  id: 'modelscope_studios_datasets',
  name: '魔搭创空间 & 数据集',
  section: 'spaces-datasets',
  timeoutMs: 40_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.modelscope_studios_datasets;
    const quota = sourceCfg?.daily_quota ?? 20;
    const studioQuota = Math.max(1, Math.ceil(quota * 0.6));
    const nowIso = ctx.clock.now().toISOString();

    const errors: string[] = [];
    let studioRanks: ModelScopeStudioRankRecord[] = [];
    let studiosList: ModelScopeStudioRecord[] = [];
    let datasets: ModelScopeDatasetRecord[] = [];

    try {
      const { response } = await requestModelScopeWithFallback(
        ctx.httpClient,
        MODELSCOPE_STUDIO_RANKS_PATH,
        { method: 'GET' },
      );
      studioRanks = parseModelScopeStudioRanksJson(response.text);
    } catch (err) {
      errors.push(`Studios Ranks: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const { response } = await requestModelScopeWithFallback(
        ctx.httpClient,
        MODELSCOPE_STUDIOS_PATH,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            PageSize: 30,
            PageNumber: 1,
            SortBy: 'Default',
            Criterion: [
              {
                category: 'create_type',
                predicate: 'contains',
                values: ['interactive', 'programmatic'],
              },
            ],
          }),
        },
      );
      studiosList = parseModelScopeStudiosJson(response.text);
    } catch (err) {
      errors.push(`Studios List: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const { response } = await requestModelScopeWithFallback(
        ctx.httpClient,
        MODELSCOPE_DATASETS_PATH,
        { method: 'GET' },
      );
      datasets = parseModelScopeDatasetsJson(response.text);
    } catch (err) {
      errors.push(`Datasets: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (
      studioRanks.length === 0 &&
      studiosList.length === 0 &&
      datasets.length === 0 &&
      errors.length === 3
    ) {
      throw new Error(`ModelScope Studios & Datasets failed: ${errors.join('; ')}`);
    }

    // Merge studio ranks and studios list keyed by normalized subject/id
    interface CombinedStudio {
      id: string;
      chineseName?: string;
      description?: string;
      stars: number;
      visits: number;
      rankNo?: number;
      createdAt?: string;
      lastUpdatedAt?: string;
      url: string;
    }

    const combinedStudios = new Map<string, CombinedStudio>();
    for (const rank of studioRanks) {
      combinedStudios.set(rank.subject.toLowerCase(), {
        id: rank.subject,
        ...(rank.chineseName ? { chineseName: rank.chineseName } : {}),
        stars: rank.stars,
        visits: rank.visits,
        rankNo: rank.rankNo,
        ...(rank.createdAt ? { createdAt: rank.createdAt } : {}),
        url: rank.url,
      });
    }
    for (const studio of studiosList) {
      const key = studio.id.toLowerCase();
      const existing = combinedStudios.get(key);
      if (existing) {
        existing.stars = Math.max(existing.stars, studio.stars);
        existing.visits = Math.max(existing.visits, studio.visits);
        if (!existing.description && studio.description) existing.description = studio.description;
        if (!existing.chineseName && studio.chineseName) existing.chineseName = studio.chineseName;
        if (!existing.createdAt && studio.createdAt) existing.createdAt = studio.createdAt;
        if (!existing.lastUpdatedAt && studio.lastUpdatedAt) {
          existing.lastUpdatedAt = studio.lastUpdatedAt;
        }
      } else {
        combinedStudios.set(key, {
          id: studio.id,
          ...(studio.chineseName ? { chineseName: studio.chineseName } : {}),
          ...(studio.description ? { description: studio.description } : {}),
          stars: studio.stars,
          visits: studio.visits,
          ...(studio.createdAt ? { createdAt: studio.createdAt } : {}),
          ...(studio.lastUpdatedAt ? { lastUpdatedAt: studio.lastUpdatedAt } : {}),
          url: studio.url,
        });
      }
    }

    const studioItems: RawSourceItem[] = [...combinedStudios.values()]
      .slice(0, studioQuota)
      .map((studio) => {
        const publishedAt = studio.createdAt ?? studio.lastUpdatedAt ?? nowIso;
        const publishedAtIsEstimated = !studio.createdAt && !studio.lastUpdatedAt;
        const titleZh =
          studio.chineseName && hasCjk(studio.chineseName)
            ? `${studio.id}：${studio.chineseName}`
            : undefined;
        const summaryParts = [
          studio.description ?? '',
          studio.rankNo ? `ModelScope Monthly Rank #${studio.rankNo}` : '',
          studio.visits > 0 ? `Visits: ${formatNumber(studio.visits)}` : '',
        ].filter(Boolean);

        return {
          canonicalId: `space:ms:${studio.id}`,
          section: 'spaces-datasets',
          sourceId: 'modelscope_studios_datasets',
          sourceLabel: '魔搭创空间',
          titleEn: studio.id,
          ...(titleZh ? { titleZh } : {}),
          rawSummaryEn: summaryParts.join(' | ') || `Trending ModelScope Studio ${studio.id}`,
          url: studio.url,
          publishedAt,
          ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
          metricKind: 'stars',
          metricValue: studio.stars,
          nativeDelta24h: 0,
          unitLabel: '★',
          badge: studio.rankNo ? `月榜 #${studio.rankNo}` : '创空间',
          sourceEntry: {
            label: '魔搭创空间',
            value: `${formatNumber(studio.stars)}★`,
            ...(studio.visits > 0 ? { delta: `${formatNumber(studio.visits)} 访问` } : {}),
            url: studio.url,
            raw_value: studio.stars,
          },
        };
      });

    const datasetQuota = Math.max(1, quota - studioItems.length);
    const datasetItems: RawSourceItem[] = datasets.slice(0, datasetQuota).map((ds) => {
      const useDownloads = ds.likes === 0 && ds.downloads > 0;
      const metricKind = useDownloads ? 'downloads' : 'likes';
      const metricValue = useDownloads ? ds.downloads : ds.likes;
      const unitLabel = useDownloads ? '下载' : '♥';
      const publishedAt = ds.createdAt ?? ds.lastUpdatedAt ?? nowIso;
      const publishedAtIsEstimated = !ds.createdAt && !ds.lastUpdatedAt;
      const titleZh =
        ds.chineseName && hasCjk(ds.chineseName) ? `${ds.id}：${ds.chineseName}` : undefined;
      const summaryParts = [
        ds.description ?? '',
        ds.license ? `License: ${ds.license}` : '',
        ds.downloads > 0 ? `Downloads: ${formatNumber(ds.downloads)}` : '',
      ].filter(Boolean);

      return {
        canonicalId: `dataset:ms:${ds.id}`,
        section: 'spaces-datasets',
        sourceId: 'modelscope_studios_datasets',
        sourceLabel: '魔搭数据集',
        titleEn: ds.id,
        ...(titleZh ? { titleZh } : {}),
        rawSummaryEn: summaryParts.join(' | ') || `Trending ModelScope Dataset ${ds.id}`,
        url: ds.url,
        publishedAt,
        ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
        metricKind,
        metricValue,
        nativeDelta24h: 0,
        unitLabel,
        badge: '数据集',
        sourceEntry: {
          label: '魔搭数据集',
          value: useDownloads ? `${formatNumber(ds.downloads)} 下载` : `${formatNumber(ds.likes)}♥`,
          ...(ds.downloads > 0 && !useDownloads ? { delta: `${formatNumber(ds.downloads)} 下载` } : {}),
          url: ds.url,
          raw_value: metricValue,
        },
      };
    });

    return [...studioItems, ...datasetItems].slice(0, quota);
  },
};
