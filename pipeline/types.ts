import type {
  ControlledTag,
  CreatorsConfig,
  PipelineMode,
  SectionId,
  SourceHealth,
  SourceHealthSummary,
  SourceMetricEntry,
  SourcesConfig,
  TranslationStatus,
} from '@shared/index';

export interface HttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text: string;
}

export interface HttpClient {
  request(req: HttpRequest): Promise<HttpResponse>;
}

export interface Clock {
  now(): Date;
}

export interface PackagePulseObservation {
  registry: 'pypi' | 'npm';
  name: string;
  descZh?: string;
  dailyDownloads: number;
  fallbackGrowthPct?: number;
}

export interface RawSourceItem {
  canonicalId: string;
  section: SectionId;
  sourceId: string;
  sourceLabel: string;
  titleEn: string;
  titleZh?: string;
  summaryZh?: string | null;
  rawSummaryEn: string;
  tags?: ControlledTag[];
  translationStatus?: TranslationStatus;
  url: string;
  targetUrl?: string;
  papersCoolUrl?: string;
  publishedAt: string;
  publishedAtIsEstimated?: boolean;
  metricKind: string;
  metricValue: number;
  nativeDelta24h: number;
  unitLabel: string;
  badge?: string;
  language?: string;
  sourceEntry: SourceMetricEntry;
  relatedIds?: string[];
  aiFilterRequired?: boolean;
  isEventSource?: boolean;
  packagePulse?: PackagePulseObservation;
}

export type SleepFn = (ms: number) => Promise<void>;

export interface AdapterContext {
  httpClient: HttpClient;
  clock: Clock;
  sourcesConfig: SourcesConfig;
  creatorsConfig: CreatorsConfig;
  env: Record<string, string | undefined>;
  dataDir?: string;
  sleep?: SleepFn;
  signal?: AbortSignal;
  collectedItems?: readonly RawSourceItem[];
}

export interface SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly section: SectionId;
  readonly timeoutMs?: number;
  fetch(ctx: AdapterContext): Promise<RawSourceItem[]>;
}

export interface PipelineOptions {
  dataDir: string;
  configDir?: string;
  mode?: PipelineMode;
  httpClient?: HttpClient;
  clock?: Clock;
  env?: Record<string, string | undefined>;
  adapters?: readonly SourceAdapter[];
  sleep?: SleepFn;
  sourceTimeoutMs?: number;
  sourceMaxRetries?: number;
  sourceRetryBaseDelayMs?: number;
}

export type HealthAlertAction =
  | 'created'
  | 'commented'
  | 'closed'
  | 'none'
  | 'skipped'
  | 'error';

export interface HealthAlertResult {
  action: HealthAlertAction;
  triggered: boolean;
  issueNumber?: number;
  issueUrl?: string;
  reason?: string;
  error?: string;
}

export interface AlertDispatchResult {
  triggered: boolean;
  ok: boolean;
  status?: number;
  dispatched?: number;
  failed?: number;
  skipped?: number;
  reason?: string;
  error?: string;
}

export interface PipelineResult {
  date: string;
  month: string;
  mode: PipelineMode;
  snapshotPath: string;
  indexPath: string;
  monthlyEditionPath: string;
  sourceHealth: SourceHealth[];
  healthSummary: SourceHealthSummary;
  totalSignals: number;
  aborted: boolean;
  circuitBreakerTriggered: boolean;
  squashTriggered: boolean;
  alertResult?: HealthAlertResult;
  alertDispatchResult?: AlertDispatchResult;
}
