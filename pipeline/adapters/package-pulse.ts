import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

const DEFAULT_HEADERS = {
  'User-Agent': 'JOMO-AI-Tracker/1.0 (+https://github.com/auulb/jomo-ai)',
  Accept: 'application/json',
};

export interface PyPiRecentDownloads {
  packageName: string;
  lastDay: number;
  lastWeek: number;
  lastMonth: number;
}

export interface NpmDailyDownloads {
  packageName: string;
  downloads: number;
}

export function parsePyPiStatsPayload(jsonText: string): PyPiRecentDownloads | null {
  const parsed = JSON.parse(jsonText) as {
    package?: unknown;
    data?: { last_day?: unknown; last_week?: unknown; last_month?: unknown };
  };
  if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
    return null;
  }

  const packageName = typeof parsed.package === 'string' ? parsed.package.trim() : '';
  const lastDay =
    typeof parsed.data.last_day === 'number' && Number.isFinite(parsed.data.last_day)
      ? Math.max(0, parsed.data.last_day)
      : 0;
  const lastWeek =
    typeof parsed.data.last_week === 'number' && Number.isFinite(parsed.data.last_week)
      ? Math.max(0, parsed.data.last_week)
      : 0;
  const lastMonth =
    typeof parsed.data.last_month === 'number' && Number.isFinite(parsed.data.last_month)
      ? Math.max(0, parsed.data.last_month)
      : 0;

  if (!packageName && lastDay === 0 && lastWeek === 0 && lastMonth === 0) {
    return null;
  }

  return { packageName, lastDay, lastWeek, lastMonth };
}

export function parseNpmDownloadsPayload(jsonText: string): NpmDailyDownloads | null {
  const parsed = JSON.parse(jsonText) as {
    package?: unknown;
    downloads?: unknown;
  };
  if (!parsed || typeof parsed !== 'object') return null;

  const packageName = typeof parsed.package === 'string' ? parsed.package.trim() : '';
  const downloads =
    typeof parsed.downloads === 'number' && Number.isFinite(parsed.downloads)
      ? Math.max(0, parsed.downloads)
      : -1;

  if (downloads < 0) return null;
  return { packageName, downloads };
}

function computePyPiFallbackGrowthPct(stats: PyPiRecentDownloads): number | undefined {
  if (stats.lastWeek <= 0 || stats.lastMonth <= 0) return undefined;
  const weekDailyAvg = stats.lastWeek / 7;
  const monthDailyAvg = stats.lastMonth / 30;
  if (monthDailyAvg <= 0) return undefined;
  return Math.round(((weekDailyAvg - monthDailyAvg) / monthDailyAvg) * 1000) / 10;
}

function buildNpmEndpoint(pkgName: string): string {
  // npm Downloads API accepts scoped packages as `@scope/name` directly
  const encodedPath = pkgName.startsWith('@') ? pkgName : encodeURIComponent(pkgName);
  return `https://api.npmjs.org/downloads/point/last-day/${encodedPath}`;
}

export const packagePulseAdapter: SourceAdapter = {
  id: 'package_pulse',
  name: 'PyPI & npm Package Pulse',
  section: 'package-pulse',
  timeoutMs: 60_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const pypiList = ctx.sourcesConfig.package_pulse.pypi;
    const npmList = ctx.sourcesConfig.package_pulse.npm;
    const nowIso = ctx.clock.now().toISOString();

    const items: RawSourceItem[] = [];
    let attempted = 0;
    let succeeded = 0;
    let lastError: Error | null = null;

    // 1. PyPIStats (10 core Python AI packages)
    for (const pkg of pypiList) {
      attempted += 1;
      try {
        const res = await ctx.httpClient.request({
          url: `https://pypistats.org/api/packages/${encodeURIComponent(pkg.name)}/recent`,
          method: 'GET',
          headers: DEFAULT_HEADERS,
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          lastError = new Error(`PyPIStats HTTP ${res.status} for ${pkg.name}`);
          continue;
        }
        const parsed = parsePyPiStatsPayload(res.text);
        if (!parsed) {
          lastError = new Error(`PyPIStats invalid payload for ${pkg.name}`);
          continue;
        }
        succeeded += 1;

        const dailyDownloads =
          parsed.lastDay > 0 ? parsed.lastDay : Math.round(parsed.lastWeek / 7);
        const fallbackGrowthPct = computePyPiFallbackGrowthPct(parsed);

        items.push({
          canonicalId: `pkg:pypi:${pkg.name.toLowerCase()}`,
          section: 'package-pulse',
          sourceId: 'package_pulse',
          sourceLabel: 'PyPI',
          titleEn: pkg.name,
          rawSummaryEn: pkg.desc_zh,
          url: pkg.url,
          publishedAt: nowIso,
          metricKind: 'downloads',
          metricValue: dailyDownloads,
          nativeDelta24h: dailyDownloads,
          unitLabel: '/d',
          sourceEntry: {
            label: 'PyPI',
            value: `${dailyDownloads.toLocaleString('en-US')}/d`,
            url: pkg.url,
            raw_value: dailyDownloads,
          },
          packagePulse: {
            registry: 'pypi',
            name: pkg.name,
            descZh: pkg.desc_zh,
            dailyDownloads,
            ...(fallbackGrowthPct !== undefined ? { fallbackGrowthPct } : {}),
          },
        });
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    // 2. npm Downloads API (6 core JS/TS AI packages)
    for (const pkg of npmList) {
      attempted += 1;
      try {
        const res = await ctx.httpClient.request({
          url: buildNpmEndpoint(pkg.name),
          method: 'GET',
          headers: DEFAULT_HEADERS,
          timeoutMs: 15_000,
        });
        if (!res.ok) {
          lastError = new Error(`npm Downloads HTTP ${res.status} for ${pkg.name}`);
          continue;
        }
        const parsed = parseNpmDownloadsPayload(res.text);
        if (!parsed) {
          lastError = new Error(`npm Downloads invalid payload for ${pkg.name}`);
          continue;
        }
        succeeded += 1;

        items.push({
          canonicalId: `pkg:npm:${pkg.name.toLowerCase()}`,
          section: 'package-pulse',
          sourceId: 'package_pulse',
          sourceLabel: 'npm',
          titleEn: pkg.name,
          rawSummaryEn: pkg.desc_zh,
          url: pkg.url,
          publishedAt: nowIso,
          metricKind: 'downloads',
          metricValue: parsed.downloads,
          nativeDelta24h: parsed.downloads,
          unitLabel: '/d',
          sourceEntry: {
            label: 'npm',
            value: `${parsed.downloads.toLocaleString('en-US')}/d`,
            url: pkg.url,
            raw_value: parsed.downloads,
          },
          packagePulse: {
            registry: 'npm',
            name: pkg.name,
            descZh: pkg.desc_zh,
            dailyDownloads: parsed.downloads,
          },
        });
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (attempted > 0 && succeeded === 0) {
      throw lastError ?? new Error('package_pulse failed across all packages');
    }

    return items;
  },
};
