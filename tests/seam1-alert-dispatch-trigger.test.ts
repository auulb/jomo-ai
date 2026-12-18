import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runPipeline } from '@pipeline/run-pipeline';
import type { Clock, HttpClient, HttpRequest, HttpResponse, RawSourceItem, SourceAdapter } from '@pipeline/types';

const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function createFixedClock(isoString: string): Clock {
  return { now: () => new Date(isoString) };
}

function makeItem(id: string, sourceId: string): RawSourceItem {
  return {
    canonicalId: id,
    section: 'open-source',
    sourceId,
    sourceLabel: sourceId,
    titleEn: `${id} AI Engine`,
    rawSummaryEn: 'Open-source AI framework.',
    url: `https://github.com/example/${encodeURIComponent(id)}`,
    publishedAt: '2026-12-17T00:00:00Z',
    metricKind: 'stars',
    metricValue: 1200,
    nativeDelta24h: 240,
    unitLabel: '★',
    sourceEntry: {
      label: sourceId,
      value: '1,200★',
      delta: '+240★',
      raw_value: 1200,
      raw_delta: 240,
    },
  };
}

function makeHealthyAdapter(): SourceAdapter {
  return {
    id: 'src_healthy',
    name: 'Healthy Source',
    section: 'open-source',
    async fetch() {
      return [makeItem('repo:org/ai-dispatch-test', 'src_healthy')];
    },
  };
}

