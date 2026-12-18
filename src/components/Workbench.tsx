import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CONTROLLED_TAGS,
  SECTIONS,
  SECTION_MAP,
  getWebsiteSourceLabel,
  resolveWebsiteSourceId,
  validateEdition,
  type ControlledTag,
  type Edition,
  type EditionIndex,
  type MonthIndexEntry,
  type SectionId,
  type Signal,
} from '@shared/index';
import {
  buildArchiveMonthGroups,
  collectArchiveSectionItems,
  getArchiveWebsiteSources,
  getPreviousCalendarMonth,
  getSectionAvailableMonths,
  getSectionEarliestMonth,
  getSectionMonthEntry,
  makeSignalSelectionKey,
  type SectionDateTab,
  type SignalSelectionItem,
} from '@src/lib/archive-view';
import {
  buildDiscoverCards,
  formatNum,
  formatSignalMetric,
  getDefaultSortForSlice,
  getPrimarySourceId,
  getSectionWebsiteSources,
  getSignalsForSource,
  groupSignalsByPrimarySource,
  signalHasWebsiteSource,
  type SortMode,
} from '@src/lib/signals-view';
import { JomoLogo, MoonIcon, SearchIcon, SunIcon } from './Icons';

export interface WorkbenchProps {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  basePath: string;
}

type ThemeMode = 'light' | 'dark';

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

