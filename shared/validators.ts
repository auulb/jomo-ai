import {
  CONTROLLED_TAG_SET,
  SECTION_IDS,
  SECTION_MAP,
  type ControlledTag,
  type SectionId,
} from './constants';
import type {
  Edition,
  EditionIndex,
  MetricDeltaKind,
  MonthIndexEntry,
  Signal,
  Snapshot,
  SourceHealth,
  TranslationStatus,
} from './types';

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: string[];
}

const SECTION_ID_SET: ReadonlySet<string> = new Set(SECTION_IDS);
const TRANSLATION_STATUS_SET: ReadonlySet<string> = new Set<TranslationStatus>([
  'llm_ok',
  'mt_fallback',
  'pending',
]);
const METRIC_DELTA_KIND_SET: ReadonlySet<string> = new Set<MetricDeltaKind>([
  'monthly',
  'observed_diff',
  'total_only',
  'event',
]);

export function isSectionId(value: unknown): value is SectionId {
  return typeof value === 'string' && SECTION_ID_SET.has(value);
}

export function isControlledTag(value: unknown): value is ControlledTag {
  return typeof value === 'string' && CONTROLLED_TAG_SET.has(value);
}

/**
 * Filters arbitrary candidate tags against the 20 controlled Tag whitelist.
 * Deduplicates, caps to 3 tags, and falls back to the Section's default Tag if empty.
 */
export function sanitizeTags(
  candidates: readonly unknown[],
  section: SectionId,
): ControlledTag[] {
  const unique: ControlledTag[] = [];
  for (const tag of candidates) {
    if (isControlledTag(tag) && !unique.includes(tag)) {
      unique.push(tag);
      if (unique.length === 3) break;
    }
  }
  if (unique.length === 0) {
    return [SECTION_MAP[section].defaultTag];
  }
  return unique;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateSectionCounts(input: unknown, prefix: string, errors: string[]): void {
  if (!isObject(input)) {
    errors.push(`${prefix} must be an object map of SectionId -> non-negative number`);
    return;
  }
  for (const [key, val] of Object.entries(input)) {
    if (!isSectionId(key)) {
      errors.push(`${prefix}.${key} is not a valid SectionId`);
    } else if (!isFiniteNumber(val) || val < 0) {
      errors.push(`${prefix}.${key} must be a non-negative number`);
    }
  }
}

const SOURCE_HEALTH_STATUS_SET: ReadonlySet<string> = new Set(['ok', 'degraded', 'failed']);

export function validateSourceHealth(input: unknown): ValidationResult<SourceHealth> {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['SourceHealth must be an object'] };
  }

  if (typeof input.source_id !== 'string' || input.source_id.length === 0) {
    errors.push('source_id must be a non-empty string');
  }
  if (typeof input.name !== 'string' || input.name.length === 0) {
    errors.push('name must be a non-empty string');
  }
  if (!isSectionId(input.section)) {
    errors.push(`section must be a valid SectionId, received: ${String(input.section)}`);
  }
  if (typeof input.ok !== 'boolean') {
    errors.push('ok must be a boolean');
  }
  if (
    input.status !== undefined &&
    (typeof input.status !== 'string' || !SOURCE_HEALTH_STATUS_SET.has(input.status))
  ) {
    errors.push('status must be ok | degraded | failed when provided');
  }
  if (!isFiniteNumber(input.item_count) || input.item_count < 0) {
    errors.push('item_count must be a non-negative number');
  }
  if (!isFiniteNumber(input.latency_ms) || input.latency_ms < 0) {
    errors.push('latency_ms must be a non-negative number');
  }
  if (input.duration_ms !== undefined && (!isFiniteNumber(input.duration_ms) || input.duration_ms < 0)) {
    errors.push('duration_ms must be a non-negative number when provided');
  }
  if (input.retries !== undefined && (!isFiniteNumber(input.retries) || input.retries < 0)) {
    errors.push('retries must be a non-negative number when provided');
  }
  if (typeof input.checked_at !== 'string' || input.checked_at.length === 0) {
    errors.push('checked_at must be an ISO timestamp string');
  }
  if (!isFiniteNumber(input.consecutive_failures) || input.consecutive_failures < 0) {
    errors.push('consecutive_failures must be a non-negative number');
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as SourceHealth, errors: [] }
    : { ok: false, errors };
}

