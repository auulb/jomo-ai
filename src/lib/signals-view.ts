import {
  SECTION_IDS,
  SECTION_MAP,
  WEBSITE_SOURCE_SECTION,
  getWebsiteSourceLabel,
  getWebsiteSourceOrder,
  resolveWebsiteSourceId,
  type SectionId,
  type Signal,
  type SourceMetricEntry,
} from '@shared/index';

export type SortMode = 'delta' | 'total' | 'recent';

export interface FormattedMetric {
  main: string;
  sub: string;
  interval: string;
  kindLabel: string;
  tone: 'delta' | 'observed' | 'total' | 'event';
  sourceLabel: string;
  sourceUrl: string;
  isRecalled: boolean;
}

export interface WebsiteSourceOption {
  sourceId: string;
  label: string;
  count: number;
  isEventSource: boolean;
}

export interface SourceSignalGroup {
  sourceId: string;
  label: string;
  isEventSource: boolean;
  signals: Signal[];
}

export interface DiscoverWebsiteCard {
  section: SectionId;
  sectionName: string;
  sourceId: string;
  sourceLabel: string;
  totalCount: number;
  isEventSource: boolean;
  signals: Signal[];
}

const EVENT_METRIC_KINDS: ReadonlySet<string> = new Set([
  'release',
  'benchmark',
  'post',
  'event',
]);

export function formatNum(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  return value.toLocaleString('en-US');
}

function formatUnit(unitLabel: string): string {
  if (!unitLabel) return '';
  if (unitLabel.startsWith(' ')) return unitLabel;
  if (/^[★♥▲%]/.test(unitLabel)) return unitLabel;
  return ` ${unitLabel}`;
}

export function getPrimarySourceId(sig: Signal): string {
  const raw = sig.primary_metric.source_id || sig.primary_metric.source;
  return resolveWebsiteSourceId(raw, sig.id);
}

export function findSourceEntry(
  sig: Signal,
  websiteSourceId: string,
): SourceMetricEntry | undefined {
  const target = websiteSourceId.trim().toLowerCase();
  const direct = sig.sources[target];
  if (direct) return direct;

  for (const [key, entry] of Object.entries(sig.sources)) {
    if (resolveWebsiteSourceId(key, sig.id) === target) {
      return entry;
    }
  }
  return undefined;
}

export function signalHasWebsiteSource(sig: Signal, websiteSourceId: string): boolean {
  const target = websiteSourceId.trim().toLowerCase();
  if (getPrimarySourceId(sig) === target) return true;
  return findSourceEntry(sig, target) !== undefined;
}

function parseNumericMetric(text?: string): number | undefined {
  if (!text) return undefined;
  const match = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : undefined;
}

export function isPrimaryEventSignal(sig: Signal): boolean {
  if (sig.primary_metric.delta_kind === 'event') return true;
  return EVENT_METRIC_KINDS.has(sig.primary_metric.kind.toLowerCase());
}

export function isEventForSource(sig: Signal, websiteSourceId: string | null): boolean {
  const primaryId = getPrimarySourceId(sig);
  if (!websiteSourceId || websiteSourceId === primaryId) {
    return isPrimaryEventSignal(sig);
  }
  const entry = findSourceEntry(sig, websiteSourceId);
  if (!entry) return isPrimaryEventSignal(sig);
  const rawDelta = entry.raw_delta ?? parseNumericMetric(entry.delta);
  const rawValue = entry.raw_value ?? parseNumericMetric(entry.value);
  return rawDelta === undefined && rawValue === undefined;
}

interface SortKeyMetrics {
  isEvent: boolean;
  tier: number;
  deltaVal: number;
  totalVal: number;
  appearances: number;
}

