import type { ControlledTag, SectionId } from './constants';

export type TranslationStatus = 'llm_ok' | 'mt_fallback' | 'pending';
export type EditionType = 'monthly' | 'daily';
export type PipelineMode = 'full' | 'backfill-only' | 'rebuild-editions';

export interface ScoreBreakdown {
  base: number;
  co_occurrence: number;
}

export interface PrimaryMetric {
  source: string;
  kind: string;
  baseline: number;
  current: number;
  delta_24h: number;
  delta_month: number;
  unit_label: string;
  badge?: string;
}

export interface SourceMetricEntry {
  label: string;
  value: string;
  delta?: string;
  url?: string;
  raw_value?: number;
  raw_delta?: number;
}

export interface Signal {
  id: string;
  section: SectionId;
  title_en: string;
  title_zh: string;
  summary_zh: string | null;
  raw_summary_en?: string;
  tags: ControlledTag[];
  translation_status: TranslationStatus;
  url: string;
  papers_cool_url?: string;
  published_at: string;
  first_seen_at: string;
  last_seen_at: string;
  jomo_score: number;
  score_breakdown: ScoreBreakdown;
  primary_metric: PrimaryMetric;
  sources: Record<string, SourceMetricEntry>;
  co_sources: string[];
  related_ids: string[];
  is_newborn_month: boolean;
  cooldown_break: boolean;
}

export interface PackagePulseItem {
  name: string;
  registry: 'pypi' | 'npm';
  desc_zh: string;
  daily_avg: number;
  growth_pct: number;
  url: string;
}

export type SourceHealthStatus = 'ok' | 'degraded' | 'failed';

export interface SourceHealth {
  source_id: string;
  name: string;
  section: SectionId;
  ok: boolean;
  status?: SourceHealthStatus;
  item_count: number;
  latency_ms: number;
  duration_ms?: number;
  retries?: number;
  checked_at: string;
  consecutive_failures: number;
  error?: string;
}

export interface SourceHealthSummary {
  ok_count: number;
  degraded_count: number;
  failed_count: number;
  total_count: number;
  statuses: Record<string, SourceHealthStatus>;
}

export interface EditionStats {
  total_signals: number;
  published_signals: number;
  top_jomo_score: number;
  top_signal_title: string;
  healthy_sources: number;
  total_sources: number;
  cooldown_hidden_count: number;
  section_counts: Partial<Record<SectionId, number>>;
}

export interface Edition {
  schema_version: 1;
  type: EditionType;
  period: string;
  generated_at: string;
  frozen: boolean;
  meta: {
    stats: EditionStats;
  };
  signals: Signal[];
  packages: {
    pypi: PackagePulseItem[];
    npm: PackagePulseItem[];
  };
}

export interface MonthIndexEntry {
  period: string;
  label: string;
  frozen: boolean;
  total_signals: number;
  path: string;
}

export interface DailyIndexEntry {
  date: string;
  total_signals: number;
  path: string;
}

export interface EditionIndex {
  schema_version: 1;
  updated_at: string;
  latest_month: string;
  latest_daily: string;
  months: MonthIndexEntry[];
  daily_dates: DailyIndexEntry[];
  source_health: SourceHealth[];
  health_summary?: SourceHealthSummary;
}

export interface SnapshotSignal {
  id: string;
  section: SectionId;
  title_en: string;
  raw_summary_en: string;
  url: string;
  published_at: string;
  primary_source: string;
  metric_kind: string;
  metric_value: number;
  native_delta_24h: number;
  unit_label: string;
  sources: Record<string, SourceMetricEntry>;
  co_sources: string[];
  related_ids: string[];
  language?: string;
  ai_filter_applied?: boolean;
}

export interface Snapshot {
  schema_version: 1;
  date: string;
  generated_at: string;
  source_health: SourceHealth[];
  signals: SnapshotSignal[];
}

export interface SourceAnchorConfig {
  daily: number;
  monthly: number;
}

export interface SourceEntryConfig {
  enabled: boolean;
  name: string;
  section: SectionId;
  ai_filter?: boolean;
  daily_quota?: number;
  anchors?: SourceAnchorConfig;
  thresholds?: Record<string, number>;
  tags?: string[];
}

export interface PackageConfigItem {
  name: string;
  desc_zh: string;
  url: string;
}

export interface SourcesConfig {
  schema_version: 1;
  sources: Record<string, SourceEntryConfig>;
  github_releases_repos: string[];
  github_releases_atom_repos?: string[];
  package_pulse: {
    pypi: PackageConfigItem[];
    npm: PackageConfigItem[];
  };
}

export type CreatorBlogConfig =
  | string
  | {
      url: string;
      ai_filter?: boolean;
    };

export interface CreatorEntryConfig {
  id: string;
  name: string;
  tier: 'core' | 'watch';
  kind: 'creator' | 'lab' | 'podcast';
  ai_filter: boolean;
  youtube_handle?: string;
  youtube_channel_id?: string;
  blogs?: CreatorBlogConfig[];
  podcast_rss?: string;
  bluesky_handle?: string;
}

export interface CreatorsConfig {
  schema_version: 1;
  creators: CreatorEntryConfig[];
}
