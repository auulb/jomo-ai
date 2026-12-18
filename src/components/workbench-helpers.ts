import { getWebsiteSourceLabel, type Edition, type EditionIndex, type MonthIndexEntry, type Signal } from '@shared/index';
import type { PackageArchiveMonth } from './PackagePulseView';

export type ThemeMode = 'light' | 'dark';

export interface KpiCardItem {
  label: string;
  value: string;
  sub: string;
  tone: string;
  healthDot: boolean;
  healthWarn: boolean;
}

export interface BuildWorkbenchKpisParams {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  edition: Edition | null;
  activeEdition: Edition;
  basePath: string;
  latestMonth: string;
  prevMonth: string;
  isDiscover: boolean;
  isPackagePulse: boolean;
  isArchiveMode: boolean;
  isEmptyPreviousState: boolean;
  isHistoricalView: boolean;
  loadingEdition: boolean;
  activeSectionName: string;
  availableMonths: readonly MonthIndexEntry[];
  earliestMonth: string | null;
  archiveTotalItems: number;
  visibleCount: number;
  websiteSourceCount: number;
}

export function buildWorkbenchKpis(params: BuildWorkbenchKpisParams): KpiCardItem[] {
  const {
    initialIndex,
    initialEdition,
    edition,
    activeEdition,
    basePath,
    latestMonth,
    prevMonth,
    isPackagePulse,
    isArchiveMode,
    isEmptyPreviousState,
    isHistoricalView,
    loadingEdition,
    activeSectionName,
    availableMonths,
    earliestMonth,
    archiveTotalItems,
    visibleCount,
    websiteSourceCount,
  } = params;

  const healthyCount =
    initialIndex.health_summary?.ok_count ?? initialIndex.source_health.filter((h) => h.ok).length;
  const degradedCount =
    initialIndex.health_summary?.degraded_count ??
    initialIndex.source_health.filter((h) => h.status === 'degraded').length;
  const failedCount =
    initialIndex.health_summary?.failed_count ??
    initialIndex.source_health.filter((h) => !h.ok).length;
  const totalSourceCount =
    initialIndex.health_summary?.total_count ?? initialIndex.source_health.length;
  const hasHealthWarning = failedCount > 0 || degradedCount > 0 || healthyCount < totalSourceCount;

  const kpiHealthyCount =
    isHistoricalView && edition ? edition.meta.stats.healthy_sources : healthyCount;
  const kpiTotalSources =
    isHistoricalView && edition ? edition.meta.stats.total_sources : totalSourceCount;
  const kpiHasHealthWarning = isHistoricalView
    ? kpiHealthyCount < kpiTotalSources
    : hasHealthWarning;

  if (isArchiveMode) {
    const archiveMonthCount = availableMonths.length;
    const archiveTimeSpan =
      archiveMonthCount === 0
        ? '暂无归档'
        : archiveMonthCount === 1
          ? availableMonths[0]!.period
          : `${availableMonths[archiveMonthCount - 1]!.period} — ${availableMonths[0]!.period}`;

    return [
      {
        label: '已归档月份',
        value: `${archiveMonthCount} 个月`,
        sub: `${activeSectionName} · 自动跳过未采集月份`,
        tone: 'accent',
        healthDot: false,
        healthWarn: false,
      },
      {
        label: '跨月收录总数',
        value: `${archiveTotalItems}`,
        sub: isPackagePulse
          ? '涵盖 PyPI & npm 核心包月度脉搏'
          : `当前筛选展示 ${visibleCount} 条`,
        tone: 'teal',
        healthDot: false,
        healthWarn: false,
      },
      {
        label: '归档时间跨度',
        value: archiveTimeSpan,
        sub: earliestMonth ? `最早收录于 ${earliestMonth}` : '暂无历史归档记录',
        tone: 'amber',
        healthDot: false,
        healthWarn: false,
      },
      isPackagePulse
        ? {
            label: '覆盖正常数据源',
            value: `${healthyCount} / ${totalSourceCount}`,
            sub: hasHealthWarning ? '部分源异常已隔离' : '全部启用源健康',
            tone: hasHealthWarning ? 'amber' : 'accent',
            healthDot: true,
            healthWarn: hasHealthWarning,
          }
        : {
            label: '覆盖来源网站',
            value: `${websiteSourceCount}`,
            sub: `实时源健康 ${healthyCount} / ${totalSourceCount}`,
            tone: hasHealthWarning ? 'amber' : 'accent',
            healthDot: true,
            healthWarn: hasHealthWarning,
          },
    ];
  }

  if (isEmptyPreviousState) {
    return [
      {
        label: '当期收录去重',
        value: '0',
        sub: `${prevMonth} · 本栏暂无历史记录`,
        tone: 'accent',
        healthDot: false,
        healthWarn: false,
      },
      {
        label: '最早收录月份',
        value: earliestMonth ?? latestMonth,
        sub: `${activeSectionName} · 自该月起开始收录`,
        tone: 'teal',
        healthDot: false,
        healthWarn: false,
      },
      {
        label: '覆盖正常数据源',
        value: `${healthyCount} / ${totalSourceCount}`,
        sub: hasHealthWarning ? '部分源异常已隔离' : '全部启用源健康',
        tone: hasHealthWarning ? 'amber' : 'accent',
        healthDot: true,
        healthWarn: hasHealthWarning,
      },
      {
        label: '最近更新时间',
        value: initialEdition.generated_at.slice(5, 16).replace('T', ' '),
        sub: `北京时间 · 同源路径 ${buildEditionUrl(basePath, 'editions/')}`,
        tone: 'amber',
        healthDot: false,
        healthWarn: false,
      },
    ];
  }

  return [
    {
      label: '当期收录去重',
      value: `${activeEdition.meta.stats.total_signals}`,
      sub: `${activeEdition.period}${activeEdition.frozen ? ' · 已冻结' : ' · 当月实时'}`,
      tone: 'accent',
      healthDot: false,
      healthWarn: false,
    },
    {
      label: '覆盖来源网站',
      value: `${activeEdition.meta.stats.covered_sources}`,
      sub: '按网站真实原生指标 · 无合成评分',
      tone: 'teal',
      healthDot: false,
      healthWarn: false,
    },
    {
      label: isHistoricalView ? '当期覆盖数据源' : '覆盖正常数据源',
      value: `${kpiHealthyCount} / ${kpiTotalSources}`,
      sub: isHistoricalView
        ? '历史归档快照统计'
        : kpiHasHealthWarning
          ? '部分源异常已隔离'
          : '全部启用源健康',
      tone: kpiHasHealthWarning ? 'amber' : 'accent',
      healthDot: true,
      healthWarn: kpiHasHealthWarning,
    },
    {
      label: '最近更新时间',
      value: loadingEdition
        ? '加载中…'
        : activeEdition.generated_at.slice(5, 16).replace('T', ' '),
      sub: `北京时间 · 同源路径 ${buildEditionUrl(basePath, 'editions/')}`,
      tone: 'amber',
      healthDot: false,
      healthWarn: false,
    },
  ];
}