function getSortKeyMetrics(sig: Signal, websiteSourceId: string | null): SortKeyMetrics {
  const primaryId = getPrimarySourceId(sig);
  if (!websiteSourceId || websiteSourceId === primaryId) {
    const m = sig.primary_metric;
    const isEvent = isPrimaryEventSignal(sig);
    if (isEvent) {
      return {
        isEvent: true,
        tier: 0,
        deltaVal: 0,
        totalVal: m.current,
        appearances: m.appearances ?? 0,
      };
    }
    const isTotalOnly = m.delta_kind === 'total_only' || m.delta_month <= 0;
    const tier = isTotalOnly ? 1 : m.delta_kind === 'observed_diff' ? 2 : 3;
    return {
      isEvent: false,
      tier,
      deltaVal: isTotalOnly ? 0 : m.delta_month,
      totalVal: m.current,
      appearances: m.appearances ?? 0,
    };
  }

  const entry = findSourceEntry(sig, websiteSourceId);
  if (!entry) {
    return getSortKeyMetrics(sig, null);
  }

  const rawDelta = entry.raw_delta ?? parseNumericMetric(entry.delta);
  const rawValue = entry.raw_value ?? parseNumericMetric(entry.value);
  if (rawDelta === undefined && rawValue === undefined) {
    return {
      isEvent: true,
      tier: 0,
      deltaVal: 0,
      totalVal: 0,
      appearances: 0,
    };
  }

  const hasDelta = rawDelta !== undefined && rawDelta > 0;
  return {
    isEvent: false,
    tier: hasDelta ? 3 : 1,
    deltaVal: hasDelta ? rawDelta : 0,
    totalVal: rawValue ?? rawDelta ?? 0,
    appearances: 0,
  };
}

function comparePublishedDesc(aIso: string, bIso: string): number {
  const ta = Date.parse(aIso);
  const tb = Date.parse(bIso);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb !== ta) {
    return tb - ta;
  }
  return bIso.localeCompare(aIso);
}

export function sortSignalsForSource(
  signals: readonly Signal[],
  sortBy: SortMode,
  websiteSourceId: string | null,
): Signal[] {
  const copy = [...signals];
  copy.sort((a, b) => {
    const ma = getSortKeyMetrics(a, websiteSourceId);
    const mb = getSortKeyMetrics(b, websiteSourceId);

    if (sortBy === 'recent') {
      return (
        comparePublishedDesc(a.published_at, b.published_at) ||
        mb.deltaVal - ma.deltaVal ||
        mb.totalVal - ma.totalVal ||
        a.id.localeCompare(b.id)
      );
    }

    if (sortBy === 'total') {
      if (ma.isEvent && mb.isEvent) {
        return (
          mb.totalVal - ma.totalVal ||
          comparePublishedDesc(a.published_at, b.published_at) ||
          a.id.localeCompare(b.id)
        );
      }
      return (
        mb.totalVal - ma.totalVal ||
        mb.deltaVal - ma.deltaVal ||
        comparePublishedDesc(a.published_at, b.published_at) ||
        a.id.localeCompare(b.id)
      );
    }

    // Default: 'delta' — honest Native Metric / Heat Delta ordering
    if (ma.isEvent && mb.isEvent) {
      return (
        comparePublishedDesc(a.published_at, b.published_at) ||
        mb.totalVal - ma.totalVal ||
        a.id.localeCompare(b.id)
      );
    }
    if (ma.isEvent !== mb.isEvent) {
      return ma.isEvent ? 1 : -1;
    }

    if (mb.tier !== ma.tier) {
      return mb.tier - ma.tier;
    }
    if (ma.tier >= 2) {
      if (mb.deltaVal !== ma.deltaVal) return mb.deltaVal - ma.deltaVal;
      if (mb.totalVal !== ma.totalVal) return mb.totalVal - ma.totalVal;
    } else {
      if (mb.appearances !== ma.appearances) return mb.appearances - ma.appearances;
      if (mb.totalVal !== ma.totalVal) return mb.totalVal - ma.totalVal;
    }
    return comparePublishedDesc(a.published_at, b.published_at) || a.id.localeCompare(b.id);
  });
  return copy;
}

