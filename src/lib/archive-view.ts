import {
  WEBSITE_SOURCE_SECTION,
  getWebsiteSourceLabel,
  getWebsiteSourceOrder,
  resolveWebsiteSourceId,
  type ControlledTag,
  type Edition,
  type EditionIndex,
  type MonthIndexEntry,
  type SectionId,
  type Signal,
} from '@shared/index';
import {
  getPrimarySourceId,
  getSignalsForSource,
  groupSignalsByPrimarySource,
  isEventForSource,
  type SortMode,
  type SourceSignalGroup,
  type WebsiteSourceOption,
} from './signals-view';

export type SectionDateTab = 'current' | 'previous' | 'archive';

export interface SignalSelectionItem {
  key: string;
  period: string;
  frozen: boolean;
  signal: Signal;
}

export interface ArchiveMonthGroup {
  period: string;
  label: string;
  frozen: boolean;
  totalCount: number;
  sourceGroups: SourceSignalGroup[];
  singleSourceSignals: Signal[];
  items: SignalSelectionItem[];
}

export function makeSignalSelectionKey(period: string, signalId: string): string {
  return `${period}::${signalId}`;
}

export function getPreviousCalendarMonth(period: string): string {
  const match = period.trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) return period;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month <= 1) {
    return `${year - 1}-12`;
  }
  return `${year}-${String(month - 1).padStart(2, '0')}`;
}

/**
 * Returns all months in `index.months` that have >0 entries for `section`,
 * ordered strictly descending (e.g. 2026-12 down to 2025-12, naturally skipping
 * uncollected months like 2026-09 or months where `section_counts[section]` is 0).
 */
export function getSectionAvailableMonths(
  index: EditionIndex,
  section: SectionId,
): MonthIndexEntry[] {
  return index.months
    .filter((entry) => (entry.section_counts?.[section] ?? 0) > 0)
    .sort((a, b) => b.period.localeCompare(a.period));
}

export function getSectionMonthEntry(
  index: EditionIndex,
  section: SectionId,
  period: string,
): MonthIndexEntry | null {
  const entry = index.months.find((m) => m.period === period);
  if (!entry) return null;
  return (entry.section_counts?.[section] ?? 0) > 0 ? entry : null;
}

export function getSectionEarliestMonth(
  index: EditionIndex,
  section: SectionId,
): string | null {
  const months = getSectionAvailableMonths(index, section);
  return months.length > 0 ? months[months.length - 1]!.period : null;
}

/**
 * Collects all Signal entries across loaded archive months for `section`,
 * preserving `(period, signal)` provenance so duplicate canonical IDs across
 * different months remain distinct selectable items.
 */
export function collectArchiveSectionItems(
  availableMonths: readonly MonthIndexEntry[],
  editionsByPeriod: Readonly<Record<string, Edition>>,
  section: SectionId,
): SignalSelectionItem[] {
  const items: SignalSelectionItem[] = [];
  for (const monthEntry of availableMonths) {
    const ed = editionsByPeriod[monthEntry.period];
    if (!ed) continue;
    for (const signal of ed.signals) {
      if (signal.section !== section) continue;
      items.push({
        key: makeSignalSelectionKey(monthEntry.period, signal.id),
        period: monthEntry.period,
        frozen: ed.frozen,
        signal,
      });
    }
  }
  return items;
}

/**
 * Computes website Source filter pills across all loaded archive `(period, signal)`
 * items, counting distinct `(period, signal.id)` occurrences per website.
 */
export function getArchiveWebsiteSources(
  archiveItems: readonly SignalSelectionItem[],
  section: SectionId,
): WebsiteSourceOption[] {
  const sourceItemKeys = new Map<string, Set<string>>();
  const sourceSignals = new Map<string, Signal[]>();
  const fallbackLabels = new Map<string, string>();

  const register = (sourceId: string, item: SignalSelectionItem, label?: string) => {
    let set = sourceItemKeys.get(sourceId);
    if (!set) {
      set = new Set<string>();
      sourceItemKeys.set(sourceId, set);
      sourceSignals.set(sourceId, []);
    }
    if (!set.has(item.key)) {
      set.add(item.key);
      sourceSignals.get(sourceId)!.push(item.signal);
    }
    if (label && !fallbackLabels.has(sourceId)) {
      fallbackLabels.set(sourceId, label);
    }
  };

  for (const item of archiveItems) {
    const sig = item.signal;
    const primaryId = getPrimarySourceId(sig);
    register(primaryId, item, sig.primary_metric.source);

    for (const [rawKey, entry] of Object.entries(sig.sources)) {
      const resolvedId = resolveWebsiteSourceId(rawKey, sig.id);
      const ownerSection = WEBSITE_SOURCE_SECTION[resolvedId];
      if (ownerSection === undefined || ownerSection === section) {
        register(resolvedId, item, entry.label);
      }
    }
  }

  return [...sourceItemKeys.entries()]
    .sort(([a], [b]) => {
      const oa = getWebsiteSourceOrder(a);
      const ob = getWebsiteSourceOrder(b);
      return oa !== ob ? oa - ob : a.localeCompare(b);
    })
    .map(([sourceId, keys]) => {
      const matched = sourceSignals.get(sourceId) ?? [];
      return {
        sourceId,
        label: getWebsiteSourceLabel(sourceId, fallbackLabels.get(sourceId)),
        count: keys.size,
        isEventSource:
          matched.length > 0 && matched.every((sig) => isEventForSource(sig, sourceId)),
      };
    });
}

/**
 * Builds descending per-month groups for continuous archive rendering.
 * Months whose filtered signals become empty are automatically omitted.
 */
export function buildArchiveMonthGroups(
  availableMonths: readonly MonthIndexEntry[],
  editionsByPeriod: Readonly<Record<string, Edition>>,
  section: SectionId,
  activeTag: ControlledTag | null,
  activeSourceId: string | null,
  sortBy: SortMode,
): ArchiveMonthGroup[] {
  const groups: ArchiveMonthGroup[] = [];

  for (const monthEntry of availableMonths) {
    const ed = editionsByPeriod[monthEntry.period];
    if (!ed) continue;

    const sectionSignals = ed.signals.filter((s) => s.section === section);
    const tagFiltered = activeTag
      ? sectionSignals.filter((s) => s.tags.includes(activeTag))
      : sectionSignals;

    if (activeSourceId !== null) {
      const singleSourceSignals = getSignalsForSource(tagFiltered, activeSourceId, sortBy);
      if (singleSourceSignals.length === 0) continue;
      groups.push({
        period: monthEntry.period,
        label: monthEntry.label,
        frozen: ed.frozen,
        totalCount: singleSourceSignals.length,
        sourceGroups: [],
        singleSourceSignals,
        items: singleSourceSignals.map((signal) => ({
          key: makeSignalSelectionKey(monthEntry.period, signal.id),
          period: monthEntry.period,
          frozen: ed.frozen,
          signal,
        })),
      });
    } else {
      const sourceGroups = groupSignalsByPrimarySource(tagFiltered, sortBy);
      const flat = sourceGroups.flatMap((g) => g.signals);
      if (flat.length === 0) continue;
      groups.push({
        period: monthEntry.period,
        label: monthEntry.label,
        frozen: ed.frozen,
        totalCount: flat.length,
        sourceGroups,
        singleSourceSignals: [],
        items: flat.map((signal) => ({
          key: makeSignalSelectionKey(monthEntry.period, signal.id),
          period: monthEntry.period,
          frozen: ed.frozen,
          signal,
        })),
      });
    }
  }

  return groups;
}
