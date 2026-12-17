import type {
  CreatorsConfig,
  PipelineMode,
  SectionId,
  SourceHealth,
  SourceMetricEntry,
  SourcesConfig,
} from '@shared/index';

export interface HttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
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

export interface RawSourceItem {
  canonicalId: string;
  section: SectionId;
  sourceId: string;
  sourceLabel: string;
  titleEn: string;
  rawSummaryEn: string;
  url: string;
  papersCoolUrl?: string;
  publishedAt: string;
  metricKind: string;
  metricValue: number;
  nativeDelta24h: number;
  unitLabel: string;
  badge?: string;
  language?: string;
  sourceEntry: SourceMetricEntry;
  relatedIds?: string[];
  aiFilterRequired?: boolean;
}

export interface AdapterContext {
  httpClient: HttpClient;
  clock: Clock;
  sourcesConfig: SourcesConfig;
  creatorsConfig: CreatorsConfig;
  env: Record<string, string | undefined>;
}

export interface SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly section: SectionId;
  fetch(ctx: AdapterContext): Promise<RawSourceItem[]>;
}

export interface PipelineOptions {
  dataDir: string;
  configDir?: string;
  mode?: PipelineMode;
  httpClient?: HttpClient;
  clock?: Clock;
  env?: Record<string, string | undefined>;
}

export interface PipelineResult {
  date: string;
  month: string;
  mode: PipelineMode;
  snapshotPath: string;
  indexPath: string;
  monthlyEditionPath: string;
  dailyEditionPath: string;
  sourceHealth: SourceHealth[];
  totalSignals: number;
  aborted: boolean;
}