export function formatSignalMetric(
  sig: Signal,
  websiteSourceId: string | null = null,
): FormattedMetric {
  const primaryId = getPrimarySourceId(sig);

  if (websiteSourceId && websiteSourceId !== primaryId) {
    const entry = findSourceEntry(sig, websiteSourceId);
    if (entry) {
      const sourceLabel = entry.label || getWebsiteSourceLabel(websiteSourceId);
      const sourceUrl = entry.url || sig.url;
      if (entry.delta && entry.delta.trim().length > 0) {
        const main = entry.delta.trim();
        const valText = entry.value.trim();
        const hasDistinctVal = valText.length > 0 && valText !== main;
        return {
          main,
          sub: hasDistinctVal ? valText : `${sourceLabel} 原生增量`,
          interval: hasDistinctVal ? `${main} · 当前 ${valText}` : main,
          kindLabel: '本站原生增量',
          tone: 'delta',
          sourceLabel,
          sourceUrl,
          isRecalled: true,
        };
      }
      const hasNumeric = entry.raw_value !== undefined || /\d/.test(entry.value);
      if (hasNumeric) {
        const main = entry.value.trim();
        return {
          main,
          sub: `${sourceLabel} · 观测总量`,
          interval: `${main}（${sourceLabel}）`,
          kindLabel: '本站观测总量',
          tone: 'total',
          sourceLabel,
          sourceUrl,
          isRecalled: true,
        };
      }
      const pubDate = sig.published_at.slice(0, 10);
      const main = entry.value.trim() || sourceLabel;
      return {
        main,
        sub: pubDate,
        interval: `${main} · ${pubDate}`,
        kindLabel: '事件发布',
        tone: 'event',
        sourceLabel,
        sourceUrl,
        isRecalled: true,
      };
    }
  }

  const m = sig.primary_metric;
  const primaryEntry = findSourceEntry(sig, primaryId);
  const sourceLabel = m.source || getWebsiteSourceLabel(primaryId);
  const sourceUrl = primaryEntry?.url || sig.url;

  if (isPrimaryEventSignal(sig)) {
    const main = m.badge || sourceLabel;
    const pubDate = sig.published_at.slice(0, 10);
    return {
      main,
      sub: pubDate,
      interval: `${main} · ${pubDate}`,
      kindLabel: '事件发布',
      tone: 'event',
      sourceLabel,
      sourceUrl,
      isRecalled: false,
    };
  }

  const unit = formatUnit(m.unit_label);

  if (m.delta_kind === 'total_only' || (m.delta_month <= 0 && m.current > 0)) {
    const main = `${formatNum(m.current)}${unit}`;
    const sub = m.appearances ? `上榜 ${m.appearances} 天` : '观测总量';
    return {
      main,
      sub,
      interval: `${main} · ${sub}`,
      kindLabel: '观测总量（未编造增量）',
      tone: 'total',
      sourceLabel,
      sourceUrl,
      isRecalled: false,
    };
  }

  const deltaVal = m.delta_month;
  const prefix = deltaVal > 0 ? '+' : '';
  const main = `${prefix}${formatNum(deltaVal)}${unit}`;
  const range = `${formatNum(m.baseline)} → ${formatNum(m.current)}${unit}`;

  if (m.delta_kind === 'observed_diff') {
    const sub = m.appearances ? `区间差分 · 上榜 ${m.appearances} 天` : `区间差分 · ${range}`;
    return {
      main,
      sub,
      interval: m.appearances ? `${range} · 上榜 ${m.appearances} 天` : range,
      kindLabel: '观测区间差分',
      tone: 'observed',
      sourceLabel,
      sourceUrl,
      isRecalled: false,
    };
  }

  return {
    main,
    sub: range,
    interval: range,
    kindLabel: '本月净增',
    tone: 'delta',
    sourceLabel,
    sourceUrl,
    isRecalled: false,
  };
}

function compareSourceIds(a: string, b: string): number {
  const oa = getWebsiteSourceOrder(a);
  const ob = getWebsiteSourceOrder(b);
  if (oa !== ob) return oa - ob;
  return a.localeCompare(b);
}

/**
 * Returns the ordered list of website Sources that have data in `section`
 * (including same-Section co-occurring sources, while excluding cross-Section
 * community badges like Hacker News on non-community Sections).
 */
