import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ArchiveApiResponse, Edition, EditionIndex, RedeemResponse, Signal, VipMeResponse } from '@shared/index';
import { handleVipApiRequest } from '@src/server/api/index';
import { FileSystemArchiveRepository } from '@src/server/vip/archive-repo';
import { buildSessionCookieHeader, hashSecretToken, signSessionToken, VIP_SESSION_COOKIE_NAME } from '@src/server/vip/session';
import { InMemoryVipStore } from '@src/server/vip/store';
import type { VipApiDeps } from '@src/server/vip/runtime';

const TEST_SECRET = 'test-vip-session-secret-0123456789abcdef';

function makeSignal(index: number, overrides: Partial<Signal> = {}): Signal {
  const rank = String(index).padStart(2, '0');
  return {
    id: `repo:ai-lab/project-${rank}`,
    section: 'open-source',
    title_en: `ai-lab/project-${rank} — Open Source AI Project #${rank}`,
    title_zh: `AI 开源项目 #${rank}：高效推理与 Agent 引擎`,
    summary_zh: `第 ${rank} 条用于验证服务端归档截断与权限隔离的测试信号。`,
    tags: ['Agent', '推理优化'],
    translation_status: 'llm_ok',
    url: `https://github.com/ai-lab/project-${rank}`,
    published_at: `2025-12-${String(Math.min(28, 29 - (index % 28))).padStart(2, '0')}T10:00:00Z`,
    first_seen_at: '2025-12-01',
    last_seen_at: '2025-12-28',
    primary_metric: {
      source: 'GitHub Trending',
      source_id: 'github_trending',
      kind: 'stars',
      baseline: 1000,
      current: 10000 - index * 100,
      delta_24h: 100,
      delta_month: 6000 - index * 50,
      delta_kind: 'monthly',
      unit_label: '★',
    },
    sources: {
      github_trending: {
        label: 'GitHub Trending',
        value: `${10000 - index * 100}★`,
        delta: `+${6000 - index * 50}★`,
        url: `https://github.com/ai-lab/project-${rank}`,
        raw_value: 10000 - index * 100,
        raw_delta: 6000 - index * 50,
      },
    },
    co_sources: [],
    related_ids: [],
    is_newborn_month: false,
    ...overrides,
  };
}

function makeEdition(period: string, frozen: boolean, signals: Signal[]): Edition {
  return {
    schema_version: 1,
    type: 'monthly',
    period,
    generated_at: `${period}-28T06:20:00+08:00`,
    frozen,
    meta: {
      stats: {
        total_signals: signals.length,
        published_signals: signals.length,
        covered_sources: 1,
        healthy_sources: 1,
        total_sources: 1,
        section_counts: {
          'open-source': signals.filter((s) => s.section === 'open-source').length,
          papers: signals.filter((s) => s.section === 'papers').length,
        },
      },
    },
    signals,
    packages: { pypi: [], npm: [] },
  };
}

function writeTestArchiveFixture(archiveDir: string): void {
  fs.mkdirSync(path.join(archiveDir, 'monthly'), { recursive: true });

  const dec2025Signals = Array.from({ length: 60 }, (_, idx) => makeSignal(idx + 1));
  const nov2026Signals = Array.from({ length: 5 }, (_, idx) =>
    makeSignal(idx + 1, { id: `repo:nov2026/repo-${idx + 1}`, title_zh: `2026年11月项目 #${idx + 1}` }),
  );
  const dec2026Signals = Array.from({ length: 5 }, (_, idx) =>
    makeSignal(idx + 1, { id: `repo:dec2026/repo-${idx + 1}`, title_zh: `2026年12月项目 #${idx + 1}` }),
  );

  const index: EditionIndex = {
    schema_version: 1,
    updated_at: '2026-12-17T06:28:00+08:00',
    latest_month: '2026-12',
    months: [
      {
        period: '2026-12',
        label: '2026 年 12 月',
        frozen: false,
        total_signals: dec2026Signals.length,
        path: 'editions/monthly/2026-12.json',
        section_counts: { 'open-source': dec2026Signals.length },
      },
      {
        period: '2026-11',
        label: '2026 年 11 月',
        frozen: true,
        total_signals: nov2026Signals.length,
        path: 'editions/monthly/2026-11.json',
        section_counts: { 'open-source': nov2026Signals.length },
      },
      {
        period: '2025-12',
        label: '2025 年 12 月',
        frozen: true,
        total_signals: dec2025Signals.length,
        path: 'editions/monthly/2025-12.json',
        section_counts: { 'open-source': dec2025Signals.length },
      },
    ],
    source_health: [],
  };

  fs.writeFileSync(path.join(archiveDir, 'index.json'), JSON.stringify(index, null, 2));
  fs.writeFileSync(
    path.join(archiveDir, 'monthly/2026-12.json'),
    JSON.stringify(makeEdition('2026-12', false, dec2026Signals), null, 2),
  );
  fs.writeFileSync(
    path.join(archiveDir, 'monthly/2026-11.json'),
    JSON.stringify(makeEdition('2026-11', true, nov2026Signals), null, 2),
  );
  fs.writeFileSync(
    path.join(archiveDir, 'monthly/2025-12.json'),
    JSON.stringify(makeEdition('2025-12', true, dec2025Signals), null, 2),
  );
}

