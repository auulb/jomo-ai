import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CONTROLLED_TAGS,
  REPO_URL,
  SECTIONS,
  SECTION_MAP,
  validateEdition,
  type ControlledTag,
  type Edition,
  type EditionIndex,
  type EditionType,
  type MonthIndexEntry,
  type SectionId,
  type Signal,
} from '@shared/index';
import { MoonIcon, SearchIcon, SunIcon } from './Icons';

export interface WorkbenchProps {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  basePath: string;
}

type ThemeMode = 'light' | 'dark';
type SortMode = 'score' | 'delta' | 'recent';

function sortSignals(signals: readonly Signal[], sortBy: SortMode, mode: EditionType): Signal[] {
  const copy = [...signals];
  if (sortBy === 'delta') {
    copy.sort((a, b) => {
      const da = mode === 'daily' ? a.primary_metric.delta_24h : a.primary_metric.delta_month;
      const db = mode === 'daily' ? b.primary_metric.delta_24h : b.primary_metric.delta_month;
      return db - da || b.jomo_score - a.jomo_score;
    });
  } else if (sortBy === 'recent') {
    copy.sort((a, b) => {
      const ta = Date.parse(a.published_at);
      const tb = Date.parse(b.published_at);
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb !== ta) {
        return tb - ta;
      }
      return b.published_at.localeCompare(a.published_at) || b.jomo_score - a.jomo_score;
    });
  } else {
    copy.sort((a, b) => b.jomo_score - a.jomo_score);
  }
  return copy;
}

function formatNum(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  return value.toLocaleString('en-US');
}

function formatPrimaryDelta(sig: Signal, mode: EditionType) {
  const m = sig.primary_metric;
  if (m.kind === 'release' || m.kind === 'benchmark' || m.kind === 'post' || m.kind === 'event') {
    return {
      main: m.badge || m.source,
      sub: m.source,
      interval: m.badge || m.source,
      isEvent: true,
    };
  }
  const deltaVal = mode === 'daily' ? m.delta_24h : m.delta_month;
  const prefix = deltaVal > 0 ? '+' : '';
  const main = `${prefix}${formatNum(deltaVal)}${m.unit_label}`;
  const interval = `${formatNum(m.baseline)} → ${formatNum(m.current)}${m.unit_label}`;
  const sub = mode === 'monthly' ? interval : `累计 ${formatNum(m.current)}${m.unit_label}`;
  return { main, sub, interval, isEvent: false };
}

