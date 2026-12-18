import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Edition, EditionIndex, Signal, VipMeResponse } from '@shared/index';
import { handleVipApiRequest } from '@src/server/api/index';
import { FileSystemArchiveRepository } from '@src/server/vip/archive-repo';
import {
  buildSessionCookieHeader,
  hashSecretToken,
  signSessionToken,
} from '@src/server/vip/session';
import { InMemoryVipStore } from '@src/server/vip/store';
import type { EmailMessage, VipApiDeps } from '@src/server/vip/runtime';

const TEST_SECRET = 'test-vip-session-secret-workflows-0123456789';
const TEST_ALERT_SECRET = 'test-cron-dispatch-secret-abcdef123456';

function makeSignal(
  id: string,
  section: Signal['section'],
  overrides: Partial<Signal> = {},
): Signal {
  return {
    id,
    section,
    title_en: `${id} — Open AI Engine`,
    title_zh: `${id} 中文标题：高性能推理与 Agent 框架`,
    summary_zh: `面向开发者的 ${id} 核心技术摘要，保留真实原生指标。`,
    tags: ['Agent', '推理优化'],
    translation_status: 'llm_ok',
    url: `https://github.com/example/${encodeURIComponent(id)}`,
    published_at: '2026-12-15T10:00:00Z',
    first_seen_at: '2026-12-01',
    last_seen_at: '2026-12-17',
    primary_metric: {
      source: 'GitHub Trending',
      source_id: 'github_trending',
      kind: 'stars',
      baseline: 4000,
      current: 10000,
      delta_24h: 320,
      delta_month: 6000,
      delta_kind: 'monthly',
      unit_label: '★',
    },
    sources: {
      github_trending: {
        label: 'GitHub Trending',
        value: '10,000★',
        delta: '+6,000★',
        url: `https://github.com/example/${encodeURIComponent(id)}`,
        raw_value: 10000,
        raw_delta: 6000,
      },
    },
    co_sources: [],
    related_ids: [],
    is_newborn_month: false,
    ...overrides,
  };
}

function makeEdition(period: string, frozen: boolean, signals: Signal[]): Edition {
  const sectionCounts: Partial<Record<Signal['section'], number>> = {};
  for (const sig of signals) {
    sectionCounts[sig.section] = (sectionCounts[sig.section] ?? 0) + 1;
  }
  return {
    schema_version: 1,
    type: 'monthly',
    period,
    generated_at: `${period}-17T06:20:00+08:00`,
    frozen,
    meta: {
      stats: {
        total_signals: signals.length,
        published_signals: signals.length,
        covered_sources: 2,
        healthy_sources: 2,
        total_sources: 2,
        section_counts: sectionCounts,
      },
    },
    signals,
    packages: { pypi: [], npm: [] },
  };
}