describe('Seam 4: Vercel Serverless VIP API (Request -> Response)', () => {
  const tempDirs: string[] = [];

  function createHarness(nowIso = '2026-12-17T08:00:00Z'): {
    deps: VipApiDeps;
    store: InMemoryVipStore;
    archiveDir: string;
    setNow: (iso: string) => void;
  } {
    const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam4-archive-'));
    tempDirs.push(archiveDir);
    writeTestArchiveFixture(archiveDir);

    let currentNow = new Date(nowIso);
    const store = new InMemoryVipStore();
    const deps: VipApiDeps = {
      store,
      archiveRepo: new FileSystemArchiveRepository(archiveDir),
      sessionSecret: TEST_SECRET,
      clock: { now: () => currentNow },
      isProduction: false,
    };

    return {
      deps,
      store,
      archiveDir,
      setNow: (iso: string) => {
        currentNow = new Date(iso);
      },
    };
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('GET /api/vip/me returns 200 free state when unauthenticated, active Pro when signed, and auto-downgrades expired pro_annual to free', async () => {
    const { deps, store, setNow } = createHarness('2026-12-17T08:00:00Z');

    // 1. Unauthenticated -> HTTP 200 (never 401) with tier: 'free'
    const anonRes = await handleVipApiRequest(new Request('https://jomo.dev/api/vip/me'), deps);
    expect(anonRes.status).toBe(200);
    const anonBody = (await anonRes.json()) as VipMeResponse;
    expect(anonBody.authenticated).toBe(false);
    expect(anonBody.tier).toBe('free');
    expect(anonBody.isPro).toBe(false);
    expect(anonBody.email).toBeNull();
    expect(anonBody.founderNo).toBeNull();

    // 2. Authenticated active pro_annual account -> HTTP 200 with tier: 'pro_annual'
    await store.upsertAccount({
      email: 'student@example.edu.cn',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2026-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:00:00Z',
      apiTokenHash: hashSecretToken('jomo_secret_token_1'),
    });

    const token = signSessionToken(
      'student@example.edu.cn',
      TEST_SECRET,
      Date.parse('2026-12-17T08:00:00Z'),
    );
    const cookieHeader = `${VIP_SESSION_COOKIE_NAME}=${token}`;
    expect(buildSessionCookieHeader(token)).toContain('HttpOnly');

    const activeRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { cookie: cookieHeader },
      }),
      deps,
    );
    expect(activeRes.status).toBe(200);
    const activeBody = (await activeRes.json()) as VipMeResponse;
    expect(activeBody.authenticated).toBe(true);
    expect(activeBody.tier).toBe('pro_annual');
    expect(activeBody.isPro).toBe(true);
    expect(activeBody.email).toBe('student@example.edu.cn');
    expect(activeBody.hasApiToken).toBe(true);

    // 3. Advance clock past expiresAt -> live store check auto-downgrades to 'free'
    setNow('2027-01-02T00:00:00Z');
    const expiredToken = signSessionToken(
      'student@example.edu.cn',
      TEST_SECRET,
      Date.parse('2027-01-02T00:00:00Z'),
    );
    const expiredRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { cookie: `${VIP_SESSION_COOKIE_NAME}=${expiredToken}` },
      }),
      deps,
    );
    expect(expiredRes.status).toBe(200);
    const expiredBody = (await expiredRes.json()) as VipMeResponse;
    expect(expiredBody.authenticated).toBe(true);
    expect(expiredBody.tier).toBe('free');
    expect(expiredBody.isPro).toBe(false);
  });

  it('POST /api/vip/redeem performs atomic one-time claim, sets HttpOnly cookie, allocates sequential founderNo, rejects replay/revoked with 409, and records 30-day annual->lifetime credit', async () => {
    const { deps, store, setNow } = createHarness('2026-12-17T08:00:00Z');

    await store.mintRedeemCodes({
      plan: 'lifetime',
      batch: 'early-bird-1',
      codes: ['JOMO-L-AAAA-1111', 'JOMO-L-BBBB-2222', 'JOMO-L-CCCC-3333', 'JOMO-L-DDDD-4444'],
      nowIso: '2026-12-17T07:00:00Z',
    });
    await store.mintRedeemCodes({
      plan: 'annual',
      batch: 'annual-1',
      codes: ['JOMO-A-EEEE-5555'],
      nowIso: '2026-12-17T07:00:00Z',
    });
    await store.revokeRedeemCode('JOMO-L-CCCC-3333', '2026-12-17T07:30:00Z');

    // 1. First lifetime redemption -> founderNo #1 + HttpOnly cookie
    const res1 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'Alice@Example.com', code: 'jomo-l-aaaa-1111' }),
      }),
      deps,
    );
    expect(res1.status).toBe(200);
    const setCookie1 = res1.headers.get('set-cookie') ?? '';
    expect(setCookie1).toContain(`${VIP_SESSION_COOKIE_NAME}=`);
    expect(setCookie1).toContain('HttpOnly');
    expect(setCookie1).toContain('SameSite=Lax');
    expect(setCookie1).toContain('Path=/');

    const body1 = (await res1.json()) as RedeemResponse;
    expect(body1.ok).toBe(true);
    expect(body1.plan).toBe('lifetime');
    expect(body1.founderNo).toBe(1);
    expect(body1.account.tier).toBe('pro_lifetime');
    expect(body1.account.founderNo).toBe(1);
    expect(body1.account.email).toBe('alice@example.com');

    // Cookie returned by /api/vip/redeem works immediately on /api/vip/me
    const cookiePair1 = setCookie1.split(';')[0]!;
    const me1 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { cookie: cookiePair1 },
      }),
      deps,
    );
    expect(me1.status).toBe(200);
    const me1Body = (await me1.json()) as VipMeResponse;
    expect(me1Body.tier).toBe('pro_lifetime');
    expect(me1Body.founderNo).toBe(1);
    expect(me1Body.isPro).toBe(true);

    // 2. Second lifetime redemption -> sequential founderNo #2
    const res2 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', code: 'JOMO-L-BBBB-2222' }),
      }),
      deps,
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as RedeemResponse;
    expect(body2.founderNo).toBe(2);
    expect(body2.account.founderNo).toBe(2);

    // 3. Replaying already-redeemed code -> 409 conflict
    const replayRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'attacker@example.com', code: 'JOMO-L-AAAA-1111' }),
      }),
      deps,
    );
    expect(replayRes.status).toBe(409);
    const replayBody = (await replayRes.json()) as { code?: string };
    expect(replayBody.code).toBe('ALREADY_REDEEMED');

    // 4. Revoked code -> 409 conflict
    const revokedRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'charlie@example.com', code: 'JOMO-L-CCCC-3333' }),
      }),
      deps,
    );
    expect(revokedRes.status).toBe(409);
    const revokedBody = (await revokedRes.json()) as { code?: string };
    expect(revokedBody.code).toBe('CODE_REVOKED');

    // 5. Invalid code or invalid email -> 400
    const badCodeRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'dave@example.com', code: 'JOMO-NO-SUCH-CODE' }),
      }),
      deps,
    );
    expect(badCodeRes.status).toBe(400);

    const badEmailRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email', code: 'JOMO-A-EEEE-5555' }),
      }),
      deps,
    );
    expect(badEmailRes.status).toBe(400);

    // 6. Annual -> Lifetime upgrade within 30 days records ¥49 upgrade credit & founderNo #3
    const annualRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'upgrader@example.com', code: 'JOMO-A-EEEE-5555' }),
      }),
      deps,
    );
    expect(annualRes.status).toBe(200);
    const upgraderCookie = (annualRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    const annualBody = (await annualRes.json()) as RedeemResponse;
    expect(annualBody.account.tier).toBe('pro_annual');
    expect(annualBody.account.founderNo).toBeNull();

    setNow('2027-01-05T08:00:00Z'); // 19 days later (< 30 days)
    const upgradeRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: upgraderCookie,
        },
        body: JSON.stringify({ email: 'upgrader@example.com', code: 'JOMO-L-DDDD-4444' }),
      }),
      deps,
    );
    expect(upgradeRes.status).toBe(200);
    const upgradeBody = (await upgradeRes.json()) as RedeemResponse;
    expect(upgradeBody.account.tier).toBe('pro_lifetime');
    expect(upgradeBody.founderNo).toBe(3);
    expect(upgradeBody.upgradeCreditCny).toBe(49);
  });

  it('GET /api/archive/[period] enforces server-side anti-bypass truncation on historical months while allowing public latest/prev and full Pro Cookie/Bearer access', async () => {
    const { deps, store, setNow } = createHarness('2026-12-17T08:00:00Z');

    // 1. Unauthenticated request to historical month 2025-12 -> locked preview with strictly 3 ranked signals and ZERO data from item #4+
    const lockedRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2025-12?section=open-source'),
      deps,
    );
    expect(lockedRes.status).toBe(200);
    const rawLockedText = await lockedRes.text();
    const lockedBody = JSON.parse(rawLockedText) as ArchiveApiResponse;
    expect(lockedBody.locked).toBe(true);
    if (!lockedBody.locked) throw new Error('Expected locked response');
    expect(lockedBody.preview_limit).toBe(3);
    expect(lockedBody.total_in_section).toBe(60);
    expect(lockedBody.period).toBe('2025-12');
    expect(lockedBody.label).toBe('2025 年 12 月');
    expect(lockedBody.frozen).toBe(true);
    expect(lockedBody.preview_signals).toHaveLength(3);
    expect(lockedBody.preview_signals.map((s) => s.id)).toEqual([
      'repo:ai-lab/project-01',
      'repo:ai-lab/project-02',
      'repo:ai-lab/project-03',
    ]);
    // Anti-bypass assertion: item #4 and item #60 MUST NOT appear anywhere in raw network payload
    expect(rawLockedText).not.toContain('repo:ai-lab/project-04');
    expect(rawLockedText).not.toContain('AI 开源项目 #04');
    expect(rawLockedText).not.toContain('repo:ai-lab/project-60');

    // 2. Signed FREE account cookie still gets truncated preview (cannot bypass just by having a cookie)
    await store.upsertAccount({
      email: 'freeuser@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: null,
    });
    const freeToken = signSessionToken(
      'freeuser@example.com',
      TEST_SECRET,
      Date.parse('2026-12-17T08:00:00Z'),
    );
    const freeLockedRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2025-12?section=open-source', {
        headers: { cookie: `${VIP_SESSION_COOKIE_NAME}=${freeToken}` },
      }),
      deps,
    );
    expect(freeLockedRes.status).toBe(200);
    const freeLockedBody = (await freeLockedRes.json()) as ArchiveApiResponse;
    expect(freeLockedBody.locked).toBe(true);

    // 3. Public latest (2026-12) and prev (2026-11) months remain accessible free without auth
    for (const publicPeriod of ['2026-12', '2026-11']) {
      const pubRes = await handleVipApiRequest(
        new Request(`https://jomo.dev/api/archive/${publicPeriod}?section=open-source`),
        deps,
      );
      expect(pubRes.status).toBe(200);
      const pubBody = (await pubRes.json()) as ArchiveApiResponse;
      expect(pubBody.locked).toBe(false);
      if (pubBody.locked) throw new Error(`Expected unlocked public month ${publicPeriod}`);
      expect(pubBody.period).toBe(publicPeriod);
      expect(pubBody.signals).toHaveLength(5);
    }

    // 4. Authenticated Pro Cookie (minted + redeemed via /api/vip/redeem) unlocks all 60 historical signals
    await store.mintRedeemCodes({
      plan: 'annual',
      batch: 'archive-test',
      codes: ['JOMO-A-ARCH-9999'],
      nowIso: '2026-12-17T07:00:00Z',
    });
    const redeemRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'pro@example.com', code: 'JOMO-A-ARCH-9999' }),
      }),
      deps,
    );
    const proCookie = (redeemRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    const unlockedRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2025-12?section=open-source', {
        headers: { cookie: proCookie },
      }),
      deps,
    );
    expect(unlockedRes.status).toBe(200);
    const unlockedBody = (await unlockedRes.json()) as ArchiveApiResponse;
    expect(unlockedBody.locked).toBe(false);
    if (unlockedBody.locked) throw new Error('Expected unlocked Pro archive response');
    expect(unlockedBody.signals).toHaveLength(60);
    expect(unlockedBody.signals.some((s) => s.id === 'repo:ai-lab/project-04')).toBe(true);
    expect(unlockedBody.signals.some((s) => s.id === 'repo:ai-lab/project-60')).toBe(true);

    // 5. Personal Pro Bearer API token also unlocks full archive
    const rawApiToken = 'jomo_pat_personal_readonly_token_xyz';
    await store.setApiTokenHash('pro@example.com', hashSecretToken(rawApiToken));
    const bearerRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2025-12', {
        headers: { authorization: `Bearer ${rawApiToken}` },
      }),
      deps,
    );
    expect(bearerRes.status).toBe(200);
    const bearerBody = (await bearerRes.json()) as ArchiveApiResponse;
    expect(bearerBody.locked).toBe(false);
    if (bearerBody.locked) throw new Error('Expected unlocked Bearer archive response');
    expect(bearerBody.signals).toHaveLength(60);

    // 6. Once annual subscription expires (>365 days), Bearer & Cookie immediately drop back to locked preview
    setNow('2028-01-01T00:00:00Z');
    const expiredBearerRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2025-12?section=open-source', {
        headers: { authorization: `Bearer ${rawApiToken}` },
      }),
      deps,
    );
    expect(expiredBearerRes.status).toBe(200);
    const expiredBearerBody = (await expiredBearerRes.json()) as ArchiveApiResponse;
    expect(expiredBearerBody.locked).toBe(true);

    // 7. Invalid period format or missing month -> 400 / 404
    const badPeriodRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/not-a-month'),
      deps,
    );
    expect(badPeriodRes.status).toBe(400);

    const missingPeriodRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2024-01'),
      deps,
    );
    expect(missingPeriodRes.status).toBe(404);
  });

  it('GET /api/archive/[period] tolerantly strips legacy releases entries from private historical files', async () => {
    const { deps, store, archiveDir } = createHarness('2026-12-17T08:00:00Z');

    // Inject a legacy `releases` signal and section_count into 2025-12.json on disk
    const dec2025Path = path.join(archiveDir, 'monthly/2025-12.json');
    const rawDec2025 = JSON.parse(fs.readFileSync(dec2025Path, 'utf-8'));
    rawDec2025.meta.stats.section_counts.releases = 1;
    rawDec2025.signals.push({
      ...makeSignal(99),
      id: 'release:vllm-project/vllm@v0.9.2',
      section: 'releases',
      title_zh: '旧版发版信号（应被服务端宽容过滤）',
    });
    fs.writeFileSync(dec2025Path, JSON.stringify(rawDec2025));

    await store.upsertAccount({
      email: 'legacy-pro@example.com',
      tier: 'pro_lifetime',
      founderNo: 1,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    const token = signSessionToken(
      'legacy-pro@example.com',
      TEST_SECRET,
      Date.parse('2026-12-17T08:00:00Z'),
    );

    const res = await handleVipApiRequest(
      new Request('https://jomo.dev/api/archive/2025-12', {
        headers: { cookie: `${VIP_SESSION_COOKIE_NAME}=${token}` },
      }),
      deps,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ArchiveApiResponse;
    expect(body.locked).toBe(false);
    if (body.locked) throw new Error('Expected unlocked edition');
    expect(body.signals).toHaveLength(60);
    expect(body.signals.some((s) => (s.section as string) === 'releases')).toBe(false);
    expect('releases' in body.meta.stats.section_counts).toBe(false);
  });
});
