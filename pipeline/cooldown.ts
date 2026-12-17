import fs from 'node:fs';
import path from 'node:path';
import type { Signal } from '@shared/index';
import { daysBetweenDates } from './rollup';

export interface CooldownEntry {
  last_featured_date: string;
  last_featured_delta: number;
  cooldown_break_date?: string;
  prev_featured_delta?: number;
}

export interface CooldownState {
  schema_version: 1;
  updated_at: string;
  entries: Record<string, CooldownEntry>;
}

export interface CooldownApplyResult {
  visibleSignals: Signal[];
  cooldownHiddenCount: number;
  nextState: CooldownState;
}

export const COOLDOWN_WINDOW_DAYS = 3;
export const COOLDOWN_BREAK_MULTIPLIER = 1.5;

export function createEmptyCooldownState(updatedAt: string): CooldownState {
  return {
    schema_version: 1,
    updated_at: updatedAt,
    entries: {},
  };
}

export function loadCooldownState(dataDir: string, updatedAt: string): CooldownState {
  const filePath = path.join(dataDir, 'state/cooldowns.json');
  if (!fs.existsSync(filePath)) {
    return createEmptyCooldownState(updatedAt);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as CooldownState;
    if (parsed && typeof parsed === 'object' && parsed.entries) {
      return parsed;
    }
  } catch {
    // Fall back to empty state if file is unreadable
  }
  return createEmptyCooldownState(updatedAt);
}

function isReleaseExempt(signal: Signal): boolean {
  return (
    signal.section === 'releases' ||
    signal.id.startsWith('release:') ||
    signal.id.startsWith('changelog:')
  );
}

function doesDeltaBreakCooldown(todayDelta: number, prevDelta: number): boolean {
  if (todayDelta <= 0) return false;
  if (prevDelta <= 0) return true;
  return todayDelta >= COOLDOWN_BREAK_MULTIPLIER * prevDelta;
}

/**
 * Applies Daily Edition 3-day cooldown state machine:
 * - Release Signals are exempt from cooldown.
 * - Non-release Signals featured within the past 3 days (1 <= daysSince <= 3) are hidden
 *   unless today's delta_24h breaks cooldown (>= 1.5 * last_featured_delta, or > 0 when last_featured_delta === 0).
 * - Same-day re-runs (daysSince === 0) preserve `cooldown_break: true` idempotently.
 * - Monthly Edition never invokes this function.
 */
export function applyDailyCooldown(
  signals: readonly Signal[],
  prevState: CooldownState,
  dateStr: string,
  isoStr: string,
): CooldownApplyResult {
  const nextEntries: Record<string, CooldownEntry> = {};

  // Retain active/recent cooldown entries (prune stale entries older than 7 days)
  for (const [id, entry] of Object.entries(prevState.entries)) {
    const age = daysBetweenDates(entry.last_featured_date, dateStr);
    if (age >= 0 && age <= 7) {
      nextEntries[id] = entry;
    }
  }

  const visibleSignals: Signal[] = [];
  let cooldownHiddenCount = 0;

  for (const sig of signals) {
    if (isReleaseExempt(sig)) {
      visibleSignals.push({ ...sig, cooldown_break: false });
      continue;
    }

    const prev = prevState.entries[sig.id];
    const daysSince = prev ? daysBetweenDates(prev.last_featured_date, dateStr) : Infinity;
    const todayDelta = sig.primary_metric.delta_24h;

    // Same-day idempotent re-run: preserve cooldown_break when this signal already broke cooldown today
    if (prev !== undefined && daysSince === 0) {
      const stillBreaksToday =
        prev.cooldown_break_date === dateStr &&
        (prev.prev_featured_delta === undefined ||
          doesDeltaBreakCooldown(todayDelta, prev.prev_featured_delta));

      if (stillBreaksToday) {
        visibleSignals.push({ ...sig, cooldown_break: true });
        nextEntries[sig.id] = {
          last_featured_date: dateStr,
          last_featured_delta: todayDelta,
          cooldown_break_date: dateStr,
          ...(prev.prev_featured_delta !== undefined
            ? { prev_featured_delta: prev.prev_featured_delta }
            : {}),
        };
      } else {
        visibleSignals.push({ ...sig, cooldown_break: false });
        nextEntries[sig.id] = {
          last_featured_date: dateStr,
          last_featured_delta: todayDelta,
        };
      }
      continue;
    }

    const inCooldownWindow =
      prev !== undefined && daysSince >= 1 && daysSince <= COOLDOWN_WINDOW_DAYS;

    if (inCooldownWindow && prev) {
      const breaksCooldown = doesDeltaBreakCooldown(todayDelta, prev.last_featured_delta);

      if (breaksCooldown) {
        visibleSignals.push({ ...sig, cooldown_break: true });
        nextEntries[sig.id] = {
          last_featured_date: dateStr,
          last_featured_delta: todayDelta,
          cooldown_break_date: dateStr,
          prev_featured_delta: prev.last_featured_delta,
        };
      } else {
        cooldownHiddenCount += 1;
        // Keep original cooldown entry unchanged so cooldown expires after 3 days
        nextEntries[sig.id] = prev;
      }
      continue;
    }

    visibleSignals.push({ ...sig, cooldown_break: false });
    nextEntries[sig.id] = {
      last_featured_date: dateStr,
      last_featured_delta: todayDelta,
    };
  }

  return {
    visibleSignals,
    cooldownHiddenCount,
    nextState: {
      schema_version: 1,
      updated_at: isoStr,
      entries: nextEntries,
    },
  };
}
