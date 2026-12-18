const PERIOD_RE = /^(\d{4})-(\d{2})$/;

/**
 * Computes the calendar month immediately preceding a `YYYY-MM` period.
 * Pure browser-safe ESM helper (zero Node built-ins) shared by both
 * `shared/editions-dir.mjs` and `shared/period-utils.ts`.
 */
export function getPreviousMonthPeriodRaw(period) {
  const match = String(period ?? '').trim().match(PERIOD_RE);
  if (!match) return String(period ?? '');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month <= 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}