export function validateSignal(input: unknown): ValidationResult<Signal> {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['Signal must be an object'] };
  }

  // Reject abolished synthetic score & daily cooldown fields (ADR 0004)
  for (const deprecatedKey of ['jomo_score', 'score_breakdown', 'cooldown_break'] as const) {
    if (input[deprecatedKey] !== undefined) {
      errors.push(`${deprecatedKey} is deprecated and must not be present`);
    }
  }

  if (typeof input.id !== 'string' || !input.id.includes(':')) {
    errors.push('id must be a canonical namespaced string (e.g. repo:owner/name)');
  }
  if (!isSectionId(input.section)) {
    errors.push(`section must be a valid SectionId, received: ${String(input.section)}`);
  }
  if (typeof input.title_en !== 'string' || input.title_en.length === 0) {
    errors.push('title_en must be a non-empty string');
  }
  if (typeof input.title_zh !== 'string' || input.title_zh.length === 0) {
    errors.push('title_zh must be a non-empty string');
  }
  if (input.summary_zh !== null && typeof input.summary_zh !== 'string') {
    errors.push('summary_zh must be a string or null');
  }
  if (!Array.isArray(input.tags) || input.tags.length < 1 || input.tags.length > 3) {
    errors.push('tags must contain 1 to 3 controlled tags');
  } else {
    for (const tag of input.tags) {
      if (!isControlledTag(tag)) {
        errors.push(`tag "${String(tag)}" is not in the 20 controlled Tag whitelist`);
      }
    }
  }
  if (typeof input.translation_status !== 'string' || !TRANSLATION_STATUS_SET.has(input.translation_status)) {
    errors.push('translation_status must be llm_ok | mt_fallback | pending');
  }
  if (typeof input.url !== 'string' || !/^https?:\/\//.test(input.url)) {
    errors.push('url must be a valid http(s) URL');
  }
  if (!isObject(input.primary_metric)) {
    errors.push('primary_metric must be an object');
  } else {
    const m = input.primary_metric;
    if (
      typeof m.source !== 'string' ||
      m.source.length === 0 ||
      typeof m.kind !== 'string' ||
      m.kind.length === 0 ||
      typeof m.unit_label !== 'string'
    ) {
      errors.push('primary_metric requires non-empty source, kind, and unit_label strings');
    }
    if (m.source_id !== undefined && (typeof m.source_id !== 'string' || m.source_id.length === 0)) {
      errors.push('primary_metric.source_id must be a non-empty string when provided');
    }
    if (
      m.delta_kind !== undefined &&
      (typeof m.delta_kind !== 'string' || !METRIC_DELTA_KIND_SET.has(m.delta_kind))
    ) {
      errors.push(
        'primary_metric.delta_kind must be monthly | observed_diff | total_only | event when provided',
      );
    }
    if (
      m.appearances !== undefined &&
      (!isFiniteNumber(m.appearances) || !Number.isInteger(m.appearances) || m.appearances < 1)
    ) {
      errors.push('primary_metric.appearances must be a positive integer when provided');
    }
    if (
      !isFiniteNumber(m.baseline) ||
      !isFiniteNumber(m.current) ||
      !isFiniteNumber(m.delta_24h) ||
      !isFiniteNumber(m.delta_month)
    ) {
      errors.push('primary_metric requires numeric baseline, current, delta_24h, and delta_month');
    }
  }
  if (!isObject(input.sources)) {
    errors.push('sources must be an object map');
  } else {
    for (const [sourceKey, entry] of Object.entries(input.sources)) {
      if (!isObject(entry)) {
        errors.push(`sources.${sourceKey} must be an object`);
        continue;
      }
      if (typeof entry.label !== 'string' || entry.label.length === 0) {
        errors.push(`sources.${sourceKey}.label must be a non-empty string`);
      }
      if (typeof entry.value !== 'string') {
        errors.push(`sources.${sourceKey}.value must be a string`);
      }
      if (entry.raw_value !== undefined && !isFiniteNumber(entry.raw_value)) {
        errors.push(`sources.${sourceKey}.raw_value must be a finite number when provided`);
      }
      if (entry.raw_delta !== undefined && !isFiniteNumber(entry.raw_delta)) {
        errors.push(`sources.${sourceKey}.raw_delta must be a finite number when provided`);
      }
    }
  }
  if (!Array.isArray(input.co_sources)) {
    errors.push('co_sources must be an array');
  }
  if (!Array.isArray(input.related_ids)) {
    errors.push('related_ids must be an array');
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as Signal, errors: [] }
    : { ok: false, errors };
}

