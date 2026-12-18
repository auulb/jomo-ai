import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { VipMeResponse } from '@shared/index';
import { handleVipApiRequest } from '@src/server/api/index';
import { FileSystemArchiveRepository } from '@src/server/vip/archive-repo';
import {
  VIP_SESSION_COOKIE_NAME,
  signSessionToken,
} from '@src/server/vip/session';
import { InMemoryVipStore } from '@src/server/vip/store';
import type { VipApiDeps } from '@src/server/vip/runtime';

const TEST_SECRET = 'test-github-oauth-session-secret-0123456789abcdef';

function getSetCookies(res: Response): string[] {
  if (typeof res.headers.getSetCookie === 'function') {
    return res.headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function extractCookiePair(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    const pair = header.split(';')[0]?.trim() ?? '';
    if (pair.startsWith(`${name}=`)) {
      return pair;
    }
  }
  return null;
}

describe('Seam 4: VIP GitHub OAuth one-click login', () => {
  const tempDirs: string[] = [];

  function createHarness(options: {
    nowIso?: string;
    env?: Record<string, string | undefined>;
    isProduction?: boolean;
    siteUrl?: string;
    oauthFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {}) {
    const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam4-gh-oauth-'));
    tempDirs.push(archiveDir);

    let currentNow = new Date(options.nowIso ?? '2026-12-18T08:00:00Z');
    const store = new InMemoryVipStore();
    const deps: VipApiDeps = {
      store,
      archiveRepo: new FileSystemArchiveRepository(archiveDir),
      sessionSecret: TEST_SECRET,
      clock: { now: () => currentNow },
      isProduction: options.isProduction ?? false,
      env: options.env ?? {},
      siteUrl: options.siteUrl,
      oauthFetch: options.oauthFetch,
    };

    return {
      deps,
      store,
      advanceMinutes: (minutes: number) => {
        currentNow = new Date(currentNow.getTime() + minutes * 60 * 1000);
      },
    };
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes github_oauth_enabled on GET /api/vip/me accurately for unconfigured, partially configured, and configured environments (anonymous and authenticated)', async () => {
    // 1. Unconfigured -> false
    const hEmpty = createHarness({ env: {} });
    const anonEmptyRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me'),
      hEmpty.deps,
    );
    expect(anonEmptyRes.status).toBe(200);
    const anonEmptyBody = (await anonEmptyRes.json()) as VipMeResponse;
    expect(anonEmptyBody.authenticated).toBe(false);
    expect(anonEmptyBody.github_oauth_enabled).toBe(false);

    // 2. Partially configured (ID only or secret only) -> false
    const hIdOnly = createHarness({
      env: { GITHUB_OAUTH_CLIENT_ID: 'gh_client_only' },
    });
    const idOnlyBody = (await (
      await handleVipApiRequest(new Request('https://jomo.dev/api/vip/me'), hIdOnly.deps)
    ).json()) as VipMeResponse;
    expect(idOnlyBody.github_oauth_enabled).toBe(false);

    const hSecretOnly = createHarness({
      env: { GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_only' },
    });
    const secretOnlyBody = (await (
      await handleVipApiRequest(new Request('https://jomo.dev/api/vip/me'), hSecretOnly.deps)
    ).json()) as VipMeResponse;
    expect(secretOnlyBody.github_oauth_enabled).toBe(false);

    // 3. Fully configured -> true for both anonymous and authenticated /api/vip/me
    const hEnabled = createHarness({
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_client_123',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_456',
      },
    });
    const anonEnabledBody = (await (
      await handleVipApiRequest(new Request('https://jomo.dev/api/vip/me'), hEnabled.deps)
    ).json()) as VipMeResponse;
    expect(anonEnabledBody.authenticated).toBe(false);
    expect(anonEnabledBody.github_oauth_enabled).toBe(true);

    await hEnabled.store.ensureAccountExists('member@example.com');
    const sessionToken = signSessionToken(
      'member@example.com',
      TEST_SECRET,
      hEnabled.deps.clock.now().getTime(),
    );
    const authEnabledBody = (await (
      await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/me', {
          headers: { cookie: `${VIP_SESSION_COOKIE_NAME}=${sessionToken}` },
        }),
        hEnabled.deps,
      )
    ).json()) as VipMeResponse;
    expect(authEnabledBody.authenticated).toBe(true);
    expect(authEnabledBody.github_oauth_enabled).toBe(true);
  });

  it('GET /api/vip/auth/github/start returns 503 when unconfigured, and when configured redirects 302 with HttpOnly state cookie and open-redirect sanitization', async () => {
    // Unconfigured -> 503 JSON error
    const hOff = createHarness({ env: {} });
    const offRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/auth/github/start'),
      hOff.deps,
    );
    expect(offRes.status).toBe(503);
    const offBody = (await offRes.json()) as { error: string; code?: string };
    expect(offBody.code).toBe('GITHUB_OAUTH_NOT_CONFIGURED');

    // Configured (production) -> 302 to GitHub authorize + HttpOnly Secure SameSite=Lax cookie
    const hProd = createHarness({
      isProduction: true,
      siteUrl: 'https://jomo.ai',
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_client_prod',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_prod',
      },
    });
    const startRes = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/start?returnTo=%2F%3Ftab%3Darchive'),
      hProd.deps,
    );
    expect(startRes.status).toBe(302);
    expect(startRes.headers.get('cache-control')).toBe('no-store');

    const location = startRes.headers.get('location') ?? '';
    const authUrl = new URL(location);
    expect(authUrl.origin).toBe('https://github.com');
    expect(authUrl.pathname).toBe('/login/oauth/authorize');
    expect(authUrl.searchParams.get('client_id')).toBe('gh_client_prod');
    expect(authUrl.searchParams.get('redirect_uri')).toBe('https://jomo.ai/api/vip/auth/github/callback');
    expect(authUrl.searchParams.get('scope')).toBe('read:user user:email');
    const state = authUrl.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThanOrEqual(32);

    const setCookies = getSetCookies(startRes);
    const stateCookieHeader = setCookies.find((c) => c.startsWith('jomo_github_oauth_state='));
    expect(stateCookieHeader).toBeTruthy();
    expect(stateCookieHeader).toContain('HttpOnly');
    expect(stateCookieHeader).toContain('SameSite=Lax');
    expect(stateCookieHeader).toContain('Path=/');
    expect(stateCookieHeader).toContain('Max-Age=600');
    expect(stateCookieHeader).toContain('Secure');

    // Open-redirect attempts (including dot-segment paths that normalize to //evil.com) must be sanitized to '/'
    const hOpenRedirect = createHarness({
      isProduction: true,
      siteUrl: 'https://jomo.ai',
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_client_prod',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_prod',
      },
      oauthFetch: async (url) => {
        if (url === 'https://github.com/login/oauth/access_token') {
          return new Response(JSON.stringify({ access_token: 'gho_or_tok' }), { status: 200 });
        }
        return new Response(
          JSON.stringify([{ email: 'or-check@example.com', primary: true, verified: true }]),
          { status: 200 },
        );
      },
    });
    for (const malicious of [
      '//evil.com/phish',
      'https://evil.com/phish',
      'http://evil.com',
      '/\\evil.com',
      'javascript:alert(1)',
      '/.//evil.com',
      '/a/..//evil.com',
      '/foo/%2e%2e//evil.com',
    ]) {
      const evilStart = await handleVipApiRequest(
        new Request(
          `https://jomo.ai/api/vip/auth/github/start?returnTo=${encodeURIComponent(malicious)}`,
        ),
        hOpenRedirect.deps,
      );
      expect(evilStart.status).toBe(302);
      const evilState = new URL(evilStart.headers.get('location')!).searchParams.get('state')!;
      const evilCookie = extractCookiePair(getSetCookies(evilStart), 'jomo_github_oauth_state');
      expect(evilCookie).toBeTruthy();

      // Single-pass sanitization inside /start must NEVER store protocol-relative '//evil.com' in state cookie
      const rawCookieVal = decodeURIComponent(evilCookie!.slice('jomo_github_oauth_state='.length));
      const statePayload = JSON.parse(
        Buffer.from(rawCookieVal.split('.')[0]!, 'base64url').toString('utf-8'),
      ) as { returnTo: string };
      expect(statePayload.returnTo, `malicious returnTo: ${malicious}`).toBe('/');

      // Successful callback MUST redirect to '/', NEVER to //evil.com
      const okCbRes = await handleVipApiRequest(
        new Request(
          `https://jomo.ai/api/vip/auth/github/callback?code=ok_code&state=${encodeURIComponent(evilState)}`,
          {
            headers: { cookie: evilCookie! },
          },
        ),
        hOpenRedirect.deps,
      );
      expect(okCbRes.status, `malicious returnTo: ${malicious}`).toBe(302);
      const okCbLoc = okCbRes.headers.get('location') ?? '';
      expect(okCbLoc, `malicious returnTo: ${malicious}`).toBe('/');
      expect(okCbLoc).not.toContain('evil.com');
    }
  });

  it('GET /api/vip/auth/github/callback rejects missing, mismatched, tampered, or expired state cookies (CSRF), clears state cookie on every error path, and never sets session cookie', async () => {
    let oauthFetchCalls = 0;
    const { deps, advanceMinutes } = createHarness({
      isProduction: true,
      siteUrl: 'https://jomo.ai',
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_client_csrf',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_csrf',
      },
      oauthFetch: async () => {
        oauthFetchCalls += 1;
        return new Response(JSON.stringify({ access_token: 'gho_should_not_be_called' }), {
          status: 200,
        });
      },
    });

    const startRes = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/start?returnTo=%2F%3Fsec%3Dpapers'),
      deps,
    );
    const authUrl = new URL(startRes.headers.get('location') ?? '');
    const validState = authUrl.searchParams.get('state')!;
    const validCookie = extractCookiePair(getSetCookies(startRes), 'jomo_github_oauth_state')!;

    const assertRejectedAndCleared = (res: Response, expectedLocation: string) => {
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(expectedLocation);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const cookies = getSetCookies(res);
      const clearState = cookies.find((c) => c.startsWith('jomo_github_oauth_state='));
      expect(clearState).toBeTruthy();
      expect(clearState).toContain('Max-Age=0');
      expect(clearState).toContain('HttpOnly');
      expect(clearState).toContain('Secure');
      const sessionCookie = cookies.find((c) => c.startsWith(`${VIP_SESSION_COOKIE_NAME}=`));
      expect(sessionCookie).toBeUndefined();
    };

    // 1. Missing cookie
    const missingCookieRes = await handleVipApiRequest(
      new Request(`https://jomo.ai/api/vip/auth/github/callback?code=abc&state=${validState}`),
      deps,
    );
    assertRejectedAndCleared(missingCookieRes, '/?vip_auth_error=github_invalid_state');

    // 2. State mismatch (CSRF attack) -> redirects to verified returnTo with error, clears cookie
    const mismatchRes = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/callback?code=abc&state=forged-state-xyz', {
        headers: { cookie: validCookie },
      }),
      deps,
    );
    assertRejectedAndCleared(
      mismatchRes,
      '/?sec=papers&vip_auth_error=github_invalid_state',
    );

    // 3. Tampered cookie signature -> falls back to '/' (never trusts tampered returnTo)
    const tamperedCookie = `${validCookie}tampered`;
    const tamperedRes = await handleVipApiRequest(
      new Request(`https://jomo.ai/api/vip/auth/github/callback?code=abc&state=${validState}`, {
        headers: { cookie: tamperedCookie },
      }),
      deps,
    );
    assertRejectedAndCleared(tamperedRes, '/?vip_auth_error=github_invalid_state');

    // 4. Missing code param with valid state -> github_missing_code
    const missingCodeRes = await handleVipApiRequest(
      new Request(`https://jomo.ai/api/vip/auth/github/callback?state=${validState}`, {
        headers: { cookie: validCookie },
      }),
      deps,
    );
    assertRejectedAndCleared(
      missingCodeRes,
      '/?sec=papers&vip_auth_error=github_missing_code',
    );

    // 5. Forged ?error=access_denied WITHOUT valid state (cross-site error spoofing) MUST be rejected as github_invalid_state
    //    (state validated BEFORE ?error=...) and must NOT spoof github_access_denied
    const forgedErrNoState = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/callback?error=access_denied', {
        headers: { cookie: validCookie },
      }),
      deps,
    );
    assertRejectedAndCleared(forgedErrNoState, '/?sec=papers&vip_auth_error=github_invalid_state');

    const forgedErrWrongState = await handleVipApiRequest(
      new Request(
        'https://jomo.ai/api/vip/auth/github/callback?error=access_denied&state=attacker-state',
        {
          headers: { cookie: validCookie },
        },
      ),
      deps,
    );
    assertRejectedAndCleared(
      forgedErrWrongState,
      '/?sec=papers&vip_auth_error=github_invalid_state',
    );

    const forgedErrNoCookie = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/callback?error=access_denied'),
      deps,
    );
    assertRejectedAndCleared(forgedErrNoCookie, '/?vip_auth_error=github_invalid_state');

    // Legitimate GitHub cancel WITH matching valid state still produces github_access_denied
    const validCancelRes = await handleVipApiRequest(
      new Request(
        `https://jomo.ai/api/vip/auth/github/callback?error=access_denied&state=${validState}`,
        { headers: { cookie: validCookie } },
      ),
      deps,
    );
    assertRejectedAndCleared(validCancelRes, '/?sec=papers&vip_auth_error=github_access_denied');

    // 6. Expired state cookie (> 10 min TTL) -> rejected even with exact matching state
    advanceMinutes(11);
    const expiredRes = await handleVipApiRequest(
      new Request(`https://jomo.ai/api/vip/auth/github/callback?code=abc&state=${validState}`, {
        headers: { cookie: validCookie },
      }),
      deps,
    );
    assertRejectedAndCleared(expiredRes, '/?vip_auth_error=github_invalid_state');

    // Upstream GitHub OAuth endpoints were NEVER called on any invalid-state request
    expect(oauthFetchCalls).toBe(0);
  });

  it('strictly requires primary === true && verified === true email from GitHub /user/emails and rejects unverified primary, verified secondary-only, or empty lists without issuing a session', async () => {
    const emailScenarios: Array<{ name: string; emails: unknown }> = [
      {
        name: 'primary unverified + secondary verified',
        emails: [
          { email: 'primary-unverified@example.com', primary: true, verified: false },
          { email: 'secondary-verified@example.com', primary: false, verified: true },
        ],
      },
      {
        name: 'only non-primary verified emails',
        emails: [{ email: 'alt@example.com', primary: false, verified: true }],
      },
      {
        name: 'empty list',
        emails: [],
      },
      {
        name: 'primary verified but malformed email string',
        emails: [{ email: 'not-an-email', primary: true, verified: true }],
      },
    ];

    for (const scenario of emailScenarios) {
      const { deps, store } = createHarness({
        siteUrl: 'https://jomo.ai',
        env: {
          GITHUB_OAUTH_CLIENT_ID: 'gh_client_email_check',
          GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_email_check',
        },
        oauthFetch: async (url) => {
          if (url === 'https://github.com/login/oauth/access_token') {
            return new Response(JSON.stringify({ access_token: 'gho_valid_tok' }), { status: 200 });
          }
          if (url === 'https://api.github.com/user/emails') {
            return new Response(JSON.stringify(scenario.emails), { status: 200 });
          }
          return new Response('Not Found', { status: 404 });
        },
      });

      const startRes = await handleVipApiRequest(
        new Request('https://jomo.ai/api/vip/auth/github/start?returnTo=%2F'),
        deps,
      );
      const state = new URL(startRes.headers.get('location')!).searchParams.get('state')!;
      const stateCookie = extractCookiePair(getSetCookies(startRes), 'jomo_github_oauth_state')!;

      const cbRes = await handleVipApiRequest(
        new Request(
          `https://jomo.ai/api/vip/auth/github/callback?code=gh_code_1&state=${state}`,
          { headers: { cookie: stateCookie } },
        ),
        deps,
      );

      expect(cbRes.status, scenario.name).toBe(302);
      expect(cbRes.headers.get('location'), scenario.name).toBe(
        '/?vip_auth_error=github_unverified_email',
      );
      const cookies = getSetCookies(cbRes);
      expect(
        cookies.find((c) => c.startsWith('jomo_github_oauth_state=')),
        scenario.name,
      ).toContain('Max-Age=0');
      expect(
        cookies.find((c) => c.startsWith(`${VIP_SESSION_COOKIE_NAME}=`)),
        scenario.name,
      ).toBeUndefined();

      // Must NOT create any account for rejected emails
      expect(await store.getAccountByEmail('primary-unverified@example.com')).toBeNull();
      expect(await store.getAccountByEmail('secondary-verified@example.com')).toBeNull();
      expect(await store.getAccountByEmail('alt@example.com')).toBeNull();
    }
  });

  it('merges losslessly into an existing pro_lifetime account (preserving founderNo, apiTokenHash, and alert subscription) and creates a Free account for a brand-new verified primary email', async () => {
    let returnedEmails: Array<{ email: string; primary: boolean; verified: boolean }> = [];
    const oauthCalls: Array<{
      url: string;
      method?: string;
      headers: Headers;
      body?: string;
      signal?: AbortSignal | null;
    }> = [];

    const { deps, store } = createHarness({
      isProduction: false,
      siteUrl: 'https://jomo.ai',
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_client_merge',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_merge',
      },
      oauthFetch: async (url, init) => {
        oauthCalls.push({
          url,
          method: init?.method,
          headers: new Headers(init?.headers),
          body: typeof init?.body === 'string' ? init.body : undefined,
          signal: init?.signal,
        });
        if (url === 'https://github.com/login/oauth/access_token') {
          return new Response(
            JSON.stringify({ access_token: 'gho_real_token_999', token_type: 'bearer' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://api.github.com/user/emails') {
          return new Response(JSON.stringify(returnedEmails), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });

    // 1. Seed existing pro_lifetime account with founderNo, apiTokenHash, and alert subscription
    await store.upsertAccount({
      email: 'founder@qq.com',
      tier: 'pro_lifetime',
      founderNo: 12,
      activatedAt: '2026-11-15T10:00:00Z',
      expiresAt: null,
      apiTokenHash: 'sha256_existing_api_token_hash_preserved',
      annualUpgradedFromAt: '2026-11-01T00:00:00Z',
      upgradeCreditCny: 49,
    });
    await store.upsertAlertSubscription({
      email: 'founder@qq.com',
      enabled: true,
      channel: 'feishu',
      target: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
      sections: ['open-source', 'papers'],
      lastDispatchedAt: '2026-12-17T06:20:00Z',
    });

    returnedEmails = [
      { email: 'alt@github.com', primary: false, verified: true },
      { email: '  Founder@QQ.com ', primary: true, verified: true },
    ];

    const startPro = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/start?returnTo=%2F%3Ffrom%3Dgh'),
      deps,
    );
    const proState = new URL(startPro.headers.get('location')!).searchParams.get('state')!;
    const proStateCookie = extractCookiePair(getSetCookies(startPro), 'jomo_github_oauth_state')!;

    const cbPro = await handleVipApiRequest(
      new Request(
        `https://jomo.ai/api/vip/auth/github/callback?code=gh_code_pro&state=${proState}`,
        { headers: { cookie: proStateCookie } },
      ),
      deps,
    );
    expect(cbPro.status).toBe(302);
    expect(cbPro.headers.get('location')).toBe('/?from=gh');
    expect(cbPro.headers.get('cache-control')).toBe('no-store');

    // Must emit TWO Set-Cookie headers: clear state cookie AND set HttpOnly session cookie
    const proCookies = getSetCookies(cbPro);
    const clearStateHeader = proCookies.find((c) => c.startsWith('jomo_github_oauth_state='));
    const sessionHeader = proCookies.find((c) => c.startsWith(`${VIP_SESSION_COOKIE_NAME}=`));
    expect(clearStateHeader).toBeTruthy();
    expect(clearStateHeader).toContain('Max-Age=0');
    expect(sessionHeader).toBeTruthy();
    expect(sessionHeader).toContain('HttpOnly');
    expect(sessionHeader).toContain('SameSite=Lax');
    expect(sessionHeader).toContain('Path=/');

    // Verify upstream GitHub OAuth API call headers & payload
    expect(oauthCalls).toHaveLength(2);
    expect(oauthCalls[0]!.url).toBe('https://github.com/login/oauth/access_token');
    expect(oauthCalls[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(oauthCalls[0]!.headers.get('accept')).toBe('application/json');
    expect(JSON.parse(oauthCalls[0]!.body!)).toEqual({
      client_id: 'gh_client_merge',
      client_secret: 'gh_secret_merge',
      code: 'gh_code_pro',
      redirect_uri: 'https://jomo.ai/api/vip/auth/github/callback',
    });
    expect(oauthCalls[1]!.url).toBe('https://api.github.com/user/emails');
    expect(oauthCalls[1]!.signal).toBeInstanceOf(AbortSignal);
    expect(oauthCalls[1]!.headers.get('authorization')).toBe('Bearer gho_real_token_999');
    expect(oauthCalls[1]!.headers.get('accept')).toBe('application/vnd.github+json');
    expect(oauthCalls[1]!.headers.get('user-agent')).toBe('jomo-ai');

    // Verify lossless preservation in store AND via GET /api/vip/me with the issued session cookie
    const persistedPro = await store.getAccountByEmail('founder@qq.com');
    expect(persistedPro).toEqual({
      email: 'founder@qq.com',
      tier: 'pro_lifetime',
      founderNo: 12,
      activatedAt: '2026-11-15T10:00:00Z',
      expiresAt: null,
      apiTokenHash: 'sha256_existing_api_token_hash_preserved',
      annualUpgradedFromAt: '2026-11-01T00:00:00Z',
      upgradeCreditCny: 49,
    });

    const proSessionPair = extractCookiePair(proCookies, VIP_SESSION_COOKIE_NAME)!;
    const meProRes = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/me', {
        headers: { cookie: proSessionPair },
      }),
      deps,
    );
    expect(meProRes.status).toBe(200);
    const meProBody = (await meProRes.json()) as VipMeResponse;
    expect(meProBody.authenticated).toBe(true);
    expect(meProBody.tier).toBe('pro_lifetime');
    expect(meProBody.isPro).toBe(true);
    expect(meProBody.founderNo).toBe(12);
    expect(meProBody.hasApiToken).toBe(true);
    expect(meProBody.github_oauth_enabled).toBe(true);
    expect(meProBody.alert).toEqual({
      enabled: true,
      channel: 'feishu',
      target: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
      sections: ['open-source', 'papers'],
      lastDispatchedAt: '2026-12-17T06:20:00Z',
    });

    // 2. Brand-new user with verified primary email -> creates Free account cleanly
    returnedEmails = [{ email: 'NewStudent@163.com', primary: true, verified: true }];
    const startFree = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/start'),
      deps,
    );
    const freeState = new URL(startFree.headers.get('location')!).searchParams.get('state')!;
    const freeStateCookie = extractCookiePair(getSetCookies(startFree), 'jomo_github_oauth_state')!;

    const cbFree = await handleVipApiRequest(
      new Request(
        `https://jomo.ai/api/vip/auth/github/callback?code=gh_code_free&state=${freeState}`,
        { headers: { cookie: freeStateCookie } },
      ),
      deps,
    );
    expect(cbFree.status).toBe(302);
    expect(cbFree.headers.get('location')).toBe('/');
    const freeSessionPair = extractCookiePair(getSetCookies(cbFree), VIP_SESSION_COOKIE_NAME)!;
    expect(freeSessionPair).toBeTruthy();

    const meFreeRes = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/me', {
        headers: { cookie: freeSessionPair },
      }),
      deps,
    );
    const meFreeBody = (await meFreeRes.json()) as VipMeResponse;
    expect(meFreeBody.authenticated).toBe(true);
    expect(meFreeBody.tier).toBe('free');
    expect(meFreeBody.isPro).toBe(false);
    expect(meFreeBody.email).toBe('newstudent@163.com');
    expect(meFreeBody.maskedEmail).toBe('ne***@163.com');
    expect(meFreeBody.github_oauth_enabled).toBe(true);
  });

  it('handles upstream GitHub token exchange and /user/emails failures gracefully without issuing a session', async () => {
    const hTokenFail = createHarness({
      siteUrl: 'https://jomo.ai',
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_id',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_sec',
      },
      oauthFetch: async () =>
        new Response(JSON.stringify({ error: 'bad_verification_code' }), { status: 200 }),
    });
    const start1 = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/start'),
      hTokenFail.deps,
    );
    const state1 = new URL(start1.headers.get('location')!).searchParams.get('state')!;
    const cookie1 = extractCookiePair(getSetCookies(start1), 'jomo_github_oauth_state')!;
    const cb1 = await handleVipApiRequest(
      new Request(`https://jomo.ai/api/vip/auth/github/callback?code=bad&state=${state1}`, {
        headers: { cookie: cookie1 },
      }),
      hTokenFail.deps,
    );
    expect(cb1.status).toBe(302);
    expect(cb1.headers.get('location')).toBe('/?vip_auth_error=github_token_exchange_failed');
    expect(extractCookiePair(getSetCookies(cb1), VIP_SESSION_COOKIE_NAME)).toBeNull();

    const hEmailFail = createHarness({
      siteUrl: 'https://jomo.ai',
      env: {
        GITHUB_OAUTH_CLIENT_ID: 'gh_id',
        GITHUB_OAUTH_CLIENT_SECRET: 'gh_sec',
      },
      oauthFetch: async (url) => {
        if (url === 'https://github.com/login/oauth/access_token') {
          return new Response(JSON.stringify({ access_token: 'gho_ok' }), { status: 200 });
        }
        return new Response('Upstream error', { status: 502 });
      },
    });
    const start2 = await handleVipApiRequest(
      new Request('https://jomo.ai/api/vip/auth/github/start'),
      hEmailFail.deps,
    );
    const state2 = new URL(start2.headers.get('location')!).searchParams.get('state')!;
    const cookie2 = extractCookiePair(getSetCookies(start2), 'jomo_github_oauth_state')!;
    const cb2 = await handleVipApiRequest(
      new Request(`https://jomo.ai/api/vip/auth/github/callback?code=ok&state=${state2}`, {
        headers: { cookie: cookie2 },
      }),
      hEmailFail.deps,
    );
    expect(cb2.status).toBe(302);
    expect(cb2.headers.get('location')).toBe('/?vip_auth_error=github_email_fetch_failed');
    expect(extractCookiePair(getSetCookies(cb2), VIP_SESSION_COOKIE_NAME)).toBeNull();
  });
});
