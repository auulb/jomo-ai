import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CONTROLLED_TAGS,
  SECTION_MAP,
  getWebsiteSourceLabel,
  type ControlledTag,
  type Edition,
  type EditionIndex,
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
  formatSignalMetric,
  getDefaultSortForSlice,
  getSectionWebsiteSources,
  getSignalsForSource,
  groupSignalsByPrimarySource,
  signalHasWebsiteSource,
  type SortMode,
} from '@src/lib/signals-view';
import { DiscoverOverview } from './DiscoverOverview';
import { KpiGrid } from './KpiGrid';
import { PackagePulseView } from './PackagePulseView';
import { SearchModal, type SearchHit } from './SearchModal';
import { SectionSignalPanel } from './SectionSignalPanel';
import { SignalInspector } from './SignalInspector';
import { TopNav } from './TopNav';
import { VipPricingModal, type VipModalTab } from './VipPricingModal';
import { VipToolsDrawer, type VipToolsTab } from './VipToolsDrawer';
import { useEditionLoader } from './useEditionLoader';
import { useVipSession } from './useVipSession';
import { useWorkbenchKeyboard } from './useWorkbenchKeyboard';
import { formatGithubAuthErrorMessage } from './vip-api-client';
import {
  buildPackageArchiveMonths,
  buildWorkbenchKpis,
  detectInitialTheme,
  matchesSearchQuery,
  type ThemeMode,
} from './workbench-helpers';

export interface WorkbenchProps {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  basePath: string;
}