function writeWorkflowArchiveFixture(archiveDir: string): void {
  fs.mkdirSync(path.join(archiveDir, 'monthly'), { recursive: true });

  const dec2026Signals: Signal[] = [
    makeSignal('repo:deepseek-ai/flash-mla', 'open-source', {
      title_en: 'deepseek-ai/flash-mla — Fast MLA Kernel',
      title_zh: 'DeepSeek FlashMLA：Hopper 稀疏推理加速核 & FP8 < 1ms',
      summary_zh: '显著提升长上下文注意力吞吐，支持 FP8 与稀疏 KV Cache。',
      tags: ['推理优化', '算力与硬件'],
      url: 'https://github.com/deepseek-ai/flash-mla',
      published_at: '2026-12-16T08:00:00Z',
      primary_metric: {
        source: 'GitHub Trending',
        source_id: 'github_trending',
        kind: 'stars',
        baseline: 2000,
        current: 14500,
        delta_24h: 850,
        delta_month: 12500,
        delta_kind: 'monthly',
        unit_label: '★',
      },
    }),
    makeSignal('paper:2612.04192', 'papers', {
      title_en: 'Scaling Test-Time Compute for Coding Agents',
      title_zh: '测试时算力扩展在 Coding Agent 中的规模律',
      summary_zh: '提出分阶段验证器搜索策略，在 SWE-bench 上取得新高。',
      tags: ['Coding Agent', '推理模型'],
      url: 'https://arxiv.org/abs/2612.04192',
      published_at: '2026-12-14T12:00:00Z',
      primary_metric: {
        source: 'HF Daily Papers',
        source_id: 'hf_daily_papers',
        kind: 'upvotes',
        baseline: 0,
        current: 420,
        delta_24h: 95,
        delta_month: 420,
        delta_kind: 'monthly',
        unit_label: '▲',
      },
      sources: {
        hf_daily_papers: {
          label: 'HF Daily Papers',
          value: '420▲',
          delta: '+420▲',
          url: 'https://huggingface.co/papers/2612.04192',
          raw_value: 420,
          raw_delta: 420,
        },
      },
    }),
    makeSignal('mcp:modelcontextprotocol/server-postgres', 'agent-ecosystem', {
      title_en: 'Official Postgres MCP Server',
      title_zh: '官方 Postgres 只读 MCP 服务',
      summary_zh: '面向 Claude Code 与 Cursor 的只读数据库 Schema 与查询工具。',
      tags: ['MCP / Skill', 'Agent'],
      url: 'https://github.com/modelcontextprotocol/servers',
      published_at: '2026-12-12T09:00:00Z',
      primary_metric: {
        source: 'skills.sh',
        source_id: 'skills_sh',
        kind: 'installs',
        baseline: 1000,
        current: 9200,
        delta_24h: 400,
        delta_month: 8200,
        delta_kind: 'monthly',
        unit_label: 'installs',
      },
      sources: {
        skills_sh: {
          label: 'skills.sh',
          value: '9,200 installs',
          delta: '+8,200 installs',
          url: 'https://skills.sh/postgres-mcp',
          raw_value: 9200,
          raw_delta: 8200,
        },
      },
    }),
  ];

  const dec2025Signals: Signal[] = [
    makeSignal('repo:legacy-lab/vllm-lite', 'open-source', {
      title_en: 'legacy-lab/vllm-lite — Lightweight Inference Engine',
      title_zh: 'vLLM-Lite 轻量级本地推理引擎',
      summary_zh: '2025 年 12 月历史归档高星开源项目。',
      tags: ['本地与端侧部署', '推理优化'],
      url: 'https://github.com/legacy-lab/vllm-lite',
      published_at: '2025-12-20T08:00:00Z',
      primary_metric: {
        source: 'GitHub Trending',
        source_id: 'github_trending',
        kind: 'stars',
        baseline: 500,
        current: 5500,
        delta_24h: 0,
        delta_month: 5000,
        delta_kind: 'monthly',
        unit_label: '★',
      },
    }),
  ];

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
        section_counts: { 'open-source': 1, papers: 1, 'agent-ecosystem': 1 },
      },
      {
        period: '2025-12',
        label: '2025 年 12 月',
        frozen: true,
        total_signals: dec2025Signals.length,
        path: 'editions/monthly/2025-12.json',
        section_counts: { 'open-source': 1 },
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
    path.join(archiveDir, 'monthly/2025-12.json'),
    JSON.stringify(makeEdition('2025-12', true, dec2025Signals), null, 2),
  );
}

