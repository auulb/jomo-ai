import fs from 'node:fs';
import path from 'node:path';
import type {
  EditionIndex,
  SourceHealth,
  SourceHealthStatus,
  SourceHealthSummary,
} from '@shared/index';
import { writeJsonAtomic } from './storage';
import type {
  AdapterContext,
  HttpClient,
  HttpRequest,
  HttpResponse,
  RawSourceItem,
  SleepFn,
  SourceAdapter,
} from './types';

export const DEFAULT_SOURCE_TIMEOUT_MS = 15_000;
export const DEFAULT_SOURCE_MAX_RETRIES = 2;
export const DEFAULT_SOURCE_RETRY_BASE_DELAY_MS = 500;
export const CIRCUIT_BREAKER_FAILURE_RATIO = 0.7;

export interface SourceHealthStateFile {
  schema_version: 1;
  updated_at: string;
  date: string;
  circuit_breaker_triggered: boolean;
  summary: SourceHealthSummary;
  sources: SourceHealth[];
}

export interface FaultToleranceOptions {
  timeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  sleep: SleepFn;
  checkedAtIso: string;
  prevConsecutiveFailures: number;
}

function createScopedHttpClient(baseClient: HttpClient, signal: AbortSignal): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      if (signal.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : new Error(String(signal.reason ?? 'Adapter timed out'));
      }
      const combinedSignal = req.signal ? AbortSignal.any([req.signal, signal]) : signal;
      return baseClient.request({ ...req, signal: combinedSignal });
    },
  };
}

function createScopedSleep(baseSleep: SleepFn | undefined, signal: AbortSignal): SleepFn {
  return (ms: number): Promise<void> => {
    if (signal.aborted) {
      return Promise.reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error(String(signal.reason ?? 'Adapter timed out')),
      );
    }
    const inner = baseSleep ? baseSleep(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms));
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error(String(signal.reason ?? 'Adapter timed out')),
        );
      };
      signal.addEventListener('abort', onAbort, { once: true });
      inner.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  };
}

async function runWithTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  sourceId: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(`Source "${sourceId}" timed out after ${timeoutMs}ms`);
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function runAdapterWithFaultTolerance(
  adapter: SourceAdapter,
  ctx: AdapterContext,
  options: FaultToleranceOptions,
): Promise<{ items: RawSourceItem[]; health: SourceHealth }> {
  const startMs = Date.now();
  let lastError: unknown;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    try {
      const items = await runWithTimeout(
        (signal) => {
          const attemptCtx: AdapterContext = {
            ...ctx,
            signal,
            httpClient: createScopedHttpClient(ctx.httpClient, signal),
            sleep: createScopedSleep(ctx.sleep, signal),
          };
          return adapter.fetch(attemptCtx);
        },
        options.timeoutMs,
        adapter.id,
      );
      const elapsedMs = Math.max(0, Date.now() - startMs);
      const status: SourceHealthStatus = attempt > 0 ? 'degraded' : 'ok';

      return {
        items,
        health: {
          source_id: adapter.id,
          name: adapter.name,
          section: adapter.section,
          ok: true,
          status,
          item_count: items.length,
          latency_ms: elapsedMs,
          duration_ms: elapsedMs,
          retries: attempt,
          checked_at: options.checkedAtIso,
          consecutive_failures: 0,
        },
      };
    } catch (err) {
      lastError = err;
      if (attempt < options.maxRetries) {
        const delayMs = options.retryBaseDelayMs * 2 ** attempt;
        await options.sleep(delayMs);
      }
    }
  }

  const elapsedMs = Math.max(0, Date.now() - startMs);
  return {
    items: [],
    health: {
      source_id: adapter.id,
      name: adapter.name,
      section: adapter.section,
      ok: false,
      status: 'failed',
      item_count: 0,
      latency_ms: elapsedMs,
      duration_ms: elapsedMs,
      retries: options.maxRetries,
      checked_at: options.checkedAtIso,
      consecutive_failures: options.prevConsecutiveFailures + 1,
      error: lastError instanceof Error ? lastError.message : String(lastError),
    },
  };
}

export function summarizeSourceHealth(sourceHealth: readonly SourceHealth[]): SourceHealthSummary {
  const statuses: Record<string, SourceHealthStatus> = {};
  let okCount = 0;
  let degradedCount = 0;
  let failedCount = 0;

  for (const entry of sourceHealth) {
    const resolvedStatus: SourceHealthStatus =
      entry.status ?? (entry.ok ? 'ok' : 'failed');
    statuses[entry.source_id] = resolvedStatus;
    if (entry.ok) {
      okCount += 1;
    }
    if (resolvedStatus === 'degraded') {
      degradedCount += 1;
    } else if (resolvedStatus === 'failed') {
      failedCount += 1;
    }
  }

  return {
    ok_count: okCount,
    degraded_count: degradedCount,
    failed_count: failedCount,
    total_count: sourceHealth.length,
    statuses,
  };
}

export function shouldTriggerCircuitBreaker(sourceHealth: readonly SourceHealth[]): boolean {
  if (sourceHealth.length === 0) return false;
  const failedCount = sourceHealth.filter((h) => !h.ok).length;
  return failedCount / sourceHealth.length > CIRCUIT_BREAKER_FAILURE_RATIO;
}

export function loadPriorConsecutiveFailures(
  dataDir: string,
  previousIndex: EditionIndex | null,
): Map<string, number> {
  const map = new Map<string, number>();

  for (const h of previousIndex?.source_health ?? []) {
    map.set(h.source_id, h.consecutive_failures);
  }

  const statePath = path.join(dataDir, 'state/source-health.json');
  if (fs.existsSync(statePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as SourceHealthStateFile;
      for (const h of raw.sources ?? []) {
        map.set(h.source_id, h.consecutive_failures);
      }
    } catch {
      // Fall back to previousIndex source_health
    }
  }

  return map;
}

export function writeSourceHealthState(
  dataDir: string,
  dateStr: string,
  isoStr: string,
  sourceHealth: SourceHealth[],
  summary: SourceHealthSummary,
  circuitBreakerTriggered: boolean,
): string {
  const statePath = path.join(dataDir, 'state/source-health.json');
  const payload: SourceHealthStateFile = {
    schema_version: 1,
    updated_at: isoStr,
    date: dateStr,
    circuit_breaker_triggered: circuitBreakerTriggered,
    summary,
    sources: sourceHealth,
  };
  writeJsonAtomic(statePath, payload);
  return statePath;
}

export function shouldTriggerMonthlySquash(dateStr: string): boolean {
  return /^\d{4}-\d{2}-04$/.test(dateStr);
}
