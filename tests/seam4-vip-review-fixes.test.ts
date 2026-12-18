import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Edition, EditionIndex, RedeemResponse, Signal, VipMeResponse } from '@shared/index';
import { handleVipApiRequest } from '@src/server/api/index';
import { FileSystemArchiveRepository } from '@src/server/vip/archive-repo';
import { createDefaultEmailSender } from '@src/server/vip/email';
import { fulfillVipOrder } from '@src/server/vip/payment';
import { createDefaultVipApiDeps, type EmailMessage, type VipApiDeps } from '@src/server/vip/runtime';
import {
  buildSessionCookieHeader,
  hashSecretToken,
  signSessionToken,
  VIP_SESSION_COOKIE_NAME,
} from '@src/server/vip/session';
import { InMemoryVipStore } from '@src/server/vip/store';

const TEST_SECRET = 'test-review-fixes-session-secret-0123456789abcdef';
const TEST_ALERT_SECRET = 'test-review-fixes-alert-secret-0123456789abcdef';

function makeSignal(id: string, section: Signal['section'] = 'open-source'): Signal {
  return {
    id,
    section,
    title_en: `${id} — AI Engine`,
    title_zh: `${id} 中文标题`,
    summary_zh: `${id} 摘要`,
    tags: ['Agent'],
    translation_status: 'llm_ok',
    url: `https://github.com/example/${encodeURIComponent(id)}`,
    published_at: '2026-12-16T10:00:00Z',
    first_seen_at: '2026-12-01',
    last_seen_at: '2026-12-17',
    primary_metric: {
      source: 'GitHub Trending',
      source_id: 'github_trending',
      kind: 'stars',
      baseline: 1000,
      current: 5000,
      delta_24h: 400,
      delta_month: 4000,
      delta_kind: 'monthly',
      unit_label: '★',
    },
    sources: {
      github_trending: {
        label: 'GitHub Trending',
        value: '5,000★',
        delta: '+4,000★',
        url: `https://github.com/example/${encodeURIComponent(id)}`,
        raw_value: 5000,
        raw_delta: 4000,
      },
    },
    co_sources: [],
    related_ids: [],
    is_newborn_month: false,
  };
}

function writeMinimalArchive(archiveDir: string): void {
  fs.mkdirSync(path.join(archiveDir, 'monthly'), { recursive: true });
  const dec2026 = [makeSignal('repo:stale/old-signal', 'open-source')];
  const dec2025 = [makeSignal('repo:hist/archive-signal', 'open-source')];

  const makeEd = (period: string, frozen: boolean, signals: Signal[]): Edition => ({
    schema_version: 1,
    type: 'monthly',
    period,
    generated_at: `${period}-17T06:20:00+08:00`,
    frozen,
    meta: {
      stats: {
        total_signals: signals.length,
        published_signals: signals.length,
        covered_sources: 1,
        healthy_sources: 1,
        total_sources: 1,
        section_counts: { 'open-source': signals.length },
      },
    },
    signals,
    packages: { pypi: [], npm: [] },
  });

  const index: EditionIndex = {
    schema_version: 1,
    updated_at: '2026-12-17T06:28:00+08:00',
    latest_month: '2026-12',
    months: [
      {
        period: '2026-12',
        label: '2026 年 12 月',
        frozen: false,
        total_signals: dec2026.length,
        path: 'editions/monthly/2026-12.json',
        section_counts: { 'open-source': dec2026.length },
      },
      {
        period: '2025-12',
        label: '2025 年 12 月',
        frozen: true,
        total_signals: dec2025.length,
        path: 'editions/monthly/2025-12.json',
        section_counts: { 'open-source': dec2025.length },
      },
    ],
    source_health: [],
  };

  fs.writeFileSync(path.join(archiveDir, 'index.json'), JSON.stringify(index));
  fs.writeFileSync(
    path.join(archiveDir, 'monthly/2026-12.json'),
    JSON.stringify(makeEd('2026-12', false, dec2026)),
  );
  fs.writeFileSync(
    path.join(archiveDir, 'monthly/2025-12.json'),
    JSON.stringify(makeEd('2025-12', true, dec2025)),
  );
}

