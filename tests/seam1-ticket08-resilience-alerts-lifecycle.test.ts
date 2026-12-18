import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { validateEditionIndex } from '@shared/index';
import { runPipeline } from '@pipeline/run-pipeline';
import type { Clock, HttpClient, HttpResponse, RawSourceItem, SourceAdapter } from '@pipeline/types';

const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function createFixedClock(isoString: string): Clock {
  return { now: () => new Date(isoString) };
}

function makeItem(id: string, sourceId: string, section: RawSourceItem['section'] = 'open-source'): RawSourceItem {
  return {
    canonicalId: id,
    section,
    sourceId,
    sourceLabel: sourceId,
    titleEn: `${id} AI project`,
    rawSummaryEn: 'Lightweight AI tooling repository.',
    url: `https://example.com/${encodeURIComponent(id)}`,
    publishedAt: '2026-12-10T00:00:00Z',
    metricKind: 'stars',
    metricValue: 500,
    nativeDelta24h: 120,
    unitLabel: '★',
    sourceEntry: {
      label: sourceId,
      value: '500★',
      delta: '+120',
      raw_value: 500,
      raw_delta: 120,
    },
  };
}

describe('Seam 1 (Ticket 08): Per-source fault tolerance, circuit breaker, rolling Issue alerts & data lifecycle', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'jomo-t08-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wraps every source with timeout + 2 exponential-backoff retries, isolates single-source failure, persists state/source-health.json, and publishes health_summary into editions/index.json', async () => {
    const dataDir = makeTempDir();
    const sleepCalls: number[] = [];
    let flakyAttempts = 0;
    let timeoutAttempts = 0;
    let crashingAttempts = 0;

    const okAdapter: SourceAdapter = {
      id: 'src_ok',
      name: 'Healthy Source',
      section: 'open-source',
      async fetch() {
        return [makeItem('repo:org/healthy-ai', 'src_ok')];
      },
    };

    const flakyAdapter: SourceAdapter = {
      id: 'src_flaky',
      name: 'Flaky Source',
      section: 'papers',
      async fetch() {
        flakyAttempts += 1;
        if (flakyAttempts === 1) {
          throw new Error('HTTP 502 transient upstream error');
        }
        return [makeItem('paper:2612.10001', 'src_flaky', 'papers')];
      },
    };

    const timeoutAdapter: SourceAdapter = {
      id: 'src_timeout',
      name: 'Slow Timeout Source',
      section: 'community',
      async fetch() {
        timeoutAttempts += 1;
        // Hangs much longer than configured sourceTimeoutMs
        await new Promise((resolve) => setTimeout(resolve, 250));
        return [];
      },
    };

    const crashingAdapter: SourceAdapter = {
      id: 'src_crash',
      name: 'Always Failing Source',
      section: 'models-benchmarks',
      async fetch() {
        crashingAttempts += 1;
        throw new Error('Upstream schema broken');
      },
    };

    // 4 sources total: 1 ok, 1 degraded (recovered on retry 1), 2 failed (50% <= 70%, so pipeline proceeds!)
    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [okAdapter, flakyAdapter, timeoutAdapter, crashingAdapter],
      sourceTimeoutMs: 40,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    expect(result.aborted).toBe(false);
    expect(result.circuitBreakerTriggered).toBe(false);
    // Retries: flaky tried 2 times (1 backoff), timeout tried 3 times (2 backoffs), crash tried 3 times (2 backoffs)
    expect(flakyAttempts).toBe(2);
    expect(timeoutAttempts).toBe(3);
    expect(crashingAttempts).toBe(3);
    // Exponential backoff pattern observed: e.g., [500] for flaky, [500, 1000] for timeout, [500, 1000] for crash
    expect(sleepCalls).toEqual([500, 500, 1000, 500, 1000]);

    // Healthy + degraded items both made it into published monthly edition
    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    const ids = monthly.signals.map((s: { id: string }) => s.id);
    expect(ids).toContain('repo:org/healthy-ai');
    expect(ids).toContain('paper:2612.10001');

    // state/source-health.json persists per-source ok | degraded | failed, duration_ms, consecutive_failures
    const healthStatePath = path.join(dataDir, 'state/source-health.json');
    expect(fs.existsSync(healthStatePath)).toBe(true);
    const healthState = JSON.parse(fs.readFileSync(healthStatePath, 'utf-8'));
    expect(healthState.circuit_breaker_triggered).toBe(false);
    expect(healthState.summary).toEqual({
      ok_count: 2,
      degraded_count: 1,
      failed_count: 2,
      total_count: 4,
      statuses: {
        src_ok: 'ok',
        src_flaky: 'degraded',
        src_timeout: 'failed',
        src_crash: 'failed',
      },
    });

    const byId = Object.fromEntries(
      healthState.sources.map((s: { source_id: string }) => [s.source_id, s]),
    );
    expect(byId.src_ok).toMatchObject({
      ok: true,
      status: 'ok',
      consecutive_failures: 0,
      retries: 0,
    });
    expect(typeof byId.src_ok.duration_ms).toBe('number');
    expect(byId.src_flaky).toMatchObject({
      ok: true,
      status: 'degraded',
      consecutive_failures: 0,
      retries: 1,
    });
    expect(byId.src_timeout).toMatchObject({
      ok: false,
      status: 'failed',
      consecutive_failures: 1,
      retries: 2,
    });
    expect(byId.src_timeout.error).toMatch(/timed out/i);
    expect(byId.src_crash).toMatchObject({
      ok: false,
      status: 'failed',
      consecutive_failures: 1,
      retries: 2,
      error: 'Upstream schema broken',
    });

    // editions/index.json publishes health_summary alongside source_health
    const indexRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    );
    expect(validateEditionIndex(indexRaw).ok).toBe(true);
    expect(indexRaw.health_summary).toEqual(healthState.summary);
  });

  it('triggers >70% circuit breaker preserving prior live monthly/index editions while tracking consecutive failures in state/source-health.json, and supports rebuild-editions mode without scraping', async () => {
    const dataDir = makeTempDir();
    const noSleep = async () => {};

    const makeOk = (idx: number): SourceAdapter => ({
      id: `core_${idx}`,
      name: `Core ${idx}`,
      section: 'open-source',
      async fetch() {
        return [makeItem(`repo:org/core-${idx}`, `core_${idx}`)];
      },
    });
    const makeFail = (idx: number): SourceAdapter => ({
      id: `core_${idx}`,
      name: `Core ${idx}`,
      section: 'open-source',
      async fetch() {
        throw new Error(`Core ${idx} down`);
      },
    });

    // Day 1: all 5 core sources succeed
    const day1 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [makeOk(1), makeOk(2), makeOk(3), makeOk(4), makeOk(5)],
      sleep: noSleep,
    });
    expect(day1.aborted).toBe(false);
    expect(day1.circuitBreakerTriggered).toBe(false);

    const priorMonthly = fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8');
    const priorIndex = fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8');

    // Day 2: 4 of 5 fail (80% > 70%) -> circuit breaker aborts overwriting public editions
    const day2 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      adapters: [makeOk(1), makeFail(2), makeFail(3), makeFail(4), makeFail(5)],
      sleep: noSleep,
    });
    expect(day2.aborted).toBe(true);
    expect(day2.circuitBreakerTriggered).toBe(true);

    // Public editions are 100% preserved, and no daily directory exists
    expect(fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8')).toBe(priorMonthly);
    expect(fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8')).toBe(priorIndex);
    expect(fs.existsSync(path.join(dataDir, 'editions/daily'))).toBe(false);

    // Internal state/source-health.json WAS updated so consecutive failure streak accumulates across breaker runs
    const healthAfterBreaker = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/source-health.json'), 'utf-8'),
    );
    expect(healthAfterBreaker.circuit_breaker_triggered).toBe(true);
    expect(healthAfterBreaker.sources.find((s: { source_id: string }) => s.source_id === 'core_2').consecutive_failures).toBe(1);

    // Day 3: rebuild-editions mode recomputes editions from existing monthly rollup without invoking adapters
    let adapterCalledInRebuild = false;
    const canaryAdapter: SourceAdapter = {
      id: 'core_1',
      name: 'Core 1',
      section: 'open-source',
      async fetch() {
        adapterCalledInRebuild = true;
        return [];
      },
    };
    const rebuildRes = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      mode: 'rebuild-editions',
      clock: createFixedClock('2026-12-19T06:17:00+08:00'),
      adapters: [canaryAdapter],
      sleep: noSleep,
    });
    expect(adapterCalledInRebuild).toBe(false);
    expect(rebuildRes.aborted).toBe(false);
    expect(rebuildRes.totalSignals).toBe(5);
  });

  it('manages the single rolling GitHub Issue "[Source Health] 数据源异常跟踪": silent on days 1-2, creates on day 3, comments on day 4, appends recovery & closes on day 5, and alerts immediately on >70% circuit breaker', async () => {
    const dataDir = makeTempDir();
    const noSleep = async () => {};

    interface MockIssue {
      number: number;
      title: string;
      body: string;
      state: 'open' | 'closed';
      html_url: string;
      comments: string[];
    }

    const issues: MockIssue[] = [];
    let nextIssueNum = 42;
    const apiCalls: Array<{ method: string; url: string; body?: unknown }> = [];

    const githubHttpClient: HttpClient = {
      async request(req): Promise<HttpResponse> {
        const method = req.method ?? 'GET';
        const parsedBody = req.body ? JSON.parse(req.body) : undefined;
        apiCalls.push({ method, url: req.url, body: parsedBody });

        if (method === 'GET' && req.url.includes('/repos/auulb/jomo-ai/issues')) {
          const openIssues = issues.filter((i) => i.state === 'open');
          return {
            status: 200,
            ok: true,
            headers: { 'content-type': 'application/json' },
            text: JSON.stringify(openIssues),
          };
        }

        if (method === 'POST' && /\/repos\/auulb\/jomo-ai\/issues$/.test(req.url)) {
          const created: MockIssue = {
            number: nextIssueNum++,
            title: parsedBody.title,
            body: parsedBody.body,
            state: 'open',
            html_url: `https://github.com/auulb/jomo-ai/issues/${nextIssueNum - 1}`,
            comments: [],
          };
          issues.push(created);
          return {
            status: 201,
            ok: true,
            headers: { 'content-type': 'application/json' },
            text: JSON.stringify(created),
          };
        }

        const commentMatch = req.url.match(/\/repos\/auulb\/jomo-ai\/issues\/(\d+)\/comments$/);
        if (method === 'POST' && commentMatch) {
          const num = Number(commentMatch[1]);
          const target = issues.find((i) => i.number === num);
          if (target) {
            target.comments.push(parsedBody.body);
            return {
              status: 201,
              ok: true,
              headers: { 'content-type': 'application/json' },
              text: JSON.stringify({ id: target.comments.length, body: parsedBody.body }),
            };
          }
        }

        const patchMatch = req.url.match(/\/repos\/auulb\/jomo-ai\/issues\/(\d+)$/);
        if (method === 'PATCH' && patchMatch) {
          const num = Number(patchMatch[1]);
          const target = issues.find((i) => i.number === num);
          if (target) {
            target.state = parsedBody.state;
            return {
              status: 200,
              ok: true,
              headers: { 'content-type': 'application/json' },
              text: JSON.stringify(target),
            };
          }
        }

        return { status: 404, ok: false, headers: {}, text: 'Not Found' };
      },
    };

    const ghEnv = {
      GITHUB_TOKEN: 'ghs_test_token',
      GITHUB_REPOSITORY: 'auulb/jomo-ai',
    };

    const makeAdapters = (src4Failing: boolean, allFailing = false): SourceAdapter[] =>
      [1, 2, 3, 4].map((idx) => ({
        id: `src_${idx}`,
        name: `Source ${idx}`,
        section: 'open-source',
        async fetch() {
          if (allFailing || (src4Failing && idx === 4)) {
            throw new Error(`Source ${idx} upstream error`);
          }
          return [makeItem(`repo:org/item-${idx}`, `src_${idx}`)];
        },
      }));

    // Day 1: src_4 fails (consecutive = 1) -> silent, no Issue created
    const d1 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-10T06:17:00+08:00'),
      adapters: makeAdapters(true),
      httpClient: githubHttpClient,
      env: ghEnv,
      sleep: noSleep,
    });
    expect(d1.alertResult?.action).toBe('none');
    expect(issues).toHaveLength(0);

    // Day 2: src_4 fails (consecutive = 2) -> still silent, no Issue created
    const d2 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-11T06:17:00+08:00'),
      adapters: makeAdapters(true),
      httpClient: githubHttpClient,
      env: ghEnv,
      sleep: noSleep,
    });
    expect(d2.alertResult?.action).toBe('none');
    expect(issues).toHaveLength(0);

    // Day 3: src_4 fails (consecutive = 3) -> creates single fixed-title Issue
    const d3 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-12T06:17:00+08:00'),
      adapters: makeAdapters(true),
      httpClient: githubHttpClient,
      env: ghEnv,
      sleep: noSleep,
    });
    expect(d3.alertResult).toMatchObject({
      action: 'created',
      triggered: true,
      issueNumber: 42,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.title).toBe('[Source Health] 数据源异常跟踪');
    expect(issues[0]!.state).toBe('open');
    expect(issues[0]!.body).toContain('src_4');
    expect(issues[0]!.body).toContain('3');

    // Day 4: src_4 fails again (consecutive = 4) -> appends rolling comment, NEVER creates duplicate Issue
    const d4 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-13T06:17:00+08:00'),
      adapters: makeAdapters(true),
      httpClient: githubHttpClient,
      env: ghEnv,
      sleep: noSleep,
    });
    expect(d4.alertResult).toMatchObject({
      action: 'commented',
      triggered: true,
      issueNumber: 42,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.comments).toHaveLength(1);
    expect(issues[0]!.comments[0]).toContain('src_4');

    // Day 5: all sources recover -> appends recovery note and auto-closes Issue #42
    const d5 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-14T06:17:00+08:00'),
      adapters: makeAdapters(false),
      httpClient: githubHttpClient,
      env: ghEnv,
      sleep: noSleep,
    });
    expect(d5.alertResult).toMatchObject({
      action: 'closed',
      triggered: false,
      issueNumber: 42,
    });
    expect(issues[0]!.state).toBe('closed');
    expect(issues[0]!.comments).toHaveLength(2);
    expect(issues[0]!.comments[1]).toMatch(/恢复/);

    // Day 6: catastrophic >70% circuit breaker triggers immediately -> creates fresh Issue #43
    const d6 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-15T06:17:00+08:00'),
      adapters: makeAdapters(true, true),
      httpClient: githubHttpClient,
      env: ghEnv,
      sleep: noSleep,
    });
    expect(d6.aborted).toBe(true);
    expect(d6.circuitBreakerTriggered).toBe(true);
    expect(d6.alertResult).toMatchObject({
      action: 'created',
      triggered: true,
      issueNumber: 43,
    });
    expect(issues).toHaveLength(2);
    expect(issues[1]!.title).toBe('[Source Health] 数据源异常跟踪');
    expect(issues[1]!.body).toMatch(/熔断/);

    // Without GITHUB_TOKEN/GITHUB_REPOSITORY, gracefully skips without throwing
    const noCredRes = await runPipeline({
      dataDir: makeTempDir(),
      configDir: CONFIG_DIR,
      clock: createFixedClock('2026-12-15T06:17:00+08:00'),
      adapters: makeAdapters(true, true),
      httpClient: githubHttpClient,
      env: {},
      sleep: noSleep,
    });
    expect(noCredRes.aborted).toBe(true);
    expect(noCredRes.alertResult?.action).toBe('skipped');
  });

  it('prunes frozen >6-month internal rollups while keeping public monthly archives, triggers Day-4 squash flag, and executes Day-1 orphan bootstrap + Day-4 lossless squash in a real git repo', async () => {
    const rootTmp = makeTempDir('jomo-t08-git-');
    const bareRemote = path.join(rootTmp, 'origin.git');
    const dataWorkDir = path.join(rootTmp, 'data-checkout');
    const scriptPath = path.resolve(import.meta.dirname, '../scripts/data-branch.sh');

    // Create a bare remote repo with an existing `main` branch (no `data` branch yet!)
    fs.mkdirSync(bareRemote, { recursive: true });
    execFileSync('git', ['init', '--bare', bareRemote], { stdio: 'pipe' });
    const seedMain = path.join(rootTmp, 'seed-main');
    execFileSync('git', ['clone', bareRemote, seedMain], { stdio: 'pipe' });
    execFileSync('git', ['-C', seedMain, 'config', 'user.email', 'test@jomo.local'], { stdio: 'pipe' });
    execFileSync('git', ['-C', seedMain, 'config', 'user.name', 'JOMO Test'], { stdio: 'pipe' });
    fs.writeFileSync(path.join(seedMain, 'README.md'), '# main code\n');
    execFileSync('git', ['-C', seedMain, 'add', '.'], { stdio: 'pipe' });
    execFileSync('git', ['-C', seedMain, 'commit', '-m', 'init main'], { stdio: 'pipe' });
    execFileSync('git', ['-C', seedMain, 'branch', '-M', 'main'], { stdio: 'pipe' });
    execFileSync('git', ['-C', seedMain, 'push', '-u', 'origin', 'main'], { stdio: 'pipe' });

    // Day 1: remote has NO `data` branch -> bootstrap initializes orphan `data` branch cleanly
    execFileSync('bash', [scriptPath, 'bootstrap', dataWorkDir, bareRemote], { stdio: 'pipe' });

    const okAdapter: SourceAdapter = {
      id: 'src_alpha',
      name: 'Alpha Source',
      section: 'open-source',
      async fetch() {
        return [makeItem('repo:org/alpha-ai', 'src_alpha')];
      },
    };

    // Seed frozen >6-month internal rollup (2026-06) + recent frozen rollup (2026-07) + public monthly archives for both
    const rollupDir = path.join(dataWorkDir, 'state/monthly-rollup');
    const monthlyDir = path.join(dataWorkDir, 'editions/monthly');
    fs.mkdirSync(rollupDir, { recursive: true });
    fs.mkdirSync(monthlyDir, { recursive: true });
    for (const period of ['2026-06', '2026-07']) {
      fs.writeFileSync(
        path.join(rollupDir, `${period}.json`),
        JSON.stringify({ schema_version: 1, month: period, updated_at: `${period}-28T06:17:00+08:00`, frozen: true, signals: {}, packages: { pypi: {}, npm: {} } }),
      );
      fs.writeFileSync(
        path.join(monthlyDir, `${period}.json`),
        JSON.stringify({
          schema_version: 1,
          type: 'monthly',
          period,
          generated_at: `${period}-28T06:17:00+08:00`,
          frozen: true,
          meta: { stats: { total_signals: 5, published_signals: 5, covered_sources: 1, healthy_sources: 1, total_sources: 1, section_counts: { 'open-source': 5 } } },
          signals: [],
          packages: { pypi: [], npm: [] },
        }),
      );
    }

    const noSleep = async () => {};

    // Run Day 2 (2027-01-02) -> squashTriggered = false
    const day2 = await runPipeline({
      dataDir: dataWorkDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2027-01-02T06:17:00+08:00'),
      adapters: [okAdapter],
      sleep: noSleep,
    });
    expect(day2.squashTriggered).toBe(false);
    // 2027-01 minus 2026-06 = 7 > 6 months -> internal rollup pruned; public archive preserved permanently!
    expect(fs.existsSync(path.join(rollupDir, '2026-06.json'))).toBe(false);
    expect(fs.existsSync(path.join(monthlyDir, '2026-06.json'))).toBe(true);
    // 2027-01 minus 2026-07 = 6 <= 6 months -> both kept
    expect(fs.existsSync(path.join(rollupDir, '2026-07.json'))).toBe(true);
    expect(fs.existsSync(path.join(monthlyDir, '2026-07.json'))).toBe(true);

    execFileSync('bash', [scriptPath, 'commit-and-push', dataWorkDir, '2027-01-02'], { stdio: 'pipe' });

    // Run Day 3 (2027-01-03) -> squashTriggered = false, adds 2nd commit
    const day3 = await runPipeline({
      dataDir: dataWorkDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2027-01-03T06:17:00+08:00'),
      adapters: [okAdapter],
      sleep: noSleep,
    });
    expect(day3.squashTriggered).toBe(false);
    execFileSync('bash', [scriptPath, 'commit-and-push', dataWorkDir, '2027-01-03'], { stdio: 'pipe' });

    // Verify 2 commits exist on remote `data` before Day-4 squash, and zero main files leaked into `data`
    const countBeforeSquash = Number(
      execFileSync('git', ['--git-dir', bareRemote, 'rev-list', '--count', 'data'], { encoding: 'utf-8' }).trim(),
    );
    expect(countBeforeSquash).toBe(2);
    expect(fs.existsSync(path.join(dataWorkDir, 'README.md'))).toBe(false);

    // Run Day 4 (2027-01-04) -> squashTriggered = true!
    const day4 = await runPipeline({
      dataDir: dataWorkDir,
      configDir: CONFIG_DIR,
      clock: createFixedClock('2027-01-04T06:17:00+08:00'),
      adapters: [okAdapter],
      sleep: noSleep,
    });
    expect(day4.squashTriggered).toBe(true);

    // Snapshot all working-tree files before lossless squash
    const collectFiles = (dir: string, base = dir): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          Object.assign(out, collectFiles(full, base));
        } else {
          out[path.relative(base, full)] = fs.readFileSync(full, 'utf-8');
        }
      }
      return out;
    };
    const filesBeforeSquash = collectFiles(dataWorkDir);
    expect(Object.keys(filesBeforeSquash).length).toBeGreaterThanOrEqual(8);

    // Execute Day-4 lossless orphan squash
    execFileSync('bash', [scriptPath, 'commit-and-push', dataWorkDir, '2027-01-04', '--squash'], {
      stdio: 'pipe',
    });

    // Remote `data` branch now has EXACTLY 1 parentless root commit
    const countAfterSquash = Number(
      execFileSync('git', ['--git-dir', bareRemote, 'rev-list', '--count', 'data'], { encoding: 'utf-8' }).trim(),
    );
    expect(countAfterSquash).toBe(1);
    const parentLine = execFileSync('git', ['--git-dir', bareRemote, 'rev-list', '--parents', '-n', '1', 'data'], {
      encoding: 'utf-8',
    }).trim();
    expect(parentLine.split(/\s+/)).toHaveLength(1);

    // Verify fresh clone of remote `data` matches 100% of working-tree files byte-for-byte (zero file loss!)
    const freshVerifyDir = path.join(rootTmp, 'verify-data');
    execFileSync('git', ['clone', '--branch', 'data', '--single-branch', bareRemote, freshVerifyDir], {
      stdio: 'pipe',
    });
    const filesAfterSquash = collectFiles(freshVerifyDir);
    expect(filesAfterSquash).toEqual(filesBeforeSquash);
  });

  it('delivers valid YAML for all 3 PAT-free GitHub Actions workflows with least-privilege permissions, secret isolation, and maintenance README', () => {
    const rootDir = path.resolve(import.meta.dirname, '..');
    const workflowsDir = path.join(rootDir, '.github/workflows');

    // 1. daily-pipeline.yml
    const dailyRaw = fs.readFileSync(path.join(workflowsDir, 'daily-pipeline.yml'), 'utf-8');
    const daily = parseYaml(dailyRaw) as Record<string, any>;
    expect(daily.on.schedule).toEqual([{ cron: '17 22 * * *' }]);
    expect(daily.on.workflow_dispatch.inputs.mode.type).toBe('choice');
    expect(daily.on.workflow_dispatch.inputs.mode.options).toEqual([
      'full',
      'backfill-only',
      'rebuild-editions',
    ]);
    expect(daily.concurrency.group).toBe('jomo-data-pipeline');
    expect(daily.concurrency['cancel-in-progress']).toBe(false);
    expect(daily.jobs['run-pipeline'].permissions).toEqual({
      contents: 'write',
      issues: 'write',
    });
    expect(daily.jobs.deploy.uses).toBe('./.github/workflows/deploy-pages.yml');
    expect(daily.jobs.deploy.needs).toBe('run-pipeline');
    expect(daily.jobs.deploy.permissions).toEqual({
      contents: 'read',
      pages: 'write',
      'id-token': 'write',
    });
    // Zero PAT (match PAT as an underscore-delimited segment, not substring inside DISPATCH),
    // invokes data-branch.sh bootstrap + squash, passes optional Pro alert/Vercel hooks, and strictly separates mirror secrets
    expect(dailyRaw).not.toMatch(/secrets\.(?:[A-Z0-9_]*_)?PAT(?:_[A-Z0-9_]*)?\b/i);
    expect(dailyRaw).toContain('scripts/data-branch.sh bootstrap');
    expect(dailyRaw).toContain('scripts/data-branch.sh commit-and-push');
    expect(dailyRaw).toContain('--squash');
    expect(dailyRaw).toContain('CF_AI_API_TOKEN');
    expect(dailyRaw).toContain('JOMO_ALERT_DISPATCH_URL');
    expect(dailyRaw).toContain('ALERT_DISPATCH_SECRET');
    expect(dailyRaw).toContain('VERCEL_DEPLOY_HOOK_URL');
    const vercelHookStep = (daily.jobs['run-pipeline'].steps as Array<Record<string, unknown>>).find(
      (step) => typeof step.name === 'string' && step.name.includes('Vercel Deploy Hook'),
    );
    expect(vercelHookStep).toBeDefined();
    expect(vercelHookStep?.['continue-on-error']).toBe(true);
    expect(dailyRaw).not.toContain('CF_PAGES_API_TOKEN');
    expect(dailyRaw).not.toContain('EDGEONE_API_TOKEN');

    // 2. deploy-pages.yml
    const deployRaw = fs.readFileSync(path.join(workflowsDir, 'deploy-pages.yml'), 'utf-8');
    const deploy = parseYaml(deployRaw) as Record<string, any>;
    expect(deploy.on).toHaveProperty('workflow_call');
    expect(deploy.on).toHaveProperty('workflow_dispatch');
    expect(deploy.on.push.branches).toContain('main');
    expect(deploy.on.push.paths).toEqual(
      expect.arrayContaining(['src/**', 'shared/**', 'config/**', 'astro.config.mjs']),
    );
    expect(deploy.permissions).toEqual({
      contents: 'read',
      pages: 'write',
      'id-token': 'write',
    });
    expect(deployRaw).toContain('ref: data');
    expect(deployRaw).toContain('npm run build');
    expect(deployRaw).toContain('npm run verify:zero-external-assets');
    expect(deployRaw).toContain('actions/deploy-pages@v4');
    // Isolated optional mirror hooks (CF_PAGES_API_TOKEN strictly isolated from CF_AI_API_TOKEN)
    expect(deployRaw).toContain('CF_PAGES_API_TOKEN');
    expect(deployRaw).toContain('CF_PAGES_PROJECT');
    expect(deployRaw).toContain('EDGEONE_API_TOKEN');
    expect(deployRaw).toContain('EDGEONE_PROJECT_NAME');
    expect(deployRaw).not.toContain('CF_AI_API_TOKEN');

    // 3. ci.yml
    const ciRaw = fs.readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf-8');
    const ci = parseYaml(ciRaw) as Record<string, any>;
    expect(ci.on.push.branches).toContain('main');
    expect(ci.on.pull_request.branches).toContain('main');
    expect(ci.permissions).toEqual({ contents: 'read' });
    expect(ciRaw).toContain('npm ci');
    expect(ciRaw).toContain('npm run typecheck');
    expect(ciRaw).toContain('npm test');
    expect(ciRaw).toContain('npm run build');
    expect(ciRaw).toContain('npm run verify:zero-external-assets');

    // 4. Concise maintenance README.md
    const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');
    expect(readme).toContain('https://auulb.github.io/jomo-ai/');
    expect(readme).toContain('CF_AI_API_TOKEN');
    expect(readme).toContain('CF_PAGES_API_TOKEN');
    expect(readme).toContain('EDGEONE_API_TOKEN');
    expect(readme).toContain('backfill-only');
    expect(readme).toContain('rebuild-editions');
    expect(readme).toContain('[Source Health] 数据源异常跟踪');
  });
});
