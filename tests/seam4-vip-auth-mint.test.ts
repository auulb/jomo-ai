import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  OtpRequestResponse,
  PaymentLedgerRecord,
  RedeemResponse,
  VipMeResponse,
} from '@shared/index';
import { handleVipApiRequest } from '@src/server/api/index';
import { FileSystemArchiveRepository } from '@src/server/vip/archive-repo';
import {
  InMemoryEmailSender,
  ResendEmailSender,
  createDefaultEmailSender,
} from '@src/server/vip/email';
import {
  evaluateAnnualToLifetimeUpgrade,
  fulfillVipOrder,
  type PaymentProvider,
} from '@src/server/vip/payment';
import { VIP_SESSION_COOKIE_NAME, signSessionToken } from '@src/server/vip/session';
import { InMemoryVipStore } from '@src/server/vip/store';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { runVipMintCli } from '../scripts/vip-mint';

const TEST_SECRET = 'test-vip-auth-mint-session-secret-0123456789';

function extractSixDigitOtp(text: string): string {
  const match = text.match(/\b(\d{6})\b/);
  if (!match || !match[1]) {
    throw new Error(`Expected 6-digit OTP in email text, got: ${text}`);
  }
  return match[1];
}

describe('Seam 4: VIP Email OTP Auth, PaymentProvider, 30-day Upgrade Credit & Mint CLI', () => {
  const tempDirs: string[] = [];

  function createHarness(nowIso = '2026-12-17T08:00:00Z'): {
    deps: VipApiDeps;
    store: InMemoryVipStore;
    emailSender: InMemoryEmailSender;
    setNow: (iso: string) => void;
    advanceMinutes: (minutes: number) => void;
    advanceDays: (days: number) => void;
  } {
    const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam4-auth-'));
    tempDirs.push(archiveDir);

    let currentNow = new Date(nowIso);
    const store = new InMemoryVipStore();
    const emailSender = new InMemoryEmailSender(() => currentNow.toISOString());
    const deps: VipApiDeps = {
      store,
      archiveRepo: new FileSystemArchiveRepository(archiveDir),
      sessionSecret: TEST_SECRET,
      clock: { now: () => currentNow },
      isProduction: false,
      emailSender,
    };

    return {
      deps,
      store,
      emailSender,
      setNow: (iso: string) => {
        currentNow = new Date(iso);
      },
      advanceMinutes: (minutes: number) => {
        currentNow = new Date(currentNow.getTime() + minutes * 60 * 1000);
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

  it('Email OTP passwordless login issues 6-digit code via EmailSender, verifies & sets HttpOnly cookie, restores existing Pro identity, and clears cookie on logout', async () => {
    const { deps, store, emailSender } = createHarness('2026-12-17T08:00:00Z');

    // Pre-existing Pro lifetime account (e.g. user switching to a new device)
    await store.upsertAccount({
      email: 'alice@qq.com',
      tier: 'pro_lifetime',
      founderNo: 7,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });

    // 1. Invalid email rejected with 400 and does NOT send email
    const badEmailRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      }),
      deps,
    );
    expect(badEmailRes.status).toBe(400);
    expect(emailSender.sent).toHaveLength(0);

    // 2. Valid email sends 6-digit OTP via EmailSender and never leaks code in HTTP body
    const reqRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: '  Alice@QQ.com ' }),
      }),
      deps,
    );
    expect(reqRes.status).toBe(200);
    const reqText = await reqRes.text();
    const reqBody = JSON.parse(reqText) as OtpRequestResponse;
    expect(reqBody.ok).toBe(true);
    expect(reqBody.maskedEmail).toBe('al***@qq.com');
    expect(reqBody.expiresInSeconds).toBe(900);

    expect(emailSender.sent).toHaveLength(1);
    const sentEmail = emailSender.sent[0]!;
    expect(sentEmail.to).toBe('alice@qq.com');
    const otpCode = extractSixDigitOtp(sentEmail.text);
    expect(otpCode).toMatch(/^\d{6}$/);
    expect(reqText).not.toContain(otpCode);

    // 3. Verify OTP restores Pro identity and sets HttpOnly session cookie
    const verifyRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'alice@qq.com', code: otpCode }),
      }),
      deps,
    );
    expect(verifyRes.status).toBe(200);
    const setCookie = verifyRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${VIP_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    const verifyBody = (await verifyRes.json()) as VipMeResponse;
    expect(verifyBody.authenticated).toBe(true);
    expect(verifyBody.tier).toBe('pro_lifetime');
    expect(verifyBody.isPro).toBe(true);
    expect(verifyBody.founderNo).toBe(7);
    expect(verifyBody.email).toBe('alice@qq.com');

    // 4. Reusing the same consumed OTP is rejected
    const replayRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'alice@qq.com', code: otpCode }),
      }),
      deps,
    );
    expect(replayRes.status).toBe(400);
    const replayBody = (await replayRes.json()) as { code?: string };
    expect(replayBody.code).toBe('OTP_CONSUMED');

    // 5. Cookie works on GET /api/vip/me
    const cookiePair = setCookie.split(';')[0]!;
    const meRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { cookie: cookiePair },
      }),
      deps,
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as VipMeResponse;
    expect(meBody.authenticated).toBe(true);
    expect(meBody.tier).toBe('pro_lifetime');
    expect(meBody.founderNo).toBe(7);

    // 6. POST /api/vip/logout clears HttpOnly session cookie with Max-Age=0
    const logoutRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/logout', {
        method: 'POST',
        headers: { cookie: cookiePair },
      }),
      deps,
    );
    expect(logoutRes.status).toBe(200);
    const clearCookie = logoutRes.headers.get('set-cookie') ?? '';
    expect(clearCookie).toContain(`${VIP_SESSION_COOKIE_NAME}=`);
    expect(clearCookie).toContain('HttpOnly');
    expect(clearCookie).toContain('Max-Age=0');
    const logoutBody = (await logoutRes.json()) as { ok: boolean };
    expect(logoutBody.ok).toBe(true);

    // 7. Brand new user verifying OTP auto-creates a free account
    const newUserReq = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'newstudent@163.com' }),
      }),
      deps,
    );
    expect(newUserReq.status).toBe(200);
    const newUserOtp = extractSixDigitOtp(emailSender.getLastMessageFor('newstudent@163.com')!.text);
    const newUserVerify = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'newstudent@163.com', code: newUserOtp }),
      }),
      deps,
    );
    expect(newUserVerify.status).toBe(200);
    const newUserBody = (await newUserVerify.json()) as VipMeResponse;
    expect(newUserBody.authenticated).toBe(true);
    expect(newUserBody.tier).toBe('free');
    expect(newUserBody.isPro).toBe(false);
    expect(newUserBody.email).toBe('newstudent@163.com');
  });

  it('Email OTP enforces 15-minute TTL expiry and 5-attempt brute-force lockout', async () => {
    const { deps, emailSender, advanceMinutes } = createHarness('2026-12-17T08:00:00Z');

    // A. Expiry after 15 minutes
    const req1 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ttl-test@example.com' }),
      }),
      deps,
    );
    expect(req1.status).toBe(200);
    const expiredOtp = extractSixDigitOtp(emailSender.getLastMessageFor('ttl-test@example.com')!.text);

    advanceMinutes(16); // past 15-minute TTL
    const expiredRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ttl-test@example.com', code: expiredOtp }),
      }),
      deps,
    );
    expect(expiredRes.status).toBe(400);
    const expiredBody = (await expiredRes.json()) as { code?: string };
    expect(expiredBody.code).toBe('OTP_EXPIRED');

    // B. Brute-force lockout after 5 wrong attempts (even correct code rejected on 6th attempt)
    const req2 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'lockout@example.com' }),
      }),
      deps,
    );
    expect(req2.status).toBe(200);
    const validOtp = extractSixDigitOtp(emailSender.getLastMessageFor('lockout@example.com')!.text);
    const wrongOtp = validOtp === '000000' ? '999999' : '000000';

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrongRes = await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/auth/verify-otp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'lockout@example.com', code: wrongOtp }),
        }),
        deps,
      );
      expect(wrongRes.status).toBe(400);
      const wrongBody = (await wrongRes.json()) as { code?: string };
      expect(wrongBody.code).toBe('INVALID_OTP');
    }

    // 6th attempt even with the exact correct OTP MUST be locked with 429
    const lockedRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'lockout@example.com', code: validOtp }),
      }),
      deps,
    );
    expect(lockedRes.status).toBe(429);
    const lockedBody = (await lockedRes.json()) as { code?: string };
    expect(lockedBody.code).toBe('TOO_MANY_ATTEMPTS');

    // Requesting a fresh OTP after 60s cooldown resets the attempt counter and allows login
    advanceMinutes(2);
    const req3 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/request-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'lockout@example.com' }),
      }),
      deps,
    );
    expect(req3.status).toBe(200);
    const freshOtp = extractSixDigitOtp(emailSender.getLastMessageFor('lockout@example.com')!.text);
    const okRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'lockout@example.com', code: freshOtp }),
      }),
      deps,
    );
    expect(okRes.status).toBe(200);
  });

  it('ResendEmailSender calls Resend REST API with Bearer auth and createDefaultEmailSender falls back to InMemoryEmailSender when RESEND_API_KEY is unset', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const resend = new ResendEmailSender({
      apiKey: 're_test_key_123',
      from: 'JOMO <vip@jomo.dev>',
      fetchFn: mockFetch,
    });
    const sent = await resend.send({
      to: 'dev@163.com',
      subject: 'JOMO 登录验证码',
      text: '您的验证码是 123456',
      html: '<p>123456</p>',
    });
    expect(sent.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    const headers = new Headers(calls[0]!.init?.headers);
    expect(headers.get('authorization')).toBe('Bearer re_test_key_123');
    const payload = JSON.parse(String(calls[0]!.init?.body));
    expect(payload).toEqual({
      from: 'JOMO <vip@jomo.dev>',
      to: ['dev@163.com'],
      subject: 'JOMO 登录验证码',
      text: '您的验证码是 123456',
      html: '<p>123456</p>',
    });

    // Non-2xx Resend failure returns { ok: false, error } cleanly
    const failingResend = new ResendEmailSender({
      apiKey: 're_bad_key',
      from: 'JOMO <vip@jomo.dev>',
      fetchFn: async () => new Response('Invalid API key', { status: 401 }),
    });
    const failed = await failingResend.send({
      to: 'dev@163.com',
      subject: 'test',
      text: 'test',
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('401');

    // Fallback to InMemoryEmailSender when RESEND_API_KEY is absent
    const fallback = createDefaultEmailSender({});
    expect(fallback).toBeInstanceOf(InMemoryEmailSender);
    const configured = createDefaultEmailSender({
      RESEND_API_KEY: 're_live_xxx',
      RESEND_FROM_EMAIL: 'JOMO <hello@jomo.dev>',
    });
    expect(configured).toBeInstanceOf(ResendEmailSender);
  });

  it('30-day annual-to-lifetime ¥49 credit qualifies within 30 days (including exact boundary), expires on day 31, and writes immutable payment ledger records', async () => {
    const { deps, store, advanceDays } = createHarness('2026-12-01T00:00:00Z');

    await store.mintRedeemCodes({
      plan: 'annual',
      batch: 'credit-test',
      codes: ['JOMO-A-CRED-0001', 'JOMO-A-CRED-0002'],
      nowIso: '2026-12-01T00:00:00Z',
    });
    await store.mintRedeemCodes({
      plan: 'lifetime',
      batch: 'credit-test',
      codes: ['JOMO-L-CRED-0001', 'JOMO-L-CRED-0002'],
      nowIso: '2026-12-01T00:00:00Z',
    });

    // User A & User B both activate annual on Day 0
    const resA1 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'within30@example.com', code: 'JOMO-A-CRED-0001' }),
      }),
      deps,
    );
    expect(resA1.status).toBe(200);
    const resB1 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'after30@example.com', code: 'JOMO-A-CRED-0002' }),
      }),
      deps,
    );
    expect(resB1.status).toBe(200);

    // Day 30 exact boundary: User A still qualifies for ¥49 credit (¥129 - ¥49 = ¥80 net)
    advanceDays(30);
    const accABefore = await store.getAccountByEmail('within30@example.com');
    const quoteWithin = evaluateAnnualToLifetimeUpgrade(accABefore, deps.clock.now().toISOString());
    expect(quoteWithin.eligible).toBe(true);
    expect(quoteWithin.creditCny).toBe(49);
    expect(quoteWithin.listPriceCny).toBe(129);
    expect(quoteWithin.payableCny).toBe(80);

    const tokenA2 = signSessionToken(
      'within30@example.com',
      TEST_SECRET,
      deps.clock.now().getTime(),
    );
    const resA2 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${VIP_SESSION_COOKIE_NAME}=${tokenA2}`,
        },
        body: JSON.stringify({ email: 'within30@example.com', code: 'JOMO-L-CRED-0001' }),
      }),
      deps,
    );
    expect(resA2.status).toBe(200);
    const bodyA2 = (await resA2.json()) as RedeemResponse;
    expect(bodyA2.account.tier).toBe('pro_lifetime');
    expect(bodyA2.founderNo).toBe(1);
    expect(bodyA2.upgradeCreditCny).toBe(49);

    const ordersA: PaymentLedgerRecord[] = await store.listPaymentOrders('within30@example.com');
    expect(ordersA).toHaveLength(2);
    expect(ordersA[0]).toMatchObject({
      provider: 'afdian_redeem',
      plan: 'annual',
      grossAmountCny: 49,
      upgradeCreditCny: 0,
      netAmountCny: 49,
      redeemCode: 'JOMO-A-CRED-0001',
    });
    expect(ordersA[1]).toMatchObject({
      provider: 'afdian_redeem',
      plan: 'lifetime',
      grossAmountCny: 129,
      upgradeCreditCny: 49,
      netAmountCny: 80,
      founderNo: 1,
      redeemCode: 'JOMO-L-CRED-0001',
    });

    // Day 31: User B is outside 30-day window -> ¥0 credit (¥129 full net), still upgrades cleanly
    advanceDays(1);
    const accBBefore = await store.getAccountByEmail('after30@example.com');
    const quoteAfter = evaluateAnnualToLifetimeUpgrade(accBBefore, deps.clock.now().toISOString());
    expect(quoteAfter.eligible).toBe(false);
    expect(quoteAfter.creditCny).toBe(0);
    expect(quoteAfter.payableCny).toBe(129);

    const tokenB2 = signSessionToken(
      'after30@example.com',
      TEST_SECRET,
      deps.clock.now().getTime(),
    );
    const resB2 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${VIP_SESSION_COOKIE_NAME}=${tokenB2}`,
        },
        body: JSON.stringify({ email: 'after30@example.com', code: 'JOMO-L-CRED-0002' }),
      }),
      deps,
    );
    expect(resB2.status).toBe(200);
    const bodyB2 = (await resB2.json()) as RedeemResponse;
    expect(bodyB2.account.tier).toBe('pro_lifetime');
    expect(bodyB2.founderNo).toBe(2);
    expect(bodyB2.upgradeCreditCny).toBe(0);

    const ordersB = await store.listPaymentOrders('after30@example.com');
    expect(ordersB).toHaveLength(2);
    expect(ordersB[1]).toMatchObject({
      plan: 'lifetime',
      grossAmountCny: 129,
      upgradeCreditCny: 0,
      netAmountCny: 129,
      founderNo: 2,
    });
  });

  it('PaymentProvider fulfills Afdian webhooks idempotently with secret auth, 30-day credit, and supports pluggable future Stripe/Creem providers', async () => {
    const { deps, store, advanceDays } = createHarness('2026-12-10T10:00:00Z');
    deps.env = {
      AFDIAN_WEBHOOK_SECRET: 'afdian-webhook-secret-xyz',
      AFDIAN_ANNUAL_PLAN_ID: 'plan_annual_49',
      AFDIAN_LIFETIME_PLAN_ID: 'plan_lifetime_129',
    };

    const annualWebhookPayload = {
      ec: 200,
      em: 'ok',
      data: {
        type: 'order',
        order: {
          out_trade_no: 'AFD202612100001',
          plan_id: 'plan_annual_49',
          total_amount: '49.00',
          remark: '购买邮箱: buyer@qq.com',
        },
      },
    };

    // 1. Wrong or missing secret rejected with 401
    const unauthRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/webhooks/afdian', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-afdian-secret': 'wrong-secret',
        },
        body: JSON.stringify(annualWebhookPayload),
      }),
      deps,
    );
    expect(unauthRes.status).toBe(401);

    // 2. Valid Afdian annual webhook fulfills account + writes ledger
    const annualRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/webhooks/afdian', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-afdian-secret': 'afdian-webhook-secret-xyz',
        },
        body: JSON.stringify(annualWebhookPayload),
      }),
      deps,
    );
    expect(annualRes.status).toBe(200);
    const annualJson = (await annualRes.json()) as {
      ec: number;
      ok: boolean;
      idempotent: boolean;
      plan: string;
      account: VipMeResponse;
    };
    expect(annualJson.ec).toBe(200);
    expect(annualJson.ok).toBe(true);
    expect(annualJson.idempotent).toBe(false);
    expect(annualJson.plan).toBe('annual');
    expect(annualJson.account.tier).toBe('pro_annual');
    const firstExpiresAt = annualJson.account.expiresAt;

    // 3. Duplicate webhook retry with same out_trade_no is idempotent (no double-extension, no duplicate ledger)
    const retryRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/webhooks/afdian', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-afdian-secret': 'afdian-webhook-secret-xyz',
        },
        body: JSON.stringify(annualWebhookPayload),
      }),
      deps,
    );
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as {
      ec: number;
      idempotent: boolean;
      account: VipMeResponse;
    };
    expect(retryJson.ec).toBe(200);
    expect(retryJson.idempotent).toBe(true);
    expect(retryJson.account.expiresAt).toBe(firstExpiresAt);
    expect(await store.listPaymentOrders('buyer@qq.com')).toHaveLength(1);

    // 4. 10 days later, Afdian lifetime upgrade webhook applies ¥49 credit + allocates founderNo #1
    advanceDays(10);
    const upgradeWebhookRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/webhooks/afdian', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer afdian-webhook-secret-xyz',
        },
        body: JSON.stringify({
          ec: 200,
          em: 'ok',
          data: {
            type: 'order',
            order: {
              out_trade_no: 'AFD202612200002',
              plan_id: 'plan_lifetime_129',
              total_amount: '80.00',
              remark: 'buyer@qq.com',
            },
          },
        }),
      }),
      deps,
    );
    expect(upgradeWebhookRes.status).toBe(200);
    const upgradeJson = (await upgradeWebhookRes.json()) as {
      ec: number;
      founderNo: number | null;
      upgradeCreditCny: number;
      netAmountCny: number;
      account: VipMeResponse;
    };
    expect(upgradeJson.ec).toBe(200);
    expect(upgradeJson.founderNo).toBe(1);
    expect(upgradeJson.upgradeCreditCny).toBe(49);
    expect(upgradeJson.netAmountCny).toBe(80);
    expect(upgradeJson.account.tier).toBe('pro_lifetime');

    // 5. Pluggable future PaymentProvider (e.g. Stripe) plugs directly into unified fulfillVipOrder
    const stripeStubProvider: PaymentProvider = {
      id: 'stripe',
      async parseAndVerifyOrder() {
        return {
          ok: true,
          order: {
            orderId: 'stripe:cs_live_12345',
            provider: 'stripe',
            email: 'overseas@dev.io',
            plan: 'lifetime',
            externalOrderId: 'cs_live_12345',
          },
        };
      },
    };
    const parsedStripe = await stripeStubProvider.parseAndVerifyOrder(
      new Request('https://jomo.dev/api/vip/webhooks/stripe', { method: 'POST' }),
    );
    expect(parsedStripe.ok).toBe(true);
    if (!parsedStripe.ok) throw new Error('Expected valid stripe order');
    const fulfilledStripe = await fulfillVipOrder(parsedStripe.order, {
      store,
      clock: deps.clock,
    });
    expect(fulfilledStripe.account.tier).toBe('pro_lifetime');
    expect(fulfilledStripe.founderNo).toBe(2);
    expect(fulfilledStripe.ledger.provider).toBe('stripe');
    expect(fulfilledStripe.ledger.orderId).toBe('stripe:cs_live_12345');
  });

  it('vip:mint CLI mints paste-ready high-entropy annual/lifetime codes, redeems end-to-end via API, revokes leaked codes immediately, and lists batch summary', async () => {
    const { deps, store } = createHarness('2026-12-17T08:00:00Z');

    // 1. Mint 5 annual codes
    const annualOut: string[] = [];
    const annualErr: string[] = [];
    const annualMint = await runVipMintCli(
      ['--plan=annual', '--count=5', '--batch=afdian-annual-01'],
      {
        store,
        clock: deps.clock,
        stdout: (line) => annualOut.push(line),
        stderr: (line) => annualErr.push(line),
      },
    );
    expect(annualMint.exitCode).toBe(0);
    expect(annualMint.mintedCodes).toHaveLength(5);
    expect(new Set(annualMint.mintedCodes).size).toBe(5);
    // Paste-ready stdout: strictly 5 code lines with no decorative headers
    expect(annualOut).toEqual(annualMint.mintedCodes);
    expect(annualMint.output.split('\n')).toEqual(annualMint.mintedCodes);
    for (const code of annualMint.mintedCodes!) {
      expect(code).toMatch(/^JOMO-A-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    }

    // 2. Mint 3 lifetime codes
    const lifeOut: string[] = [];
    const lifeMint = await runVipMintCli(
      ['--plan=lifetime', '--count=3', '--batch=founder-wave-1'],
      {
        store,
        clock: deps.clock,
        stdout: (line) => lifeOut.push(line),
        stderr: () => {},
      },
    );
    expect(lifeMint.exitCode).toBe(0);
    expect(lifeMint.mintedCodes).toHaveLength(3);
    expect(lifeOut).toEqual(lifeMint.mintedCodes);
    for (const code of lifeMint.mintedCodes!) {
      expect(code).toMatch(/^JOMO-L-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    }

    const [codeToRedeem, codeToRevoke, codeLeftUnused] = lifeMint.mintedCodes!;

    // 3. End-to-end: redeem code #1 via POST /api/vip/redeem
    const redeemRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'founder1@example.com', code: codeToRedeem }),
      }),
      deps,
    );
    expect(redeemRes.status).toBe(200);
    const redeemBody = (await redeemRes.json()) as RedeemResponse;
    expect(redeemBody.ok).toBe(true);
    expect(redeemBody.founderNo).toBe(1);
    expect(redeemBody.account.tier).toBe('pro_lifetime');

    // 4. Revoke leaked code #2 via CLI -> immediately rejected by /api/vip/redeem with 409 CODE_REVOKED
    const revokeRes = await runVipMintCli([`--revoke=${codeToRevoke}`], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(revokeRes.exitCode).toBe(0);
    expect(revokeRes.revokedRecord?.status).toBe('revoked');

    const leakedAttempt = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'leaker@example.com', code: codeToRevoke }),
      }),
      deps,
    );
    expect(leakedAttempt.status).toBe(409);
    const leakedBody = (await leakedAttempt.json()) as { code?: string };
    expect(leakedBody.code).toBe('CODE_REVOKED');

    // 5. List batch summary accurately reports unused / redeemed / revoked
    const listBatch = await runVipMintCli(['--list', '--batch=founder-wave-1'], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(listBatch.exitCode).toBe(0);
    expect(listBatch.summary).toEqual({
      total: 3,
      unused: 1,
      redeemed: 1,
      revoked: 1,
    });
    expect(listBatch.output).toContain(codeToRedeem!);
    expect(listBatch.output).toContain(codeToRevoke!);
    expect(listBatch.output).toContain(codeLeftUnused!);
    expect(listBatch.output).toContain('redeemed');
    expect(listBatch.output).toContain('revoked');
    expect(listBatch.output).toContain('unused');

    // List all batches combined (5 annual + 3 lifetime = 8 total)
    const listAll = await runVipMintCli(['--list'], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(listAll.exitCode).toBe(0);
    expect(listAll.summary).toEqual({
      total: 8,
      unused: 6,
      redeemed: 1,
      revoked: 1,
    });

    // 6. Error handling: revoking already-redeemed or unknown code fails cleanly with exitCode 1
    const revokeRedeemed = await runVipMintCli([`--revoke=${codeToRedeem}`], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(revokeRedeemed.exitCode).toBe(1);

    const revokeMissing = await runVipMintCli(['--revoke=JOMO-L-NOPE-9999'], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(revokeMissing.exitCode).toBe(1);

    const badPlan = await runVipMintCli(['--plan=monthly', '--count=2'], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(badPlan.exitCode).toBe(1);

    const badCount = await runVipMintCli(['--plan=annual', '--count=0'], {
      store,
      clock: deps.clock,
      stdout: () => {},
      stderr: () => {},
    });
    expect(badCount.exitCode).toBe(1);
  });
});