describe('Seam 4 Review Fixes: Security, Auth, Concurrency, Freshness & MCP Spec', () => {
  const tempDirs: string[] = [];

  function createHarness(
    nowIso = '2026-12-17T08:00:00Z',
    overrides: Partial<VipApiDeps> = {},
  ) {
    const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam4-revfix-'));
    tempDirs.push(archiveDir);
    writeMinimalArchive(archiveDir);

    let currentNow = new Date(nowIso);
    const store = new InMemoryVipStore();
    const sentEmails: EmailMessage[] = [];
    const deps: VipApiDeps = {
      store,
      archiveRepo: new FileSystemArchiveRepository(archiveDir),
      sessionSecret: TEST_SECRET,
      clock: { now: () => currentNow },
      isProduction: false,
      alertDispatchSecret: TEST_ALERT_SECRET,
      emailSender: {
        async send(message) {
          sentEmails.push(message);
          return { ok: true, id: `email_${sentEmails.length}` };
        },
      },
      ...overrides,
    };

    function makeCookie(email: string): string {
      const token = signSessionToken(email, TEST_SECRET, currentNow.getTime());
      return buildSessionCookieHeader(token).split(';')[0]!;
    }

    return {
      deps,
      store,
      sentEmails,
      makeCookie,
      advanceSeconds: (sec: number) => {
        currentNow = new Date(currentNow.getTime() + sec * 1000);
      },
      advanceDays: (days: number) => {
        currentNow = new Date(currentNow.getTime() + days * 24 * 60 * 60 * 1000);
      },
    };
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prevents account takeover in POST /api/vip/redeem: unauthenticated or mismatched caller redeeming onto an existing victim account gets 403 EXISTING_ACCOUNT_LOGIN_REQUIRED with no Set-Cookie and code stays unused', async () => {
    const { deps, store, makeCookie } = createHarness();

    await store.upsertAccount({
      email: 'victim@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-12-01T00:00:00Z',
      apiTokenHash: hashSecretToken('jomo_pat_victim_secret_token_001'),
    });
    await store.upsertAccount({
      email: 'attacker@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.mintRedeemCodes({
      plan: 'lifetime',
      batch: 'ato-test',
      codes: ['JOMO-L-ATO1-1111'],
      nowIso: '2026-12-17T07:00:00Z',
    });

    // 1. Unauthenticated attacker tries to redeem onto victim@example.com -> 403, NO Set-Cookie
    const unauthRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'victim@example.com', code: 'JOMO-L-ATO1-1111' }),
      }),
      deps,
    );
    expect(unauthRes.status).toBe(403);
    expect(unauthRes.headers.get('set-cookie')).toBeNull();
    const unauthBody = (await unauthRes.json()) as { code?: string };
    expect(unauthBody.code).toBe('EXISTING_ACCOUNT_LOGIN_REQUIRED');

    // 2. Different logged-in user tries to redeem onto victim@example.com -> 403, NO Set-Cookie
    const otherUserRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Cookie: makeCookie('attacker@example.com'),
        },
        body: JSON.stringify({ email: 'victim@example.com', code: 'JOMO-L-ATO1-1111' }),
      }),
      deps,
    );
    expect(otherUserRes.status).toBe(403);
    expect(otherUserRes.headers.get('set-cookie')).toBeNull();

    // 3. Victim's read-only PAT also cannot redeem onto victim@example.com without cookie session
    const patRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: 'Bearer jomo_pat_victim_secret_token_001',
        },
        body: JSON.stringify({ email: 'victim@example.com', code: 'JOMO-L-ATO1-1111' }),
      }),
      deps,
    );
    expect(patRes.status).toBe(403);
    expect(patRes.headers.get('set-cookie')).toBeNull();

    // Redeem code MUST still be unused after all rejected attempts!
    const codes = await store.listRedeemCodes({ batch: 'ato-test' });
    expect(codes[0]?.status).toBe('unused');

    // 4. Victim authenticated with their own valid session cookie succeeds
    const ownerRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Cookie: makeCookie('victim@example.com'),
        },
        body: JSON.stringify({ email: 'victim@example.com', code: 'JOMO-L-ATO1-1111' }),
      }),
      deps,
    );
    expect(ownerRes.status).toBe(200);
    const ownerBody = (await ownerRes.json()) as RedeemResponse;
    expect(ownerBody.account.tier).toBe('pro_lifetime');
    expect(ownerBody.upgradeCreditCny).toBe(49);
  });

  it('fails closed in production when VIP_SESSION_SECRET or RESEND_API_KEY is missing', async () => {
    expect(() =>
      createDefaultVipApiDeps({
        env: { VERCEL: '1' },
      }),
    ).toThrow(/VIP_SESSION_SECRET/);

    expect(() =>
      createDefaultVipApiDeps({
        env: { NODE_ENV: 'production' },
      }),
    ).toThrow(/VIP_SESSION_SECRET/);

    const prodSender = createDefaultEmailSender({ VERCEL: '1' });
    const res = await prodSender.send({
      to: 'user@example.com',
      subject: 'Test',
      text: 'Hello',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('RESEND_API_KEY');
  });

  it('enforces read-only scope on Personal API Tokens (jomo_pat_*): 403 READ_ONLY_TOKEN on mutations while read-only endpoints still work', async () => {
    const { deps, store } = createHarness();
    const pat = 'jomo_pat_readonly_scope_test_123456';
    await store.upsertAccount({
      email: 'pro@example.com',
      tier: 'pro_lifetime',
      founderNo: 1,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: hashSecretToken(pat),
    });

    const patHeaders = { Authorization: `Bearer ${pat}` };

    // Mutations must return 403 READ_ONLY_TOKEN
    const rotateRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: patHeaders,
      }),
      deps,
    );
    expect(rotateRes.status).toBe(403);
    expect(((await rotateRes.json()) as { code?: string }).code).toBe('READ_ONLY_TOKEN');

    const putAlertRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts', {
        method: 'PUT',
        headers: { ...patHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          channel: 'feishu',
          target: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
          sections: [],
        }),
      }),
      deps,
    );
    expect(putAlertRes.status).toBe(403);
    expect(((await putAlertRes.json()) as { code?: string }).code).toBe('READ_ONLY_TOKEN');

    const testAlertRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { ...patHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'feishu',
          target: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
        }),
      }),
      deps,
    );
    expect(testAlertRes.status).toBe(403);
    expect(((await testAlertRes.json()) as { code?: string }).code).toBe('READ_ONLY_TOKEN');

    // Read-only endpoints continue working with Bearer PAT
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/export?format=json&period=2026-12', {
            headers: patHeaders,
          }),
          deps,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/rss', { headers: patHeaders }),
          deps,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/archive/2025-12', { headers: patHeaders }),
          deps,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/mcp', {
            method: 'POST',
            headers: { ...patHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
          }),
          deps,
        )
      ).status,
    ).toBe(200);
  });

  it('blocks DNS-rebinding private IPs, non-443 webhook ports, and third-party email targets in alert endpoints', async () => {
    const webhookCalls: string[] = [];
    let resolvedIps: string[] = ['93.184.216.34'];

    const { deps, store, makeCookie } = createHarness('2026-12-17T08:00:00Z', {
      dnsLookup: async () => resolvedIps,
      webhookFetch: async (url) => {
        webhookCalls.push(url);
        return new Response('ok', { status: 200 });
      },
    });

    await store.upsertAccount({
      email: 'owner@example.com',
      tier: 'pro_lifetime',
      founderNo: 1,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    const cookie = makeCookie('owner@example.com');

    // 1. Non-443 explicit port on https webhook rejected with 400 SSRF_BLOCKED
    const badPortRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          enabled: true,
          channel: 'feishu',
          target: 'https://open.feishu.cn:8443/open-apis/bot/v2/hook/abc',
          sections: [],
        }),
      }),
      deps,
    );
    expect(badPortRes.status).toBe(400);
    expect(((await badPortRes.json()) as { code?: string }).code).toBe('SSRF_BLOCKED');

    // 2. DNS resolving to any private/loopback/CGNAT/link-local/ULA/multicast IP blocks outbound fetch
    const privateIpCases = [
      ['127.0.0.1'],
      ['10.0.0.5'],
      ['172.16.0.1'],
      ['192.168.1.2'],
      ['100.64.0.1'],
      ['169.254.169.254'],
      ['0.0.0.0'],
      ['224.0.0.1'],
      ['::1'],
      ['fc00::1'],
      ['fd12:3456::1'],
      ['fe80::1'],
      ['::ffff:127.0.0.1'],
      ['93.184.216.34', '10.0.0.1'], // mixed public + private MUST still be rejected!
    ];
    for (const ips of privateIpCases) {
      resolvedIps = ips;
      const res = await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/alerts/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({
            channel: 'feishu',
            target: 'https://rebinding.example.com/hook',
          }),
        }),
        deps,
      );
      expect(res.status, `Expected DNS SSRF guard to block ${ips.join(',')}`).toBe(502);
    }
    expect(webhookCalls).toHaveLength(0);

    // 3. Email alert target MUST match guard.account.email (prevents third-party relay spam)
    const thirdPartyPut = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          enabled: true,
          channel: 'email',
          target: 'someone-else@example.com',
          sections: [],
        }),
      }),
      deps,
    );
    expect(thirdPartyPut.status).toBe(400);

    const thirdPartyTest = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          channel: 'email',
          target: 'someone-else@example.com',
        }),
      }),
      deps,
    );
    expect(thirdPartyTest.status).toBe(400);

    // Self email succeeds
    const selfEmailTest = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          channel: 'email',
          target: 'OWNER@Example.com',
        }),
      }),
      deps,
    );
    expect(selfEmailTest.status).toBe(200);
  });

  it('enforces 60s OTP send cooldown and rolls back OTP when email sending fails', async () => {
    let shouldFailSend = false;
    const sent: EmailMessage[] = [];
    const { deps, store, advanceSeconds } = createHarness('2026-12-17T08:00:00Z', {
      emailSender: {
        async send(message) {
          if (shouldFailSend) {
            return { ok: false, error: 'Resend 500 error' };
          }
          sent.push(message);
          return { ok: true, id: 'ok' };
        },
      },
    });

    // 1. Failed send returns 502 and deletes unusable OTP, while retaining the rate-limit record
    shouldFailSend = true;
    const failRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'cool@example.com' }),
      }),
      deps,
    );
    expect(failRes.status).toBe(502);
    expect(await store.getOtpCode('cool@example.com')).toBeNull();

    // Immediate retry within 60s is throttled (failed sends still count toward rate limits)
    shouldFailSend = false;
    const throttledAfterFail = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'cool@example.com' }),
      }),
      deps,
    );
    expect(throttledAfterFail.status).toBe(429);

    // After 60s cooldown elapses, retry succeeds
    advanceSeconds(61);
    const firstOk = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'cool@example.com' }),
      }),
      deps,
    );
    expect(firstOk.status).toBe(200);

    // 2. Second request 20s later returns 429 OTP_COOLDOWN with retryAfterSeconds ~40
    advanceSeconds(20);
    const cooldownRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'cool@example.com' }),
      }),
      deps,
    );
    expect(cooldownRes.status).toBe(429);
    const cooldownBody = (await cooldownRes.json()) as {
      code?: string;
      retryAfterSeconds?: number;
    };
    expect(cooldownBody.code).toBe('OTP_COOLDOWN');
    expect(cooldownBody.retryAfterSeconds).toBe(40);

    // 3. After 60s total elapsed, request succeeds again
    advanceSeconds(41);
    const secondOk = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'cool@example.com' }),
      }),
      deps,
    );
    expect(secondOk.status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it('guards decodeURIComponent against malformed percent-encoding in cookies and /api/archive/[period]', async () => {
    const { deps } = createHarness();

    const badCookieRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { Cookie: `${VIP_SESSION_COOKIE_NAME}=%E0%A4%A; malformed=%ZZ` },
      }),
      deps,
    );
    expect(badCookieRes.status).toBe(200);
    const me = (await badCookieRes.json()) as VipMeResponse;
    expect(me.authenticated).toBe(false);
    expect(me.tier).toBe('free');

    const badPeriodRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/%E0%A4%A'),
      deps,
    );
    expect(badPeriodRes.status).toBe(400);
    expect(((await badPeriodRes.json()) as { code?: string }).code).toBe('INVALID_PERIOD');
  });

  it('handles fresh body signals in POST /api/cron/dispatch-alerts, atomic payment order claim, Afdian ¥80 lifetime guard, expired annual renewal activatedAt reset, and MCP 202 notification', async () => {
    const webhookBodies: Array<Record<string, unknown>> = [];
    const { deps, store, advanceDays } = createHarness('2026-12-17T08:00:00Z', {
      dnsLookup: async () => ['93.184.216.34'],
      webhookFetch: async (_url, init) => {
        webhookBodies.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
        return new Response('ok', { status: 200 });
      },
      env: {
        AFDIAN_WEBHOOK_SECRET: 'afd-secret',
      },
    });

    // 1. Fresh signals in POST /api/cron/dispatch-alerts body override stale archiveRepo
    await store.upsertAccount({
      email: 'fresh@example.com',
      tier: 'pro_lifetime',
      founderNo: 1,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: hashSecretToken('jomo_pat_mcp_notify_token_12345'),
    });
    await store.upsertAlertSubscription({
      email: 'fresh@example.com',
      enabled: true,
      channel: 'feishu',
      target: 'https://open.feishu.cn/open-apis/bot/v2/hook/fresh-1',
      sections: ['open-source'],
      lastDispatchedAt: null,
    });

    const freshSignal = makeSignal('repo:today/fresh-breakout-ai', 'open-source');
    freshSignal.title_zh = '今日刚抓取的全新爆款模型';

    const dispatchRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/cron/dispatch-alerts', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_ALERT_SECRET}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          period: '2026-12',
          signals: [freshSignal],
        }),
      }),
      deps,
    );
    expect(dispatchRes.status).toBe(200);
    expect(webhookBodies).toHaveLength(1);
    expect(JSON.stringify(webhookBodies[0])).toContain('今日刚抓取的全新爆款模型');
    expect(JSON.stringify(webhookBodies[0])).not.toContain('repo:stale/old-signal');

    // 2. Concurrent fulfillVipOrder retries with same orderId NEVER double-extend annual plan
    const [r1, r2] = await Promise.all([
      fulfillVipOrder(
        {
          orderId: 'afdian:CONCURRENT_001',
          provider: 'afdian_webhook',
          email: 'concurrent@example.com',
          plan: 'annual',
        },
        { store, clock: deps.clock },
      ),
      fulfillVipOrder(
        {
          orderId: 'afdian:CONCURRENT_001',
          provider: 'afdian_webhook',
          email: 'concurrent@example.com',
          plan: 'annual',
        },
        { store, clock: deps.clock },
      ),
    ]);
    expect([r1.idempotent, r2.idempotent].sort()).toEqual([false, true]);
    const concAccount = await store.getAccountByEmail('concurrent@example.com');
    // Exactly +365 days from 2026-12-17 -> 2027-12-17, NOT 2028-12-16!
    expect(concAccount?.expiresAt?.slice(0, 10)).toBe('2027-12-17');

    // 3. Afdian webhook ¥80 amount MUST NOT grant lifetime to a brand-new / ineligible account
    const newUser80Res = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/webhooks/afdian', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-afdian-secret': 'afd-secret',
        },
        body: JSON.stringify({
          data: {
            type: 'order',
            order: {
              out_trade_no: 'AFD_NEW_80',
              total_amount: '80.00',
              remark: 'brandnew@example.com',
            },
          },
        }),
      }),
      deps,
    );
    expect(newUser80Res.status).toBe(200);
    const newUser80Body = (await newUser80Res.json()) as { plan: string; account: VipMeResponse };
    expect(newUser80Body.plan).toBe('annual');
    expect(newUser80Body.account.tier).toBe('pro_annual');

    // While an eligible annual user within 30 days paying ¥80 DOES upgrade to lifetime!
    const eligible80Res = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/webhooks/afdian', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-afdian-secret': 'afd-secret',
        },
        body: JSON.stringify({
          data: {
            type: 'order',
            order: {
              out_trade_no: 'AFD_UPG_80',
              total_amount: '80.00',
              remark: 'concurrent@example.com',
            },
          },
        }),
      }),
      deps,
    );
    expect(eligible80Res.status).toBe(200);
    const eligible80Body = (await eligible80Res.json()) as {
      plan: string;
      upgradeCreditCny: number;
      account: VipMeResponse;
    };
    expect(eligible80Body.plan).toBe('lifetime');
    expect(eligible80Body.upgradeCreditCny).toBe(49);
    expect(eligible80Body.account.tier).toBe('pro_lifetime');

    // 4. Expired annual account renewing a fresh annual plan resets activatedAt -> gets fresh 30-day credit window
    await store.upsertAccount({
      email: 'renewer@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2025-01-01T00:00:00Z',
      expiresAt: '2026-01-01T00:00:00Z',
      apiTokenHash: null,
    });
    const renewed = await store.grantPlanToAccount({
      email: 'renewer@example.com',
      plan: 'annual',
      nowIso: deps.clock.now().toISOString(),
    });
    expect(renewed.account.activatedAt).toBe('2026-12-17T08:00:00.000Z');
    advanceDays(10);
    const upgradedAfterRenew = await store.grantPlanToAccount({
      email: 'renewer@example.com',
      plan: 'lifetime',
      nowIso: deps.clock.now().toISOString(),
    });
    expect(upgradedAfterRenew.upgradeCreditCny).toBe(49);

    // 5. MCP notifications/initialized (and notifications without id) return HTTP 202 Accepted with empty body
    const notifyRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer jomo_pat_mcp_notify_token_12345',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }),
      }),
      deps,
    );
    expect(notifyRes.status).toBe(202);
    expect(await notifyRes.text()).toBe('');
  });
});
