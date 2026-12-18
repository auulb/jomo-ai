import type { MetricDeltaKind } from '@shared/index';
import type { Clock, HttpClient, SleepFn } from '../types';

export interface RepoMetadataCacheEntry {
  full_name: string;
  description: string;
  topics: string[];
  language: string | null;
  stargazers_count: number;
  created_at: string | null;
  archived: boolean;
  not_found: boolean;
  fetched_at: string;
}

export interface RepoMetadataCache {
  schema_version: 1;
  updated_at: string;
  repos: Record<string, RepoMetadataCacheEntry>;
}

export type LegacyOrigin = 'jwj330' | 'todayJob';

export type LegacyRecordKind =
  | 'lang_top10_md'
  | 'top1000_json'
  | 'top5000_json'
  | 'gharchive_growth_month'
  | 'gharchive_growth_week'
  | 'gharchive_growth_day'
  | 'anagithub_table_md'
  | 'anagithub_echarts_month'
  | 'anagithub_echarts_week'
  | 'anagithub_echarts_day'
  | 'todayjob_trending_md';

export interface ParsedLegacyObservation {
  origin: LegacyOrigin;
  recordKind: LegacyRecordKind;
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  fullName: string; // Display case owner/repo
  slug: string; // Lowercase owner/repo
  stars: number;
  growth?: number;
  description?: string;
  language?: string;
  createdAt?: string;
  url: string;
}

export interface MonthlyRepoAggregate {
  month: string;
  slug: string;
  canonicalId: string;
  fullName: string;
  url: string;
  origin: LegacyOrigin;
  hasJwj330: boolean;
  hasTodayJob: boolean;
  fromGhArchiveGrowth?: boolean;
  primarySourceId: 'github_archive' | 'github_trending';
  primarySourceLabel: string;
  baseline: number;
  current: number;
  delta24h: number;
  deltaMonth: number;
  deltaKind: MetricDeltaKind;
  appearances: number;
  firstSeenAt: string;
  lastSeenAt: string;
  description: string;
  topics: string[];
  language?: string;
  createdAt?: string;
  archived?: boolean;
  notFound?: boolean;
  todayJobStars?: number;
  todayJobDelta?: number;
  todayJobAppearances?: number;
}

export interface LegacyBackfillOptions {
  jwj330Dir?: string;
  todayJobDir?: string;
  dataDir: string;
  metadataCachePath?: string;
  configDir?: string;
  httpClient?: HttpClient;
  clock?: Clock;
  env?: Record<string, string | undefined>;
  sleep?: SleepFn;
  githubToken?: string;
  maxConcurrency?: number;
  maxCandidatesPerMonthBeforeFilter?: number;
  skipMetadataFetch?: boolean;
  skipTranslation?: boolean;
}

export interface LegacyBackfillResult {
  monthsWritten: string[];
  totalParsedObservations: number;
  uniqueReposEnrichedFromApi: number;
  uniqueReposFromMetadataCache: number;
  uniqueAiReposSelected: number;
  uniqueReposTranslatedViaLlm: number;
  uniqueReposReusedFromTranslationCache: number;
  metadataCachePath: string;
  indexPath: string;
}
