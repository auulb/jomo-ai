import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CONTROLLED_TAGS,
  SECTIONS,
  SECTION_MAP,
  validateEdition,
  type ControlledTag,
  type Edition,
  type EditionIndex,
  type MonthIndexEntry,
  type SectionId,
  type Signal,
} from '@shared/index';
import { JomoLogo, MoonIcon, SearchIcon, SunIcon } from './Icons';

export interface WorkbenchProps {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  basePath: string;
}

type ThemeMode = 'light' | 'dark';
type SortMode = 'delta' | 'total' | 'recent';

function sortSignals(signals: readonly Signal[], sortBy: SortMode): Signal[] {
  const copy = [...signals];
  if (sortBy === 'total') {
    copy.sort(
      (a, b) =>
        b.primary_metric.current - a.primary_metric.current ||
        b.primary_metric.delta_month - a.primary_metric.delta_month ||
        a.id.localeCompare(b.id),
    );
  } else if (sortBy === 'recent') {
    copy.sort((a, b) => {
      const ta = Date.parse(a.published_at);
      const tb = Date.parse(b.published_at);
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb !== ta) {
        return tb - ta;
      }
      return (
        b.published_at.localeCompare(a.published_at) ||
        b.primary_metric.delta_month - a.primary_metric.delta_month
      );
    });
  } else {
    copy.sort(
      (a, b) =>
        b.primary_metric.delta_month - a.primary_metric.delta_month ||
        b.primary_metric.current - a.primary_metric.current ||
        a.id.localeCompare(b.id),
    );
  }
  return copy;
}

function formatNum(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  return value.toLocaleString('en-US');
}

