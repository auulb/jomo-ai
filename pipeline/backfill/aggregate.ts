import {
  getWebsiteSourceLabel,
  sanitizeTags,
  type ControlledTag,
  type MetricDeltaKind,
  type Signal,
  type SourceMetricEntry,
  type TranslationStatus,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';
import type { MonthlyRepoAggregate, ParsedLegacyObservation } from './types';

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function pickBestNonEmpty(...values: Array<string | undefined | null>): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

export function buildCanonicalRepoTitleEn(fullName: string, description: string): string {
  return description ? `${fullName} — ${description}` : fullName;
}

export function buildCanonicalRepoSummaryEn(
  fullName: string,
  description: string,
  topics: readonly string[],
  language?: string,
): string {
  if (description) return description;
  const extras: string[] = [];
  if (language) extras.push(language);
  if (topics.length > 0) extras.push(`topics: ${topics.slice(0, 5).join(', ')}`);
  return extras.length > 0
    ? `GitHub repository ${fullName} (${extras.join('; ')})`
    : `GitHub repository ${fullName}`;
}

export function aggregateJwj330MonthRepo(
  month: string,
  slug: string,
  records: readonly ParsedLegacyObservation[],
  prevMonthEndStars: number | undefined,
): MonthlyRepoAggregate | null {
  if (records.length === 0) return null;

  const fullName = records[records.length - 1]!.fullName;
  const url = `https://github.com/${fullName}`;
  const description = pickBestNonEmpty(...records.map((r) => r.description));
  const language = pickBestNonEmpty(...records.map((r) => r.language)) || undefined;
  const createdAt = pickBestNonEmpty(...records.map((r) => r.createdAt)) || undefined;

  const allDates = [...new Set(records.map((r) => r.date))].sort();
  const firstSeenAt = allDates[0]!;
  const lastSeenAt = allDates[allDates.length - 1]!;

  // Tier 1: gharchive_growth JSON (past_month > past_week > past_24_hours)
  // Tier 2: Structured daily star snapshots (top1000 / top5000 / lang_top10_md)
  // Tier 3: anagithub supplement (echarts / table) — used ONLY when Tier 1 & Tier 2 have no data
  const ghMonth = records.filter((r) => r.recordKind === 'gharchive_growth_month');
  const ghWeek = records.filter((r) => r.recordKind === 'gharchive_growth_week');
  const ghDay = records.filter((r) => r.recordKind === 'gharchive_growth_day');
  const snapshots = records.filter(
    (r) =>
      r.recordKind === 'top1000_json' ||
      r.recordKind === 'top5000_json' ||
      r.recordKind === 'lang_top10_md',
  );
  const anaRecords = records.filter(
    (r) =>
      r.recordKind === 'anagithub_echarts_month' ||
      r.recordKind === 'anagithub_echarts_week' ||
      r.recordKind === 'anagithub_echarts_day' ||
      r.recordKind === 'anagithub_table_md',
  );

  const starsByDate = new Map<string, number>();
  for (const snap of snapshots) {
    const prev = starsByDate.get(snap.date) ?? 0;
    if (snap.stars > prev) {
      starsByDate.set(snap.date, snap.stars);
    }
  }
  const snapDates = [...starsByDate.keys()].sort();

  const maxStarsAcrossAll = Math.max(0, ...records.map((r) => r.stars));
  const latestDayGrowth = ghDay.length > 0 ? Math.max(...ghDay.map((r) => r.growth ?? 0)) : 0;

  let baseline = maxStarsAcrossAll;
  let current = maxStarsAcrossAll;
  let deltaMonth = 0;
  let deltaKind: MetricDeltaKind = 'total_only';
  let appearances = allDates.length;
  let fromGhArchiveGrowth = false;

  if (ghMonth.length > 0) {
    const best = ghMonth.reduce((acc, item) =>
      (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
    );
    deltaMonth = best.growth ?? 0;
    current = Math.max(maxStarsAcrossAll, best.stars);
    baseline = Math.max(0, current - deltaMonth);
    deltaKind = 'monthly';
    fromGhArchiveGrowth = true;
  } else if (snapDates.length >= 2 || (snapDates.length === 1 && prevMonthEndStars !== undefined)) {
    const firstSnapStars = starsByDate.get(snapDates[0]!)!;
    const lastSnapStars = starsByDate.get(snapDates[snapDates.length - 1]!)!;
    const refBaseline =
      prevMonthEndStars !== undefined && prevMonthEndStars <= lastSnapStars
        ? prevMonthEndStars
        : firstSnapStars;
    const diff = lastSnapStars - refBaseline;
    current = Math.max(lastSnapStars, firstSnapStars);
    appearances = snapDates.length;
    if (diff > 0) {
      baseline = refBaseline;
      deltaMonth = diff;
      deltaKind = 'monthly';
    } else {
      baseline = current;
      deltaMonth = 0;
      deltaKind = 'total_only';
    }
  } else if (ghWeek.length > 0) {
    const best = ghWeek.reduce((acc, item) =>
      (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
    );
    deltaMonth = best.growth ?? 0;
    current = Math.max(maxStarsAcrossAll, best.stars);
    baseline = Math.max(0, current - deltaMonth);
    deltaKind = 'observed_diff';
    fromGhArchiveGrowth = true;
  } else if (ghDay.length > 0) {
    const best = ghDay.reduce((acc, item) =>
      (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
    );
    deltaMonth = best.growth ?? 0;
    current = Math.max(maxStarsAcrossAll, best.stars);
    baseline = Math.max(0, current - deltaMonth);
    deltaKind = 'observed_diff';
    fromGhArchiveGrowth = true;
  } else if (snapDates.length === 1) {
    current = starsByDate.get(snapDates[0]!)!;
    baseline = current;
    deltaMonth = 0;
    deltaKind = 'total_only';
    appearances = 1;
  } else if (anaRecords.length > 0) {
    const eMonth = anaRecords.filter((r) => r.recordKind === 'anagithub_echarts_month');
    const eWeek = anaRecords.filter((r) => r.recordKind === 'anagithub_echarts_week');
    const eDay = anaRecords.filter((r) => r.recordKind === 'anagithub_echarts_day');
    const tables = anaRecords.filter((r) => r.recordKind === 'anagithub_table_md');

    if (eMonth.length > 0) {
      const best = eMonth.reduce((acc, item) =>
        (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
      );
      deltaMonth = best.growth ?? 0;
      current = maxStarsAcrossAll;
      baseline = current > 0 ? Math.max(0, current - deltaMonth) : 0;
      deltaKind = 'monthly';
    } else if (eWeek.length > 0) {
      const best = eWeek.reduce((acc, item) =>
        (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
      );
      deltaMonth = best.growth ?? 0;
      current = maxStarsAcrossAll;
      baseline = current > 0 ? Math.max(0, current - deltaMonth) : 0;
      deltaKind = 'observed_diff';
    } else if (tables.length > 0) {
      const tableStarsByDate = new Map<string, number>();
      for (const row of tables) {
        const prev = tableStarsByDate.get(row.date) ?? 0;
        if (row.stars > prev) tableStarsByDate.set(row.date, row.stars);
      }
      const tDates = [...tableStarsByDate.keys()].sort();
      if (tDates.length >= 2) {
        const firstS = tableStarsByDate.get(tDates[0]!)!;
        const lastS = tableStarsByDate.get(tDates[tDates.length - 1]!)!;
        const diff = lastS - firstS;
        current = Math.max(firstS, lastS);
        if (diff > 0) {
          baseline = firstS;
          deltaMonth = diff;
          deltaKind = 'observed_diff';
        } else {
          baseline = current;
          deltaMonth = 0;
          deltaKind = 'total_only';
        }
      } else {
        const best = tables.reduce((acc, item) =>
          (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
        );
        deltaMonth = best.growth ?? 0;
        current = Math.max(maxStarsAcrossAll, best.stars);
        baseline = Math.max(0, current - deltaMonth);
        deltaKind = deltaMonth > 0 ? 'observed_diff' : 'total_only';
      }
    } else if (eDay.length > 0) {
      const best = eDay.reduce((acc, item) =>
        (item.growth ?? 0) > (acc.growth ?? 0) ? item : acc,
      );
      deltaMonth = best.growth ?? 0;
      current = maxStarsAcrossAll;
      baseline = current > 0 ? Math.max(0, current - deltaMonth) : 0;
      deltaKind = 'observed_diff';
    }
  }

  return {
    month,
    slug,
    canonicalId: `repo:${slug}`,
    fullName,
    url,
    origin: 'jwj330',
    hasJwj330: true,
    hasTodayJob: false,
    ...(fromGhArchiveGrowth ? { fromGhArchiveGrowth: true } : {}),
    primarySourceId: 'github_archive',
    primarySourceLabel: getWebsiteSourceLabel('github_archive'),
    baseline,
    current,
    delta24h: latestDayGrowth,
    deltaMonth,
    deltaKind,
    appearances,
    firstSeenAt,
    lastSeenAt,
    description,
    topics: [],
    ...(language ? { language } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

/**
 * Aggregates `todayJob` Trending observations for a single (month, slug) enforcing
 * the zero-fabrication rule:
 * - >= 2 distinct days AND (last - first) > 0 -> `observed_diff`
 * - 1 day OR (last - first) <= 0 -> `total_only` with `delta_month: 0` and honest `appearances`
 */
export function aggregateTodayJobMonthRepo(
  month: string,
  slug: string,
  records: readonly ParsedLegacyObservation[],
): MonthlyRepoAggregate | null {
  if (records.length === 0) return null;

  const starsByDate = new Map<string, number>();
  let fullName = records[0]!.fullName;
  let language: string | undefined;

  for (const rec of records) {
    fullName = rec.fullName;
    if (rec.language) language = rec.language;
    const prev = starsByDate.get(rec.date) ?? 0;
    if (rec.stars > prev) {
      starsByDate.set(rec.date, rec.stars);
    }
  }

  const dates = [...starsByDate.keys()].sort();
  const appearances = dates.length;
  const firstSeenAt = dates[0]!;
  const lastSeenAt = dates[dates.length - 1]!;
  const firstStars = starsByDate.get(firstSeenAt)!;
  const lastStars = starsByDate.get(lastSeenAt)!;
  const maxStars = Math.max(...starsByDate.values());

  let baseline = maxStars;
  let current = maxStars;
  let deltaMonth = 0;
  let deltaKind: MetricDeltaKind = 'total_only';

  if (appearances >= 2) {
    const diff = lastStars - firstStars;
    if (diff > 0) {
      baseline = firstStars;
      current = lastStars;
      deltaMonth = diff;
      deltaKind = 'observed_diff';
    }
  }

  return {
    month,
    slug,
    canonicalId: `repo:${slug}`,
    fullName,
    url: `https://github.com/${fullName}`,
    origin: 'todayJob',
    hasJwj330: false,
    hasTodayJob: true,
    primarySourceId: 'github_trending',
    primarySourceLabel: getWebsiteSourceLabel('github_trending'),
    baseline,
    current,
    delta24h: 0,
    deltaMonth,
    deltaKind,
    appearances,
    firstSeenAt,
    lastSeenAt,
    description: '',
    topics: [],
    ...(language ? { language } : {}),
    todayJobStars: current,
    todayJobDelta: deltaMonth,
    todayJobAppearances: appearances,
  };
}

export function mergeMonthlyOriginAggregates(
  jwj: MonthlyRepoAggregate | null,
  tj: MonthlyRepoAggregate | null,
): MonthlyRepoAggregate | null {
  if (jwj && !tj) return jwj;
  if (tj && !jwj) return tj;
  if (!jwj || !tj) return null;

  const tierRank = (k: MetricDeltaKind, delta: number): number => {
    if (k === 'monthly' && delta > 0) return 3;
    if (k === 'observed_diff' && delta > 0) return 2;
    return 1;
  };
  const jwjTier = tierRank(jwj.deltaKind, jwj.deltaMonth);
  const tjTier = tierRank(tj.deltaKind, tj.deltaMonth);
  const winner = jwjTier >= tjTier ? jwj : tj;

  const firstSeenAt = jwj.firstSeenAt <= tj.firstSeenAt ? jwj.firstSeenAt : tj.firstSeenAt;
  const lastSeenAt = jwj.lastSeenAt >= tj.lastSeenAt ? jwj.lastSeenAt : tj.lastSeenAt;
  const current = Math.max(jwj.current, tj.current);
  const deltaMonth = winner.deltaMonth;
  const deltaKind = winner.deltaKind;
  const baseline = deltaMonth > 0 ? Math.max(0, current - deltaMonth) : current;

  return {
    ...winner,
    hasJwj330: true,
    hasTodayJob: true,
    ...(jwjTier >= tjTier && jwj.fromGhArchiveGrowth ? { fromGhArchiveGrowth: true } : {}),
    primarySourceId: jwjTier >= tjTier ? 'github_archive' : 'github_trending',
    primarySourceLabel: getWebsiteSourceLabel(
      jwjTier >= tjTier ? 'github_archive' : 'github_trending',
    ),
    baseline,
    current,
    deltaMonth,
    deltaKind,
    appearances: Math.max(jwj.appearances, tj.appearances),
    firstSeenAt,
    lastSeenAt,
    description: pickBestNonEmpty(jwj.description, tj.description),
    language: pickBestNonEmpty(jwj.language, tj.language) || undefined,
    createdAt: pickBestNonEmpty(jwj.createdAt, tj.createdAt) || undefined,
    todayJobStars: tj.current,
    todayJobDelta: tj.deltaMonth,
    todayJobAppearances: tj.appearances,
  };
}

export function aggregateMonthlyRankKey(agg: MonthlyRepoAggregate): number {
  const tier =
    agg.deltaKind === 'monthly' && agg.deltaMonth > 0
      ? 3
      : agg.deltaKind === 'observed_diff' && agg.deltaMonth > 0
        ? 2
        : 1;
  if (tier >= 2) {
    return tier * 1e12 + agg.deltaMonth * 1e6 + Math.min(agg.current, 999_999);
  }
  return tier * 1e12 + agg.appearances * 1e8 + Math.min(agg.current, 99_999_999);
}

export function deduplicateRenamedMonthlyAggregates(
  aggs: readonly MonthlyRepoAggregate[],
): MonthlyRepoAggregate[] {
  const dedupedByCanonicalSlug = new Map<string, MonthlyRepoAggregate>();
  for (const agg of aggs) {
    const existing = dedupedByCanonicalSlug.get(agg.slug);
    if (!existing) {
      dedupedByCanonicalSlug.set(agg.slug, agg);
      continue;
    }
    const winner =
      aggregateMonthlyRankKey(agg) > aggregateMonthlyRankKey(existing) ? agg : existing;
    const loser = winner === agg ? existing : agg;
    const mergedCurrent = Math.max(winner.current, loser.current);
    const mergedDelta = winner.deltaMonth;
    const mergedBaseline =
      mergedDelta > 0 ? Math.max(0, mergedCurrent - mergedDelta) : mergedCurrent;
    const mergedTopics =
      winner.topics.length >= loser.topics.length ? winner.topics : loser.topics;

    dedupedByCanonicalSlug.set(agg.slug, {
      ...winner,
      hasJwj330: winner.hasJwj330 || loser.hasJwj330,
      hasTodayJob: winner.hasTodayJob || loser.hasTodayJob,
      baseline: mergedBaseline,
      current: mergedCurrent,
      delta24h: Math.max(winner.delta24h, loser.delta24h),
      deltaMonth: mergedDelta,
      appearances: Math.max(winner.appearances, loser.appearances),
      firstSeenAt:
        winner.firstSeenAt <= loser.firstSeenAt ? winner.firstSeenAt : loser.firstSeenAt,
      lastSeenAt: winner.lastSeenAt >= loser.lastSeenAt ? winner.lastSeenAt : loser.lastSeenAt,
      description: pickBestNonEmpty(winner.description, loser.description),
      topics: [...mergedTopics],
      ...(pickBestNonEmpty(winner.language, loser.language)
        ? { language: pickBestNonEmpty(winner.language, loser.language) }
        : {}),
      ...(pickBestNonEmpty(winner.createdAt, loser.createdAt)
        ? { createdAt: pickBestNonEmpty(winner.createdAt, loser.createdAt) }
        : {}),
      notFound: Boolean(winner.notFound && loser.notFound),
      ...(winner.todayJobStars !== undefined || loser.todayJobStars !== undefined
        ? { todayJobStars: Math.max(winner.todayJobStars ?? 0, loser.todayJobStars ?? 0) }
        : {}),
      ...(winner.todayJobDelta !== undefined || loser.todayJobDelta !== undefined
        ? { todayJobDelta: Math.max(winner.todayJobDelta ?? 0, loser.todayJobDelta ?? 0) }
        : {}),
      ...(winner.todayJobAppearances !== undefined || loser.todayJobAppearances !== undefined
        ? {
            todayJobAppearances: Math.max(
              winner.todayJobAppearances ?? 0,
              loser.todayJobAppearances ?? 0,
            ),
          }
        : {}),
    });
  }
  return [...dedupedByCanonicalSlug.values()];
}

export function aggregateToSignal(
  agg: MonthlyRepoAggregate,
  localized: {
    title_zh: string;
    summary_zh: string | null;
    tags: ControlledTag[];
    translation_status: TranslationStatus;
  },
): Signal {
  const titleEn = buildCanonicalRepoTitleEn(agg.fullName, agg.description);
  const rawSummaryEn = buildCanonicalRepoSummaryEn(
    agg.fullName,
    agg.description,
    agg.topics,
    agg.language,
  );
  const publishedAt =
    agg.createdAt && /^\d{4}-\d{2}-\d{2}/.test(agg.createdAt)
      ? agg.createdAt.includes('T')
        ? agg.createdAt
        : `${agg.createdAt.slice(0, 10)}T00:00:00Z`
      : `${agg.firstSeenAt}T00:00:00Z`;
  const isNewbornMonth = Boolean(agg.createdAt && agg.createdAt.startsWith(`${agg.month}-`));

  const sources: Record<string, SourceMetricEntry> = {};
  if (agg.hasJwj330) {
    sources.github_archive = {
      label: getWebsiteSourceLabel('github_archive'),
      value: `${formatNumber(agg.current)}★`,
      ...(agg.deltaMonth > 0 && agg.primarySourceId === 'github_archive'
        ? { delta: `+${formatNumber(agg.deltaMonth)}★`, raw_delta: agg.deltaMonth }
        : {}),
      url: agg.url,
      raw_value: agg.current,
    };
  }
  if (agg.hasTodayJob) {
    const tjStars = agg.todayJobStars ?? agg.current;
    const tjDelta =
      agg.todayJobDelta ?? (agg.primarySourceId === 'github_trending' ? agg.deltaMonth : 0);
    sources.github_trending = {
      label: getWebsiteSourceLabel('github_trending'),
      value: `${formatNumber(tjStars)}★`,
      ...(tjDelta > 0 ? { delta: `+${formatNumber(tjDelta)}★`, raw_delta: tjDelta } : {}),
      url: agg.url,
      raw_value: tjStars,
    };
  }

  const includeAppearances =
    agg.deltaKind === 'total_only' || agg.deltaKind === 'observed_diff' || agg.hasTodayJob;

  return {
    id: agg.canonicalId,
    section: 'open-source',
    title_en: sanitizeSignalText(titleEn),
    title_zh: sanitizeSignalText(localized.title_zh),
    summary_zh: localized.summary_zh !== null ? sanitizeSignalText(localized.summary_zh) : null,
    raw_summary_en: sanitizeSignalText(rawSummaryEn),
    tags: sanitizeTags(localized.tags, 'open-source'),
    translation_status: localized.translation_status,
    url: agg.url,
    published_at: publishedAt,
    first_seen_at: agg.firstSeenAt,
    last_seen_at: agg.lastSeenAt,
    primary_metric: {
      source: agg.primarySourceLabel,
      source_id: agg.primarySourceId,
      kind: 'stars',
      baseline: agg.baseline,
      current: agg.current,
      delta_24h: agg.delta24h,
      delta_month: agg.deltaMonth,
      delta_kind: agg.deltaKind,
      ...(includeAppearances && agg.appearances >= 1 ? { appearances: agg.appearances } : {}),
      unit_label: '★',
    },
    sources,
    co_sources: [],
    related_ids: [],
    is_newborn_month: isNewbornMonth,
  };
}
