import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTROLLED_TAG_SET,
  validateEdition,
  validateEditionIndex,
  validateSnapshot,
} from '@shared/index';
import { runPipeline } from '@pipeline/run-pipeline';
import type { Clock, HttpClient, HttpRequest, HttpResponse } from '@pipeline/types';

const RAW_FIXTURE = fs.readFileSync(
  path.resolve(import.meta.dirname, '../fixtures/raw/github-trending-daily.html'),
  'utf-8',
);
const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function createStubHttpClient(handler: (req: HttpRequest) => HttpResponse): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      return handler(req);
    },
  };
}

function createFixedClock(isoString: string): Clock {
  return {
    now: () => new Date(isoString),
  };
}

describe('Seam 1: Top-level daily pipeline end-to-end', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam1-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ingests GitHub Trending HTML into valid Day-1 Snapshot, EditionIndex, Monthly Edition, and Daily Edition', async () => {
    const dataDir = makeTempDataDir();
    const requestedUrls: string[] = [];

    const httpClient = createStubHttpClient((req): HttpResponse => {
      requestedUrls.push(req.url);
      if (req.url.startsWith('https://github.com/trending')) {
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          text: RAW_FIXTURE,
        };
      }
      return { status: 404, ok: false, headers: {}, text: 'Not Found' };
    });

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      mode: 'full',
      httpClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
    });

    expect(result.aborted).toBe(false);
    expect(result.date).toBe('2026-12-17');
    expect(result.month).toBe('2026-12');
    expect(requestedUrls.some((u) => u.includes('github.com/trending?since=daily'))).toBe(true);

    // 1. Validate persisted Snapshot
    const snapshotRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-17.json'), 'utf-8'),
    );
    const snapshotCheck = validateSnapshot(snapshotRaw);
    expect(snapshotCheck.ok, snapshotCheck.errors.join('; ')).toBe(true);
    expect(snapshotRaw.signals.map((s: { id: string }) => s.id)).toContain(
      'repo:anthropics/claude-agent-sandbox',
    );
    // Non-AI repository filtered out by ai_filter: true
    expect(snapshotRaw.signals.map((s: { id: string }) => s.id)).not.toContain(
      'repo:example-org/recipe-manager',
    );
    expect(snapshotRaw.signals).toHaveLength(5);

    // 2. Validate global EditionIndex
    const indexRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    );
    const indexCheck = validateEditionIndex(indexRaw);
    expect(indexCheck.ok, indexCheck.errors.join('; ')).toBe(true);
    expect(indexRaw.latest_month).toBe('2026-12');
    expect(indexRaw.latest_daily).toBe('2026-12-17');
    expect(indexRaw.months).toEqual([
      expect.objectContaining({
        period: '2026-12',
        frozen: false,
        path: 'editions/monthly/2026-12.json',
      }),
    ]);
    expect(indexRaw.source_health).toEqual([
      expect.objectContaining({
        source_id: 'github_trending',
        ok: true,
        item_count: 5,
        consecutive_failures: 0,
      }),
    ]);

    // 3. Validate Monthly Edition
    const monthlyRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const monthlyCheck = validateEdition(monthlyRaw);
    expect(monthlyCheck.ok, monthlyCheck.errors.join('; ')).toBe(true);
    expect(monthlyRaw.type).toBe('monthly');
    expect(monthlyRaw.period).toBe('2026-12');
    expect(monthlyRaw.signals).toHaveLength(5);

    // Sorted descending by jomo_score
    for (let i = 1; i < monthlyRaw.signals.length; i += 1) {
      expect(monthlyRaw.signals[i - 1].jomo_score).toBeGreaterThanOrEqual(
        monthlyRaw.signals[i].jomo_score,
      );
    }

    // Top item is anthropics/claude-agent-sandbox (+1180 stars/day)
    expect(monthlyRaw.signals[0]).toMatchObject({
      id: 'repo:anthropics/claude-agent-sandbox',
      section: 'open-source',
      url: 'https://github.com/anthropics/claude-agent-sandbox',
      primary_metric: {
        source: 'GitHub Trending',
        kind: 'stars',
        current: 11420,
        delta_24h: 1180,
        unit_label: '★',
      },
    });

    // Every signal tag obeys the 20 controlled Tag whitelist
    for (const signal of monthlyRaw.signals) {
      expect(signal.tags.length).toBeGreaterThanOrEqual(1);
      expect(signal.tags.length).toBeLessThanOrEqual(3);
      for (const tag of signal.tags) {
        expect(CONTROLLED_TAG_SET.has(tag)).toBe(true);
      }
    }

    // 4. Validate Daily Edition & latest.json copy
    const dailyRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/2026-12-17.json'), 'utf-8'),
    );
    const latestDailyRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/daily/latest.json'), 'utf-8'),
    );
    expect(validateEdition(dailyRaw).ok).toBe(true);
    expect(validateEdition(latestDailyRaw).ok).toBe(true);
    expect(latestDailyRaw.period).toBe('2026-12-17');
  });

  it('triggers circuit breaker and preserves existing published editions when >70% of enabled sources fail', async () => {
    const dataDir = makeTempDataDir();

    // Day 1: healthy run
    const okClient = createStubHttpClient(() => ({
      status: 200,
      ok: true,
      headers: {},
      text: RAW_FIXTURE,
    }));

    await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: okClient,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
    });

    const day1Monthly = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );

    // Day 2: GitHub Trending returns 503 (100% of enabled sources fail > 70% threshold)
    const failingClient = createStubHttpClient(() => ({
      status: 503,
      ok: false,
      headers: {},
      text: 'Service Unavailable',
    }));

    const day2Result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: failingClient,
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
    });

    expect(day2Result.aborted).toBe(true);
    expect(day2Result.sourceHealth[0]).toMatchObject({
      source_id: 'github_trending',
      ok: false,
      consecutive_failures: 1,
    });

    // Previous day's published Monthly Edition remains intact!
    const preservedMonthly = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    expect(preservedMonthly).toBe(day1Monthly);
  });
});