describe('Seam 1 (Ticket 04): Non-blocking End-of-Run Pro Alert Dispatch Trigger', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-t04-seam1-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('triggers authenticated POST to JOMO_ALERT_DISPATCH_URL on successful full run and records dispatch summary', async () => {
    const dataDir = makeTempDir();
    const recordedRequests: HttpRequest[] = [];

    const httpClient: HttpClient = {
      async request(req): Promise<HttpResponse> {
        recordedRequests.push(req);
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/json' },
          text: JSON.stringify({
            ok: true,
            period: '2026-12',
            dispatched: 4,
            failed: 0,
            skipped: 1,
          }),
        };
      },
    };

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      mode: 'full',
      clock: createFixedClock('2026-12-17T06:20:00+08:00'),
      adapters: [makeHealthyAdapter()],
      httpClient,
      env: {
        JOMO_ALERT_DISPATCH_URL: 'https://jomo.dev/api/cron/dispatch-alerts',
        ALERT_DISPATCH_SECRET: 'super-secret-cron-token',
      },
      sleep: async () => {},
    });

    expect(result.aborted).toBe(false);
    expect(fs.existsSync(result.indexPath)).toBe(true);
    expect(fs.existsSync(result.monthlyEditionPath)).toBe(true);

    const dispatchCalls = recordedRequests.filter(
      (r) => r.url === 'https://jomo.dev/api/cron/dispatch-alerts',
    );
    expect(dispatchCalls).toHaveLength(1);
    expect(dispatchCalls[0]!.method).toBe('POST');
    expect(dispatchCalls[0]!.headers?.Authorization).toBe('Bearer super-secret-cron-token');
    const dispatchBody = JSON.parse(dispatchCalls[0]!.body ?? '{}') as {
      date: string;
      month: string;
      period: string;
      signals: Array<{ id: string; section: string }>;
    };
    expect(dispatchBody.date).toBe('2026-12-17');
    expect(dispatchBody.month).toBe('2026-12');
    expect(dispatchBody.period).toBe('2026-12');
    expect(Array.isArray(dispatchBody.signals)).toBe(true);
    expect(dispatchBody.signals).toHaveLength(1);
    expect(dispatchBody.signals[0]?.id).toBe('repo:org/ai-dispatch-test');
    expect(dispatchBody.signals[0]?.section).toBe('open-source');

    expect(result.alertDispatchResult).toMatchObject({
      triggered: true,
      ok: true,
      status: 200,
      dispatched: 4,
      failed: 0,
      skipped: 1,
    });
  });

  it('catches alert dispatch HTTP/network failures, logs a warning, and NEVER aborts pipeline publish', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Case A: Network exception thrown by httpClient
    const dataDirA = makeTempDir();
    const throwingClient: HttpClient = {
      async request() {
        throw new Error('ECONNREFUSED dispatch endpoint unreachable');
      },
    };

    const resA = await runPipeline({
      dataDir: dataDirA,
      configDir: CONFIG_DIR,
      mode: 'full',
      clock: createFixedClock('2026-12-17T06:20:00+08:00'),
      adapters: [makeHealthyAdapter()],
      httpClient: throwingClient,
      env: {
        JOMO_ALERT_DISPATCH_URL: 'https://jomo.dev/api/cron/dispatch-alerts',
        ALERT_DISPATCH_SECRET: 'super-secret-cron-token',
      },
      sleep: async () => {},
    });

    expect(resA.aborted).toBe(false);
    expect(fs.existsSync(resA.indexPath)).toBe(true);
    expect(fs.existsSync(resA.monthlyEditionPath)).toBe(true);
    expect(resA.alertDispatchResult?.triggered).toBe(true);
    expect(resA.alertDispatchResult?.ok).toBe(false);
    expect(resA.alertDispatchResult?.error).toContain('ECONNREFUSED');
    expect(warnSpy).toHaveBeenCalled();

    // Case B: Non-2xx HTTP 503 response
    const dataDirB = makeTempDir();
    const failingHttpClient: HttpClient = {
      async request(): Promise<HttpResponse> {
        return {
          status: 503,
          ok: false,
          headers: {},
          text: 'Service Unavailable',
        };
      },
    };

    const resB = await runPipeline({
      dataDir: dataDirB,
      configDir: CONFIG_DIR,
      mode: 'full',
      clock: createFixedClock('2026-12-17T06:20:00+08:00'),
      adapters: [makeHealthyAdapter()],
      httpClient: failingHttpClient,
      env: {
        JOMO_ALERT_DISPATCH_URL: 'https://jomo.dev/api/cron/dispatch-alerts',
        ALERT_DISPATCH_SECRET: 'super-secret-cron-token',
      },
      sleep: async () => {},
    });

    expect(resB.aborted).toBe(false);
    expect(fs.existsSync(resB.indexPath)).toBe(true);
    expect(resB.alertDispatchResult?.triggered).toBe(true);
    expect(resB.alertDispatchResult?.ok).toBe(false);
    expect(resB.alertDispatchResult?.status).toBe(503);
  });

  it('skips alert dispatch when env vars are omitted, when circuit breaker aborts, or in non-full modes', async () => {
    const recordedRequests: HttpRequest[] = [];
    const httpClient: HttpClient = {
      async request(req): Promise<HttpResponse> {
        recordedRequests.push(req);
        return { status: 200, ok: true, headers: {}, text: '{}' };
      },
    };

    // 1. Missing env vars in full mode
    const dataDir1 = makeTempDir();
    const res1 = await runPipeline({
      dataDir: dataDir1,
      configDir: CONFIG_DIR,
      mode: 'full',
      clock: createFixedClock('2026-12-17T06:20:00+08:00'),
      adapters: [makeHealthyAdapter()],
      httpClient,
      env: {},
      sleep: async () => {},
    });
    expect(res1.aborted).toBe(false);
    expect(res1.alertDispatchResult?.triggered).toBe(false);
    expect(recordedRequests).toHaveLength(0);

    // 2. Circuit breaker aborts full mode (>70% sources fail)
    const dataDir2 = makeTempDir();
    const failingAdapter: SourceAdapter = {
      id: 'src_fail',
      name: 'Failing Source',
      section: 'open-source',
      async fetch() {
        throw new Error('Upstream down');
      },
    };
    const res2 = await runPipeline({
      dataDir: dataDir2,
      configDir: CONFIG_DIR,
      mode: 'full',
      clock: createFixedClock('2026-12-17T06:20:00+08:00'),
      adapters: [failingAdapter],
      httpClient,
      env: {
        JOMO_ALERT_DISPATCH_URL: 'https://jomo.dev/api/cron/dispatch-alerts',
        ALERT_DISPATCH_SECRET: 'super-secret-cron-token',
      },
      sleep: async () => {},
    });
    expect(res2.aborted).toBe(true);
    expect(res2.circuitBreakerTriggered).toBe(true);
    expect(recordedRequests).toHaveLength(0);

    // 3. rebuild-editions mode (reusing dataDir1 which has a valid rollup)
    const res3 = await runPipeline({
      dataDir: dataDir1,
      configDir: CONFIG_DIR,
      mode: 'rebuild-editions',
      clock: createFixedClock('2026-12-17T06:20:00+08:00'),
      httpClient,
      env: {
        JOMO_ALERT_DISPATCH_URL: 'https://jomo.dev/api/cron/dispatch-alerts',
        ALERT_DISPATCH_SECRET: 'super-secret-cron-token',
      },
      sleep: async () => {},
    });
    expect(res3.aborted).toBe(false);
    expect(recordedRequests).toHaveLength(0);
  });
});