export function buildPackageArchiveMonths(
  availableMonths: readonly MonthIndexEntry[],
  editionsByPeriod: Readonly<Record<string, Edition>>,
): PackageArchiveMonth[] {
  const list: PackageArchiveMonth[] = [];
  for (const monthEntry of availableMonths) {
    const ed = editionsByPeriod[monthEntry.period];
    if (!ed) continue;
    const totalCount = ed.packages.pypi.length + ed.packages.npm.length;
    if (totalCount === 0) continue;
    list.push({
      period: monthEntry.period,
      label: monthEntry.label,
      frozen: ed.frozen,
      totalCount,
      packages: ed.packages,
    });
  }
  return list;
}

export function detectInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('jomo-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Fallback to light mode when storage/matchMedia unavailable
  }
  return 'light';
}

export function truncateEnglishSnippet(text: string | undefined, maxLen = 140): string {
  if (!text) return '';
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const boundary = lastSpace >= Math.floor(maxLen * 0.65) ? cut.slice(0, lastSpace) : cut;
  return `${boundary.trimEnd()}…`;
}

export function buildEditionUrl(basePath: string, relPath: string): string {
  const cleanBase = basePath.replace(/\/+$/, '');
  const cleanRel = relPath.replace(/^\/+/, '');
  return `${cleanBase}/${cleanRel}`;
}

export function buildHomeUrl(basePath: string): string {
  const cleanBase = basePath.replace(/\/+$/, '');
  return cleanBase ? `${cleanBase}/` : '/';
}

export function resolveCoSourceUrl(sig: Signal, coBadge: string): string {
  const direct = sig.sources[coBadge];
  if (direct?.url) return direct.url;

  const lower = coBadge.toLowerCase();
  const entries = Object.entries(sig.sources);
  const findByKeys = (keys: readonly string[]): string | undefined => {
    for (const [key, entry] of entries) {
      if (keys.includes(key.toLowerCase()) && entry.url) return entry.url;
    }
    return undefined;
  };

  if (lower.startsWith('hn')) {
    const url = findByKeys(['hacker_news', 'hn']);
    if (url) return url;
  } else if (lower.startsWith('lobste.rs')) {
    const url = findByKeys(['lobsters']);
    if (url) return url;
  } else if (lower.startsWith('alphaxiv')) {
    const url = findByKeys(['alphaxiv']);
    if (url) return url;
  } else if (lower.startsWith('hf papers')) {
    const url = findByKeys(['hf_daily_papers', 'huggingface_papers']);
    if (url) return url;
  } else if (lower.startsWith('huggingface')) {
    const url = findByKeys(['huggingface_models', 'hf_daily_papers', 'hf_spaces', 'hf_datasets']);
    if (url) return url;
  } else if (lower.startsWith('arxiv')) {
    const url = findByKeys(['arxiv_rss', 'arxiv']);
    if (url) return url;
  }

  for (const [, entry] of entries) {
    if (entry.url && entry.label && lower.startsWith(entry.label.toLowerCase())) {
      return entry.url;
    }
  }
  return sig.url;
}

export function coBadgeMatchesSource(coBadge: string, sourceId: string): boolean {
  const lower = coBadge.toLowerCase();
  const labelLower = getWebsiteSourceLabel(sourceId).toLowerCase();
  if (lower.startsWith(labelLower)) return true;
  if (
    sourceId === 'hf_daily_papers' &&
    (lower.startsWith('hf papers') || lower.startsWith('hf daily'))
  ) {
    return true;
  }
  if (sourceId === 'huggingface_models' && lower.startsWith('huggingface')) {
    return true;
  }
  if (sourceId === 'hacker_news' && lower.startsWith('hn')) {
    return true;
  }
  return false;
}

export function matchesSearchQuery(sig: Signal, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const sourceLabels = Object.values(sig.sources).map((entry) => entry.label);
  const haystack = [
    sig.title_zh,
    sig.title_en,
    sig.summary_zh ?? '',
    sig.raw_summary_en ?? '',
    sig.primary_metric.source,
    ...sourceLabels,
    ...sig.co_sources,
    ...sig.tags,
  ]
    .join(' ')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function metricValueClass(tone: 'delta' | 'observed' | 'total' | 'event'): string {
  if (tone === 'event') return 'delta-val delta-val--event';
  if (tone === 'total') return 'delta-val delta-val--total';
  if (tone === 'observed') return 'delta-val delta-val--observed';
  return 'delta-val';
}
