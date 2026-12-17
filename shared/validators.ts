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
  if (typeof input.item_count !== 'number' || input.item_count < 0) {
    errors.push('item_count must be a non-negative number');
  }
  if (typeof input.latency_ms !== 'number' || input.latency_ms < 0) {
    errors.push('latency_ms must be a non-negative number');
  }
  if (input.duration_ms !== undefined && (typeof input.duration_ms !== 'number' || input.duration_ms < 0)) {
    errors.push('duration_ms must be a non-negative number when provided');
  }
  if (input.retries !== undefined && (typeof input.retries !== 'number' || input.retries < 0)) {
    errors.push('retries must be a non-negative number when provided');
  }
  if (typeof input.checked_at !== 'string' || input.checked_at.length === 0) {
    errors.push('checked_at must be an ISO timestamp string');
  }
  if (typeof input.consecutive_failures !== 'number' || input.consecutive_failures < 0) {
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
  if (typeof input.jomo_score !== 'number' || input.jomo_score < 0 || input.jomo_score > 100) {
    errors.push('jomo_score must be a number in [0, 100]');
  }
  if (!isObject(input.score_breakdown)) {
    errors.push('score_breakdown must be an object');
  } else {
    if (typeof input.score_breakdown.base !== 'number') {
      errors.push('score_breakdown.base must be a number');
    }
    if (typeof input.score_breakdown.co_occurrence !== 'number') {
      errors.push('score_breakdown.co_occurrence must be a number');
    }
  }
  if (!isObject(input.primary_metric)) {
    errors.push('primary_metric must be an object');
  } else {
    const m = input.primary_metric;
    if (typeof m.source !== 'string' || typeof m.kind !== 'string' || typeof m.unit_label !== 'string') {
      errors.push('primary_metric requires source, kind, and unit_label strings');
    }
    if (
      typeof m.baseline !== 'number' ||
      typeof m.current !== 'number' ||
      typeof m.delta_24h !== 'number' ||
      typeof m.delta_month !== 'number'
    ) {
      errors.push('primary_metric requires numeric baseline, current, delta_24h, and delta_month');
    }
  }
  if (!isObject(input.sources)) {
    errors.push('sources must be an object map');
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
  if (input.type !== 'monthly' && input.type !== 'daily') {
    errors.push('type must be "monthly" or "daily"');
  }
  if (typeof input.period !== 'string' || input.period.length === 0) {
    errors.push('period must be a non-empty string');
  }
  if (typeof input.generated_at !== 'string' || input.generated_at.length === 0) {
    errors.push('generated_at must be a non-empty ISO string');
  }
  if (typeof input.frozen !== 'boolean') {
    errors.push('frozen must be a boolean');
  }
  if (!isObject(input.meta) || !isObject(input.meta.stats)) {
    errors.push('meta.stats must be an object');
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

export function validateEditionIndex(input: unknown): ValidationResult<EditionIndex> {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['EditionIndex must be an object'] };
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
  if (typeof input.latest_daily !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.latest_daily)) {
    errors.push('latest_daily must match YYYY-MM-DD');
  }
  if (!Array.isArray(input.months)) {
    errors.push('months must be an array');
  }
  if (!Array.isArray(input.daily_dates)) {
    errors.push('daily_dates must be an array');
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
        typeof hs.ok_count !== 'number' ||
        typeof hs.degraded_count !== 'number' ||
        typeof hs.failed_count !== 'number' ||
        typeof hs.total_count !== 'number'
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
  if (input.health_summary !== undefined) {
    if (!isObject(input.health_summary)) {
      errors.push('health_summary must be an object when provided');
    } else {
      const hs = input.health_summary;
      if (
        typeof hs.ok_count !== 'number' ||
        typeof hs.degraded_count !== 'number' ||
        typeof hs.failed_count !== 'number' ||
        typeof hs.total_count !== 'number'
      ) {
        errors.push('health_summary requires numeric ok_count, degraded_count, failed_count, total_count');
      }
      if (!isObject(hs.statuses)) {
        errors.push('health_summary.statuses must be an object map');
      }
    }
  }
  if (!Array.isArray(input.signals)) {
    errors.push('signals must be an array');
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as Snapshot, errors: [] }
    : { ok: false, errors };
}