export function validateEdition(input: unknown): ValidationResult<Edition> {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['Edition must be an object'] };
  }

  if (input.schema_version !== 1) {
    errors.push('schema_version must be 1');
  }
  if (input.type !== 'monthly') {
    errors.push('type must be "monthly"');
  }
  if (typeof input.period !== 'string' || !/^\d{4}-\d{2}$/.test(input.period)) {
    errors.push('period must match YYYY-MM');
  }
  if (typeof input.generated_at !== 'string' || input.generated_at.length === 0) {
    errors.push('generated_at must be a non-empty ISO string');
  }
  if (typeof input.frozen !== 'boolean') {
    errors.push('frozen must be a boolean');
  }
  if (!isObject(input.meta) || !isObject(input.meta.stats)) {
    errors.push('meta.stats must be an object');
  } else {
    const stats = input.meta.stats;
    for (const deprecatedKey of [
      'top_jomo_score',
      'top_signal_title',
      'cooldown_hidden_count',
    ] as const) {
      if (stats[deprecatedKey] !== undefined) {
        errors.push(`meta.stats.${deprecatedKey} is deprecated and must not be present`);
      }
    }
    if (!isFiniteNumber(stats.total_signals) || stats.total_signals < 0) {
      errors.push('meta.stats.total_signals must be a non-negative number');
    }
    if (!isFiniteNumber(stats.published_signals) || stats.published_signals < 0) {
      errors.push('meta.stats.published_signals must be a non-negative number');
    }
    if (!isFiniteNumber(stats.covered_sources) || stats.covered_sources < 0) {
      errors.push('meta.stats.covered_sources must be a non-negative number');
    }
    if (!isFiniteNumber(stats.healthy_sources) || stats.healthy_sources < 0) {
      errors.push('meta.stats.healthy_sources must be a non-negative number');
    }
    if (!isFiniteNumber(stats.total_sources) || stats.total_sources < 0) {
      errors.push('meta.stats.total_sources must be a non-negative number');
    }
    validateSectionCounts(stats.section_counts, 'meta.stats.section_counts', errors);
  }
  if (!Array.isArray(input.signals)) {
    errors.push('signals must be an array');
  } else {
    input.signals.forEach((sig, index) => {
      const res = validateSignal(sig);
      if (!res.ok) {
        errors.push(`signals[${index}]: ${res.errors.join('; ')}`);
      }
    });
  }
  if (!isObject(input.packages) || !Array.isArray(input.packages.pypi) || !Array.isArray(input.packages.npm)) {
    errors.push('packages must contain pypi and npm arrays');
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as Edition, errors: [] }
    : { ok: false, errors };
}