export function getSectionWebsiteSources(
  sectionSignals: readonly Signal[],
  section: SectionId,
): WebsiteSourceOption[] {
  const sourceSets = new Map<string, Set<string>>();
  const fallbackLabels = new Map<string, string>();

  const register = (sourceId: string, sigId: string, label?: string) => {
    let set = sourceSets.get(sourceId);
    if (!set) {
      set = new Set<string>();
      sourceSets.set(sourceId, set);
    }
    set.add(sigId);
    if (label && !fallbackLabels.has(sourceId)) {
      fallbackLabels.set(sourceId, label);
    }
  };

  for (const sig of sectionSignals) {
    const primaryId = getPrimarySourceId(sig);
    register(primaryId, sig.id, sig.primary_metric.source);

    for (const [rawKey, entry] of Object.entries(sig.sources)) {
      const resolvedId = resolveWebsiteSourceId(rawKey, sig.id);
      const ownerSection = WEBSITE_SOURCE_SECTION[resolvedId];
      if (ownerSection === undefined || ownerSection === section) {
        register(resolvedId, sig.id, entry.label);
      }
    }
  }

  return [...sourceSets.entries()]
    .sort(([a], [b]) => compareSourceIds(a, b))
    .map(([sourceId, ids]) => {
      const matchedSignals = sectionSignals.filter((s) => ids.has(s.id));
      return {
        sourceId,
        label: getWebsiteSourceLabel(sourceId, fallbackLabels.get(sourceId)),
        count: ids.size,
        isEventSource:
          matchedSignals.length > 0 &&
          matchedSignals.every((s) => isEventForSource(s, sourceId)),
      };
    });
}

/**
 * Recalls EVERY Signal in `sectionSignals` whose primary source OR `sources` map
 * contains `websiteSourceId`, sorted strictly by its real Native Metric on that website.
 */
export function getSignalsForSource(
  sectionSignals: readonly Signal[],
  websiteSourceId: string,
  sortBy: SortMode,
): Signal[] {
  const matched = sectionSignals.filter((sig) => signalHasWebsiteSource(sig, websiteSourceId));
  return sortSignalsForSource(matched, sortBy, websiteSourceId);
}

/**
 * Groups Signals strictly by primary website Source (zero on-screen duplicates),
 * sorting each block independently by that website's real Native Metric.
 */
export function groupSignalsByPrimarySource(
  sectionSignals: readonly Signal[],
  sortBy: SortMode,
): SourceSignalGroup[] {
  const buckets = new Map<string, Signal[]>();
  const fallbackLabels = new Map<string, string>();

  for (const sig of sectionSignals) {
    const sourceId = getPrimarySourceId(sig);
    const list = buckets.get(sourceId);
    if (list) {
      list.push(sig);
    } else {
      buckets.set(sourceId, [sig]);
      fallbackLabels.set(sourceId, sig.primary_metric.source);
    }
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => compareSourceIds(a, b))
    .map(([sourceId, list]) => {
      const isEventSource = list.length > 0 && list.every((s) => isPrimaryEventSignal(s));
      const effectiveSort: SortMode = sortBy === 'delta' && isEventSource ? 'recent' : sortBy;
      return {
        sourceId,
        label: getWebsiteSourceLabel(sourceId, fallbackLabels.get(sourceId)),
        isEventSource,
        signals: sortSignalsForSource(list, effectiveSort, sourceId),
      };
    });
}

export function getDefaultSortForSlice(
  signals: readonly Signal[],
  websiteSourceId: string | null,
): SortMode {
  if (signals.length > 0 && signals.every((s) => isEventForSource(s, websiteSourceId))) {
    return 'recent';
  }
  return 'delta';
}

/**
 * Builds the multi-column per-website Top `maxPerCard` overview cards for the `发现` tab.
 * Never mixes metrics across websites: each card represents a single website Source
 * ranked strictly by that website's real Native Metric.
 */
export function buildDiscoverCards(
  allSignals: readonly Signal[],
  maxPerCard = 5,
): DiscoverWebsiteCard[] {
  const cards: DiscoverWebsiteCard[] = [];

  for (const section of SECTION_IDS) {
    if (section === 'package-pulse') continue;
    const sectionSignals = allSignals.filter((s) => s.section === section);
    if (sectionSignals.length === 0) continue;

    const websiteSources = getSectionWebsiteSources(sectionSignals, section);
    const sectionName = SECTION_MAP[section].name;

    for (const src of websiteSources) {
      const defaultSort: SortMode = src.isEventSource ? 'recent' : 'delta';
      const ranked = getSignalsForSource(sectionSignals, src.sourceId, defaultSort);
      if (ranked.length === 0) continue;
      cards.push({
        section,
        sectionName,
        sourceId: src.sourceId,
        sourceLabel: src.label,
        totalCount: ranked.length,
        isEventSource: src.isEventSource,
        signals: ranked.slice(0, maxPerCard),
      });
    }
  }

  return cards;
}
