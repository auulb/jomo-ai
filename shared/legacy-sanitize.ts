import { isSectionId } from './validators';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLegacyRelatedId(id: unknown): boolean {
  return typeof id === 'string' && (id.startsWith('release:') || id.startsWith('changelog:'));
}

function stripLegacySectionCounts(input: unknown): {
  counts: Record<string, unknown>;
  droppedSum: number;
  changed: boolean;
} {
  if (!isObject(input)) {
    return { counts: {}, droppedSum: 0, changed: false };
  }
  const counts: Record<string, unknown> = {};
  let droppedSum = 0;
  let changed = false;

  for (const [key, val] of Object.entries(input)) {
    if (isSectionId(key)) {
      counts[key] = val;
    } else {
      changed = true;
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        droppedSum += val;
      }
    }
  }

  return { counts, droppedSum, changed };
}

/**
 * Tolerantly strips retired/unknown Section entries (e.g. legacy `releases` signals,
 * `section_counts.releases`, and dangling `release:`/`changelog:` `related_ids`)
 * from a parsed raw Edition payload before strict validation.
 */
export function stripLegacySectionsFromEdition(raw: unknown): unknown {
  if (!isObject(raw)) return raw;

  let signalsChanged = false;
  let droppedSignalCount = 0;
  let nextSignals: unknown = raw.signals;

  if (Array.isArray(raw.signals)) {
    const droppedIds = new Set<string>();
    const keptRaw: unknown[] = [];

    for (const sig of raw.signals) {
      if (isObject(sig) && typeof sig.section === 'string' && !isSectionId(sig.section)) {
        signalsChanged = true;
        droppedSignalCount += 1;
        if (typeof sig.id === 'string') {
          droppedIds.add(sig.id);
        }
        continue;
      }
      keptRaw.push(sig);
    }

    nextSignals = keptRaw.map((sig) => {
      if (!isObject(sig) || !Array.isArray(sig.related_ids)) return sig;
      const filteredRelated = sig.related_ids.filter(
        (relId) => !isLegacyRelatedId(relId) && !(typeof relId === 'string' && droppedIds.has(relId)),
      );
      if (filteredRelated.length !== sig.related_ids.length) {
        signalsChanged = true;
        return { ...sig, related_ids: filteredRelated };
      }
      return sig;
    });
  }

  let nextMeta: unknown = raw.meta;
  let metaChanged = false;

  if (isObject(raw.meta) && isObject(raw.meta.stats)) {
    const stats = raw.meta.stats;
    const { counts, changed: countsChanged } = stripLegacySectionCounts(stats.section_counts);

    if (countsChanged || droppedSignalCount > 0) {
      metaChanged = true;
      const keptCount = Array.isArray(nextSignals) ? nextSignals.length : 0;
      const nextStats: Record<string, unknown> = {
        ...stats,
        ...(isObject(stats.section_counts) ? { section_counts: counts } : {}),
      };
      if (droppedSignalCount > 0) {
        if (typeof stats.published_signals === 'number' && Number.isFinite(stats.published_signals)) {
          nextStats.published_signals = keptCount;
        }
        if (typeof stats.total_signals === 'number' && Number.isFinite(stats.total_signals)) {
          nextStats.total_signals = Math.max(keptCount, stats.total_signals - droppedSignalCount);
        }
      }
      nextMeta = { ...raw.meta, stats: nextStats };
    }
  }

  if (!signalsChanged && !metaChanged) return raw;

  return {
    ...raw,
    signals: nextSignals,
    meta: nextMeta,
  };
}

/**
 * Tolerantly strips retired/unknown Section entries (e.g. `months[].section_counts.releases`
 * and `source_health` rows belonging to `releases`) from a parsed raw EditionIndex payload
 * before strict validation.
 */
export function stripLegacySectionsFromIndex(raw: unknown): unknown {
  if (!isObject(raw)) return raw;

  let changed = false;
  let nextMonths: unknown = raw.months;

  if (Array.isArray(raw.months)) {
    nextMonths = raw.months.map((entry) => {
      if (!isObject(entry) || !isObject(entry.section_counts)) return entry;
      const { counts, droppedSum, changed: countsChanged } = stripLegacySectionCounts(
        entry.section_counts,
      );
      if (!countsChanged) return entry;
      changed = true;
      const nextTotal =
        typeof entry.total_signals === 'number' && Number.isFinite(entry.total_signals)
          ? Math.max(0, entry.total_signals - droppedSum)
          : entry.total_signals;
      return {
        ...entry,
        total_signals: nextTotal,
        section_counts: counts,
      };
    });
  }

  let nextSourceHealth: unknown = raw.source_health;
  const droppedSourceIds = new Set<string>();

  if (Array.isArray(raw.source_health)) {
    const keptHealth: unknown[] = [];
    for (const row of raw.source_health) {
      if (isObject(row) && typeof row.section === 'string' && !isSectionId(row.section)) {
        changed = true;
        if (typeof row.source_id === 'string') {
          droppedSourceIds.add(row.source_id);
        }
        continue;
      }
      keptHealth.push(row);
    }
    nextSourceHealth = keptHealth;
  }

  let nextHealthSummary: unknown = raw.health_summary;
  if (droppedSourceIds.size > 0 && isObject(raw.health_summary) && Array.isArray(nextSourceHealth)) {
    const statuses: Record<string, string> = {};
    let okCount = 0;
    let degradedCount = 0;
    let failedCount = 0;

    for (const row of nextSourceHealth) {
      if (!isObject(row) || typeof row.source_id !== 'string') continue;
      const status =
        row.status === 'ok' || row.status === 'degraded' || row.status === 'failed'
          ? row.status
          : row.ok === true
            ? 'ok'
            : 'failed';
      statuses[row.source_id] = status;
      if (status === 'ok') okCount += 1;
      else if (status === 'degraded') degradedCount += 1;
      else failedCount += 1;
    }

    nextHealthSummary = {
      ok_count: okCount,
      degraded_count: degradedCount,
      failed_count: failedCount,
      total_count: okCount + degradedCount + failedCount,
      statuses,
    };
  }

  if (!changed) return raw;

  return {
    ...raw,
    months: nextMonths,
    source_health: nextSourceHealth,
    ...(raw.health_summary !== undefined ? { health_summary: nextHealthSummary } : {}),
  };
}