function coBadgeMatchesSource(coBadge: string, sourceId: string): boolean {
  const lower = coBadge.toLowerCase();
  const labelLower = getWebsiteSourceLabel(sourceId).toLowerCase();
  if (lower.startsWith(labelLower)) return true;
  if (sourceId === 'hf_daily_papers' && (lower.startsWith('hf papers') || lower.startsWith('hf daily'))) {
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

function metricValueClass(tone: 'delta' | 'observed' | 'total' | 'event'): string {
  if (tone === 'event') return 'delta-val delta-val--event';
  if (tone === 'total') return 'delta-val delta-val--total';
  if (tone === 'observed') return 'delta-val delta-val--observed';
  return 'delta-val';
}

export function Workbench({ initialIndex, initialEdition, basePath }: WorkbenchProps) {
  const latestMonth = initialEdition.period || initialIndex.latest_month;
  const prevMonth = useMemo(() => getPreviousCalendarMonth(latestMonth), [latestMonth]);

  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const [dateTab, setDateTab] = useState<SectionDateTab>('current');
  const [editionsByPeriod, setEditionsByPeriod] = useState<Record<string, Edition>>(() => ({
    [latestMonth]: initialEdition,
  }));
  const [loadingEdition, setLoadingEdition] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<'discover' | SectionId>('discover');
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [discoverInspectSourceId, setDiscoverInspectSourceId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortMode>('delta');
  const [activeTag, setActiveTag] = useState<ControlledTag | null>(null);
  const [showAllTags, setShowAllTags] = useState<boolean>(false);
  const [selectedKey, setSelectedKey] = useState<string>(() =>
    initialEdition.signals[0]
      ? makeSignalSelectionKey(latestMonth, initialEdition.signals[0].id)
      : '',
  );
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchActiveIdx, setSearchActiveIdx] = useState<number>(0);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cacheRef = useRef<Map<string, Edition>>(new Map([[latestMonth, initialEdition]]));
  const inFlightRef = useRef<Map<string, Promise<Edition>>>(new Map());
  const requestSeqRef = useRef<number>(0);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const isDiscover = activeSection === 'discover';
  const isPackagePulse = activeSection === 'package-pulse';
  const isArchiveMode = !isDiscover && dateTab === 'archive';
  const isPreviousMode = !isDiscover && dateTab === 'previous';

  const activeSectionAvailableMonths = useMemo(() => {
    if (isDiscover) return [];
    return getSectionAvailableMonths(initialIndex, activeSection);
  }, [initialIndex, activeSection, isDiscover]);

  const activeSectionEarliestMonth = useMemo(() => {
    if (isDiscover) return null;
    return getSectionEarliestMonth(initialIndex, activeSection);
  }, [initialIndex, activeSection, isDiscover]);

  const prevMonthEntry = useMemo(() => {
    if (isDiscover) return null;
    return getSectionMonthEntry(initialIndex, activeSection, prevMonth);
  }, [initialIndex, activeSection, prevMonth, isDiscover]);

  const hasPreviousData = prevMonthEntry !== null;

  const edition: Edition | null = useMemo(() => {
    if (isDiscover || dateTab === 'current') {
      return editionsByPeriod[latestMonth] ?? initialEdition;
    }
    if (dateTab === 'previous') {
      if (!hasPreviousData) return null;
      return editionsByPeriod[prevMonth] ?? null;
    }
    return editionsByPeriod[latestMonth] ?? initialEdition;
  }, [isDiscover, dateTab, editionsByPeriod, latestMonth, initialEdition, hasPreviousData, prevMonth]);

  const fetchMonthEdition = async (entry: MonthIndexEntry): Promise<Edition> => {
    const cached = cacheRef.current.get(entry.period);
    if (cached) return cached;

    const existing = inFlightRef.current.get(entry.period);
    if (existing) return existing;

    const promise = (async () => {
      const response = await fetch(buildEditionUrl(basePath, entry.path));
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const raw = await response.json();
      const validated = validateEdition(raw);
      if (!validated.ok || !validated.value) {
        throw new Error(validated.errors.join('; ') || 'Invalid edition payload');
      }
      cacheRef.current.set(entry.period, validated.value);
      setEditionsByPeriod((prev) =>
        prev[entry.period] === validated.value
          ? prev
          : { ...prev, [entry.period]: validated.value! },
      );
      return validated.value;
    })();

    inFlightRef.current.set(entry.period, promise);
    try {
      return await promise;
    } finally {
      inFlightRef.current.delete(entry.period);
    }
  };

  const handleSelectDateTab = (nextTab: SectionDateTab) => {
    if (activeSection === 'discover') return;
    setDateTab(nextTab);
    setLoadError(null);

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    if (nextTab === 'current') {
      setLoadingEdition(false);
      return;
    }

    if (nextTab === 'previous') {
      const entry = getSectionMonthEntry(initialIndex, activeSection, prevMonth);
      if (!entry || cacheRef.current.has(entry.period)) {
        setLoadingEdition(false);
        return;
      }
      setLoadingEdition(true);
      void fetchMonthEdition(entry)
        .then((loaded) => {
          if (requestSeqRef.current !== seq) return;
          if (activeSection !== 'package-pulse' && activeSourceId) {
            const hasSource = loaded.signals.some(
              (s) => s.section === activeSection && signalHasWebsiteSource(s, activeSourceId),
            );
            if (!hasSource) setActiveSourceId(null);
          }
        })
        .catch((err) => {
          if (requestSeqRef.current === seq) {
            setLoadError(
              `加载 ${entry.period} 榜单失败：${err instanceof Error ? err.message : String(err)}`,
            );
          }
        })
        .finally(() => {
          if (requestSeqRef.current === seq) {
            setLoadingEdition(false);
          }
        });
      return;
    }

    // Archive tab: fetch only uncached months with section_counts[activeSection] > 0 in parallel
    const available = getSectionAvailableMonths(initialIndex, activeSection);
    const uncached = available.filter((m) => !cacheRef.current.has(m.period));
    if (uncached.length === 0) {
      setLoadingEdition(false);
      return;
    }

    setLoadingEdition(true);
    void Promise.allSettled(uncached.map((entry) => fetchMonthEdition(entry)))
      .then((results) => {
        if (requestSeqRef.current !== seq) return;
        const failedPeriods: string[] = [];
        results.forEach((res, idx) => {
          if (res.status === 'rejected') {
            failedPeriods.push(uncached[idx]!.period);
          }
        });
        if (failedPeriods.length > 0) {
          setLoadError(`部分历史归档加载失败：${failedPeriods.join('、')}`);
        }
      })
      .finally(() => {
        if (requestSeqRef.current === seq) {
          setLoadingEdition(false);
        }
      });
  };

  const activeEdition = edition ?? initialEdition;

  const discoverCards = useMemo(() => {
    if (!isDiscover) return [];
    return buildDiscoverCards(initialEdition.signals, 5);
  }, [initialEdition.signals, isDiscover]);

  const discoverNavigableSignals = useMemo(() => {
    if (!isDiscover) return [];
    const seen = new Set<string>();
    const list: Signal[] = [];
    for (const card of discoverCards) {
      for (const sig of card.signals) {
        if (!seen.has(sig.id)) {
          seen.add(sig.id);
          list.push(sig);
        }
      }
    }
    return list;
  }, [discoverCards, isDiscover]);

  const archiveAllItems = useMemo(() => {
    if (!isArchiveMode || isDiscover || isPackagePulse) return [];
    return collectArchiveSectionItems(
      activeSectionAvailableMonths,
      editionsByPeriod,
      activeSection,
    );
  }, [isArchiveMode, isDiscover, isPackagePulse, activeSectionAvailableMonths, editionsByPeriod, activeSection]);

  const sectionAllSignals = useMemo(() => {
    if (isDiscover || isPackagePulse) return [];
    if (isArchiveMode) return archiveAllItems.map((item) => item.signal);
    if (!edition) return [];
    return edition.signals.filter((s) => s.section === activeSection);
  }, [edition, activeSection, isDiscover, isPackagePulse, isArchiveMode, archiveAllItems]);

  const sectionWebsiteSources = useMemo(() => {
    if (isDiscover || isPackagePulse) return [];
    if (isArchiveMode) return getArchiveWebsiteSources(archiveAllItems, activeSection);
    return getSectionWebsiteSources(sectionAllSignals, activeSection);
  }, [sectionAllSignals, archiveAllItems, activeSection, isDiscover, isPackagePulse, isArchiveMode]);

  const effectiveActiveSourceId = useMemo(() => {
    if (!activeSourceId) return null;
    return sectionWebsiteSources.some((src) => src.sourceId === activeSourceId)
      ? activeSourceId
      : null;
  }, [activeSourceId, sectionWebsiteSources]);

  const rankedTags = useMemo(() => {
    const pool = sectionAllSignals.length > 0 ? sectionAllSignals : activeEdition.signals;
    const freq = new Map<ControlledTag, number>();
    for (const sig of pool) {
      for (const tag of sig.tags) {
        freq.set(tag, (freq.get(tag) ?? 0) + 1);
      }
    }
    return [...CONTROLLED_TAGS].sort((a, b) => (freq.get(b) ?? 0) - (freq.get(a) ?? 0));
  }, [sectionAllSignals, activeEdition.signals]);

  const displayedTags = useMemo(() => {
    if (showAllTags) return [...CONTROLLED_TAGS];
    return rankedTags.slice(0, 8);
  }, [showAllTags, rankedTags]);

  const sectionTagFilteredSignals = useMemo(() => {
    if (isDiscover || isPackagePulse || isArchiveMode) return [];
    return activeTag
      ? sectionAllSignals.filter((s) => s.tags.includes(activeTag))
      : sectionAllSignals;
  }, [sectionAllSignals, activeTag, isDiscover, isPackagePulse, isArchiveMode]);

  const sourceGroups = useMemo(() => {
    if (isDiscover || isPackagePulse || isArchiveMode || effectiveActiveSourceId !== null) return [];
    return groupSignalsByPrimarySource(sectionTagFilteredSignals, sortBy);
  }, [
    sectionTagFilteredSignals,
    sortBy,
    isDiscover,
    isPackagePulse,
    isArchiveMode,
    effectiveActiveSourceId,
  ]);

  const singleSourceSignals = useMemo(() => {
    if (isDiscover || isPackagePulse || isArchiveMode || effectiveActiveSourceId === null) return [];
    return getSignalsForSource(sectionTagFilteredSignals, effectiveActiveSourceId, sortBy);
  }, [
    sectionTagFilteredSignals,
    effectiveActiveSourceId,
    sortBy,
    isDiscover,
    isPackagePulse,
    isArchiveMode,
  ]);

  const archiveMonthGroups = useMemo(() => {
    if (!isArchiveMode || isDiscover || isPackagePulse) return [];
    return buildArchiveMonthGroups(
      activeSectionAvailableMonths,
      editionsByPeriod,
      activeSection,
      activeTag,
      effectiveActiveSourceId,
      sortBy,
    );
  }, [
    isArchiveMode,
    isDiscover,
    isPackagePulse,
    activeSectionAvailableMonths,
    editionsByPeriod,
    activeSection,
    activeTag,
    effectiveActiveSourceId,
    sortBy,
  ]);

  const visibleItems: SignalSelectionItem[] = useMemo(() => {
    if (isPackagePulse) return [];
    if (isDiscover) {
      return discoverNavigableSignals.map((signal) => ({
        key: makeSignalSelectionKey(latestMonth, signal.id),
        period: latestMonth,
        frozen: initialEdition.frozen,
        signal,
      }));
    }
    if (isArchiveMode) {
      return archiveMonthGroups.flatMap((group) => group.items);
    }
    if (!edition) return [];
    const list =
      effectiveActiveSourceId !== null
        ? singleSourceSignals
        : sourceGroups.flatMap((group) => group.signals);
    return list.map((signal) => ({
      key: makeSignalSelectionKey(edition.period, signal.id),
      period: edition.period,
      frozen: edition.frozen,
      signal,
    }));
  }, [
    isPackagePulse,
    isDiscover,
    isArchiveMode,
    discoverNavigableSignals,
    latestMonth,
    initialEdition.frozen,
    archiveMonthGroups,
    edition,
    effectiveActiveSourceId,
    singleSourceSignals,
    sourceGroups,
  ]);

  const selectedItem: SignalSelectionItem | null = useMemo(() => {
    if (isPackagePulse) return null;
    if (isDiscover) {
      const fromAll = initialEdition.signals.find(
        (s) => makeSignalSelectionKey(latestMonth, s.id) === selectedKey,
      );
      if (fromAll) {
        return {
          key: makeSignalSelectionKey(latestMonth, fromAll.id),
          period: latestMonth,
          frozen: initialEdition.frozen,
          signal: fromAll,
        };
      }
      if (visibleItems[0]) return visibleItems[0];
      if (initialEdition.signals[0]) {
        return {
          key: makeSignalSelectionKey(latestMonth, initialEdition.signals[0].id),
          period: latestMonth,
          frozen: initialEdition.frozen,
          signal: initialEdition.signals[0],
        };
      }
      return null;
    }
    return visibleItems.find((item) => item.key === selectedKey) ?? visibleItems[0] ?? null;
  }, [
    isPackagePulse,
    isDiscover,
    initialEdition.signals,
    initialEdition.frozen,
    latestMonth,
    selectedKey,
    visibleItems,
  ]);

  const selectedSignal = selectedItem?.signal ?? null;
  const selectedPeriod = selectedItem?.period ?? activeEdition.period;

  const inspectorSourceContext = isDiscover ? discoverInspectSourceId : effectiveActiveSourceId;

  const searchHits = useMemo(() => {
    if (!searchOpen) return [];
    return activeEdition.signals
      .filter((sig) => matchesSearchQuery(sig, searchQuery))
      .slice(0, 12);
  }, [activeEdition.signals, searchOpen, searchQuery]);

  useEffect(() => {
    setSearchActiveIdx(0);
  }, [searchQuery, searchOpen, activeEdition]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const handleSelectSection = (
    sectionId: 'discover' | SectionId,
    targetSourceId: string | null = null,
  ) => {
    requestSeqRef.current += 1;
    setLoadingEdition(false);
    setLoadError(null);
    setDateTab('current');
    setActiveSection(sectionId);
    setActiveSourceId(targetSourceId);
    setDiscoverInspectSourceId(null);
    setDrawerOpen(false);
    if (sectionId !== 'discover' && sectionId !== 'package-pulse') {
      const secSigs = initialEdition.signals.filter((s) => s.section === sectionId);
      const sliceSigs = targetSourceId
        ? secSigs.filter((s) => signalHasWebsiteSource(s, targetSourceId))
        : secSigs;
      setSortBy(getDefaultSortForSlice(sliceSigs, targetSourceId));
    }
  };

  const handleDrillDownFromDiscover = (sectionId: SectionId, sourceId: string) => {
    setActiveTag(null);
    handleSelectSection(sectionId, sourceId);
  };

  const handleSelectSourcePill = (sourceId: string | null) => {
    setActiveSourceId(sourceId);
    const sliceSigs = sourceId
      ? sectionAllSignals.filter((s) => signalHasWebsiteSource(s, sourceId))
      : sectionAllSignals;
    setSortBy(getDefaultSortForSlice(sliceSigs, sourceId));
  };

  const handleSelectSearchHit = (sig: Signal) => {
    const targetSection = sig.section;
    requestSeqRef.current += 1;
    setLoadingEdition(false);
    setLoadError(null);
    if (targetSection !== activeSection) {
      setDateTab('current');
    }
    setActiveSection(targetSection);
    setActiveSourceId(null);
    setDiscoverInspectSourceId(null);
    const searchEdition = targetSection !== activeSection ? initialEdition : activeEdition;
    const secSigs = searchEdition.signals.filter((s) => s.section === targetSection);
    setSortBy(getDefaultSortForSlice(secSigs, null));
    if (activeTag && !sig.tags.includes(activeTag)) {
      setActiveTag(null);
    }
    setSelectedKey(makeSignalSelectionKey(searchEdition.period, sig.id));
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
      if (isPackagePulse || visibleItems.length === 0) return;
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
      const currentIdx = visibleItems.findIndex((item) => item.key === selectedItem?.key);
      const safeIdx = currentIdx < 0 ? 0 : currentIdx;
      const nextIdx =
        event.key === 'ArrowDown'
          ? Math.min(visibleItems.length - 1, safeIdx + 1)
          : Math.max(0, safeIdx - 1);
      const nextItem = visibleItems[nextIdx];
      if (nextItem) {
        setSelectedKey(nextItem.key);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visibleItems, selectedItem, isPackagePulse, searchOpen, drawerOpen]);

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
  const activeSecMeta = isDiscover ? null : SECTION_MAP[activeSection];

  const isHistoricalView =
    !isDiscover &&
    !isArchiveMode &&
    edition !== null &&
    (edition.frozen || edition.period !== latestMonth);
  const kpiHealthyCount = isHistoricalView ? edition.meta.stats.healthy_sources : healthyCount;
  const kpiTotalSources = isHistoricalView ? edition.meta.stats.total_sources : totalSourceCount;
  const kpiHasHealthWarning = isHistoricalView
    ? kpiHealthyCount < kpiTotalSources
    : hasHealthWarning;

  const isEmptyPreviousState = isPreviousMode && !hasPreviousData;

  const archiveMonthCount = activeSectionAvailableMonths.length;
  const archiveTimeSpan =
    archiveMonthCount === 0
      ? '暂无归档'
      : archiveMonthCount === 1
        ? activeSectionAvailableMonths[0]!.period
        : `${activeSectionAvailableMonths[archiveMonthCount - 1]!.period} — ${activeSectionAvailableMonths[0]!.period}`;
  const archiveIndexTotal = useMemo(() => {
    if (isDiscover) return 0;
    return activeSectionAvailableMonths.reduce(
      (sum, entry) => sum + (entry.section_counts?.[activeSection] ?? 0),
      0,
    );
  }, [isDiscover, activeSectionAvailableMonths, activeSection]);
  const archivePackageTotal = useMemo(() => {
    if (!isArchiveMode || !isPackagePulse) return 0;
    return activeSectionAvailableMonths.reduce((sum, entry) => {
      const ed = editionsByPeriod[entry.period];
      if (!ed) return sum;
      return sum + ed.packages.pypi.length + ed.packages.npm.length;
    }, 0);
  }, [isArchiveMode, isPackagePulse, activeSectionAvailableMonths, editionsByPeriod]);
  const archiveTotalItems = isPackagePulse
    ? archivePackageTotal || archiveIndexTotal
    : archiveAllItems.length || archiveIndexTotal;

  const kpis = isArchiveMode
    ? [
        {
          label: '已归档月份',
          value: `${archiveMonthCount} 个月`,
          sub: `${activeSecMeta?.name ?? ''} · 自动跳过未采集月份`,
          tone: 'accent',
          healthDot: false,
          healthWarn: false,
        },
        {
          label: '跨月收录总数',
          value: `${archiveTotalItems}`,
          sub: isPackagePulse
            ? '涵盖 PyPI & npm 核心包月度脉搏'
            : `当前筛选展示 ${visibleItems.length} 条`,
          tone: 'teal',
          healthDot: false,
          healthWarn: false,
        },
        {
          label: '归档时间跨度',
          value: archiveTimeSpan,
          sub: activeSectionEarliestMonth
            ? `最早收录于 ${activeSectionEarliestMonth}`
            : '暂无历史归档记录',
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
              value: `${sectionWebsiteSources.length}`,
              sub: `实时源健康 ${healthyCount} / ${totalSourceCount}`,
              tone: hasHealthWarning ? 'amber' : 'accent',
              healthDot: true,
              healthWarn: hasHealthWarning,
            },
      ]
    : isEmptyPreviousState
      ? [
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
            value: activeSectionEarliestMonth ?? latestMonth,
            sub: `${activeSecMeta?.name ?? ''} · 自该月起开始收录`,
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
        ]
      : [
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

  const relatedSignals = useMemo(() => {
    if (!selectedSignal) return [];
    const lookupEdition = editionsByPeriod[selectedPeriod] ?? activeEdition;
    return selectedSignal.related_ids
      .map((rid) => lookupEdition.signals.find((s) => s.id === rid))
      .filter((s): s is Signal => Boolean(s));
  }, [selectedSignal, editionsByPeriod, selectedPeriod, activeEdition]);

  const selectedDelta = selectedSignal
    ? formatSignalMetric(selectedSignal, inspectorSourceContext)
    : null;

  const activeSourceLabel = effectiveActiveSourceId
    ? sectionWebsiteSources.find((s) => s.sourceId === effectiveActiveSourceId)?.label ??
      getWebsiteSourceLabel(effectiveActiveSourceId)
    : null;

  const dateTabsNode = (
    <div class="date-tabs" role="group" aria-label="栏目日期切换">
      <button
        type="button"
        data-date-tab="current"
        class={`date-tab-btn ${dateTab === 'current' ? 'is-active' : ''}`}
        aria-pressed={dateTab === 'current' ? 'true' : 'false'}
        onClick={() => handleSelectDateTab('current')}
      >
        本月 ({latestMonth})
      </button>
      <button
        type="button"
        data-date-tab="previous"
        class={`date-tab-btn ${dateTab === 'previous' ? 'is-active' : ''}`}
        aria-pressed={dateTab === 'previous' ? 'true' : 'false'}
        onClick={() => handleSelectDateTab('previous')}
      >
        上月 ({prevMonth})
      </button>
      <button
        type="button"
        data-date-tab="archive"
        class={`date-tab-btn ${dateTab === 'archive' ? 'is-active' : ''}`}
        aria-pressed={dateTab === 'archive' ? 'true' : 'false'}
        onClick={() => handleSelectDateTab('archive')}
        title={
          activeSectionAvailableMonths.length > 0
            ? `查看本栏全部 ${activeSectionAvailableMonths.length} 个已收录月份`
            : '查看本栏历史归档'
        }
      >
        归档
      </button>
    </div>
  );

  const renderSignalRow = (
    sig: Signal,
    idx: number,
    sourceContext: string | null,
    period: string,
  ) => {
    const rowKey = makeSignalSelectionKey(period, sig.id);
    const metric = formatSignalMetric(sig, sourceContext);
    const isSelected = selectedItem?.key === rowKey;
    const primarySourceLabel = sig.primary_metric.source;
    const displayedCoSources = sourceContext
      ? sig.co_sources.filter((co) => !coBadgeMatchesSource(co, sourceContext)).slice(0, 2)
      : sig.co_sources.slice(0, 2);

    return (
      <div
        key={rowKey}
        class={`vb-list-row ${isSelected ? 'is-selected' : ''}`}
        data-signal-id={sig.id}
        data-signal-period={period}
        onClick={() => {
          setSelectedKey(rowKey);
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
              setSelectedKey(rowKey);
            }}
            title={`新标签页打开原文：${sig.title_en}`}
          >
            {sig.title_zh}
          </a>
          <div class={`vb-row-summary ${sig.summary_zh === null ? 'vb-row-summary--en' : ''}`}>
            {sig.summary_zh ?? truncateEnglishSnippet(sig.raw_summary_en, 140)}
          </div>
          <div class="vb-row-meta">
            <a
              class="chip chip--link mono"
              href={metric.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedKey(rowKey);
              }}
            >
              {metric.sourceLabel} ↗
            </a>
            {metric.isRecalled && (
              <a
                class="chip chip--co"
                href={sig.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedKey(rowKey);
                }}
                title={`跨源共现 · 主来源：${primarySourceLabel}`}
              >
                共现 · {primarySourceLabel}
              </a>
            )}
            {sig.is_newborn_month && <span class="chip chip--new">本月新发</span>}
            {sig.translation_status === 'mt_fallback' && (
              <span class="chip chip--warn" title="LLM 通道降级，仅机翻标题，不编造中文看点">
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
                  setSelectedKey(rowKey);
                }}
              >
                Papers.cool 精读 ↗
              </a>
            )}
            {displayedCoSources.map((co) => (
              <a
                key={co}
                class="chip chip--co"
                href={resolveCoSourceUrl(sig, co)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedKey(rowKey);
                }}
                title={`新标签页打开共现来源：${co}`}
              >
                {co}
              </a>
            ))}
          </div>
        </div>

        <div class="vb-row-metric">
          <div class={metricValueClass(metric.tone)}>{metric.main}</div>
          <div class="delta-sub">{metric.sub}</div>
        </div>
      </div>
    );
  };

  const packageArchiveMonths = useMemo(() => {
    if (!isArchiveMode || !isPackagePulse) return [];
    const list: Array<{
      period: string;
      label: string;
      frozen: boolean;
      totalCount: number;
      packages: Edition['packages'];
    }> = [];
    for (const monthEntry of activeSectionAvailableMonths) {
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
  }, [isArchiveMode, isPackagePulse, activeSectionAvailableMonths, editionsByPeriod]);

  const renderPackageDualTable = (packages: Edition['packages'] | null) => (
    <div class="pkg-dual">
      <div class="pkg-col">
        <div class="pkg-col-head">
          <span>PYPI CORE PACKAGES</span>
          <span>日均下载 / 增速</span>
        </div>
        {!packages || packages.pypi.length === 0 ? (
          <div class="empty-state">暂无 PyPI 统计数据</div>
        ) : (
          packages.pypi.map((pkg) => (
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
        {!packages || packages.npm.length === 0 ? (
          <div class="empty-state">暂无 npm 统计数据</div>
        ) : (
          packages.npm.map((pkg) => (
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
  );

  const shellClass = isPackagePulse
    ? 'vb-shell vb-shell--wide'
    : isDiscover
      ? 'vb-shell vb-shell--wide vb-shell--discover'
      : 'vb-shell';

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
              class={`top-nav-tab ${isDiscover ? 'is-active' : ''}`}
              aria-current={isDiscover ? 'page' : undefined}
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

      <main class={shellClass}>
        {/* Main Column: Context Banner + 4-Col Corner-Bracket ┌ KPIs + Discover Grid / Section Table */}
        <section class="vb-center" aria-label="当期指标与信号列表">
          {loadError && (
            <div class="notice-strip notice-strip--frozen" role="alert">
              <span>{loadError}</span>
            </div>
          )}

          {!loadError && !isDiscover && !isArchiveMode && edition?.frozen && (
            <div class="notice-strip notice-strip--frozen" role="status">
              <span>
                <strong>已冻结只读归档（{edition.period}）</strong>
                ：该自然月快照已跨月永久冻结并内嵌中文译介，忠实记录当月真实净增量。
              </span>
              <button
                type="button"
                class="chip chip--link"
                onClick={() => handleSelectDateTab('current')}
              >
                返回 {latestMonth} 本月榜单 →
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

          {isDiscover ? (
            <div class="discover-section" aria-label="发现各来源网站榜单概览">
              <div class="discover-header">
                <div>
                  <strong class="vb-toolbar-title">发现 · 核心来源网站 Top 5</strong>
                  <span class="vb-toolbar-hint">
                    按网站分列展示真实原生指标 · 点击标题或「查看全部」进入对应栏目
                  </span>
                </div>
                <div class="vb-toolbar-controls">
                  <span class="chip mono">
                    {latestMonth} · {initialEdition.frozen ? '已冻结' : '当月实时'}
                  </span>
                </div>
              </div>

              {discoverCards.length === 0 ? (
                <div class="vb-table-card">
                  <div class="empty-state">当期暂未收录可展示的信号条目</div>
                </div>
              ) : (
                <div class="discover-grid">
                  {discoverCards.map((card) => (
                    <article
                      key={`${card.section}:${card.sourceId}`}
                      class="discover-card bracket-box"
                      data-discover-section={card.section}
                      data-discover-source={card.sourceId}
                    >
                      <div class="discover-card-head">
                        <button
                          type="button"
                          class="discover-card-title"
                          onClick={() => handleDrillDownFromDiscover(card.section, card.sourceId)}
                        >
                          <span class="discover-card-name">{card.sourceLabel}</span>
                          <span class="chip">{card.sectionName}</span>
                          <span class="mono discover-card-count">{card.totalCount} 条</span>
                        </button>
                        <button
                          type="button"
                          class="discover-card-more"
                          onClick={() => handleDrillDownFromDiscover(card.section, card.sourceId)}
                        >
                          查看全部 →
                        </button>
                      </div>

                      <div class="discover-card-list">
                        {card.signals.map((sig, idx) => {
                          const metric = formatSignalMetric(sig, card.sourceId);
                          const isSelected = selectedSignal?.id === sig.id && drawerOpen;
                          return (
                            <div
                              key={sig.id}
                              class={`discover-item ${isSelected ? 'is-selected' : ''}`}
                              data-signal-id={sig.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => {
                                setSelectedKey(makeSignalSelectionKey(latestMonth, sig.id));
                                setDiscoverInspectSourceId(card.sourceId);
                                setDrawerOpen(true);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSelectedKey(makeSignalSelectionKey(latestMonth, sig.id));
                                  setDiscoverInspectSourceId(card.sourceId);
                                  setDrawerOpen(true);
                                }
                              }}
                            >
                              <span class={`rank-num ${idx < 3 ? 'rank-num--top' : ''}`}>
                                {String(idx + 1).padStart(2, '0')}
                              </span>
                              <div class="discover-item-main">
                                <div class="discover-item-title" title={sig.title_en}>
                                  {sig.title_zh}
                                </div>
                                <div class="discover-item-sub">
                                  {sig.summary_zh ??
                                    truncateEnglishSnippet(sig.raw_summary_en, 90) ??
                                    sig.title_en}
                                </div>
                              </div>
                              <div class="discover-item-metric">
                                <div class={metricValueClass(metric.tone)}>{metric.main}</div>
                                <div class="delta-sub">{metric.sub}</div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          ) : isPackagePulse ? (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">风向标 · PyPI &amp; npm 核心包脉搏</strong>
                  <span class="vb-toolbar-hint">日均下载量与周期环比增速</span>
                </div>
                <div class="vb-toolbar-controls">{dateTabsNode}</div>
              </div>
              {isEmptyPreviousState ? (
                <div class="empty-state">
                  <div>
                    {activeSectionEarliestMonth
                      ? `本栏自 ${activeSectionEarliestMonth} 起开始收录，${prevMonth} 暂无历史记录`
                      : `本栏在 ${prevMonth} 暂无历史记录`}
                  </div>
                  <div class="empty-state-actions">
                    <button
                      type="button"
                      class="chip chip--link"
                      onClick={() => handleSelectDateTab('current')}
                    >
                      返回本月 ({latestMonth})
                    </button>
                  </div>
                </div>
              ) : isArchiveMode ? (
                <div class="archive-view">
                  {activeSectionAvailableMonths.length === 1 && activeSectionEarliestMonth && (
                    <div class="archive-info-strip" role="status">
                      {`本栏自 ${activeSectionEarliestMonth} 起开始收录，暂未积累更早历史月份；下方展示当前已收录的 1 个月记录。`}
                    </div>
                  )}

                  {packageArchiveMonths.length > 0 && (
                    <nav class="archive-anchor-bar" aria-label="归档月份快捷跳转">
                      <span class="mono vb-tag-label">MONTH:</span>
                      {packageArchiveMonths.map((month) => (
                        <a
                          key={month.period}
                          href={`#archive-month-${month.period}`}
                          data-archive-anchor={month.period}
                          class="archive-anchor-pill mono"
                          onClick={(e) => {
                            e.preventDefault();
                            const target = document.getElementById(`archive-month-${month.period}`);
                            target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                          }}
                        >
                          {month.period}
                          <span class="archive-anchor-count">{month.totalCount}</span>
                        </a>
                      ))}
                    </nav>
                  )}

                  {loadingEdition && packageArchiveMonths.length === 0 ? (
                    <div class="empty-state">正在并发加载风向标历史归档…</div>
                  ) : activeSectionAvailableMonths.length === 0 ? (
                    <div class="empty-state">风向标栏目暂未收录历史包下载统计</div>
                  ) : packageArchiveMonths.length === 0 ? (
                    <div class="empty-state">当前归档月份暂无包下载统计数据</div>
                  ) : (
                    <div class="archive-months-list">
                      {packageArchiveMonths.map((month) => (
                        <section
                          key={month.period}
                          id={`archive-month-${month.period}`}
                          class="archive-month-group"
                          data-archive-month={month.period}
                          aria-label={`${month.period} 风向标归档`}
                        >
                          <div class="archive-month-head">
                            <div class="archive-month-head-left">
                              <h3 class="archive-month-period mono">{month.period}</h3>
                              <span class="archive-month-label">{month.label}</span>
                              <span class="mono archive-month-count">
                                {month.totalCount} 个核心包
                              </span>
                            </div>
                            <span class={`chip ${month.frozen ? '' : 'chip--new'}`}>
                              {month.frozen ? '已冻结归档' : '当月实时'}
                            </span>
                          </div>
                          {renderPackageDualTable(month.packages)}
                        </section>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                renderPackageDualTable(edition?.packages ?? null)
              )}
            </div>
          ) : (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">{activeSecMeta?.name}</strong>
                  <span class="vb-toolbar-hint">
                    {isArchiveMode
                      ? `全历史连续归档 · ${archiveMonthGroups.length} 个月共 ${visibleItems.length} 条`
                      : effectiveActiveSourceId
                        ? `${activeSourceLabel} · 共 ${visibleItems.length} 条（含跨源共现召回）`
                        : `共 ${visibleItems.length} 条 · 分 ${sourceGroups.length} 个来源网站`}
                  </span>
                </div>
                <div class="vb-toolbar-controls">
                  {dateTabsNode}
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

              {sectionWebsiteSources.length > 0 && (
                <div class="vb-source-pills" role="group" aria-label="来源网站筛选">
                  <span class="mono vb-tag-label">SOURCE:</span>
                  <button
                    type="button"
                    data-source-id="all"
                    class={`source-pill ${effectiveActiveSourceId === null ? 'is-active' : ''}`}
                    aria-pressed={effectiveActiveSourceId === null ? 'true' : 'false'}
                    onClick={() => handleSelectSourcePill(null)}
                  >
                    全部网站（分块）
                    <span class="source-pill-count mono">{sectionAllSignals.length}</span>
                  </button>
                  {sectionWebsiteSources.map((src) => (
                    <button
                      key={src.sourceId}
                      type="button"
                      data-source-id={src.sourceId}
                      class={`source-pill ${effectiveActiveSourceId === src.sourceId ? 'is-active' : ''}`}
                      aria-pressed={effectiveActiveSourceId === src.sourceId ? 'true' : 'false'}
                      onClick={() => handleSelectSourcePill(src.sourceId)}
                    >
                      {src.label}
                      <span class="source-pill-count mono">{src.count}</span>
                    </button>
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
                {isEmptyPreviousState ? (
                  <div class="empty-state">
                    <div>
                      {activeSectionEarliestMonth
                        ? `本栏自 ${activeSectionEarliestMonth} 起开始收录，${prevMonth} 暂无历史记录`
                        : `本栏在 ${prevMonth} 暂无历史记录`}
                    </div>
                    <div class="empty-state-actions">
                      <button
                        type="button"
                        class="chip chip--link"
                        onClick={() => handleSelectDateTab('current')}
                      >
                        返回本月 ({latestMonth})
                      </button>
                    </div>
                  </div>
                ) : isArchiveMode ? (
                  <div class="archive-view">
                    {activeSectionAvailableMonths.length === 1 && activeSectionEarliestMonth && (
                      <div class="archive-info-strip" role="status">
                        {`本栏自 ${activeSectionEarliestMonth} 起开始收录，暂未积累更早历史月份；下方展示当前已收录的 1 个月记录。`}
                      </div>
                    )}

                    {archiveMonthGroups.length > 0 && (
                      <nav class="archive-anchor-bar" aria-label="归档月份快捷跳转">
                        <span class="mono vb-tag-label">MONTH:</span>
                        {archiveMonthGroups.map((group) => (
                          <a
                            key={group.period}
                            href={`#archive-month-${group.period}`}
                            data-archive-anchor={group.period}
                            class="archive-anchor-pill mono"
                            onClick={(e) => {
                              e.preventDefault();
                              const target = document.getElementById(
                                `archive-month-${group.period}`,
                              );
                              target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                            }}
                          >
                            {group.period}
                            <span class="archive-anchor-count">{group.totalCount}</span>
                          </a>
                        ))}
                      </nav>
                    )}

                    {loadingEdition && archiveMonthGroups.length === 0 ? (
                      <div class="empty-state">正在并发加载本栏历史归档…</div>
                    ) : activeSectionAvailableMonths.length === 0 ? (
                      <div class="empty-state">本栏暂未收录历史月份数据</div>
                    ) : archiveMonthGroups.length === 0 ? (
                      <div class="empty-state">
                        <span>当前筛选条件下归档中无匹配信号条目</span>
                        <div class="empty-state-actions">
                          {activeTag && (
                            <button
                              type="button"
                              class="chip chip--link"
                              onClick={() => setActiveTag(null)}
                            >
                              清除 Tag 筛选
                            </button>
                          )}
                          {effectiveActiveSourceId && (
                            <button
                              type="button"
                              class="chip chip--link"
                              onClick={() => handleSelectSourcePill(null)}
                            >
                              查看全部网站（分块）
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div class="archive-months-list">
                        {archiveMonthGroups.map((monthGroup) => (
                          <section
                            key={monthGroup.period}
                            id={`archive-month-${monthGroup.period}`}
                            class="archive-month-group"
                            data-archive-month={monthGroup.period}
                            aria-label={`${monthGroup.period} 归档月份`}
                          >
                            <div class="archive-month-head">
                              <div class="archive-month-head-left">
                                <h3 class="archive-month-period mono">{monthGroup.period}</h3>
                                <span class="archive-month-label">{monthGroup.label}</span>
                                <span class="mono archive-month-count">
                                  {monthGroup.totalCount} 条
                                </span>
                              </div>
                              <span
                                class={`chip ${monthGroup.frozen ? '' : 'chip--new'}`}
                              >
                                {monthGroup.frozen ? '已冻结归档' : '当月实时'}
                              </span>
                            </div>

                            {effectiveActiveSourceId !== null ? (
                              <div
                                class="vb-single-source-list"
                                data-active-source={effectiveActiveSourceId}
                              >
                                {monthGroup.singleSourceSignals.map((sig, idx) =>
                                  renderSignalRow(
                                    sig,
                                    idx,
                                    effectiveActiveSourceId,
                                    monthGroup.period,
                                  ),
                                )}
                              </div>
                            ) : (
                              <div class="vb-source-groups">
                                {monthGroup.sourceGroups.map((group) => (
                                  <div
                                    key={`${monthGroup.period}:${group.sourceId}`}
                                    class="vb-source-group"
                                    data-source-group={group.sourceId}
                                  >
                                    <div class="vb-source-group-head">
                                      <div class="vb-source-group-meta">
                                        <strong class="vb-source-group-name">{group.label}</strong>
                                        <span class="mono vb-source-group-count">
                                          {group.signals.length} 条
                                        </span>
                                        {group.isEventSource && (
                                          <span class="chip">按最新发布排序</span>
                                        )}
                                      </div>
                                      <button
                                        type="button"
                                        class="vb-source-group-focus"
                                        onClick={() => handleSelectSourcePill(group.sourceId)}
                                      >
                                        仅看此站 →
                                      </button>
                                    </div>
                                    <div>
                                      {group.signals.map((sig, idx) =>
                                        renderSignalRow(sig, idx, null, monthGroup.period),
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </section>
                        ))}
                      </div>
                    )}
                  </div>
                ) : visibleItems.length === 0 ? (
                  <div class="empty-state">
                    <span>
                      {loadingEdition ? '正在加载该月榜单…' : '当前筛选条件下暂未收录信号条目'}
                    </span>
                    <div class="empty-state-actions">
                      {activeTag && (
                        <button
                          type="button"
                          class="chip chip--link"
                          onClick={() => setActiveTag(null)}
                        >
                          清除 Tag 筛选
                        </button>
                      )}
                      {effectiveActiveSourceId && (
                        <button
                          type="button"
                          class="chip chip--link"
                          onClick={() => handleSelectSourcePill(null)}
                        >
                          查看全部网站（分块）
                        </button>
                      )}
                    </div>
                  </div>
                ) : effectiveActiveSourceId !== null ? (
                  <div class="vb-single-source-list" data-active-source={effectiveActiveSourceId}>
                    {singleSourceSignals.map((sig, idx) =>
                      renderSignalRow(
                        sig,
                        idx,
                        effectiveActiveSourceId,
                        edition?.period ?? latestMonth,
                      ),
                    )}
                  </div>
                ) : (
                  <div class="vb-source-groups">
                    {sourceGroups.map((group) => (
                      <section
                        key={group.sourceId}
                        class="vb-source-group"
                        data-source-group={group.sourceId}
                        aria-label={`${group.label} 网站分块`}
                      >
                        <div class="vb-source-group-head">
                          <div class="vb-source-group-meta">
                            <strong class="vb-source-group-name">{group.label}</strong>
                            <span class="mono vb-source-group-count">
                              {group.signals.length} 条
                            </span>
                            {group.isEventSource && (
                              <span class="chip">按最新发布排序</span>
                            )}
                          </div>
                          <button
                            type="button"
                            class="vb-source-group-focus"
                            onClick={() => handleSelectSourcePill(group.sourceId)}
                          >
                            仅看此站 →
                          </button>
                        </div>
                        <div>
                          {group.signals.map((sig, idx) =>
                            renderSignalRow(sig, idx, null, edition?.period ?? latestMonth),
                          )}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right Column: Permanent Bilingual Inspector (> 1240px in Sections) / Slide-over Drawer (Discover & <= 1240px) */}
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
                  <span class="chip mono">{selectedDelta.sourceLabel}</span>
                  {(isArchiveMode || isHistoricalView) && (
                    <span class="chip mono" data-inspector-period={selectedPeriod}>
                      {selectedPeriod}
                    </span>
                  )}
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
                <a href={selectedSignal.url} target="_blank" rel="noopener noreferrer">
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
                      if (isDiscover) {
                        handleSelectSection(selectedSignal.section, null);
                      }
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
                    原生热度 · <span class="mono">{selectedDelta.sourceLabel}</span>
                  </strong>
                  <span class={metricValueClass(selectedDelta.tone)}>{selectedDelta.main}</span>
                </div>
                <div class="vb-metric-row">
                  <span>
                    {selectedDelta.kindLabel}：
                    <strong class="mono">{selectedDelta.interval}</strong>
                  </span>
                  {selectedSignal.co_sources.length > 0 && (
                    <span class="mono delta-sub">共现 {selectedSignal.co_sources.length} 源</span>
                  )}
                </div>
                {!selectedDelta.isRecalled && selectedSignal.primary_metric.appearances && (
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
                  {Object.entries(selectedSignal.sources).map(([key, src]) => {
                    const resolvedKey = resolveWebsiteSourceId(key, selectedSignal.id);
                    const isFocused =
                      inspectorSourceContext !== null && resolvedKey === inspectorSourceContext;
                    const isPrimary = resolvedKey === getPrimarySourceId(selectedSignal);
                    return (
                      <div
                        key={key}
                        class={`vb-source-item ${isFocused ? 'is-focused' : ''}`}
                      >
                        <div class="vb-source-item-label">
                          <strong>{src.label}</strong>
                          {isPrimary && <span class="chip">主源</span>}
                        </div>
                        <span class="mono">
                          {src.delta && src.delta !== src.value && src.delta !== `+${src.value}`
                            ? `${src.delta} · ${src.value}`
                            : (src.delta ?? src.value)}
                        </span>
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
                    );
                  })}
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
                          handleSelectSection(rel.section, null);
                          if (activeTag && !rel.tags.includes(activeTag)) {
                            setActiveTag(null);
                          }
                          setSelectedKey(makeSignalSelectionKey(latestMonth, rel.id));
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
                  const delta = formatSignalMetric(sig, null);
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
                        <div class={metricValueClass(delta.tone)}>{delta.main}</div>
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
