import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { VipMeResponse } from '@shared/index';
import { handleVipApiRequest } from '@src/server/api/index';
import { FileSystemArchiveRepository } from '@src/server/vip/archive-repo';
import { InMemoryEmailSender } from '@src/server/vip/email';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { VIP_SESSION_COOKIE_NAME, signSessionToken } from '@src/server/vip/session';
import { InMemoryVipStore } from '@src/server/vip/store';

const SESSION_SECRET = 'test-compliance-secret-0123456789abcdef';

function createHarness(initialIso = '2026-12-18T08:00:00Z', env?: Record<string, string | undefined>) {
  let currentMs = Date.parse(initialIso);
  const store = new InMemoryVipStore();
  const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-compliance-arch-'));
  const emailSender = new InMemoryEmailSender(() => new Date(currentMs).toISOString());

  const deps: VipApiDeps = {
    store,
    archiveRepo: new FileSystemArchiveRepository(archiveDir),
    sessionSecret: SESSION_SECRET,
    clock: { now: () => new Date(currentMs) },
    isProduction: false,
    emailSender,
    env,
  };

  return {
    deps,
    store,
    emailSender,
    archiveDir,
    advanceSeconds(sec: number) {
      currentMs += sec * 1000;
    },
    advanceMinutes(min: number) {
      currentMs += min * 60 * 1000;
    },
    makeCookieHeader(email: string): string {
      const token = signSessionToken(email, SESSION_SECRET, currentMs);
      return `${VIP_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
    },
  };
}

describe('Seam 4: Compliance baseline (self-service account deletion, OTP anti-bombing rate limit, preview X-Robots-Tag)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('POST /api/vip/account/delete rejects unauthenticated (401) and Bearer PAT (403 READ_ONLY_TOKEN), deletes account/alerts/OTP/PAT on Cookie session, clears cookie, and keeps redeemed code anti-replay (409)', async () => {
    const h = createHarness('2026-12-18T08:00:00Z');
    tempDirs.push(h.archiveDir);

    // 1. Unauthenticated -> 401
    const unauthRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/account/delete', { method: 'POST' }),
      h.deps,
    );
    expect(unauthRes.status).toBe(401);

    // 2. Method GET -> 405
    const getRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/account/delete', { method: 'GET' }),
      h.deps,
    );
    expect(getRes.status).toBe(405);

    // 3. Redeem a code to create a Pro account + rotate PAT + save alert subscription + request OTP
    await h.store.mintRedeemCodes({
      plan: 'annual',
      batch: 'compliance-batch',
      codes: ['JOMO-A-DEL1-9999'],
      nowIso: '2026-12-18T08:00:00Z',
    });

    const redeemRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'delete-me@example.com', code: 'JOMO-A-DEL1-9999' }),
      }),
      h.deps,
    );
    expect(redeemRes.status).toBe(200);
    const cookieHeader = (redeemRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    // Rotate PAT
    const rotateRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { cookie: cookieHeader },
      }),
      h.deps,
    );
    expect(rotateRes.status).toBe(200);
    const { token: pat } = (await rotateRes.json()) as { token: string };

    // Configure alert subscription
    const alertRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: cookieHeader },
        body: JSON.stringify({
          enabled: true,
          channel: 'email',
          target: 'delete-me@example.com',
          sections: ['open-source'],
        }),
      }),
      h.deps,
    );
    expect(alertRes.status).toBe(200);

    // Request an OTP so vip_otp_codes has an active record
    const otpRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({ email: 'delete-me@example.com' }),
      }),
      h.deps,
    );
    expect(otpRes.status).toBe(200);

    // 4. Bearer PAT MUST be rejected with 403 READ_ONLY_TOKEN
    const bearerDelRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/account/delete', {
        method: 'POST',
        headers: { authorization: `Bearer ${pat}` },
      }),
      h.deps,
    );
    expect(bearerDelRes.status).toBe(403);
    const bearerDelBody = (await bearerDelRes.json()) as { code?: string };
    expect(bearerDelBody.code).toBe('READ_ONLY_TOKEN');

    // Account still exists after rejected PAT deletion
    expect(await h.store.getAccountByEmail('delete-me@example.com')).not.toBeNull();

    // 5. Cookie-authenticated self-delete succeeds -> 200 { ok: true, deleted: true } + Max-Age=0
    const delRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/account/delete', {
        method: 'POST',
        headers: { cookie: cookieHeader },
      }),
      h.deps,
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; deleted: boolean };
    expect(delBody).toEqual({ ok: true, deleted: true });
    const clearCookie = delRes.headers.get('set-cookie') ?? '';
    expect(clearCookie).toContain(`${VIP_SESSION_COOKIE_NAME}=`);
    expect(clearCookie).toContain('HttpOnly');
    expect(clearCookie).toContain('Max-Age=0');

    // 6. Account, alerts, OTP, and PAT are completely purged
    expect(await h.store.getAccountByEmail('delete-me@example.com')).toBeNull();
    expect(await h.store.getAlertSubscription('delete-me@example.com')).toBeNull();
    expect(await h.store.getOtpCode('delete-me@example.com')).toBeNull();

    // Old Cookie and old Bearer PAT no longer authenticate
    const meAfterCookie = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', { headers: { cookie: cookieHeader } }),
      h.deps,
    );
    const meCookieBody = (await meAfterCookie.json()) as VipMeResponse;
    expect(meCookieBody.authenticated).toBe(false);

    const meAfterPat = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', { headers: { authorization: `Bearer ${pat}` } }),
      h.deps,
    );
    const mePatBody = (await meAfterPat.json()) as VipMeResponse;
    expect(mePatBody.authenticated).toBe(false);

    // 7. Redeemed code stays status='redeemed' with anonymized redeemedBy, and replay STILL returns 409!
    const codes = await h.store.listRedeemCodes({ batch: 'compliance-batch' });
    expect(codes).toHaveLength(1);
    expect(codes[0]!.status).toBe('redeemed');
    expect(codes[0]!.redeemedBy).toMatch(/^deleted:[a-f0-9]+$/);
    expect(codes[0]!.redeemedBy).not.toContain('delete-me@example.com');

    const orders = await h.store.listPaymentOrders();
    expect(orders.length).toBeGreaterThan(0);
    for (const order of orders) {
      expect(order.email).toMatch(/^deleted:[a-f0-9]+$/);
      expect(order.email).not.toContain('delete-me@example.com');
    }

    const replayRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'attacker@example.com', code: 'JOMO-A-DEL1-9999' }),
      }),
      h.deps,
    );
    expect(replayRes.status).toBe(409);

    // 8. Free-tier logged-in user can ALSO self-delete their account
    await h.store.ensureAccountExists('free-user@example.com');
    const freeCookie = h.makeCookieHeader('free-user@example.com');
    const freeDelRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/account/delete', {
        method: 'POST',
        headers: { cookie: freeCookie },
      }),
      h.deps,
    );
    expect(freeDelRes.status).toBe(200);
    expect(await h.store.getAccountByEmail('free-user@example.com')).toBeNull();
  });

  it('POST /api/vip/auth/request-otp enforces 60s email cooldown, 5/hour email limit, and 10/15min IP sliding-window cap with Retry-After and clean clock recovery', async () => {
    const h = createHarness('2026-12-18T08:00:00Z');
    tempDirs.push(h.archiveDir);

    // 1. Same email within 60s -> 429 OTP_COOLDOWN with Retry-After
    const first = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1, 10.0.0.1' },
        body: JSON.stringify({ email: 'student@qq.com' }),
      }),
      h.deps,
    );
    expect(first.status).toBe(200);

    h.advanceSeconds(20);
    const cooldownRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.2' },
        body: JSON.stringify({ email: 'student@qq.com' }),
      }),
      h.deps,
    );
    expect(cooldownRes.status).toBe(429);
    expect(Number(cooldownRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(39);
    const cooldownBody = (await cooldownRes.json()) as { code?: string; error?: string };
    expect(cooldownBody.code).toBe('OTP_COOLDOWN');
    expect(cooldownBody.error).toContain('秒后再试');

    // 2. Send 4 more times (total 5 within 1 hour, spaced > 60s apart, varying IPs so IP cap isn't hit) -> all 200
    for (let i = 2; i <= 5; i += 1) {
      h.advanceSeconds(65);
      const res = await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/auth/request-otp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${i}` },
          body: JSON.stringify({ email: 'student@qq.com' }),
        }),
        h.deps,
      );
      expect(res.status).toBe(200);
    }

    // 6th request for same email within 1 hour (even after 60s cooldown) -> 429 OTP_EMAIL_HOURLY_LIMIT
    h.advanceSeconds(70);
    const hourlyRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
        body: JSON.stringify({ email: 'student@qq.com' }),
      }),
      h.deps,
    );
    expect(hourlyRes.status).toBe(429);
    expect(Number(hourlyRes.headers.get('retry-after'))).toBeGreaterThan(0);
    const hourlyBody = (await hourlyRes.json()) as { code?: string; error?: string };
    expect(hourlyBody.code).toBe('OTP_EMAIL_HOURLY_LIMIT');
    expect(hourlyBody.error).toContain('上限');

    // Advance past 1 hour from first send -> email recovers and succeeds again!
    h.advanceMinutes(60);
    const recoveredEmailRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.100' },
        body: JSON.stringify({ email: 'student@qq.com' }),
      }),
      h.deps,
    );
    expect(recoveredEmailRes.status).toBe(200);

    // 3. IP sliding-window cap: 10 requests across 10 different emails from same IP succeed, 11th returns 429 OTP_IP_RATE_LIMITED
    const attackerIp = '203.0.113.77';
    for (let i = 1; i <= 10; i += 1) {
      const res = await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/auth/request-otp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `${attackerIp}, 10.0.0.5` },
          body: JSON.stringify({ email: `victim-${i}@example.com` }),
        }),
        h.deps,
      );
      expect(res.status).toBe(200);
    }

    const ipBlockedRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': attackerIp },
        body: JSON.stringify({ email: 'victim-11@example.com' }),
      }),
      h.deps,
    );
    expect(ipBlockedRes.status).toBe(429);
    expect(Number(ipBlockedRes.headers.get('retry-after'))).toBeGreaterThan(0);
    const ipBlockedBody = (await ipBlockedRes.json()) as { code?: string; error?: string };
    expect(ipBlockedBody.code).toBe('OTP_IP_RATE_LIMITED');
    expect(ipBlockedBody.error).toContain('频繁');

    // Advance past 15-min IP window -> IP recovers cleanly
    h.advanceMinutes(16);
    const ipRecoveredRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': attackerIp },
        body: JSON.stringify({ email: 'victim-11@example.com' }),
      }),
      h.deps,
    );
    expect(ipRecoveredRes.status).toBe(200);
  });

  it('emits X-Robots-Tag: noindex, nofollow on API responses when VERCEL_ENV=preview and omits it in production', async () => {
    const previewHarness = createHarness('2026-12-18T08:00:00Z', { VERCEL_ENV: 'preview' });
    tempDirs.push(previewHarness.archiveDir);

    const previewMeRes = await handleVipApiRequest(
      new Request('https://preview.jomo.dev/api/vip/me'),
      previewHarness.deps,
    );
    expect(previewMeRes.status).toBe(200);
    expect(previewMeRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const previewErrRes = await handleVipApiRequest(
      new Request('https://preview.jomo.dev/api/vip/account/delete', { method: 'POST' }),
      previewHarness.deps,
    );
    expect(previewErrRes.status).toBe(401);
    expect(previewErrRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const prodHarness = createHarness('2026-12-18T08:00:00Z', { VERCEL_ENV: 'production' });
    tempDirs.push(prodHarness.archiveDir);

    const prodMeRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me'),
      prodHarness.deps,
    );
    expect(prodMeRes.status).toBe(200);
    expect(prodMeRes.headers.get('x-robots-tag')).toBeNull();
  });
});