function detectInitialTheme(): ThemeMode {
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

function truncateEnglishSnippet(text: string | undefined, maxLen = 140): string {
  if (!text) return '';
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const boundary = lastSpace >= Math.floor(maxLen * 0.65) ? cut.slice(0, lastSpace) : cut;
  return `${boundary.trimEnd()}…`;
}

function buildEditionUrl(basePath: string, relPath: string): string {
  const cleanBase = basePath.replace(/\/+$/, '');
  const cleanRel = relPath.replace(/^\/+/, '');
  return `${cleanBase}/${cleanRel}`;
}

function buildHomeUrl(basePath: string): string {
  const cleanBase = basePath.replace(/\/+$/, '');
  return cleanBase ? `${cleanBase}/` : '/';
}

function resolveCoSourceUrl(sig: Signal, coBadge: string): string {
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

function groupMonthsByYear(
  months: readonly MonthIndexEntry[],
): Array<{ year: string; items: MonthIndexEntry[] }> {
  const grouped = new Map<string, MonthIndexEntry[]>();
  for (const entry of months) {
    const year = entry.period.slice(0, 4);
    const bucket = grouped.get(year);
    if (bucket) {
      bucket.push(entry);
    } else {
      grouped.set(year, [entry]);
    }
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([year, items]) => ({ year, items }));
}

function matchesSearchQuery(sig: Signal, query: string): boolean {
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

export function Workbench({ initialIndex, initialEdition, basePath }: WorkbenchProps) {
  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const [mode, setMode] = useState<EditionType>(initialEdition.type);
  const [selectedMonth, setSelectedMonth] = useState<string>(
    initialEdition.type === 'monthly' ? initialEdition.period : initialIndex.latest_month,
  );
  const [selectedDate, setSelectedDate] = useState<string>(initialIndex.latest_daily);
  const [edition, setEdition] = useState<Edition>(initialEdition);
  const [loadingEdition, setLoadingEdition] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<'all' | SectionId>('all');
  const [sortBy, setSortBy] = useState<SortMode>('score');
  const [activeTag, setActiveTag] = useState<ControlledTag | null>(null);
  const [showAllTags, setShowAllTags] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string>(initialEdition.signals[0]?.id ?? '');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchActiveIdx, setSearchActiveIdx] = useState<number>(0);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cacheRef = useRef<Map<string, Edition>>(
    new Map([[`${initialEdition.type}:${initialEdition.period}`, initialEdition]]),
  );
  const requestSeqRef = useRef<number>(0);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const monthsByYear = useMemo(
    () => groupMonthsByYear(initialIndex.months),
    [initialIndex.months],
  );
  const useYearGroupedSelect = initialIndex.months.length > 12;
  const recentDailyDates = useMemo(
    () => initialIndex.daily_dates.slice(0, 7),
    [initialIndex.daily_dates],
  );

  const loadEdition = async (targetMode: EditionType, key: string, relPath: string) => {
    const cacheKey = `${targetMode}:${key}`;
    const cached = cacheRef.current.get(cacheKey);
    setMode(targetMode);
    if (targetMode === 'monthly') {
      setSelectedMonth(key);
    } else {
      setSelectedDate(key);
    }
    setLoadError(null);

    if (cached) {
      setEdition(cached);
      setSelectedId((prev) =>
        cached.signals.some((s) => s.id === prev) ? prev : (cached.signals[0]?.id ?? ''),
      );
      return;
    }

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoadingEdition(true);

    try {
      const response = await fetch(buildEditionUrl(basePath, relPath));
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const raw = await response.json();
      const validated = validateEdition(raw);
      if (!validated.ok || !validated.value) {
        throw new Error(validated.errors.join('; ') || 'Invalid edition payload');
      }

      cacheRef.current.set(cacheKey, validated.value);
      if (requestSeqRef.current === seq) {
        setEdition(validated.value);
        setSelectedId((prev) =>
          validated.value!.signals.some((s) => s.id === prev)
            ? prev
            : (validated.value!.signals[0]?.id ?? ''),
        );
      }
    } catch (err) {
      if (requestSeqRef.current === seq) {
        setLoadError(`加载 ${key} 榜单失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (requestSeqRef.current === seq) {
        setLoadingEdition(false);
      }
    }
  };

  const handleSelectMonth = (period: string) => {
    const entry = initialIndex.months.find((m) => m.period === period);
    const relPath = entry?.path ?? `editions/monthly/${period}.json`;
    void loadEdition('monthly', period, relPath);
  };

  const handleSelectDailyDate = (date: string) => {
    const entry = initialIndex.daily_dates.find((d) => d.date === date);
    const relPath = entry?.path ?? `editions/daily/${date}.json`;
    void loadEdition('daily', date, relPath);
  };

  const handleSwitchMode = (nextMode: EditionType) => {
    if (nextMode === 'monthly') {
      handleSelectMonth(selectedMonth || initialIndex.latest_month);
    } else {
      handleSelectDailyDate(selectedDate || initialIndex.latest_daily);
    }
  };

  const isPackagePulse = activeSection === 'package-pulse';

  const rankedTags = useMemo(() => {
    const freq = new Map<ControlledTag, number>();
    for (const sig of edition.signals) {
      for (const tag of sig.tags) {
        freq.set(tag, (freq.get(tag) ?? 0) + 1);
      }
    }
    return [...CONTROLLED_TAGS].sort((a, b) => (freq.get(b) ?? 0) - (freq.get(a) ?? 0));
  }, [edition.signals]);

  const displayedTags = useMemo(() => {
    if (showAllTags) return [...CONTROLLED_TAGS];
    return rankedTags.slice(0, 8);
  }, [showAllTags, rankedTags]);

  const visibleSignals = useMemo(() => {
    if (isPackagePulse) return [];
    const bySection =
      activeSection === 'all'
        ? edition.signals
        : edition.signals.filter((s) => s.section === activeSection);
    const byTag = activeTag
      ? bySection.filter((s) => s.tags.includes(activeTag))
      : bySection;
    return sortSignals(byTag, sortBy, edition.type);
  }, [edition.signals, edition.type, activeSection, activeTag, sortBy, isPackagePulse]);

  const selectedSignal = useMemo(() => {
    if (isPackagePulse) return null;
    return visibleSignals.find((s) => s.id === selectedId) ?? visibleSignals[0] ?? null;
  }, [visibleSignals, selectedId, isPackagePulse]);

  const searchHits = useMemo(() => {
    if (!searchOpen) return [];
    return edition.signals
      .filter((sig) => matchesSearchQuery(sig, searchQuery))
      .slice(0, 12);
  }, [edition.signals, searchOpen, searchQuery]);

  useEffect(() => {
    setSearchActiveIdx(0);
  }, [searchQuery, searchOpen, edition]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const handleSelectSection = (sectionId: 'all' | SectionId) => {
    setActiveSection(sectionId);
    setDrawerOpen(false);
  };

  const handleSelectSearchHit = (sig: Signal) => {
    if (activeSection !== 'all' && activeSection !== sig.section) {
      setActiveSection(sig.section);
    }
    if (activeTag && !sig.tags.includes(activeTag)) {
      setActiveTag(null);
    }
    setSelectedId(sig.id);
    setDrawerOpen(true);
    setSearchOpen(false);
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }
      if (event.key === 'Escape') {
        if (searchOpen) {
          event.preventDefault();
          setSearchOpen(false);
          return;
        }
        if (drawerOpen) {
          event.preventDefault();
          setDrawerOpen(false);
          return;
        }
      }
      if (searchOpen) return;
      if (isPackagePulse || visibleSignals.length === 0) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

      event.preventDefault();
      const currentIdx = visibleSignals.findIndex((s) => s.id === selectedSignal?.id);
      const safeIdx = currentIdx < 0 ? 0 : currentIdx;
      const nextIdx =
        event.key === 'ArrowDown'
          ? Math.min(visibleSignals.length - 1, safeIdx + 1)
          : Math.max(0, safeIdx - 1);
      const nextSig = visibleSignals[nextIdx];
      if (nextSig) {
        setSelectedId(nextSig.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visibleSignals, selectedSignal, isPackagePulse, searchOpen, drawerOpen]);

  const handleToggleTheme = () => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      window.localStorage.setItem('jomo-theme', next);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  };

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
  const activeSecMeta = activeSection === 'all' ? null : SECTION_MAP[activeSection];
  const formattedUpdateTime = initialIndex.updated_at.slice(0, 16).replace('T', ' ');

  const isHistoricalView =
    (edition.type === 'monthly' &&
      (edition.frozen || edition.period !== initialIndex.latest_month)) ||
    (edition.type === 'daily' && edition.period !== initialIndex.latest_daily);
  const kpiHealthyCount = isHistoricalView ? edition.meta.stats.healthy_sources : healthyCount;
  const kpiTotalSources = isHistoricalView ? edition.meta.stats.total_sources : totalSourceCount;

  const kpis = [
    {
      label: '当期收录去重',
      value: `${edition.meta.stats.total_signals}`,
      sub:
        edition.type === 'daily'
          ? `今日新增 · ${edition.period}`
          : `本月增长榜 · ${edition.period}${edition.frozen ? ' · 已冻结' : ''}`,
      tone: 'accent',
    },
    {
      label: '当期最高飙升',
      value: `${edition.meta.stats.top_jomo_score} / 100`,
      sub: edition.meta.stats.top_signal_title || '等待数据',
      tone: 'teal',
    },
    {
      label: isHistoricalView ? '当期覆盖数据源' : '覆盖正常数据源',
      value: `${kpiHealthyCount} / ${kpiTotalSources}`,
      sub: isHistoricalView
        ? edition.type === 'monthly'
          ? '历史归档快照统计'
          : '历史日刊快照统计'
        : kpiHealthyCount === kpiTotalSources
          ? '全部启用源健康'
          : '部分源异常已隔离',
      tone: kpiHealthyCount === kpiTotalSources ? 'accent' : 'amber',
    },
    {
      label: '最近更新时间',
      value: loadingEdition ? '加载中…' : edition.generated_at.slice(5, 16).replace('T', ' '),
      sub: `北京时间 · 同源路径 ${buildEditionUrl(basePath, 'editions/')}`,
      tone: 'amber',
    },
  ];

  const relatedSignals = useMemo(() => {
    if (!selectedSignal) return [];
    return selectedSignal.related_ids
      .map((rid) => edition.signals.find((s) => s.id === rid))
      .filter((s): s is Signal => Boolean(s));
  }, [selectedSignal, edition.signals]);

  const selectedDelta = selectedSignal ? formatPrimaryDelta(selectedSignal, edition.type) : null;

  return (
    <div class="jomo-app">
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href={buildHomeUrl(basePath)}>
            <span class="brand-mark">J</span>
            <span class="brand-name">JOMO</span>
            <span class="brand-sub">错过AI不焦虑 · $0/月静态追踪</span>
          </a>

          <nav class="edition-tabs" aria-label="榜单视图">
            <button
              type="button"
              class={`edition-tab ${mode === 'monthly' ? 'is-active' : ''}`}
              onClick={() => handleSwitchMode('monthly')}
            >
              本月增长榜
            </button>
            <button
              type="button"
              class={`edition-tab ${mode === 'daily' ? 'is-active' : ''}`}
              onClick={() => handleSwitchMode('daily')}
            >
              今日新增
            </button>
          </nav>

          <div class="period-picker" aria-label="周期切换">
            {mode === 'monthly' ? (
              useYearGroupedSelect ? (
                <select
                  class="period-select"
                  aria-label="选择历史自然月"
                  value={selectedMonth}
                  onChange={(e) => handleSelectMonth((e.target as HTMLSelectElement).value)}
                >
                  {monthsByYear.map((group) => (
                    <optgroup key={group.year} label={`${group.year} 年`}>
                      {group.items.map((m) => (
                        <option key={m.period} value={m.period}>
                          {m.label}
                          {m.frozen ? ' · 已冻结' : ''}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              ) : (
                initialIndex.months.map((m) => (
                  <button
                    key={m.period}
                    type="button"
                    class={`period-pill ${selectedMonth === m.period ? 'is-active' : ''}`}
                    onClick={() => handleSelectMonth(m.period)}
                    title={m.frozen ? `${m.label}（已冻结只读归档）` : `${m.label}（当月实时累计）`}
                  >
                    {m.period}
                    {m.frozen ? ' · 归档' : ''}
                  </button>
                ))
              )
            ) : (
              recentDailyDates.map((d) => (
                <button
                  key={d.date}
                  type="button"
                  class={`period-pill ${selectedDate === d.date ? 'is-active' : ''}`}
                  onClick={() => handleSelectDailyDate(d.date)}
                  title={`${d.date} 日刊`}
                >
                  {d.date.slice(5)}
                </button>
              ))
            )}
          </div>

          <div class="topbar-spacer" />

          <div class="topbar-actions">
            <button
              type="button"
              class="icon-btn search-trigger"
              onClick={() => setSearchOpen(true)}
              aria-label="全局检索 (⌘K)"
              title="全局检索 (⌘K)"
            >
              <SearchIcon />
              <span class="search-trigger-label">检索</span>
              <span class="kbd">⌘K</span>
            </button>

            <button
              type="button"
              class="icon-btn icon-btn--square"
              onClick={handleToggleTheme}
              aria-label="切换白天/黑夜模式"
              title="切换白天/黑夜模式"
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>

            <a
              class="cta-pill"
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>GitHub</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
        </div>
      </header>

      <main class={`vb-shell ${isPackagePulse ? 'vb-shell--wide' : ''}`}>
        {/* Mobile Horizontal-Scroll Section Pill Strip (< 960px) */}
        <nav class="vb-mobile-sections" aria-label="移动端栏目切换">
          <button
            type="button"
            class={`vb-mobile-pill ${activeSection === 'all' ? 'is-active' : ''}`}
            onClick={() => handleSelectSection('all')}
          >
            <span>全部飙升总榜</span>
            <span class="vb-mobile-pill-cnt mono">{edition.signals.length}</span>
          </button>
          {SECTIONS.map((sec) => {
            const count =
              sec.id === 'package-pulse'
                ? edition.packages.pypi.length + edition.packages.npm.length
                : edition.signals.filter((s) => s.section === sec.id).length;
            return (
              <button
                key={sec.id}
                type="button"
                class={`vb-mobile-pill ${activeSection === sec.id ? 'is-active' : ''}`}
                onClick={() => handleSelectSection(sec.id)}
              >
                <span>{sec.name}</span>
                <span class="vb-mobile-pill-cnt mono">{count}</span>
              </button>
            );
          })}
        </nav>

        {/* Left Navigation Rail: 全部飙升总榜 + 9 大 Section 双行卡片 */}
        <aside class="vb-rail" aria-label="栏目与来源站点导航">
          <div class="vb-rail-title">SECTIONS · 点击来源直达官网 ↗</div>

          <div
            class={`vb-nav-card ${activeSection === 'all' ? 'is-active' : ''}`}
            data-section-id="all"
            role="button"
            tabIndex={0}
            onClick={() => handleSelectSection('all')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleSelectSection('all');
              }
            }}
          >
            <div class="vb-nav-top">
              <span>全部飙升总榜</span>
              <span class="vb-nav-cnt">{edition.signals.length}</span>
            </div>
            <div class="vb-nav-sites">9 大栏目去重归集 · JOMO Score 混排</div>
          </div>

          {SECTIONS.map((sec) => {
            const count =
              sec.id === 'package-pulse'
                ? edition.packages.pypi.length + edition.packages.npm.length
                : edition.signals.filter((s) => s.section === sec.id).length;

            return (
              <div
                key={sec.id}
                class={`vb-nav-card ${activeSection === sec.id ? 'is-active' : ''}`}
                data-section-id={sec.id}
                role="button"
                tabIndex={0}
                onClick={() => handleSelectSection(sec.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelectSection(sec.id);
                  }
                }}
              >
                <div class="vb-nav-top">
                  <span>{sec.name}</span>
                  <span class="vb-nav-cnt">{count}</span>
                </div>
                <div class="vb-nav-sites">
                  {sec.sites.map((site, idx) => (
                    <span key={site.url}>
                      {idx > 0 && <span class="vb-site-sep"> · </span>}
                      <a
                        class="vb-site-link"
                        href={site.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={`新标签页打开 ${site.name}`}
                      >
                        {site.name}↗
                      </a>
                    </span>
                  ))}
                </div>
              </div>
            );
          })}

          <div class="vb-rail-health">
            <div class="vb-rail-health-row">
              <span
                class="health-dot-item"
                title={
                  hasHealthWarning
                    ? `正常 ${healthyCount} / 总计 ${totalSourceCount}（降级 ${degradedCount}，失败 ${failedCount}）`
                    : `全部 ${totalSourceCount} 个数据源状态正常`
                }
              >
                <span class={`dot ${hasHealthWarning ? 'dot--warn' : ''}`} />
                {healthyCount}/{totalSourceCount} 源正常
              </span>
              <span class="mono">{theme === 'dark' ? '黑夜' : '白天'}</span>
            </div>
            <span class="mono">{formattedUpdateTime}</span>
          </div>
        </aside>

        {/* Center Column: Context Banner + 4-Col Corner-Bracket ┌ KPIs + Dense Signal Table */}
        <section class="vb-center" aria-label="当期指标与信号列表">
          {loadError && (
            <div class="notice-strip notice-strip--frozen" role="alert">
              <span>{loadError}</span>
            </div>
          )}

          {!loadError && mode === 'daily' && (
            <div class="notice-strip" role="status">
              <span>
                <strong>今日新增（{edition.period}）</strong>：已折叠{' '}
                <strong class="mono">{edition.meta.stats.cooldown_hidden_count}</strong>{' '}
                条冷却期持续热门项（3 天冷却，仅 ≥ 1.5× 二次爆发破冷却），可在月榜查看。
              </span>
              <button
                type="button"
                class="chip chip--link"
                onClick={() => handleSwitchMode('monthly')}
              >
                切回本月增长榜 →
              </button>
            </div>
          )}

          {!loadError && mode === 'monthly' && edition.frozen && (
            <div class="notice-strip notice-strip--frozen" role="status">
              <span>
                <strong>已冻结只读归档（{edition.period}）</strong>
                ：该自然月快照已跨月永久冻结并内嵌中文译介，忠实记录当月真实净增量。
              </span>
              <button
                type="button"
                class="chip chip--link"
                onClick={() => handleSelectMonth(initialIndex.latest_month)}
              >
                返回 {initialIndex.latest_month} 当月榜单 →
              </button>
            </div>
          )}

          <div class="kpi-grid">
            {kpis.map((kpi) => (
              <div key={kpi.label} class="kpi-card">
                <div class="kpi-label">{kpi.label}</div>
                <div class={`kpi-value kpi-value--${kpi.tone}`}>{kpi.value}</div>
                <div class="kpi-sub" title={kpi.sub}>
                  {kpi.sub}
                </div>
              </div>
            ))}
          </div>

          {isPackagePulse ? (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">生态风向标 · PyPI &amp; npm 核心包脉搏</strong>
                  <span class="vb-toolbar-hint">日均下载量与周期环比增速</span>
                </div>
              </div>
              {activeSecMeta && (
                <div class="vb-source-strip" aria-label="本栏来源站点直达">
                  <span class="mono">本栏数据源直达:</span>
                  {activeSecMeta.sites.map((site) => (
                    <a
                      key={site.url}
                      class="chip chip--link"
                      href={site.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {site.name} ↗
                    </a>
                  ))}
                </div>
              )}
              <div class="pkg-dual">
                <div class="pkg-col">
                  <div class="pkg-col-head">
                    <span>PYPI CORE PACKAGES</span>
                    <span>日均下载 / 增速</span>
                  </div>
                  {edition.packages.pypi.length === 0 ? (
                    <div class="empty-state">暂无 PyPI 统计数据</div>
                  ) : (
                    edition.packages.pypi.map((pkg) => (
                      <a
                        key={pkg.name}
                        class="pkg-row"
                        href={pkg.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>
                          <span class="pkg-name">{pkg.name}</span>
                          <span class="pkg-desc">{pkg.desc_zh}</span>
                        </span>
                        <span class="mono">{formatNum(pkg.daily_avg)}/d</span>
                        <span class="pkg-growth">
                          {pkg.growth_pct >= 0 ? '+' : ''}
                          {pkg.growth_pct.toFixed(1)}%
                        </span>
                      </a>
                    ))
                  )}
                </div>
                <div class="pkg-col">
                  <div class="pkg-col-head">
                    <span>NPM CORE PACKAGES</span>
                    <span>日均下载 / 增速</span>
                  </div>
                  {edition.packages.npm.length === 0 ? (
                    <div class="empty-state">暂无 npm 统计数据</div>
                  ) : (
                    edition.packages.npm.map((pkg) => (
                      <a
                        key={pkg.name}
                        class="pkg-row"
                        href={pkg.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>
                          <span class="pkg-name">{pkg.name}</span>
                          <span class="pkg-desc">{pkg.desc_zh}</span>
                        </span>
                        <span class="mono">{formatNum(pkg.daily_avg)}/d</span>
                        <span class="pkg-growth">
                          {pkg.growth_pct >= 0 ? '+' : ''}
                          {pkg.growth_pct.toFixed(1)}%
                        </span>
                      </a>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">
                    {activeSection === 'all' ? '跨栏目全量飙升总榜' : activeSecMeta?.name}
                  </strong>
                  <span class="vb-toolbar-hint">
                    共 {visibleSignals.length} 条 · 点标题新开原文，点行空白或 ↑/↓ 切右侧检视
                  </span>
                </div>
                <div class="vb-sort-group" role="group" aria-label="排序方式">
                  <button
                    type="button"
                    class={`vb-sort-btn ${sortBy === 'score' ? 'is-active' : ''}`}
                    aria-pressed={sortBy === 'score' ? 'true' : 'false'}
                    onClick={() => setSortBy('score')}
                  >
                    JOMO 分
                  </button>
                  <button
                    type="button"
                    class={`vb-sort-btn ${sortBy === 'delta' ? 'is-active' : ''}`}
                    aria-pressed={sortBy === 'delta' ? 'true' : 'false'}
                    onClick={() => setSortBy('delta')}
                  >
                    原生增量
                  </button>
                  <button
                    type="button"
                    class={`vb-sort-btn ${sortBy === 'recent' ? 'is-active' : ''}`}
                    aria-pressed={sortBy === 'recent' ? 'true' : 'false'}
                    onClick={() => setSortBy('recent')}
                  >
                    最新发布
                  </button>
                </div>
              </div>

              {activeSecMeta && (
                <div class="vb-source-strip" aria-label="本栏来源站点直达">
                  <span class="mono">本栏数据源直达:</span>
                  {activeSecMeta.sites.map((site) => (
                    <a
                      key={site.url}
                      class="chip chip--link"
                      href={site.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {site.name} ↗
                    </a>
                  ))}
                </div>
              )}

              <div class="vb-tag-strip" aria-label="受控主题标签筛选">
                <span class="mono vb-tag-label">TAG:</span>
                <button
                  type="button"
                  class={`tag-chip ${activeTag === null ? 'is-active' : ''}`}
                  onClick={() => setActiveTag(null)}
                >
                  全部
                </button>
                {displayedTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    data-tag-value={tag}
                    class={`tag-chip ${activeTag === tag ? 'is-active' : ''}`}
                    onClick={() => setActiveTag((prev) => (prev === tag ? null : tag))}
                  >
                    {tag}
                  </button>
                ))}
                {CONTROLLED_TAGS.length > 8 && (
                  <button
                    type="button"
                    class="tag-chip tag-chip--toggle"
                    onClick={() => setShowAllTags((prev) => !prev)}
                  >
                    {showAllTags ? '收起标签 ↑' : `全部 ${CONTROLLED_TAGS.length} 个 Tag ▾`}
                  </button>
                )}
              </div>

              <div>
                {visibleSignals.length === 0 ? (
                  <div class="empty-state">
                    <span>当前筛选条件下暂未收录信号条目</span>
                    {activeTag && (
                      <button
                        type="button"
                        class="chip chip--link"
                        onClick={() => setActiveTag(null)}
                      >
                        清除 Tag 筛选
                      </button>
                    )}
                  </div>
                ) : (
                  visibleSignals.map((sig, idx) => {
                    const delta = formatPrimaryDelta(sig, edition.type);
                    const isSelected = selectedSignal?.id === sig.id;
                    const secMeta = SECTION_MAP[sig.section];

                    return (
                      <div
                        key={sig.id}
                        class={`vb-list-row ${isSelected ? 'is-selected' : ''}`}
                        data-signal-id={sig.id}
                        onClick={() => {
                          setSelectedId(sig.id);
                          setDrawerOpen(true);
                        }}
                      >
                        <span class={`rank-num ${idx < 3 ? 'rank-num--top' : ''}`}>
                          {String(idx + 1).padStart(2, '0')}
                        </span>

                        <div class="vb-row-main">
                          <a
                            class="vb-row-title-link"
                            href={sig.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedId(sig.id);
                            }}
                            title={`新标签页打开原文：${sig.title_en}`}
                          >
                            {sig.title_zh}
                          </a>
                          <div
                            class={`vb-row-summary ${sig.summary_zh === null ? 'vb-row-summary--en' : ''}`}
                          >
                            {sig.summary_zh ?? truncateEnglishSnippet(sig.raw_summary_en, 140)}
                          </div>
                          <div class="vb-row-meta">
                            <a
                              class="chip chip--link mono"
                              href={sig.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedId(sig.id);
                              }}
                            >
                              {sig.primary_metric.source} ↗
                            </a>
                            {activeSection === 'all' && <span class="chip">{secMeta.name}</span>}
                            {edition.type === 'daily' && sig.cooldown_break && (
                              <span class="chip chip--break">⚡ 1.5x 破冷却爆发</span>
                            )}
                            {sig.is_newborn_month && (
                              <span class="chip chip--new">本月新发</span>
                            )}
                            {sig.translation_status === 'mt_fallback' && (
                              <span
                                class="chip chip--warn"
                                title="LLM 通道降级，仅机翻标题，不编造中文看点"
                              >
                                机翻标题
                              </span>
                            )}
                            {sig.translation_status === 'pending' && (
                              <span class="chip chip--warn" title="保留英文原文，待次日自动补译">
                                待译
                              </span>
                            )}
                            {sig.papers_cool_url && (
                              <a
                                class="chip chip--link"
                                href={sig.papers_cool_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedId(sig.id);
                                }}
                              >
                                Papers.cool 精读 ↗
                              </a>
                            )}
                            {sig.co_sources.slice(0, 2).map((co) => (
                              <a
                                key={co}
                                class="chip chip--co"
                                href={resolveCoSourceUrl(sig, co)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedId(sig.id);
                                }}
                                title={`新标签页打开共现来源：${co}`}
                              >
                                {co}
                              </a>
                            ))}
                          </div>
                        </div>

                        <div class="vb-row-metric">
                          <div
                            class={delta.isEvent ? 'delta-val delta-val--event' : 'delta-val'}
                          >
                            {delta.main}
                          </div>
                          <div class="delta-sub">{delta.sub}</div>
                        </div>

                        <div class="vb-list-score">
                          <span
                            class={`score-pill ${sig.jomo_score >= 90 ? 'score-pill--high' : ''}`}
                          >
                            JOMO {sig.jomo_score}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right Column: Permanent Bilingual Inspector (> 1240px) / Slide-over Drawer (<= 1240px) */}
        {!isPackagePulse && selectedSignal && selectedDelta && (
          <>
            <div
              class={`vb-drawer-backdrop ${drawerOpen ? 'is-open' : ''}`}
              aria-hidden="true"
              onClick={() => setDrawerOpen(false)}
            />
            <aside
              class={`vb-inspector bracket-box ${drawerOpen ? 'is-drawer-open' : ''}`}
              data-drawer-open={drawerOpen ? 'true' : 'false'}
              aria-label="双语详情检视台"
            >
              <div class="vb-insp-head">
                <div class="vb-insp-badges">
                  <span class="chip chip--co">{SECTION_MAP[selectedSignal.section].name}</span>
                  <span class="chip mono">{selectedSignal.primary_metric.source}</span>
                  {selectedSignal.is_newborn_month && <span class="chip chip--new">本月新发</span>}
                  {edition.type === 'daily' && selectedSignal.cooldown_break && (
                    <span class="chip chip--break">⚡ 1.5x 破冷却</span>
                  )}
                  {selectedSignal.translation_status === 'mt_fallback' && (
                    <span class="chip chip--warn" title="LLM 通道降级，仅机翻标题，不编造中文看点">
                      机翻标题
                    </span>
                  )}
                  {selectedSignal.translation_status === 'pending' && (
                    <span class="chip chip--warn" title="保留英文原文，待次日自动补译">
                      待译
                    </span>
                  )}
                </div>
                <div class="vb-insp-head-right">
                  <span class="mono delta-sub">{selectedSignal.published_at.slice(0, 10)}</span>
                  <button
                    type="button"
                    class="icon-btn vb-drawer-close"
                    aria-label="关闭双语检视抽屉"
                    onClick={() => setDrawerOpen(false)}
                  >
                    关闭 ✕
                  </button>
                </div>
              </div>

            <h2 class="vb-insp-title-zh">
              <a
                href={selectedSignal.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {selectedSignal.title_zh} ↗
              </a>
            </h2>

            <div class="vb-insp-title-en">
              <div class="vb-insp-en-label">ORIGINAL ENGLISH TITLE</div>
              <div>{selectedSignal.title_en}</div>
            </div>

              <div class="vb-insp-badges">
                {selectedSignal.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    class="chip chip--link"
                    onClick={() => {
                      setActiveTag(tag);
                      setDrawerOpen(false);
                    }}
                  >
                    # {tag}
                  </button>
                ))}
              </div>

            <div>
              <div class="vb-insp-section-label">核心看点 · WHY IT MATTERS</div>
              <p class="vb-insp-summary">
                {selectedSignal.summary_zh ?? selectedSignal.raw_summary_en ?? '暂无摘要'}
              </p>
            </div>

            <div class="vb-score-box">
              <div class="vb-score-head">
                <strong>
                  JOMO 飙升分 · <span class="mono">{selectedSignal.jomo_score} / 100</span>
                </strong>
                <span class="mono delta-sub">
                  Base {selectedSignal.score_breakdown.base} + 共现 +
                  {selectedSignal.score_breakdown.co_occurrence}
                </span>
              </div>
              <div class="vb-score-bar-track" aria-label="JOMO 分数构成条">
                <div
                  class="vb-score-bar-base"
                  style={{ width: `${selectedSignal.score_breakdown.base}%` }}
                />
                <div
                  class="vb-score-bar-co"
                  style={{ width: `${selectedSignal.score_breakdown.co_occurrence}%` }}
                />
              </div>
              <div class="vb-score-head">
                <span>
                  主增量：
                  <strong class="mono">{selectedDelta.main}</strong>
                </span>
                <span class="mono delta-sub">
                  {selectedDelta.isEvent ? selectedDelta.sub : selectedDelta.interval}
                </span>
              </div>
            </div>

            <div>
              <div class="vb-insp-section-label">多源共现与原始遥测</div>
              <div class="vb-source-list">
                {Object.entries(selectedSignal.sources).map(([key, src]) => (
                  <div key={key} class="vb-source-item">
                    <strong>{src.label}</strong>
                    <span class="mono">{src.value}</span>
                    {src.url ? (
                      <a
                        class="chip chip--link"
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        新标签打开 ↗
                      </a>
                    ) : (
                      <span class="mono">{src.delta ?? ''}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {relatedSignals.length > 0 && (
              <div>
                <div class="vb-insp-section-label">关联实体（related_ids）</div>
                <div class="vb-source-list">
                  {relatedSignals.map((rel) => (
                    <button
                      key={rel.id}
                      type="button"
                      class="vb-source-item vb-source-item--btn"
                      onClick={() => {
                        setActiveSection('all');
                        if (activeTag && !rel.tags.includes(activeTag)) {
                          setActiveTag(null);
                        }
                        setSelectedId(rel.id);
                      }}
                    >
                      <span>{rel.title_zh}</span>
                      <span class="mono">切换 →</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

              <div class="vb-insp-actions">
                <a
                  class="cta-pill"
                  href={selectedSignal.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  原文直达 ↗
                </a>
                {selectedSignal.papers_cool_url && (
                  <a
                    class="icon-btn"
                    href={selectedSignal.papers_cool_url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Papers.cool 精读 ↗
                  </a>
                )}
              </div>
            </aside>
          </>
        )}
      </main>

      <footer class="site-footer">
        <div class="site-footer-left">
          <span>JOMO 错过AI不焦虑 · 纯静态零外链构建，国内免代理直连</span>
          <span class="site-footer-sep" aria-hidden="true">·</span>
          <span>高校校园网 IPv6 直连更佳；点击原文外链前往海外源站时按需使用网络工具。</span>
        </div>
        <div class="site-footer-right">
          <a
            class="site-footer-link"
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub 仓库 ↗
          </a>
        </div>
      </footer>

      {searchOpen && (
        <div
          class="modal-backdrop is-open"
          role="dialog"
          aria-modal="true"
          aria-label="全局检索"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSearchOpen(false);
            }
          }}
        >
          <div class="modal-panel">
            <div class="modal-input-wrap">
              <SearchIcon />
              <input
                ref={searchInputRef}
                type="search"
                class="modal-input"
                value={searchQuery}
                onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSearchActiveIdx((prev) =>
                      searchHits.length === 0 ? 0 : Math.min(searchHits.length - 1, prev + 1),
                    );
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSearchActiveIdx((prev) => Math.max(0, prev - 1));
                  } else if (e.key === 'Enter') {
                    const hit = searchHits[searchActiveIdx];
                    if (hit) {
                      e.preventDefault();
                      handleSelectSearchHit(hit);
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setSearchOpen(false);
                  }
                }}
                placeholder="搜索中文标题、英文原名、核心看点、来源或 Tag（如 MCP、vLLM、AlphaXiv）…"
                autocomplete="off"
                aria-label="搜索当前榜单信号条目"
              />
              <button
                type="button"
                class="kbd"
                onClick={() => setSearchOpen(false)}
                aria-label="关闭全局检索"
              >
                ESC
              </button>
            </div>
            <div class="modal-results" role="listbox" aria-label="检索结果">
              {searchHits.length === 0 ? (
                <div class="empty-state">
                  未找到与「{searchQuery.trim()}」匹配的信号条目
                </div>
              ) : (
                searchHits.map((sig, idx) => {
                  const delta = formatPrimaryDelta(sig, edition.type);
                  const secMeta = SECTION_MAP[sig.section];
                  const isActive = idx === searchActiveIdx;
                  return (
                    <button
                      key={sig.id}
                      type="button"
                      role="option"
                      aria-selected={isActive ? 'true' : 'false'}
                      data-search-hit-id={sig.id}
                      class={`modal-hit ${isActive ? 'is-active' : ''}`}
                      onMouseEnter={() => setSearchActiveIdx(idx)}
                      onClick={() => handleSelectSearchHit(sig)}
                    >
                      <div class="modal-hit-main">
                        <div class="modal-hit-title">{sig.title_zh}</div>
                        <div class="modal-hit-en mono">{sig.title_en}</div>
                        <div class="vb-row-meta">
                          <span class="chip">{secMeta.name}</span>
                          <span class="chip mono">{sig.primary_metric.source}</span>
                          <span
                            class={`score-pill ${sig.jomo_score >= 90 ? 'score-pill--high' : ''}`}
                          >
                            JOMO {sig.jomo_score}
                          </span>
                        </div>
                      </div>
                      <div class="modal-hit-right">
                        <div class={delta.isEvent ? 'delta-val delta-val--event' : 'delta-val'}>
                          {delta.main}
                        </div>
                        <div class="delta-sub">定位检视 ↵</div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
