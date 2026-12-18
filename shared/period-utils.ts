import { SECTION_IDS, type SectionId } from './constants';
import type { PackagePulseItem, Signal } from './types';

export function formatMonthLabel(period: string): string {
  const [year, month] = period.split('-');
  return `${year} 年 ${Number(month)} 月`;
}

export function getPreviousMonthPeriod(period: string): string {
  const match = period.trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) return period;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month <= 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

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
