import {
  SECTION_IDS,
  resolveWebsiteSourceId,
  type PackagePulseItem,
  type SectionId,
  type Signal,
} from '@shared/index';
import { getSourcePriority } from './canonical';

const EVENT_METRIC_KINDS: ReadonlySet<string> = new Set([
  'release',
  'benchmark',
  'post',
  'event',
]);

export function isEventSignal(signal: Signal): boolean {
  if (signal.primary_metric.delta_kind === 'event') return true;
  return EVENT_METRIC_KINDS.has(signal.primary_metric.kind.toLowerCase());
}

function getMetricTier(signal: Signal): number {
  const { delta_kind, delta_month } = signal.primary_metric;
  if (delta_kind === 'total_only' || delta_month <= 0) return 1;
  if (delta_kind === 'observed_diff') return 2;
  return 3; // 'monthly' or default real monthly delta > 0
}

function comparePublishedDesc(aIso: string, bIso: string): number {
  const ta = Date.parse(aIso);
  const tb = Date.parse(bIso);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb !== ta) {
    return tb - ta;
  }
  return bIso.localeCompare(aIso);
}

/**
 * Ranks two Signals from the same Source strictly by real Native Metric / Heat Delta
 * (or newest published_at for event-driven sources). Zero synthetic co-occurrence boost.
 */
export function compareSignalsWithinSource(a: Signal, b: Signal): number {
  const aEvent = isEventSignal(a);
  const bEvent = isEventSignal(b);

  if (aEvent && bEvent) {
    return (
      comparePublishedDesc(a.published_at, b.published_at) ||
      b.primary_metric.current - a.primary_metric.current ||
      a.id.localeCompare(b.id)
    );
  }

  if (aEvent !== bEvent) {
    // Non-event metric signals precede event signals if mixed in the same bucket
    return aEvent ? 1 : -1;
  }

  const tierDiff = getMetricTier(b) - getMetricTier(a);
  if (tierDiff !== 0) return tierDiff;

  const tier = getMetricTier(a);
  if (tier >= 2) {
    const deltaDiff = b.primary_metric.delta_month - a.primary_metric.delta_month;
    if (deltaDiff !== 0) return deltaDiff;
    const curDiff = b.primary_metric.current - a.primary_metric.current;
    if (curDiff !== 0) return curDiff;
  } else {
    const appDiff = (b.primary_metric.appearances ?? 0) - (a.primary_metric.appearances ?? 0);
    if (appDiff !== 0) return appDiff;
    const curDiff = b.primary_metric.current - a.primary_metric.current;
    if (curDiff !== 0) return curDiff;
  }

  return comparePublishedDesc(a.published_at, b.published_at) || a.id.localeCompare(b.id);
}

export function getPrimaryWebsiteSourceKey(signal: Signal): string {
  const raw = signal.primary_metric.source_id || signal.primary_metric.source;
  return resolveWebsiteSourceId(raw, signal.id);
}

/**
 * Caps a single Section's signals to `limitPerSection` (default 60) with water-filling
 * balanced per-Source quota retention so one prolific website never starves peer websites
 * in the same Section, while sorting every website bucket strictly by Native Metric.
 */
export function selectBalancedSignalsForSection(
  sectionSignals: readonly Signal[],
  section: SectionId,
  limitPerSection: number,
): Signal[] {
  if (sectionSignals.length === 0 || limitPerSection <= 0) return [];

  const buckets = new Map<string, Signal[]>();
  for (const sig of sectionSignals) {
    const key = getPrimaryWebsiteSourceKey(sig);
    const list = buckets.get(key);
    if (list) {
      list.push(sig);
    } else {
      buckets.set(key, [sig]);
    }
  }

  const orderedKeys = [...buckets.keys()].sort((a, b) => {
    const pa = getSourcePriority(a, section);
    const pb = getSourcePriority(b, section);
    if (pb !== pa) return pb - pa;
    return a.localeCompare(b);
  });

  for (const key of orderedKeys) {
    buckets.get(key)!.sort(compareSignalsWithinSource);
  }

  if (sectionSignals.length <= limitPerSection) {
    return orderedKeys.flatMap((key) => buckets.get(key)!);
  }

  // Max-min fair (water-filling) allocation across websites in this Section
  const allocated = new Map<string, number>();
  let remaining = limitPerSection;
  let activeKeys = [...orderedKeys];

  while (remaining > 0 && activeKeys.length > 0) {
    const baseShare = Math.floor(remaining / activeKeys.length);
    const extraSlots = remaining % activeKeys.length;

    if (baseShare === 0) {
      // Distribute remaining < activeKeys.length slots 1 each in deterministic priority order
      for (let i = 0; i < extraSlots; i += 1) {
        const key = activeKeys[i]!;
        const current = allocated.get(key) ?? 0;
        if (current < buckets.get(key)!.length) {
          allocated.set(key, current + 1);
          remaining -= 1;
        }
      }
      break;
    }

    const nextActive: string[] = [];
    for (const key of activeKeys) {
      const current = allocated.get(key) ?? 0;
      const capacity = buckets.get(key)!.length - current;
      const grant = Math.min(capacity, baseShare);
      allocated.set(key, current + grant);
      remaining -= grant;
      if (current + grant < buckets.get(key)!.length) {
        nextActive.push(key);
      }
    }
    activeKeys = nextActive;
  }

  return orderedKeys.flatMap((key) => {
    const take = allocated.get(key) ?? 0;
    return buckets.get(key)!.slice(0, take);
  });
}

/**
 * Organizes and caps all Monthly Edition signals across all Sections using balanced
 * per-Source Top-`limitPerSection` retention and strict per-Source Native Metric ordering.
 */
export function rankAndCapMonthlySignals(
  signals: readonly Signal[],
  limitPerSection: number,
): Signal[] {
  const bySection = new Map<SectionId, Signal[]>();
  for (const sec of SECTION_IDS) {
    bySection.set(sec, []);
  }
  for (const sig of signals) {
    const bucket = bySection.get(sig.section);
    if (bucket) {
      bucket.push(sig);
    }
  }

  const published: Signal[] = [];
  for (const sec of SECTION_IDS) {
    const secSignals = bySection.get(sec) ?? [];
    published.push(...selectBalancedSignalsForSection(secSignals, sec, limitPerSection));
  }
  return published;
}

/**
 * Counts distinct source websites covered in a Monthly Edition (including co-occurring
 * sources and active PyPI / npm package registries).
 */
export function countCoveredSources(
  signals: readonly Signal[],
  packages: { pypi: readonly PackagePulseItem[]; npm: readonly PackagePulseItem[] },
): number {
  const covered = new Set<string>();
  for (const sig of signals) {
    const sourceKeys = Object.keys(sig.sources);
    if (sourceKeys.length > 0) {
      for (const key of sourceKeys) {
        covered.add(resolveWebsiteSourceId(key, sig.id));
      }
    } else {
      covered.add(getPrimaryWebsiteSourceKey(sig));
    }
  }
  if (packages.pypi.length > 0) covered.add('pypi');
  if (packages.npm.length > 0) covered.add('npm');
  return covered.size;
}