function validateMonthIndexEntry(
  input: unknown,
  idx: number,
  errors: string[],
): input is MonthIndexEntry {
  if (!isObject(input)) {
    errors.push(`months[${idx}] must be an object`);
    return false;
  }
  if (typeof input.period !== 'string' || !/^\d{4}-\d{2}$/.test(input.period)) {
    errors.push(`months[${idx}].period must match YYYY-MM`);
  }
  if (typeof input.label !== 'string' || input.label.length === 0) {
    errors.push(`months[${idx}].label must be a non-empty string`);
  }
  if (typeof input.frozen !== 'boolean') {
    errors.push(`months[${idx}].frozen must be a boolean`);
  }
  if (!isFiniteNumber(input.total_signals) || input.total_signals < 0) {
    errors.push(`months[${idx}].total_signals must be a non-negative number`);
  }
  if (typeof input.path !== 'string' || input.path.length === 0) {
    errors.push(`months[${idx}].path must be a non-empty string`);
  }
  validateSectionCounts(input.section_counts, `months[${idx}].section_counts`, errors);
  return true;
}

export function validateEditionIndex(input: unknown): ValidationResult<EditionIndex> {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['EditionIndex must be an object'] };
  }

  // Reject abolished daily index fields (ADR 0004)
  for (const deprecatedKey of ['latest_daily', 'daily_dates'] as const) {
    if (input[deprecatedKey] !== undefined) {
      errors.push(`${deprecatedKey} is deprecated and must not be present`);
    }
  }

  if (input.schema_version !== 1) {
    errors.push('schema_version must be 1');
  }
  if (typeof input.updated_at !== 'string' || input.updated_at.length === 0) {
    errors.push('updated_at must be a non-empty string');
  }
  if (typeof input.latest_month !== 'string' || !/^\d{4}-\d{2}$/.test(input.latest_month)) {
    errors.push('latest_month must match YYYY-MM');
  }
  if (!Array.isArray(input.months)) {
    errors.push('months must be an array');
  } else {
    input.months.forEach((entry, idx) => {
      validateMonthIndexEntry(entry, idx, errors);
    });
  }
  if (!Array.isArray(input.source_health)) {
    errors.push('source_health must be an array');
  } else {
    input.source_health.forEach((entry, idx) => {
      const res = validateSourceHealth(entry);
      if (!res.ok) {
        errors.push(`source_health[${idx}]: ${res.errors.join('; ')}`);
      }
    });
  }
  if (input.health_summary !== undefined) {
    if (!isObject(input.health_summary)) {
      errors.push('health_summary must be an object when provided');
    } else {
      const hs = input.health_summary;
      if (
        !isFiniteNumber(hs.ok_count) ||
        !isFiniteNumber(hs.degraded_count) ||
        !isFiniteNumber(hs.failed_count) ||
        !isFiniteNumber(hs.total_count)
      ) {
        errors.push('health_summary requires numeric ok_count, degraded_count, failed_count, total_count');
      }
      if (!isObject(hs.statuses)) {
        errors.push('health_summary.statuses must be an object map');
      }
    }
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as EditionIndex, errors: [] }
    : { ok: false, errors };
}

export function validateSnapshot(input: unknown): ValidationResult<Snapshot> {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['Snapshot must be an object'] };
  }

  if (input.schema_version !== 1) {
    errors.push('schema_version must be 1');
  }
  if (typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    errors.push('date must match YYYY-MM-DD');
  }
  if (typeof input.generated_at !== 'string' || input.generated_at.length === 0) {
    errors.push('generated_at must be a non-empty ISO string');
  }
  if (!Array.isArray(input.source_health)) {
    errors.push('source_health must be an array');
  } else {
    input.source_health.forEach((entry, idx) => {
      const res = validateSourceHealth(entry);
      if (!res.ok) {
        errors.push(`source_health[${idx}]: ${res.errors.join('; ')}`);
      }
    });
  }
  if (!Array.isArray(input.signals)) {
    errors.push('signals must be an array');
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as Snapshot, errors: [] }
    : { ok: false, errors };
}
