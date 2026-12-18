import fs from 'node:fs';
import path from 'node:path';
import type { Signal } from '@shared/index';
import { rankAndCapMonthlySignals } from './ranking';
import { daysBetweenDates, monthsBetweenPeriods, type MonthlyRollup } from './rollup';

export const MONTHLY_SECTION_CAP = 60;
export const SNAPSHOT_RETENTION_DAYS = 45;
export const FROZEN_ROLLUP_RETENTION_MONTHS = 6;

export function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Caps Monthly Edition published signals to Top `limitPerSection` (default 60) per Section
 * using balanced per-Source quota retention and strict Native Metric ordering.
 */
export function capSignalsPerSection(
  signals: readonly Signal[],
  limitPerSection = MONTHLY_SECTION_CAP,
): Signal[] {
  return rankAndCapMonthlySignals(signals, limitPerSection);
}

function freezeMonthlyJsonFilesInDir(dir: string, currentMonth: string): void {
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f));

  for (const file of files) {
    const period = file.slice(0, 7);
    if (period >= currentMonth) continue;
    const fullPath = path.join(dir, file);
    try {
      const payload = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as { frozen?: boolean };
      if (!payload.frozen) {
        payload.frozen = true;
        writeJsonAtomic(fullPath, payload);
      }
    } catch {
      // Ignore unreadable archive/rollup files
    }
  }
}

/**
 * Freezes all prior calendar months (< currentMonth) in both `editions/monthly/`
 * and `state/monthly-rollup/` on month rollover (ADR 0002).
 */
export function freezePriorMonths(dataDir: string, currentMonth: string): void {
  freezeMonthlyJsonFilesInDir(path.join(dataDir, 'editions/monthly'), currentMonth);
  freezeMonthlyJsonFilesInDir(path.join(dataDir, 'state/monthly-rollup'), currentMonth);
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
