import { resolveWebsiteSourceId } from './sources';
import type { Signal } from './types';

export const EVENT_METRIC_KINDS: ReadonlySet<string> = new Set([
  'release',
  'benchmark',
  'post',
  'event',
]);

/**
 * Single-window vote/upvote/point websites where an item's observed `raw_value`
 * represents its native window traction (so recalled cross-source entries without a
 * separate `raw_delta` compare fairly on `raw_value`).
 */
export const SINGLE_WINDOW_VOTE_SOURCES: ReadonlySet<string> = new Set([
  'alphaxiv',
  'hf_daily_papers',
  'hacker_news',
  'lobsters',
]);

export function isEventMetricKind(kind: string): boolean {
  return EVENT_METRIC_KINDS.has(kind.trim().toLowerCase());
}

export function isSingleWindowVoteSource(websiteSourceId: string): boolean {
  return SINGLE_WINDOW_VOTE_SOURCES.has(websiteSourceId.trim().toLowerCase());
}

export function isEventSignal(signal: Signal): boolean {
  if (signal.primary_metric.delta_kind === 'event') return true;
  return isEventMetricKind(signal.primary_metric.kind);
}

/**
 * Computes the honest native-metric ranking tier for a Signal's primary metric:
 * - 3: real monthly net delta (`delta_kind === 'monthly'` or default with `delta_month > 0`)
 * - 2: observed multi-day diff (`delta_kind === 'observed_diff'` with `delta_month > 0`)
 * - 1: total-only / no positive delta (`delta_kind === 'total_only'` or `delta_month <= 0`)
 */
export function getPrimaryMetricTier(metric: Signal['primary_metric']): number {
  if (metric.delta_kind === 'total_only' || metric.delta_month <= 0) return 1;
  if (metric.delta_kind === 'observed_diff') return 2;
  return 3;
}

export function compareIsoDesc(aIso: string, bIso: string): number {
  const ta = Date.parse(aIso);
  const tb = Date.parse(bIso);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb !== ta) {
    return tb - ta;
  }
  return bIso.localeCompare(aIso);
}

export function getPrimaryWebsiteSourceId(signal: Signal): string {
  const raw = signal.primary_metric.source_id || signal.primary_metric.source;
  return resolveWebsiteSourceId(raw, signal.id);
}
