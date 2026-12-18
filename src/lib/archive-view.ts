import {
  getPreviousMonthPeriod,
  type ControlledTag,
  type Edition,
  type EditionIndex,
  type MonthIndexEntry,
  type SectionId,
  type Signal,
} from '@shared/index';
import {
  collectWebsiteSourcesForItems,
  getSignalsForSource,
  groupSignalsByPrimarySource,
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
  return getPreviousMonthPeriod(period);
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
  return collectWebsiteSourcesForItems(
    archiveItems,
    (item) => item.key,
    (item) => item.signal,
    section,
  );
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
