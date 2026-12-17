import fs from 'node:fs';
import path from 'node:path';
import type { Edition, SectionId, Signal } from '@shared/index';
import { daysBetweenDates, monthsBetweenPeriods, type MonthlyRollup } from './rollup';

export const MONTHLY_SECTION_CAP = 60;
export const SNAPSHOT_RETENTION_DAYS = 45;
export const DAILY_EDITION_RETENTION_COUNT = 7;
export const FROZEN_ROLLUP_RETENTION_MONTHS = 6;

export function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Caps Monthly Edition published signals to Top `limitPerSection` (default 60) per Section
 * while preserving the overall JOMO Score descending sort order.
 */
export function capSignalsPerSection(
  sortedSignals: readonly Signal[],
  limitPerSection = MONTHLY_SECTION_CAP,
): Signal[] {
  const counts = new Map<SectionId, number>();
  const kept: Signal[] = [];

  for (const sig of sortedSignals) {
    const count = counts.get(sig.section) ?? 0;
    if (count < limitPerSection) {
      counts.set(sig.section, count + 1);
      kept.push(sig);
    }
  }

  return kept;
}

/**
 * Freezes all prior calendar months (< currentMonth) in both `editions/monthly/`
 * and `state/monthly-rollup/` on month rollover (ADR 0002).
 */
export function freezePriorMonths(dataDir: string, currentMonth: string): void {
  const monthlyDir = path.join(dataDir, 'editions/monthly');
  if (fs.existsSync(monthlyDir)) {
    const files = fs
      .readdirSync(monthlyDir)
      .filter((f) => /^\d{4}-\d{2}\.json$/.test(f));

    for (const file of files) {
      const period = file.slice(0, 7);
      if (period >= currentMonth) continue;
      const fullPath = path.join(monthlyDir, file);
      try {
        const edition = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as Edition;
        if (!edition.frozen) {
          edition.frozen = true;
          writeJsonAtomic(fullPath, edition);
        }
      } catch {
        // Ignore unreadable archive files
      }
    }
  }

  const rollupDir = path.join(dataDir, 'state/monthly-rollup');
  if (fs.existsSync(rollupDir)) {
    const files = fs
      .readdirSync(rollupDir)
      .filter((f) => /^\d{4}-\d{2}\.json$/.test(f));

    for (const file of files) {
      const period = file.slice(0, 7);
      if (period >= currentMonth) continue;
      const fullPath = path.join(rollupDir, file);
      try {
        const rollup = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as MonthlyRollup;
        if (!rollup.frozen) {
          rollup.frozen = true;
          writeJsonAtomic(fullPath, rollup);
        }
      } catch {
        // Ignore unreadable rollup files
      }
    }
  }
}

/**
 * Enforces 45-day rolling retention for `state/snapshots/YYYY-MM-DD.json`.
 */
export function pruneOldSnapshots(
  dataDir: string,
  todayDate: string,
  retentionDays = SNAPSHOT_RETENTION_DAYS,
): string[] {
  const snapsDir = path.join(dataDir, 'state/snapshots');
  const removed: string[] = [];
  if (!fs.existsSync(snapsDir)) return removed;

  const files = fs
    .readdirSync(snapsDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f));

  for (const file of files) {
    const snapDate = file.slice(0, 10);
    if (daysBetweenDates(snapDate, todayDate) >= retentionDays) {
      fs.rmSync(path.join(snapsDir, file), { force: true });
      removed.push(file);
    }
  }

  return removed;
}

/**
 * Enforces 7-day rolling retention for dated `editions/daily/YYYY-MM-DD.json` files
 * (never deletes `editions/daily/latest.json`).
 */
export function pruneOldDailyEditions(
  dataDir: string,
  retentionCount = DAILY_EDITION_RETENTION_COUNT,
): string[] {
  const dailyDir = path.join(dataDir, 'editions/daily');
  const removed: string[] = [];
  if (!fs.existsSync(dailyDir)) return removed;

  const datedFiles = fs
    .readdirSync(dailyDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort((a, b) => b.localeCompare(a)); // newest first

  for (const staleFile of datedFiles.slice(retentionCount)) {
    fs.rmSync(path.join(dailyDir, staleFile), { force: true });
    removed.push(staleFile);
  }

  return removed;
}

/**
 * Prunes frozen internal monthly rollups older than 6 months (`state/monthly-rollup/YYYY-MM.json`),
 * while leaving slim frontend `editions/monthly/YYYY-MM.json` archives permanently intact.
 */
export function pruneExpiredMonthlyRollups(
  dataDir: string,
  currentMonth: string,
  retentionMonths = FROZEN_ROLLUP_RETENTION_MONTHS,
): string[] {
  const rollupDir = path.join(dataDir, 'state/monthly-rollup');
  const removed: string[] = [];
  if (!fs.existsSync(rollupDir)) return removed;

  const files = fs
    .readdirSync(rollupDir)
    .filter((f) => /^\d{4}-\d{2}\.json$/.test(f));

  for (const file of files) {
    const period = file.slice(0, 7);
    if (monthsBetweenPeriods(period, currentMonth) <= retentionMonths) continue;
    const fullPath = path.join(rollupDir, file);
    try {
      const rollup = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as MonthlyRollup;
      if (rollup.frozen) {
        fs.rmSync(fullPath, { force: true });
        removed.push(file);
      }
    } catch {
      // Ignore unreadable files
    }
  }

  return removed;
}