describe('Seam 4 (Ticket 04): Pro Token Rotation, Exports, RSS, Read-Only MCP & Daily Alerts', () => {
  const tempDirs: string[] = [];

  function createHarness(
    nowIso = '2026-12-17T08:00:00Z',
    overrides: Partial<VipApiDeps> = {},
  ) {
    const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-seam4-t04-'));
    tempDirs.push(archiveDir);
    writeWorkflowArchiveFixture(archiveDir);

    let currentNow = new Date(nowIso);
    const store = new InMemoryVipStore();
    const sentEmails: EmailMessage[] = [];

    const deps: VipApiDeps = {
      store,
      archiveRepo: new FileSystemArchiveRepository(archiveDir),
      sessionSecret: TEST_SECRET,
      clock: { now: () => currentNow },
      isProduction: false,
      emailSender: {
        async send(message) {
          sentEmails.push(message);
          return { ok: true };
        },
      },
      dnsLookup: async () => ['93.184.216.34'],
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

  it('POST /api/vip/token/rotate requires active Pro auth, stores only SHA-256 hash, returns plaintext once, and immediately invalidates any prior token', async () => {
    const { deps, store, makeCookie, setNow } = createHarness();

    // 1. Unauthenticated -> 401
    const anonRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', { method: 'POST' }),
      deps,
    );
    expect(anonRes.status).toBe(401);

    // 2. Free account -> 403
    await store.upsertAccount({
      email: 'free@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: null,
    });
    const freeRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { Cookie: makeCookie('free@example.com') },
      }),
      deps,
    );
    expect(freeRes.status).toBe(403);

    // 3. Expired pro_annual -> 403
    await store.upsertAccount({
      email: 'expired@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2025-01-01T00:00:00Z',
      expiresAt: '2026-01-01T00:00:00Z',
      apiTokenHash: null,
    });
    const expiredRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { Cookie: makeCookie('expired@example.com') },
      }),
      deps,
    );
    expect(expiredRes.status).toBe(403);

    // 4. Active Pro rotates token -> returns plaintext jomo_pat_..., stores ONLY SHA-256 hash
    await store.upsertAccount({
      email: 'pro@example.com',
      tier: 'pro_lifetime',
      founderNo: 7,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    const proCookie = makeCookie('pro@example.com');
    const firstRotateRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    expect(firstRotateRes.status).toBe(200);
    expect(firstRotateRes.headers.get('cache-control')).toContain('no-store');
    const firstBody = (await firstRotateRes.json()) as {
      ok: boolean;
      token: string;
      tokenPrefix: string;
      rotatedAt: string;
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.token).toMatch(/^jomo_pat_[A-Za-z0-9_-]{24,}$/);
    expect(firstBody.tokenPrefix).toBe(firstBody.token.slice(0, 14));
    expect(firstBody.rotatedAt).toBe('2026-12-17T08:00:00.000Z');

    // Store persists ONLY SHA-256 hash, never plaintext
    const storedAfterFirst = await store.getAccountByEmail('pro@example.com');
    expect(storedAfterFirst?.apiTokenHash).toBe(hashSecretToken(firstBody.token));
    expect(storedAfterFirst?.apiTokenHash).not.toBe(firstBody.token);
    expect(storedAfterFirst?.apiTokenHash).not.toContain('jomo_pat_');

    // Token works immediately as Bearer auth on /api/vip/me
    const meWithFirstToken = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { Authorization: `Bearer ${firstBody.token}` },
      }),
      deps,
    );
    const meBody = (await meWithFirstToken.json()) as VipMeResponse;
    expect(meBody.authenticated).toBe(true);
    expect(meBody.isPro).toBe(true);
    expect(meBody.hasApiToken).toBe(true);

    // 5. Rotating a second time invalidates the first token immediately
    setNow('2026-12-17T09:00:00Z');
    const secondRotateRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    expect(secondRotateRes.status).toBe(200);
    const secondBody = (await secondRotateRes.json()) as { ok: boolean; token: string };
    expect(secondBody.token).toMatch(/^jomo_pat_/);
    expect(secondBody.token).not.toBe(firstBody.token);

    // Old token is rejected immediately
    const meWithOldToken = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { Authorization: `Bearer ${firstBody.token}` },
      }),
      deps,
    );
    const oldMeBody = (await meWithOldToken.json()) as VipMeResponse;
    expect(oldMeBody.authenticated).toBe(false);
    expect(oldMeBody.isPro).toBe(false);

    // New token works
    const meWithNewToken = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/me', {
        headers: { Authorization: `Bearer ${secondBody.token}` },
      }),
      deps,
    );
    const newMeBody = (await meWithNewToken.json()) as VipMeResponse;
    expect(newMeBody.authenticated).toBe(true);
    expect(newMeBody.isPro).toBe(true);
  });

  it('GET /api/export gates on Pro Cookie or Bearer Token and exports markdown, json, and llms.txt with real Native Metrics across single period or full archive', async () => {
    const { deps, store, makeCookie } = createHarness();

    await store.upsertAccount({
      email: 'free@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.upsertAccount({
      email: 'expired@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2025-01-01T00:00:00Z',
      expiresAt: '2026-01-01T00:00:00Z',
      apiTokenHash: hashSecretToken('jomo_pat_expired_user_token_1234'),
    });
    await store.upsertAccount({
      email: 'pro@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-12-01T00:00:00Z',
      apiTokenHash: hashSecretToken('jomo_pat_active_pro_token_123456'),
    });

    // Unauthenticated -> 401
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/export?format=markdown&section=all&period=2026-12'),
          deps,
        )
      ).status,
    ).toBe(401);

    // Free cookie -> 403
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/export?format=json&section=open-source&period=2026-12', {
            headers: { Cookie: makeCookie('free@example.com') },
          }),
          deps,
        )
      ).status,
    ).toBe(403);

    // Expired Pro Bearer -> 403
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/export?format=llms&section=all&period=2026-12', {
            headers: { Authorization: 'Bearer jomo_pat_expired_user_token_1234' },
          }),
          deps,
        )
      ).status,
    ).toBe(403);

    // Invalid params -> 400
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/export?format=xml&section=all&period=2026-12', {
            headers: { Cookie: makeCookie('pro@example.com') },
          }),
          deps,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/export?format=markdown&section=releases&period=2026-12', {
            headers: { Cookie: makeCookie('pro@example.com') },
          }),
          deps,
        )
      ).status,
    ).toBe(400);

    // 1. Markdown export via Pro Cookie (single section, current month)
    const mdRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/export?format=markdown&section=open-source&period=2026-12', {
        headers: { Cookie: makeCookie('pro@example.com') },
      }),
      deps,
    );
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get('content-type')).toContain('text/markdown');
    expect(mdRes.headers.get('cache-control')).toContain('no-store');
    const mdText = await mdRes.text();
    expect(mdText).toContain('开源飙升');
    expect(mdText).toContain('DeepSeek FlashMLA');
    expect(mdText).toContain('+12,500★');
    expect(mdText).not.toContain('2612.04192');

    // 2. JSON export via Bearer Token across full archive (2026-12 + 2025-12)
    const jsonRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/export?format=json&section=open-source&period=archive', {
        headers: { Authorization: 'Bearer jomo_pat_active_pro_token_123456' },
      }),
      deps,
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('content-type')).toContain('application/json');
    const jsonBody = (await jsonRes.json()) as {
      period: string;
      section: string;
      total_signals: number;
      months: Array<{ period: string; count: number }>;
      signals: Array<{ id: string; edition_period: string; primary_metric: { delta_month: number } }>;
    };
    expect(jsonBody.period).toBe('archive');
    expect(jsonBody.section).toBe('open-source');
    expect(jsonBody.total_signals).toBe(2);
    expect(jsonBody.months.map((m) => m.period)).toEqual(['2026-12', '2025-12']);
    expect(jsonBody.signals.map((s) => s.id)).toEqual([
      'repo:deepseek-ai/flash-mla',
      'repo:legacy-lab/vllm-lite',
    ]);
    expect(jsonBody.signals[0]!.primary_metric.delta_month).toBe(12500);

    // 3. llms.txt export via Bearer Token (all sections, full archive)
    const llmsRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/export?format=llms&section=all&period=archive', {
        headers: { Authorization: 'Bearer jomo_pat_active_pro_token_123456' },
      }),
      deps,
    );
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers.get('content-type')).toContain('text/plain');
    const llmsText = await llmsRes.text();
    expect(llmsText).toContain('# JOMO AI');
    expect(llmsText).toContain('repo:deepseek-ai/flash-mla');
    expect(llmsText).toContain('https://arxiv.org/abs/2612.04192');
    expect(llmsText).toContain('+420▲');
    expect(llmsText).toContain('vLLM-Lite');
    expect(llmsText).toContain('+5,000★');
  });

  it('GET /api/rss serves valid XML-escaped RSS 2.0 for Pro query token, Bearer token, or Cookie, filters by section, and rejects invalid/rotated/free/expired callers', async () => {
    const { deps, store, makeCookie } = createHarness();

    await store.upsertAccount({
      email: 'free@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: hashSecretToken('jomo_pat_free_user_rss_token_0001'),
    });
    await store.upsertAccount({
      email: 'pro@example.com',
      tier: 'pro_lifetime',
      founderNo: 12,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    const proCookie = makeCookie('pro@example.com');

    // Rotate to mint a real personal token
    const rotate1 = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    const { token: pat1 } = (await rotate1.json()) as { token: string };

    // Unauthenticated -> 401
    expect(
      (await handleVipApiRequest(new Request('https://jomo.dev/api/rss'), deps)).status,
    ).toBe(401);

    // Invalid query token -> 401
    expect(
      (await handleVipApiRequest(new Request('https://jomo.dev/api/rss?token=jomo_pat_bogus'), deps))
        .status,
    ).toBe(401);

    // Free user token -> 403
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/rss?token=jomo_pat_free_user_rss_token_0001'),
          deps,
        )
      ).status,
    ).toBe(403);

    // Valid ?token=<pat> -> 200 valid RSS 2.0 XML with escaped special characters (&, <, >)
    const rssByQuery = await handleVipApiRequest(
      new Request(`https://jomo.dev/api/rss?token=${encodeURIComponent(pat1)}`),
      deps,
    );
    expect(rssByQuery.status).toBe(200);
    expect(rssByQuery.headers.get('content-type')).toContain('application/rss+xml');
    expect(rssByQuery.headers.get('cache-control')).toContain('no-store');
    const xml = await rssByQuery.text();
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<rss version="2.0"');
    expect(xml).toContain('<channel>');
    expect(xml).toContain('</rss>');
    // XML escaping check for `& FP8 < 1ms`
    expect(xml).toContain('&amp; FP8 &lt; 1ms');
    expect(xml).not.toContain('& FP8 < 1ms');
    expect(xml).toContain('<guid isPermaLink="false">2026-12:repo:deepseek-ai/flash-mla</guid>');
    expect(xml).toContain('+12,500★');
    expect(xml).toContain('https://arxiv.org/abs/2612.04192');

    // Section filter via Authorization Bearer
    const rssFiltered = await handleVipApiRequest(
      new Request('https://jomo.dev/api/rss?section=papers', {
        headers: { Authorization: `Bearer ${pat1}` },
      }),
      deps,
    );
    expect(rssFiltered.status).toBe(200);
    const papersXml = await rssFiltered.text();
    expect(papersXml).toContain('2612.04192');
    expect(papersXml).not.toContain('flash-mla');

    // Pro Cookie also works
    const rssByCookie = await handleVipApiRequest(
      new Request('https://jomo.dev/api/rss?section=open-source', {
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    expect(rssByCookie.status).toBe(200);

    // After rotating token, old ?token=<pat1> immediately returns 401
    await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/token/rotate', {
        method: 'POST',
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    const staleRss = await handleVipApiRequest(
      new Request(`https://jomo.dev/api/rss?token=${encodeURIComponent(pat1)}`),
      deps,
    );
    expect(staleRss.status).toBe(401);
  });

  it('POST /api/mcp provides read-only JSON-RPC 2.0 initialize, tools/list, and tools/call gated strictly by Pro Bearer Token or Pro Cookie', async () => {
    const { deps, store, makeCookie } = createHarness();

    await store.upsertAccount({
      email: 'free@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: hashSecretToken('jomo_pat_free_mcp_token_000001'),
    });
    await store.upsertAccount({
      email: 'pro@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-12-01T00:00:00Z',
      apiTokenHash: hashSecretToken('jomo_pat_pro_mcp_token_000001'),
    });

    const mcpPost = (body: unknown, headers: Record<string, string> = {}) =>
      handleVipApiRequest(
        new Request('https://jomo.dev/api/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        }),
        deps,
      );

    // Unauthenticated -> 401
    expect((await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize' })).status).toBe(401);

    // Free Bearer -> 403
    expect(
      (
        await mcpPost(
          { jsonrpc: '2.0', id: 1, method: 'initialize' },
          { Authorization: 'Bearer jomo_pat_free_mcp_token_000001' },
        )
      ).status,
    ).toBe(403);

    const proBearer = { Authorization: 'Bearer jomo_pat_pro_mcp_token_000001' };

    // 1. initialize
    const initRes = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test-client', version: '1.0' } },
      },
      proBearer,
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: unknown } };
    };
    expect(initJson.jsonrpc).toBe('2.0');
    expect(initJson.id).toBe(1);
    expect(initJson.result.serverInfo.name).toBe('jomo-ai-mcp');
    expect(initJson.result.capabilities.tools).toBeDefined();

    // 2. tools/list (strictly read-only tools)
    const listRes = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, proBearer);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };
    };
    const toolNames = listJson.result.tools.map((t) => t.name);
    expect(toolNames).toContain('query_signals');
    expect(toolNames).toContain('list_editions');
    for (const tool of listJson.result.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }

    // 3. tools/call query_signals across full archive with query & tag filters
    const callRes = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'query_signals',
          arguments: {
            section: 'open-source',
            period: 'archive',
            query: 'vllm',
            tag: '本地与端侧部署',
            limit: 10,
          },
        },
      },
      proBearer,
    );
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as {
      result: {
        content: Array<{ type: string; text: string }>;
        structuredContent: {
          total_matched: number;
          periods_searched: string[];
          signals: Array<{ id: string; edition_period: string; metric_main: string }>;
        };
      };
    };
    expect(callJson.result.content[0]?.type).toBe('text');
    expect(callJson.result.structuredContent.total_matched).toBe(1);
    expect(callJson.result.structuredContent.periods_searched).toEqual(['2026-12', '2025-12']);
    expect(callJson.result.structuredContent.signals[0]?.id).toBe('repo:legacy-lab/vllm-lite');
    expect(callJson.result.structuredContent.signals[0]?.edition_period).toBe('2025-12');
    expect(callJson.result.structuredContent.signals[0]?.metric_main).toBe('+5,000★');

    // 4. tools/call list_editions via Pro Cookie
    const editionsRes = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_editions', arguments: {} },
      },
      { Cookie: makeCookie('pro@example.com') },
    );
    expect(editionsRes.status).toBe(200);
    const editionsJson = (await editionsRes.json()) as {
      result: {
        structuredContent: { latest_month: string; months: Array<{ period: string }>; sections: Array<{ id: string }> };
      };
    };
    expect(editionsJson.result.structuredContent.latest_month).toBe('2026-12');
    expect(editionsJson.result.structuredContent.months.map((m) => m.period)).toEqual([
      '2026-12',
      '2025-12',
    ]);
    expect(editionsJson.result.structuredContent.sections).toHaveLength(8);

    // 5. Unknown method returns JSON-RPC -32601 error
    const unknownMethodRes = await mcpPost(
      { jsonrpc: '2.0', id: 5, method: 'tools/delete_everything' },
      proBearer,
    );
    expect(unknownMethodRes.status).toBe(200);
    const unknownMethodJson = (await unknownMethodRes.json()) as { error: { code: number } };
    expect(unknownMethodJson.error.code).toBe(-32601);
  });

  it('GET/PUT /api/vip/alerts & POST /api/vip/alerts/test enforce Pro auth, strict SSRF guard, and deliver channel-specific Feishu/WeCom/DingTalk/Email test alerts', async () => {
    const webhookCalls: Array<{ url: string; body: Record<string, unknown>; redirect?: RequestRedirect }> = [];
    let failNextWebhook = false;

    const { deps, store, sentEmails, makeCookie } = createHarness('2026-12-17T08:00:00Z', {
      webhookFetch: async (url, init) => {
        webhookCalls.push({
          url,
          body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>,
          redirect: init.redirect,
        });
        if (failNextWebhook) {
          failNextWebhook = false;
          return new Response('Upstream error', { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    await store.upsertAccount({
      email: 'free@example.com',
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.upsertAccount({
      email: 'pro@example.com',
      tier: 'pro_lifetime',
      founderNo: 3,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });

    const proCookie = makeCookie('pro@example.com');

    // Unauthenticated -> 401, Free -> 403
    expect(
      (await handleVipApiRequest(new Request('https://jomo.dev/api/vip/alerts'), deps)).status,
    ).toBe(401);
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/vip/alerts', {
            headers: { Cookie: makeCookie('free@example.com') },
          }),
          deps,
        )
      ).status,
    ).toBe(403);

    // Strict SSRF rejection matrix on PUT /api/vip/alerts & POST /api/vip/alerts/test
    const forbiddenTargets = [
      'http://open.feishu.cn/open-apis/bot/v2/hook/abc', // non-HTTPS
      'https://localhost/hook',
      'https://sub.localhost/hook',
      'https://127.0.0.1/hook',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://10.0.0.8/hook',
      'https://172.16.0.1/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://0.0.0.0/hook',
      'https://8.8.8.8/hook', // raw IP literal
      'https://2130706433/hook', // decimal IPv4 literal
      'https://0x7f000001/hook', // hex IPv4 literal
      'https://metadata.google.internal/computeMetadata/v1',
      'https://intranet/hook', // single-label internal host
      'https://user:pass@open.feishu.cn/hook', // embedded credentials
      'ftp://open.feishu.cn/hook',
    ];

    for (const badUrl of forbiddenTargets) {
      const putBad = await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/alerts', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: proCookie },
          body: JSON.stringify({
            enabled: true,
            channel: 'feishu',
            target: badUrl,
            sections: ['open-source'],
          }),
        }),
        deps,
      );
      expect(putBad.status, `Expected SSRF guard to reject ${badUrl}`).toBe(400);

      const testBad = await handleVipApiRequest(
        new Request('https://jomo.dev/api/vip/alerts/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: proCookie },
          body: JSON.stringify({
            channel: 'feishu',
            target: badUrl,
          }),
        }),
        deps,
      );
      expect(testBad.status, `Expected test endpoint SSRF guard to reject ${badUrl}`).toBe(400);
    }
    // Zero outbound requests attempted for blocked SSRF URLs
    expect(webhookCalls).toHaveLength(0);

    // Save valid Feishu webhook subscription via PUT -> read back via GET
    const putFeishu = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: proCookie },
        body: JSON.stringify({
          enabled: true,
          channel: 'feishu',
          target: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-123',
          sections: ['open-source', 'papers'],
        }),
      }),
      deps,
    );
    expect(putFeishu.status).toBe(200);

    const getAlerts = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts', {
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    expect(getAlerts.status).toBe(200);
    const getBody = (await getAlerts.json()) as {
      alert: { enabled: boolean; channel: string; target: string; sections: string[] };
      supportedChannels: string[];
    };
    expect(getBody.alert.channel).toBe('feishu');
    expect(getBody.alert.target).toBe('https://open.feishu.cn/open-apis/bot/v2/hook/test-123');
    expect(getBody.alert.sections).toEqual(['open-source', 'papers']);
    expect(getBody.supportedChannels).toEqual(['feishu', 'wecom', 'dingtalk', 'email']);

    // Test saved Feishu webhook (empty body falls back to saved subscription)
    const testFeishu = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    expect(testFeishu.status).toBe(200);
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0]!.url).toBe('https://open.feishu.cn/open-apis/bot/v2/hook/test-123');
    expect(webhookCalls[0]!.redirect).toBe('error');
    expect(webhookCalls[0]!.body.msg_type).toBe('interactive');

    // Test WeCom & DingTalk channel payload formats
    const testWecom = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: proCookie },
        body: JSON.stringify({
          channel: 'wecom',
          target: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
          sections: ['open-source'],
        }),
      }),
      deps,
    );
    expect(testWecom.status).toBe(200);
    expect(webhookCalls[1]!.body.msgtype).toBe('markdown');

    const testDingtalk = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: proCookie },
        body: JSON.stringify({
          channel: 'dingtalk',
          target: 'https://oapi.dingtalk.com/robot/send?access_token=xyz',
          sections: ['papers'],
        }),
      }),
      deps,
    );
    expect(testDingtalk.status).toBe(200);
    expect(webhookCalls[2]!.body.msgtype).toBe('markdown');

    // Test Email channel delivery (self-only recipient)
    const testEmail = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: proCookie },
        body: JSON.stringify({
          channel: 'email',
          target: 'pro@example.com',
          sections: [],
        }),
      }),
      deps,
    );
    expect(testEmail.status).toBe(200);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toBe('pro@example.com');
    expect(sentEmails[0]!.text).toContain('DeepSeek FlashMLA');

    // Upstream webhook HTTP 500 -> returns 502 ALERT_DELIVERY_FAILED
    failNextWebhook = true;
    const failedTest = await handleVipApiRequest(
      new Request('https://jomo.dev/api/vip/alerts/test', {
        method: 'POST',
        headers: { Cookie: proCookie },
      }),
      deps,
    );
    expect(failedTest.status).toBe(502);
  });

  it('POST /api/cron/dispatch-alerts requires ALERT_DISPATCH_SECRET, skips non-Pro/expired accounts, bounds concurrency, and strictly isolates per-subscriber failures/timeouts', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const deliveredUrls: string[] = [];

    const { deps, store, sentEmails } = createHarness('2026-12-17T08:30:00Z', {
      alertDispatchSecret: TEST_ALERT_SECRET,
      alertConcurrency: 2,
      webhookTimeoutMs: 40,
      webhookFetch: async (url) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (url.includes('slow-timeout')) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            return new Response('too late', { status: 200 });
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
          if (url.includes('throw-error')) {
            throw new Error('ECONNRESET peer dropped connection');
          }
          if (url.includes('http-500')) {
            return new Response('Internal Error', { status: 500 });
          }
          deliveredUrls.push(url);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        } finally {
          inFlight -= 1;
        }
      },
    });

    // Missing secret header -> 401
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/cron/dispatch-alerts', { method: 'POST' }),
          deps,
        )
      ).status,
    ).toBe(401);

    // Wrong secret -> 401
    expect(
      (
        await handleVipApiRequest(
          new Request('https://jomo.dev/api/cron/dispatch-alerts', {
            method: 'POST',
            headers: { Authorization: 'Bearer wrong-secret' },
          }),
          deps,
        )
      ).status,
    ).toBe(401);

    // Seed accounts & alert subscriptions:
    // 1. Valid Pro Feishu (succeeds)
    await store.upsertAccount({
      email: 'ok-feishu@example.com',
      tier: 'pro_lifetime',
      founderNo: 1,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'ok-feishu@example.com',
      enabled: true,
      channel: 'feishu',
      target: 'https://open.feishu.cn/open-apis/bot/v2/hook/ok-1',
      sections: ['open-source'],
      lastDispatchedAt: null,
    });

    // 2. Valid Pro WeCom (throws network error -> isolated)
    await store.upsertAccount({
      email: 'err-wecom@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-12-01T00:00:00Z',
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'err-wecom@example.com',
      enabled: true,
      channel: 'wecom',
      target: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=throw-error',
      sections: [],
      lastDispatchedAt: null,
    });

    // 3. Valid Pro DingTalk (times out -> isolated)
    await store.upsertAccount({
      email: 'timeout-ding@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-12-01T00:00:00Z',
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'timeout-ding@example.com',
      enabled: true,
      channel: 'dingtalk',
      target: 'https://oapi.dingtalk.com/robot/send?access_token=slow-timeout',
      sections: [],
      lastDispatchedAt: null,
    });

    // 4. Valid Pro DingTalk (succeeds)
    await store.upsertAccount({
      email: 'ok-ding@example.com',
      tier: 'pro_lifetime',
      founderNo: 2,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'ok-ding@example.com',
      enabled: true,
      channel: 'dingtalk',
      target: 'https://oapi.dingtalk.com/robot/send?access_token=ok-2',
      sections: ['papers'],
      lastDispatchedAt: null,
    });

    // 5. Valid Pro Email (succeeds)
    await store.upsertAccount({
      email: 'ok-email@example.com',
      tier: 'pro_lifetime',
      founderNo: 3,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'ok-email@example.com',
      enabled: true,
      channel: 'email',
      target: 'ok-email@example.com',
      sections: [],
      lastDispatchedAt: null,
    });

    // 6. Expired Pro (must be skipped, never called)
    await store.upsertAccount({
      email: 'expired-pro@example.com',
      tier: 'pro_annual',
      founderNo: null,
      activatedAt: '2025-01-01T00:00:00Z',
      expiresAt: '2026-01-01T00:00:00Z',
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'expired-pro@example.com',
      enabled: true,
      channel: 'feishu',
      target: 'https://open.feishu.cn/open-apis/bot/v2/hook/expired-should-not-fire',
      sections: [],
      lastDispatchedAt: null,
    });

    // 7. Disabled Pro subscription (not returned by listEnabledAlertSubscriptions)
    await store.upsertAccount({
      email: 'disabled-pro@example.com',
      tier: 'pro_lifetime',
      founderNo: 4,
      activatedAt: '2026-12-01T00:00:00Z',
      expiresAt: null,
      apiTokenHash: null,
    });
    await store.upsertAlertSubscription({
      email: 'disabled-pro@example.com',
      enabled: false,
      channel: 'feishu',
      target: 'https://open.feishu.cn/open-apis/bot/v2/hook/disabled-should-not-fire',
      sections: [],
      lastDispatchedAt: null,
    });

    const dispatchRes = await handleVipApiRequest(
      new Request('https://jomo.dev/api/cron/dispatch-alerts', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_ALERT_SECRET}` },
      }),
      deps,
    );

    expect(dispatchRes.status).toBe(200);
    const summary = (await dispatchRes.json()) as {
      ok: boolean;
      period: string;
      dispatched: number;
      failed: number;
      skipped: number;
      errors: Array<{ email: string; channel: string; error: string }>;
    };

    expect(summary.ok).toBe(true);
    expect(summary.period).toBe('2026-12');
    expect(summary.dispatched).toBe(3); // ok-feishu, ok-ding, ok-email
    expect(summary.failed).toBe(2); // err-wecom, timeout-ding
    expect(summary.skipped).toBe(1); // expired-pro
    expect(summary.errors).toHaveLength(2);
    expect(maxInFlight).toBeLessThanOrEqual(2);

    expect(deliveredUrls).toEqual(
      expect.arrayContaining([
        'https://open.feishu.cn/open-apis/bot/v2/hook/ok-1',
        'https://oapi.dingtalk.com/robot/send?access_token=ok-2',
      ]),
    );
    expect(deliveredUrls.join(' ')).not.toContain('expired-should-not-fire');
    expect(deliveredUrls.join(' ')).not.toContain('disabled-should-not-fire');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toBe('ok-email@example.com');

    // lastDispatchedAt updated ONLY for successful dispatches
    expect((await store.getAlertSubscription('ok-feishu@example.com'))?.lastDispatchedAt).toBe(
      '2026-12-17T08:30:00.000Z',
    );
    expect((await store.getAlertSubscription('err-wecom@example.com'))?.lastDispatchedAt).toBeNull();
    expect((await store.getAlertSubscription('expired-pro@example.com'))?.lastDispatchedAt).toBeNull();
  });
});
