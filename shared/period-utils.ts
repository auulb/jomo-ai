import { SECTION_IDS, type SectionId } from './constants';
import { getPreviousMonthPeriodRaw } from './period-raw.mjs';
import type { PackagePulseItem, Signal } from './types';

export function formatMonthLabel(period: string): string {
  const [year, month] = period.split('-');
  return `${year} 年 ${Number(month)} 月`;
}

export const getPreviousMonthPeriod: (period: string) => string = getPreviousMonthPeriodRaw;

export function buildSectionCounts(
  signals: readonly Signal[],
  packages?: { pypi: readonly PackagePulseItem[]; npm: readonly PackagePulseItem[] },
): Partial<Record<SectionId, number>> {
  const counts: Partial<Record<SectionId, number>> = {};
  for (const sec of SECTION_IDS) {
    counts[sec] = 0;
  }
  for (const sig of signals) {
    counts[sig.section] = (counts[sig.section] ?? 0) + 1;
  }
  if (packages) {
    counts['package-pulse'] = packages.pypi.length + packages.npm.length;
  }
  return counts;
}
