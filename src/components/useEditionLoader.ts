import { useCallback, useRef, useState } from 'preact/hooks';
import {
  stripLegacySectionsFromEdition,
  validateEdition,
  type ArchiveLockedResponse,
  type Edition,
  type EditionIndex,
  type MonthIndexEntry,
  type SectionId,
} from '@shared/index';
import {
  getSectionAvailableMonths,
  getSectionMonthEntry,
  type SectionDateTab,
} from '@src/lib/archive-view';
import { signalHasWebsiteSource } from '@src/lib/signals-view';
import {
  fetchArchivePeriodFromApi,
  type ArchivePeriodFetchResult,
} from './vip-api-client';
import { buildEditionUrl } from './workbench-helpers';

export interface UseEditionLoaderParams {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  latestMonth: string;
  prevMonth: string;
  basePath: string;
}

export function useEditionLoader({
  initialIndex,
  initialEdition,
  latestMonth,
  prevMonth,
  basePath,
}: UseEditionLoaderParams) {
  const [editionsByPeriod, setEditionsByPeriod] = useState<Record<string, Edition>>(() => ({
    [latestMonth]: initialEdition,
  }));
  const [lockedPreviewsBySection, setLockedPreviewsBySection] = useState<
    Partial<Record<SectionId, ArchiveLockedResponse | null>>
  >({});
  const [staticLockedSections, setStaticLockedSections] = useState<
    Partial<Record<SectionId, boolean>>
  >({});
  const [loadingEdition, setLoadingEdition] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const cacheRef = useRef<Map<string, Edition>>(new Map([[latestMonth, initialEdition]]));
  const inFlightRef = useRef<Map<string, Promise<Edition>>>(new Map());
  const inFlightPrivateRef = useRef<Map<string, Promise<ArchivePeriodFetchResult>>>(new Map());
  const requestSeqRef = useRef<number>(0);

  const isPublicPeriod = useCallback(
    (period: string) => period === latestMonth || period === prevMonth,
    [latestMonth, prevMonth],
  );

  const storeEdition = useCallback((period: string, edition: Edition) => {
    cacheRef.current.set(period, edition);
    setEditionsByPeriod((prev) =>
      prev[period] === edition ? prev : { ...prev, [period]: edition },
    );
  }, []);

  const cancelPendingLoads = useCallback(() => {
    requestSeqRef.current += 1;
    setLoadingEdition(false);
    setLoadError(null);
  }, []);

  const clearLockedPreviews = useCallback(() => {
    setLockedPreviewsBySection({});
    setStaticLockedSections({});
  }, []);

  const evictPrivateArchives = useCallback(() => {
    for (const period of [...cacheRef.current.keys()]) {
      if (!isPublicPeriod(period)) {
        cacheRef.current.delete(period);
      }
    }
    setEditionsByPeriod((prev) => {
      const next: Record<string, Edition> = {};
      for (const [period, ed] of Object.entries(prev)) {
        if (isPublicPeriod(period)) {
          next[period] = ed;
        }
      }
      return next;
    });
    setLockedPreviewsBySection({});
    setStaticLockedSections({});
  }, [isPublicPeriod]);

  const fetchPublicMonthEdition = useCallback(
    async (entry: MonthIndexEntry): Promise<Edition> => {
      const cached = cacheRef.current.get(entry.period);
      if (cached) return cached;

      const existing = inFlightRef.current.get(entry.period);
      if (existing) return existing;

      const promise = (async () => {
        const response = await fetch(buildEditionUrl(basePath, entry.path));
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const raw = stripLegacySectionsFromEdition(await response.json());
        const validated = validateEdition(raw);
        if (!validated.ok || !validated.value) {
          throw new Error(validated.errors.join('; ') || 'Invalid edition payload');
        }
        storeEdition(entry.period, validated.value);
        return validated.value;
      })();

      inFlightRef.current.set(entry.period, promise);
      try {
        return await promise;
      } finally {
        inFlightRef.current.delete(entry.period);
      }
    },
    [basePath, storeEdition],
  );

  const fetchPrivateMonthDeduped = useCallback(
    async (period: string, section: SectionId): Promise<ArchivePeriodFetchResult> => {
      const cached = cacheRef.current.get(period);
      if (cached) {
        return { kind: 'full', edition: cached };
      }
      const key = `${period}:${section}`;
      const existing = inFlightPrivateRef.current.get(key);
      if (existing) return existing;

      const promise = fetchArchivePeriodFromApi(basePath, period, section);
      inFlightPrivateRef.current.set(key, promise);
      try {
        return await promise;
      } finally {
        inFlightPrivateRef.current.delete(key);
      }
    },
    [basePath],
  );

  const loadForDateTab = useCallback(
    (
      activeSection: SectionId,
      nextTab: SectionDateTab,
      activeSourceId: string | null,
      onClearIncompatibleSource: () => void,
      isPro = false,
    ) => {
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
        void fetchPublicMonthEdition(entry)
          .then((loaded) => {
            if (requestSeqRef.current !== seq) return;
            if (activeSection !== 'package-pulse' && activeSourceId) {
              const hasSource = loaded.signals.some(
                (s) => s.section === activeSection && signalHasWebsiteSource(s, activeSourceId),
              );
              if (!hasSource) onClearIncompatibleSource();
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

      // Archive mode: split public months (本月/上月) vs private historical months (behind /api/archive/[period])
      const available = getSectionAvailableMonths(initialIndex, activeSection);
      const publicUncached = available.filter(
        (m) => isPublicPeriod(m.period) && !cacheRef.current.has(m.period),
      );
      const privateMonths = available.filter((m) => !isPublicPeriod(m.period));
      const privateUncached = privateMonths.filter((m) => !cacheRef.current.has(m.period));

      if (publicUncached.length === 0 && privateUncached.length === 0) {
        setLoadingEdition(false);
        return;
      }

      setLoadingEdition(true);

      const loadArchive = async () => {
        const publicPromises = publicUncached.map((entry) => fetchPublicMonthEdition(entry));

        if (privateUncached.length === 0) {
          const publicResults = await Promise.allSettled(publicPromises);
          if (requestSeqRef.current !== seq) return;
          const failedPublic = publicUncached
            .filter((_, idx) => publicResults[idx]?.status === 'rejected')
            .map((m) => m.period);
          if (failedPublic.length > 0) {
            setLoadError(`部分公开月刊加载失败：${failedPublic.join('、')}`);
          }
          return;
        }

        if (isPro) {
          const [publicResults, privateResults] = await Promise.all([
            Promise.allSettled(publicPromises),
            Promise.all(
              privateUncached.map((entry) =>
                fetchPrivateMonthDeduped(entry.period, activeSection).then((res) => ({
                  entry,
                  res,
                })),
              ),
            ),
          ]);
          if (requestSeqRef.current !== seq) return;

          let anyLocked: ArchiveLockedResponse | null = null;
          let anyUnavailable = false;
          for (const item of privateResults) {
            if (item.res.kind === 'full') {
              storeEdition(item.entry.period, item.res.edition);
            } else if (item.res.kind === 'locked') {
              anyLocked = anyLocked ?? item.res.preview;
            } else {
              anyUnavailable = true;
            }
          }
          if (anyLocked) {
            setLockedPreviewsBySection((prev) => ({ ...prev, [activeSection]: anyLocked }));
          } else if (anyUnavailable) {
            setStaticLockedSections((prev) => ({ ...prev, [activeSection]: true }));
          } else {
            setLockedPreviewsBySection((prev) => ({ ...prev, [activeSection]: null }));
            setStaticLockedSections((prev) => ({ ...prev, [activeSection]: false }));
          }

          const failedPublic = publicUncached
            .filter((_, idx) => publicResults[idx]?.status === 'rejected')
            .map((m) => m.period);
          if (failedPublic.length > 0) {
            setLoadError(`部分公开月刊加载失败：${failedPublic.join('、')}`);
          }
          return;
        }

        // Free user with private historical months: load public prev month + probe newest private month for server-truncated 3-item preview
        const firstPrivate = privateUncached[0]!;
        const [publicResults, probeResult] = await Promise.all([
          Promise.allSettled(publicPromises),
          fetchPrivateMonthDeduped(firstPrivate.period, activeSection),
        ]);
        if (requestSeqRef.current !== seq) return;

        if (probeResult.kind === 'locked') {
          setLockedPreviewsBySection((prev) => ({ ...prev, [activeSection]: probeResult.preview }));
          setStaticLockedSections((prev) => ({ ...prev, [activeSection]: false }));
        } else if (probeResult.kind === 'full') {
          // Server recognized valid Pro cookie before /api/vip/me finished -> fetch remaining private months
          storeEdition(firstPrivate.period, probeResult.edition);
          setLockedPreviewsBySection((prev) => ({ ...prev, [activeSection]: null }));
          setStaticLockedSections((prev) => ({ ...prev, [activeSection]: false }));
          const rest = privateUncached.slice(1);
          if (rest.length > 0) {
            const restResults = await Promise.all(
              rest.map((entry) =>
                fetchPrivateMonthDeduped(entry.period, activeSection).then((res) => ({
                  entry,
                  res,
                })),
              ),
            );
            if (requestSeqRef.current !== seq) return;
            for (const item of restResults) {
              if (item.res.kind === 'full') {
                storeEdition(item.entry.period, item.res.edition);
              }
            }
          }
        } else {
          // Pure-static mirror (404 / no backend): zero error alert, mark section as static-locked
          setStaticLockedSections((prev) => ({ ...prev, [activeSection]: true }));
        }

        const failedPublic = publicUncached
          .filter((_, idx) => publicResults[idx]?.status === 'rejected')
          .map((m) => m.period);
        if (failedPublic.length > 0) {
          setLoadError(`部分公开月刊加载失败：${failedPublic.join('、')}`);
        }
      };

      void loadArchive().finally(() => {
        if (requestSeqRef.current === seq) {
          setLoadingEdition(false);
        }
      });
    },
    [
      fetchPrivateMonthDeduped,
      fetchPublicMonthEdition,
      initialIndex,
      isPublicPeriod,
      prevMonth,
      storeEdition,
    ],
  );

  return {
    editionsByPeriod,
    lockedPreviewsBySection,
    staticLockedSections,
    loadingEdition,
    loadError,
    cancelPendingLoads,
    clearLockedPreviews,
    evictPrivateArchives,
    loadForDateTab,
  };
}
