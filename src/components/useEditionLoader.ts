import { useRef, useState } from 'preact/hooks';
import {
  stripLegacySectionsFromEdition,
  validateEdition,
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
  const [loadingEdition, setLoadingEdition] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const cacheRef = useRef<Map<string, Edition>>(new Map([[latestMonth, initialEdition]]));
  const inFlightRef = useRef<Map<string, Promise<Edition>>>(new Map());
  const requestSeqRef = useRef<number>(0);

  const cancelPendingLoads = () => {
    requestSeqRef.current += 1;
    setLoadingEdition(false);
    setLoadError(null);
  };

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
      const raw = stripLegacySectionsFromEdition(await response.json());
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

  const loadForDateTab = (
    activeSection: SectionId,
    nextTab: SectionDateTab,
    activeSourceId: string | null,
    onClearIncompatibleSource: () => void,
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
      void fetchMonthEdition(entry)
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

  return {
    editionsByPeriod,
    loadingEdition,
    loadError,
    cancelPendingLoads,
    loadForDateTab,
  };
}