function formatPrimaryDelta(sig: Signal) {
  const m = sig.primary_metric;
  if (
    m.delta_kind === 'event' ||
    m.kind === 'release' ||
    m.kind === 'benchmark' ||
    m.kind === 'post' ||
    m.kind === 'event'
  ) {
    return {
      main: m.badge || m.source,
      sub: m.source,
      interval: m.badge || m.source,
      isEvent: true,
    };
  }
  if (m.delta_kind === 'total_only') {
    const main = `${formatNum(m.current)}${m.unit_label}`;
    const sub = m.appearances ? `上榜 ${m.appearances} 天` : '观测总量';
    return { main, sub, interval: `${main} · ${sub}`, isEvent: false };
  }
  const deltaVal = m.delta_month;
  const prefix = deltaVal > 0 ? '+' : '';
  const main = `${prefix}${formatNum(deltaVal)}${m.unit_label}`;
  const interval = `${formatNum(m.baseline)} → ${formatNum(m.current)}${m.unit_label}`;
  return { main, sub: interval, interval, isEvent: false };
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
  const [selectedMonth, setSelectedMonth] = useState<string>(
    initialEdition.period || initialIndex.latest_month,
  );
  const [edition, setEdition] = useState<Edition>(initialEdition);
  const [loadingEdition, setLoadingEdition] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<'discover' | SectionId>('discover');
  const [sortBy, setSortBy] = useState<SortMode>('delta');
  const [activeTag, setActiveTag] = useState<ControlledTag | null>(null);
  const [showAllTags, setShowAllTags] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string>(initialEdition.signals[0]?.id ?? '');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchActiveIdx, setSearchActiveIdx] = useState<number>(0);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cacheRef = useRef<Map<string, Edition>>(
    new Map([[`monthly:${initialEdition.period}`, initialEdition]]),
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

  const loadEdition = async (key: string, relPath: string) => {
    const cacheKey = `monthly:${key}`;
    const cached = cacheRef.current.get(cacheKey);
    setSelectedMonth(key);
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
    void loadEdition(period, relPath);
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
      activeSection === 'discover'
        ? edition.signals
        : edition.signals.filter((s) => s.section === activeSection);
    const byTag = activeTag
      ? bySection.filter((s) => s.tags.includes(activeTag))
      : bySection;
    return sortSignals(byTag, sortBy);
  }, [edition.signals, activeSection, activeTag, sortBy, isPackagePulse]);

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

  const handleSelectSection = (sectionId: 'discover' | SectionId) => {
    setActiveSection(sectionId);
    setDrawerOpen(false);
  };

  const handleSelectSearchHit = (sig: Signal) => {
    if (activeSection !== 'discover' && activeSection !== sig.section) {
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
  const activeSecMeta = activeSection === 'discover' ? null : SECTION_MAP[activeSection];

  const isHistoricalView =
    edition.frozen || edition.period !== initialIndex.latest_month;
  const kpiHealthyCount = isHistoricalView ? edition.meta.stats.healthy_sources : healthyCount;
  const kpiTotalSources = isHistoricalView ? edition.meta.stats.total_sources : totalSourceCount;
  const kpiHasHealthWarning = isHistoricalView
    ? kpiHealthyCount < kpiTotalSources
    : hasHealthWarning;

  const kpis = [
    {
      label: '当期收录去重',
      value: `${edition.meta.stats.total_signals}`,
      sub: `${edition.period}${edition.frozen ? ' · 已冻结' : ' · 当月实时'}`,
      tone: 'accent',
      healthDot: false,
      healthWarn: false,
    },
    {
      label: '覆盖来源网站',
      value: `${edition.meta.stats.covered_sources}`,
      sub: '真实原生指标 · 无合成评分',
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
      value: loadingEdition ? '加载中…' : edition.generated_at.slice(5, 16).replace('T', ' '),
      sub: `北京时间 · 同源路径 ${buildEditionUrl(basePath, 'editions/')}`,
      tone: 'amber',
      healthDot: false,
      healthWarn: false,
    },
  ];

  const relatedSignals = useMemo(() => {
    if (!selectedSignal) return [];
    return selectedSignal.related_ids
      .map((rid) => edition.signals.find((s) => s.id === rid))
      .filter((s): s is Signal => Boolean(s));
  }, [selectedSignal, edition.signals]);

  const selectedDelta = selectedSignal ? formatPrimaryDelta(selectedSignal) : null;

  const periodPickerNode = (
    <div class="period-picker" aria-label="周期切换">
      {useYearGroupedSelect ? (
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
      )}
    </div>
  );

  return (
    <div class="jomo-app">
      <header class="topbar">
        <div class="topbar-inner">
          <a
            class="brand"
            href={buildHomeUrl(basePath)}
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                handleSelectSection('discover');
              }
            }}
          >
            <JomoLogo />
            <span class="brand-name">JOMO</span>
          </a>

          <nav class="top-nav" aria-label="主栏目导航">
            <button
              type="button"
              data-section-id="discover"
              class={`top-nav-tab ${activeSection === 'discover' ? 'is-active' : ''}`}
              aria-current={activeSection === 'discover' ? 'page' : undefined}
              onClick={() => handleSelectSection('discover')}
            >
              发现
            </button>
            {SECTIONS.map((sec) => (
              <button
                key={sec.id}
                type="button"
                data-section-id={sec.id}
                class={`top-nav-tab ${activeSection === sec.id ? 'is-active' : ''}`}
                aria-current={activeSection === sec.id ? 'page' : undefined}
                onClick={() => handleSelectSection(sec.id)}
              >
                {sec.name}
              </button>
            ))}
          </nav>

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
          </div>
        </div>
      </header>

      <main class={`vb-shell ${isPackagePulse ? 'vb-shell--wide' : ''}`}>
        {/* Main Column: Context Banner + 4-Col Corner-Bracket ┌ KPIs + Wide Signal Table */}
        <section class="vb-center" aria-label="当期指标与信号列表">
          {loadError && (
            <div class="notice-strip notice-strip--frozen" role="alert">
              <span>{loadError}</span>
            </div>
          )}

          {!loadError && edition.frozen && (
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
                  {kpi.healthDot ? (
                    <span class="health-dot-item">
                      <span class={`dot ${kpi.healthWarn ? 'dot--warn' : ''}`} />
                      <span>{kpi.sub}</span>
                    </span>
                  ) : (
                    kpi.sub
                  )}
                </div>
              </div>
            ))}
          </div>

          {isPackagePulse ? (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">风向标 · PyPI &amp; npm 核心包脉搏</strong>
                  <span class="vb-toolbar-hint">日均下载量与周期环比增速</span>
                </div>
                <div class="vb-toolbar-controls">{periodPickerNode}</div>
              </div>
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
                    {activeSection === 'discover' ? '发现' : activeSecMeta?.name}
                  </strong>
                  <span class="vb-toolbar-hint">
                    共 {visibleSignals.length} 条 · 点标题新开原文，点行空白或 ↑/↓ 切右侧检视
                  </span>
                </div>
                <div class="vb-toolbar-controls">
                  {periodPickerNode}
                  <div class="vb-sort-group" role="group" aria-label="排序方式">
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
                      class={`vb-sort-btn ${sortBy === 'total' ? 'is-active' : ''}`}
                      aria-pressed={sortBy === 'total' ? 'true' : 'false'}
                      onClick={() => setSortBy('total')}
                    >
                      当前总量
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
              </div>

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
                    const delta = formatPrimaryDelta(sig);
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
                            {activeSection === 'discover' && <span class="chip">{secMeta.name}</span>}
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

            <div class="vb-metric-box">
              <div class="vb-metric-row">
                <strong>
                  原生热度 · <span class="mono">{selectedSignal.primary_metric.source}</span>
                </strong>
                <span class={selectedDelta.isEvent ? 'delta-val delta-val--event' : 'delta-val'}>
                  {selectedDelta.main}
                </span>
              </div>
              <div class="vb-metric-row">
                <span>
                  {selectedDelta.isEvent ? '事件类型：' : '观测区间：'}
                  <strong class="mono">
                    {selectedDelta.isEvent ? selectedDelta.sub : selectedDelta.interval}
                  </strong>
                </span>
                {selectedSignal.co_sources.length > 0 && (
                  <span class="mono delta-sub">
                    共现 {selectedSignal.co_sources.length} 源
                  </span>
                )}
              </div>
              {selectedSignal.primary_metric.appearances && (
                <div class="vb-metric-row">
                  <span class="delta-sub">
                    历史观测记录 · 上榜 {selectedSignal.primary_metric.appearances} 天
                  </span>
                </div>
              )}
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
                        setActiveSection(rel.section);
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
                  const delta = formatPrimaryDelta(sig);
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