export function Workbench({ initialIndex, initialEdition, basePath }: WorkbenchProps) {
  const latestMonth = initialEdition.period || initialIndex.latest_month;
  const prevMonth = useMemo(() => getPreviousCalendarMonth(latestMonth), [latestMonth]);

  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const [dateTab, setDateTab] = useState<SectionDateTab>('current');
  const [vipModalTab, setVipModalTab] = useState<VipModalTab | null>(null);
  const [oauthAuthError, setOauthAuthError] = useState<string | null>(null);
  const [accountNotice, setAccountNotice] = useState<string | null>(null);
  const [toolsDrawerTab, setToolsDrawerTab] = useState<VipToolsTab | null>(null);
  const [activeSection, setActiveSection] = useState<'discover' | SectionId>('discover');
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);

  const activeSectionRef = useRef<'discover' | SectionId>(activeSection);
  activeSectionRef.current = activeSection;
  const dateTabRef = useRef<SectionDateTab>(dateTab);
  dateTabRef.current = dateTab;
  const activeSourceIdRef = useRef<string | null>(activeSourceId);
  activeSourceIdRef.current = activeSourceId;

  const {
    editionsByPeriod,
    lockedPreviewsBySection,
    staticLockedSections,
    loadingEdition,
    loadError,
    cancelPendingLoads,
    clearLockedPreviews,
    evictPrivateArchives,
    loadForDateTab,
  } = useEditionLoader({
    initialIndex,
    initialEdition,
    latestMonth,
    prevMonth,
    basePath,
  });

  const {
    vipSession,
    apiAvailable,
    redeem,
    sendOtp,
    verifyOtp,
    logout,
    deleteAccount,
    markHasApiToken,
    updateAlertSummary,
  } = useVipSession({
    basePath,
    onProStatusChange: (nextSession, prevIsPro) => {
      if (nextSession.isPro && !prevIsPro) {
        clearLockedPreviews();
        if (activeSectionRef.current !== 'discover' && dateTabRef.current === 'archive') {
          loadForDateTab(
            activeSectionRef.current,
            'archive',
            activeSourceIdRef.current,
            () => setActiveSourceId(null),
            true,
          );
        }
      } else if (!nextSession.isPro && prevIsPro) {
        setToolsDrawerTab(null);
        evictPrivateArchives();
        if (activeSectionRef.current !== 'discover' && dateTabRef.current === 'archive') {
          loadForDateTab(
            activeSectionRef.current,
            'archive',
            activeSourceIdRef.current,
            () => setActiveSourceId(null),
            false,
          );
        }
      }
    },
  });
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

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.location) return;
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get('vip_auth_error');
    if (!errorCode) return;

    setOauthAuthError(formatGithubAuthErrorMessage(errorCode));
    setVipModalTab('login');

    params.delete('vip_auth_error');
    const nextSearch = params.toString();
    const cleanedUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    try {
      window.history.replaceState(window.history.state, '', cleanedUrl);
    } catch {
      // Ignore History API restrictions
    }
  }, []);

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

  const handleSelectDateTab = (nextTab: SectionDateTab) => {
    if (activeSection === 'discover') return;
    setDateTab(nextTab);
    loadForDateTab(
      activeSection,
      nextTab,
      activeSourceId,
      () => setActiveSourceId(null),
      vipSession.isPro,
    );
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
  }, [
    isArchiveMode,
    isDiscover,
    isPackagePulse,
    activeSectionAvailableMonths,
    editionsByPeriod,
    activeSection,
  ]);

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

  const displayedTags = useMemo(
    () => (showAllTags ? [...CONTROLLED_TAGS] : rankedTags.slice(0, 8)),
    [showAllTags, rankedTags],
  );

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

  const activeLockedPreview =
    !isDiscover && !isPackagePulse ? (lockedPreviewsBySection[activeSection] ?? null) : null;
  const activeStaticLocked =
    !isDiscover && !isPackagePulse ? Boolean(staticLockedSections[activeSection]) : false;
  const hasLockedArchive =
    isArchiveMode && !vipSession.isPro && (activeLockedPreview !== null || activeStaticLocked);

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
      if (hasLockedArchive && activeLockedPreview && activeLockedPreview.preview_signals.length > 0) {
        return activeLockedPreview.preview_signals.map((signal) => ({
          key: makeSignalSelectionKey(activeLockedPreview.period, signal.id),
          period: activeLockedPreview.period,
          frozen: activeLockedPreview.frozen,
          signal,
        }));
      }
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
    hasLockedArchive,
    activeLockedPreview,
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

  const loadedPeriodKeys = useMemo(
    () => Object.keys(editionsByPeriod).sort((a, b) => b.localeCompare(a)),
    [editionsByPeriod],
  );
  const isCrossMonthSearch = isArchiveMode && loadedPeriodKeys.length > 1;

  const searchHits: SearchHit[] = useMemo(() => {
    if (!searchOpen) return [];
    if (isCrossMonthSearch) {
      const results: SearchHit[] = [];
      for (const period of loadedPeriodKeys) {
        const ed = editionsByPeriod[period];
        if (!ed) continue;
        for (const sig of ed.signals) {
          if (matchesSearchQuery(sig, searchQuery)) {
            results.push({ signal: sig, period: ed.period });
            if (results.length >= 12) return results;
          }
        }
      }
      return results;
    }
    return activeEdition.signals
      .filter((sig) => matchesSearchQuery(sig, searchQuery))
      .slice(0, 12)
      .map((signal) => ({ signal, period: activeEdition.period }));
  }, [isCrossMonthSearch, loadedPeriodKeys, editionsByPeriod, activeEdition, searchOpen, searchQuery]);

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
    cancelPendingLoads();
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

  const handleJumpToTagFromDiscover = (tag: ControlledTag) => {
    const matchingSection =
      initialEdition.signals.find((s) => s.tags.includes(tag))?.section ?? 'open-source';
    handleSelectSection(matchingSection, null);
    setActiveTag(tag);
  };

  const handleSearchFromDiscover = (query: string) => {
    setSearchQuery(query);
    setSearchOpen(true);
  };

  const handleSelectSourcePill = (sourceId: string | null) => {
    setActiveSourceId(sourceId);
    const sliceSigs = sourceId
      ? sectionAllSignals.filter((s) => signalHasWebsiteSource(s, sourceId))
      : sectionAllSignals;
    setSortBy(getDefaultSortForSlice(sliceSigs, sourceId));
  };

  const navigateToSignal = (
    targetSignal: Signal,
    targetPeriod: string,
    openDrawer = false,
  ) => {
    const targetSection = targetSignal.section;
    cancelPendingLoads();

    let nextDateTab: SectionDateTab;
    if (targetPeriod === latestMonth) {
      nextDateTab = 'current';
    } else if (dateTab === 'archive') {
      nextDateTab = 'archive';
    } else if (
      targetPeriod === prevMonth &&
      getSectionMonthEntry(initialIndex, targetSection, prevMonth) !== null
    ) {
      nextDateTab = 'previous';
    } else {
      nextDateTab = 'archive';
    }

    setDateTab(nextDateTab);
    setActiveSection(targetSection);
    setActiveSourceId(null);
    setDiscoverInspectSourceId(null);

    const targetEdition = editionsByPeriod[targetPeriod] ?? activeEdition;
    const secSigs = targetEdition.signals.filter((s) => s.section === targetSection);
    setSortBy(getDefaultSortForSlice(secSigs, null));

    if (activeTag && !targetSignal.tags.includes(activeTag)) {
      setActiveTag(null);
    }
    setSelectedKey(makeSignalSelectionKey(targetPeriod, targetSignal.id));
    if (openDrawer) {
      setDrawerOpen(true);
    }
  };

  const handleSelectSearchHit = (hit: SearchHit) => {
    navigateToSignal(hit.signal, hit.period, true);
    setSearchOpen(false);
  };

  useWorkbenchKeyboard({
    visibleItems,
    selectedKey: selectedItem?.key,
    isPackagePulse,
    searchOpen,
    drawerOpen,
    modalOpen: Boolean(vipModalTab || toolsDrawerTab),
    onToggleSearch: () => setSearchOpen((prev) => !prev),
    onCloseSearch: () => setSearchOpen(false),
    onCloseDrawer: () => setDrawerOpen(false),
    onSelectKey: setSelectedKey,
  });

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

  const activeSecMeta = isDiscover ? null : SECTION_MAP[activeSection];
  const isHistoricalView =
    !isDiscover &&
    !isArchiveMode &&
    edition !== null &&
    (edition.frozen || edition.period !== latestMonth);
  const isEmptyPreviousState = isPreviousMode && !hasPreviousData;

  const archiveIndexTotal = useMemo(() => {
    if (isDiscover) return 0;
    return activeSectionAvailableMonths.reduce(
      (sum, entry) => sum + (entry.section_counts?.[activeSection] ?? 0),
      0,
    );
  }, [isDiscover, activeSectionAvailableMonths, activeSection]);

  const packageArchiveMonths = useMemo(
    () =>
      isArchiveMode && isPackagePulse
        ? buildPackageArchiveMonths(activeSectionAvailableMonths, editionsByPeriod)
        : [],
    [isArchiveMode, isPackagePulse, activeSectionAvailableMonths, editionsByPeriod],
  );

  const archivePackageTotal = useMemo(
    () => packageArchiveMonths.reduce((sum, m) => sum + m.totalCount, 0),
    [packageArchiveMonths],
  );
  const archiveTotalItems = isPackagePulse
    ? archivePackageTotal || archiveIndexTotal
    : archiveAllItems.length || archiveIndexTotal;

  const kpis = buildWorkbenchKpis({
    initialIndex,
    initialEdition,
    edition,
    activeEdition,
    basePath,
    latestMonth,
    prevMonth,
    isDiscover,
    isPackagePulse,
    isArchiveMode,
    isEmptyPreviousState,
    isHistoricalView,
    loadingEdition,
    activeSectionName: activeSecMeta?.name ?? '',
    availableMonths: activeSectionAvailableMonths,
    earliestMonth: activeSectionEarliestMonth,
    archiveTotalItems,
    visibleCount: visibleItems.length,
    websiteSourceCount: sectionWebsiteSources.length,
  });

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

  const handleSelectRow = (rowKey: string, openDrawer: boolean) => {
    setSelectedKey(rowKey);
    if (openDrawer) {
      setDrawerOpen(true);
    }
  };

  const shellClass = isPackagePulse
    ? 'vb-shell vb-shell--wide'
    : isDiscover
      ? 'vb-shell vb-shell--wide vb-shell--discover'
      : 'vb-shell';

  return (
    <div class="jomo-app">
      <TopNav
        basePath={basePath}
        activeSection={activeSection}
        theme={theme}
        isPro={vipSession.isPro}
        isAuthenticated={vipSession.authenticated}
        onSelectSection={(sec) => handleSelectSection(sec)}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenLogin={() => setVipModalTab(vipSession.authenticated ? 'upgrade' : 'login')}
        onOpenPro={() => setVipModalTab('upgrade')}
        onToggleTheme={handleToggleTheme}
      />

      <main class={shellClass}>
        <section class="vb-center" aria-label="当期指标与信号列表">
          {accountNotice && (
            <div class="notice-strip notice-strip--frozen" role="status">
              <span>{accountNotice}</span>
              <button
                type="button"
                class="chip"
                onClick={() => setAccountNotice(null)}
              >
                知道了
              </button>
            </div>
          )}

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

          {isPackagePulse && <KpiGrid kpis={kpis} />}

          {isDiscover ? (
            <DiscoverOverview
              latestMonth={latestMonth}
              frozen={initialEdition.frozen}
              cards={discoverCards}
              selectedSignalId={selectedSignal?.id ?? null}
              drawerOpen={drawerOpen}
              isPro={vipSession.isPro}
              onDrillDown={handleDrillDownFromDiscover}
              onInspectSignal={(sig, sourceId) => {
                setSelectedKey(makeSignalSelectionKey(latestMonth, sig.id));
                setDiscoverInspectSourceId(sourceId);
                setDrawerOpen(true);
              }}
              onSearchWithQuery={handleSearchFromDiscover}
              onJumpToTag={handleJumpToTagFromDiscover}
              onOpenUpgrade={() => setVipModalTab('upgrade')}
            />
          ) : isPackagePulse ? (
            <PackagePulseView
              dateTab={dateTab}
              latestMonth={latestMonth}
              prevMonth={prevMonth}
              availableMonths={activeSectionAvailableMonths}
              earliestMonth={activeSectionEarliestMonth}
              isEmptyPreviousState={isEmptyPreviousState}
              isArchiveMode={isArchiveMode}
              loadingEdition={loadingEdition}
              currentPackages={edition?.packages ?? null}
              archiveMonths={packageArchiveMonths}
              onSelectDateTab={handleSelectDateTab}
            />
          ) : (
            <SectionSignalPanel
              basePath={basePath}
              sectionName={activeSecMeta?.name ?? ''}
              dateTab={dateTab}
              latestMonth={latestMonth}
              prevMonth={prevMonth}
              currentPeriod={edition?.period ?? latestMonth}
              availableMonths={activeSectionAvailableMonths}
              earliestMonth={activeSectionEarliestMonth}
              isEmptyPreviousState={isEmptyPreviousState}
              isArchiveMode={isArchiveMode}
              loadingEdition={loadingEdition}
              visibleCount={visibleItems.length}
              sectionAllCount={sectionAllSignals.length}
              websiteSources={sectionWebsiteSources}
              effectiveActiveSourceId={effectiveActiveSourceId}
              activeSourceLabel={activeSourceLabel}
              sortBy={sortBy}
              activeTag={activeTag}
              displayedTags={displayedTags}
              showAllTags={showAllTags}
              sourceGroups={sourceGroups}
              singleSourceSignals={singleSourceSignals}
              archiveMonthGroups={archiveMonthGroups}
              selectedKey={selectedItem?.key}
              isPro={vipSession.isPro}
              apiAvailable={apiAvailable}
              hasLockedArchive={hasLockedArchive}
              lockedPreview={activeLockedPreview}
              archiveIndexTotal={archiveIndexTotal}
              onSelectDateTab={handleSelectDateTab}
              onSelectSort={setSortBy}
              onSelectSourcePill={handleSelectSourcePill}
              onSelectTag={setActiveTag}
              onToggleTag={(tag) => setActiveTag((prev) => (prev === tag ? null : tag))}
              onToggleShowAllTags={() => setShowAllTags((prev) => !prev)}
              onSelectRow={handleSelectRow}
              onOpenVipModal={(tab) => setVipModalTab(tab)}
              onOpenTools={(tab) => setToolsDrawerTab(tab)}
              onRedeem={redeem}
            />
          )}
        </section>

        {!isPackagePulse && selectedSignal && selectedDelta && (
          <SignalInspector
            basePath={basePath}
            signal={selectedSignal}
            metric={selectedDelta}
            selectedPeriod={selectedPeriod}
            showPeriodBadge={isArchiveMode || isHistoricalView}
            inspectorSourceContext={inspectorSourceContext}
            relatedSignals={relatedSignals}
            drawerOpen={drawerOpen}
            onCloseDrawer={() => setDrawerOpen(false)}
            onSelectTag={(tag) => {
              if (isDiscover) {
                handleSelectSection(selectedSignal.section, null);
              }
              setActiveTag(tag);
              setDrawerOpen(false);
            }}
            onNavigateRelated={(rel) => navigateToSignal(rel, selectedPeriod, false)}
          />
        )}
      </main>

      {searchOpen && (
        <SearchModal
          inputRef={searchInputRef}
          query={searchQuery}
          hits={searchHits}
          showPeriodBadge={isCrossMonthSearch}
          activeIdx={searchActiveIdx}
          onChangeQuery={setSearchQuery}
          onChangeActiveIdx={setSearchActiveIdx}
          onSelectHit={handleSelectSearchHit}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {vipModalTab && (
        <VipPricingModal
          basePath={basePath}
          initialTab={vipModalTab}
          initialError={oauthAuthError}
          vipSession={vipSession}
          apiAvailable={apiAvailable}
          onClose={() => {
            setVipModalTab(null);
            setOauthAuthError(null);
          }}
          onClearInitialError={() => setOauthAuthError(null)}
          onRedeem={redeem}
          onSendOtp={sendOtp}
          onVerifyOtp={verifyOtp}
          onLogout={async () => {
            setToolsDrawerTab(null);
            await logout();
          }}
          onDeleteAccount={async () => {
            const res = await deleteAccount();
            if (res.ok) {
              setToolsDrawerTab(null);
              evictPrivateArchives();
              setAccountNotice('账号已注销，相关个人数据、推送配置与登录会话已彻底清除。');
            }
            return res;
          }}
        />
      )}

      {toolsDrawerTab && vipSession.isPro && !isDiscover && !isPackagePulse && (
        <VipToolsDrawer
          basePath={basePath}
          initialTab={toolsDrawerTab}
          vipSession={vipSession}
          sectionId={activeSection}
          sectionName={activeSecMeta?.name ?? ''}
          currentPeriod={edition?.period ?? latestMonth}
          isArchiveMode={isArchiveMode}
          onClose={() => setToolsDrawerTab(null)}
          onTokenRotated={markHasApiToken}
          onAlertUpdated={updateAlertSummary}
        />
      )}
    </div>
  );
}
