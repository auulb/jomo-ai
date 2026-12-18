import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FORBIDDEN_EXTERNAL_DOMAINS,
  validateEdition,
  validateEditionIndex,
} from '@shared/index';
import { githubTrendingAdapter } from '@pipeline/adapters/github-trending';
import { runPipeline } from '@pipeline/run-pipeline';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const ASTRO_BIN = path.join(ROOT_DIR, 'node_modules/.bin/astro');
const RAW_TRENDING_HTML = fs.readFileSync(
  path.join(ROOT_DIR, 'fixtures/raw/github-trending-daily.html'),
  'utf-8',
);

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe('Seam 2a: Real Astro SSG build & zero-external-assets guardrail', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds with fallback fixtures when data/ is absent, prerenders Monthly Edition into HTML, copies same-origin editions JSON, and contains zero forbidden external asset domains', () => {
    const outDir = makeTempDir('jomo-dist-fallback-');

    execFileSync(ASTRO_BIN, ['build', '--outDir', outDir], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JOMO_DATA_DIR: path.join(outDir, 'nonexistent-data-dir'),
      },
      stdio: 'pipe',
    });

    const indexHtmlPath = path.join(outDir, 'index.html');
    expect(fs.existsSync(indexHtmlPath)).toBe(true);
    const html = fs.readFileSync(indexHtmlPath, 'utf-8');

    // Pure JOMO <title> and inline SVG data-URI Favicon in <head>
    const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
    expect(headMatch).toBeTruthy();
    const headHtml = headMatch![1]!;
    expect(headHtml).toMatch(/<title>JOMO<\/title>/);
    expect(headHtml).toMatch(
      /<link[^>]+rel="icon"[^>]+type="image\/svg\+xml"[^>]+href="data:image\/svg\+xml,/i,
    );
    expect(headHtml).toContain("localStorage.getItem('jomo-theme')");
    expect(headHtml).toContain('prefers-color-scheme: dark');

    // Prerendered inline SVG JomoLogo + pure JOMO brand + dsh.so horizontal nav (发现 + 8 concise Sections)
    expect(html).toContain('data-brand-logo="jomo"');
    expect(html).toContain('<svg');
    expect(html).toContain('主栏目导航');
    for (const label of [
      '发现',
      '开源飙升',
      '大模型评测',
      '前沿论文',
      'Agent/Skill',
      '空间与数据集',
      'YouTube / 博客',
      '社区',
      '风向标',
    ]) {
      expect(html).toContain(label);
    }

    // Prerendered readable Monthly Edition content without executing JS (KPI bar moved exclusively to last tab 风向标)
    expect(html).toContain('claude-agent-sandbox：零配置轻量级 Coding Agent 微虚拟机沙盒');
    expect(html).toContain('提供 120ms 冷启动的本地隔离运行环境');
    expect(html).not.toContain('kpi-grid');
    expect(html).not.toContain('当期收录去重');
    expect(html).not.toContain('proto-switcher');
    // Variant A + G2 Liquid Gold VIP touchpoints prerendered cleanly without prototype switcher or countdown banners
    expect(html).toContain('vip-cta-gold--g2');
    expect(html).toContain('获取 Pro');
    expect(html).toContain('vip-nav-login');
    expect(html).toContain('登录');
    expect(html).toContain('vip-discover-promo');
    expect(html).toContain('JOMO PRO');
    expect(html).not.toContain('vip-cta-gold--g1');
    expect(html).not.toContain('vip-cta-gold--g3');
    expect(html).not.toContain('倒计时');
    // Respects /jomo-ai base path
    expect(html).toContain('/jomo-ai/');

    // Complete denoising: zero deprecated slogan, topbar GitHub CTA, footer, left rail, mobile strip, section jump strip, retired releases/old section names, or JOMO Score / Daily copy
    for (const removed of [
      '工具链发版',
      '博主与官方工程',
      '硬核社区热议',
      '错过AI不焦虑',
      '$0/月静态追踪',
      '高校校园网 IPv6 直连更佳',
      'GitHub 仓库',
      'https://github.com/auulb/jomo-ai',
      '<footer',
      'site-footer',
      'vb-rail',
      '栏目与来源站点导航',
      'vb-mobile-sections',
      '移动端栏目切换',
      'vb-source-strip',
      '本栏数据源直达',
      '全部飙升总榜',
      '本月增长榜',
      '今日新增',
      '97 / 100',
      'JOMO 分',
      'JOMO Score',
      'JOMO 飙升分',
      'vb-score-bar-track',
      'period-picker',
      'period-select',
      '选择历史自然月',
      'href="https://github.com/trending"',
      'href="https://modelscope.cn/models"',
      'href="https://huggingface.co/papers"',
      'href="https://pypistats.org/"',
      'href="https://www.npmjs.com/"',
    ]) {
      expect(html, `Deprecated text/markup "${removed}" must not appear in built HTML`).not.toContain(
        removed,
      );
    }

    // Prerendered minimalist dsh.so 发现 Hero + frameless 3-column per-website Top 5 overview (zero mixed cross-platform list)
    expect(html).toContain('全局检索');
    expect(html).toContain('dsh-hero');
    expect(html).toContain('发现本月值得精读的');
    expect(html).toContain('dsh-hero-search');
    expect(html).toContain('discover-grid');
    expect(html).toContain('discover-col');
    expect(html).toContain('全部');
    expect(html).toContain('GitHub Trending');
    expect(html).toContain('HF Daily Papers');
    expect(html).toContain('AlphaXiv');
    expect(html).toContain('72,100★');
    expect(html).toContain('上榜 1 天');
    expect(html).not.toContain('vb-list-row');

    // Same-origin static monthly-only editions JSON assets copied into output (zero daily directory)
    const editionsIndexPath = path.join(outDir, 'editions/index.json');
    const monthlyEditionPath = path.join(outDir, 'editions/monthly/2026-12.json');
    const frozenMonthlyPath = path.join(outDir, 'editions/monthly/2026-11.json');
    expect(fs.existsSync(editionsIndexPath)).toBe(true);
    expect(fs.existsSync(monthlyEditionPath)).toBe(true);
    expect(fs.existsSync(frozenMonthlyPath)).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'editions/daily'))).toBe(false);

    expect(validateEditionIndex(JSON.parse(fs.readFileSync(editionsIndexPath, 'utf-8'))).ok).toBe(
      true,
    );
    expect(validateEdition(JSON.parse(fs.readFileSync(monthlyEditionPath, 'utf-8'))).ok).toBe(true);
    expect(validateEdition(JSON.parse(fs.readFileSync(frozenMonthlyPath, 'utf-8'))).ok).toBe(true);

    // Responsive breakpoints (1240px drawer + 960px layout + horizontal-scroll top-nav) compiled into built CSS
    const cssFiles = walkFiles(outDir).filter((f) => /\.css$/i.test(f));
    expect(cssFiles.length).toBeGreaterThan(0);
    const allCss = cssFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');
    expect(allCss).toMatch(/max-width:\s*1320px/);
    expect(allCss).toMatch(/max-width:\s*1240px/);
    expect(allCss).toMatch(/max-width:\s*960px/);
    expect(allCss).toContain('is-drawer-open');
    expect(allCss).toContain('top-nav');
    expect(allCss).toContain('--grid-line-major');
    expect(allCss).toContain('120px 120px');
    expect(allCss).toContain('24px 24px');
    expect(allCss).toContain('dsh-hero');
    expect(allCss).toContain('discover-grid');
    expect(allCss).toContain('discover-col');
    expect(allCss).toContain('vb-source-pills');
    expect(allCss).toContain('vb-source-group');
    expect(allCss).toContain('date-tabs');
    expect(allCss).toContain('archive-anchor-bar');
    expect(allCss).toContain('archive-month-group');
    expect(allCss).toContain('vip-cta-gold--g2');
    expect(allCss).toContain('is-sweeping');
    expect(allCss).toContain('vip-discover-promo');
    expect(allCss).toContain('vip-gate-a-card');
    expect(allCss).toContain('vip-modal');
    expect(allCss).toContain('vip-drawer-b');
    // G2 Liquid Gold must NOT run distracting infinite animations at rest
    expect(allCss).not.toMatch(/jomo-liquid-gold-flow[^;]*infinite/);
    expect(allCss).not.toMatch(/jomo-liquid-sheen[^;]*infinite/);
    expect(allCss).not.toContain('proto-switcher');
    expect(allCss).not.toContain('vip-cta-gold--g1');
    expect(allCss).not.toContain('vip-cta-gold--g3');
    expect(allCss).not.toContain('period-picker');
    expect(allCss).not.toContain('period-select');
    expect(allCss).not.toContain('vb-rail');
    expect(allCss).not.toContain('vb-mobile-sections');
    expect(allCss).not.toContain('site-footer');
    expect(allCss).not.toContain('错过AI不焦虑');

    // Strictly scan ALL HTML/CSS/JS build artifacts for zero forbidden external domains and zero deprecated brand copy
    const assetFiles = walkFiles(outDir).filter((f) => /\.(html|css|js|mjs)$/i.test(f));
    expect(assetFiles.length).toBeGreaterThan(0);

    for (const filePath of assetFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      for (const domain of FORBIDDEN_EXTERNAL_DOMAINS) {
        expect(
          content,
          `Forbidden external asset domain "${domain}" found in ${path.relative(outDir, filePath)}`,
        ).not.toContain(domain);
      }
      expect(
        content,
        `Deprecated slogan found in ${path.relative(outDir, filePath)}`,
      ).not.toContain('错过AI不焦虑');
    }
  });

  it('builds end-to-end from pipeline-generated GitHub Trending data into static SSG HTML', async () => {
    const dataDir = makeTempDir('jomo-e2e-data-');
    const outDir = makeTempDir('jomo-e2e-dist-');

    const pipelineResult = await runPipeline({
      dataDir,
      configDir: path.join(ROOT_DIR, 'config'),
      httpClient: {
        async request() {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: RAW_TRENDING_HTML,
          };
        },
      },
      clock: { now: () => new Date('2026-12-17T06:17:00+08:00') },
      adapters: [githubTrendingAdapter],
      env: {},
    });
    expect(pipelineResult.aborted).toBe(false);

    execFileSync(ASTRO_BIN, ['build', '--outDir', outDir], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JOMO_DATA_DIR: dataDir,
      },
      stdio: 'pipe',
    });

    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf-8');
    expect(html).toContain('anthropics/claude-agent-sandbox');
    expect(html).toContain('deepseek-ai/flash-mla-v3');
    expect(html).not.toContain('example-org/recipe-manager');

    const builtMonthly = JSON.parse(
      fs.readFileSync(path.join(outDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    );
    expect(builtMonthly.signals).toHaveLength(5);
  });

  it('supports JOMO_SITE_BASE=/ and JOMO_SITE_URL for root-domain Cloudflare Pages / EdgeOne Pages mirrors with zero double slashes and zero /jomo-ai/ asset paths', () => {
    const outDir = makeTempDir('jomo-dist-root-base-');

    execFileSync(ASTRO_BIN, ['build', '--outDir', outDir], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JOMO_DATA_DIR: path.join(outDir, 'nonexistent-data-dir'),
        JOMO_SITE_BASE: '/',
        JOMO_SITE_URL: 'https://jomo-mirror.example.com',
      },
      stdio: 'pipe',
    });

    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf-8');
    // Must not hardcode /jomo-ai/ in brand href, CSS/JS asset links, or同源路径
    expect(html).not.toContain('href="/jomo-ai/');
    expect(html).not.toContain('src="/jomo-ai/');
    expect(html).not.toContain('/jomo-ai/editions/');
    // Must not produce double slashes
    expect(html).not.toContain('//editions/');
    expect(html).not.toContain('href="//"');
    expect(html).toContain('class="brand" href="/"');
    expect(fs.existsSync(path.join(outDir, 'editions/index.json'))).toBe(true);

    // deploy-pages.yml rebuilds with JOMO_SITE_BASE=/ before mirror deploys
    const deployYml = fs.readFileSync(
      path.join(ROOT_DIR, '.github/workflows/deploy-pages.yml'),
      'utf-8',
    );
    expect(deployYml).toContain('JOMO_SITE_BASE=/');
  });

  it('tolerantly strips legacy releases signals and section_counts when building against a pre-8-section JOMO_DATA_DIR snapshot', () => {
    const legacyDataDir = makeTempDir('jomo-legacy-data-');
    const outDir = makeTempDir('jomo-legacy-dist-');
    fs.mkdirSync(path.join(legacyDataDir, 'editions/monthly'), { recursive: true });

    const cleanIndex = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/index.json'), 'utf-8'),
    );
    const cleanMonthly = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-12.json'), 'utf-8'),
    );

    // Inject legacy releases entries into index.json and 2026-12.json
    cleanIndex.months[0].section_counts.releases = 1;
    cleanIndex.source_health.push({
      source_id: 'github_releases',
      name: 'GitHub Releases',
      section: 'releases',
      ok: true,
      item_count: 1,
      latency_ms: 120,
      checked_at: '2026-12-17T06:18:10+08:00',
      consecutive_failures: 0,
    });
    cleanMonthly.meta.stats.section_counts.releases = 1;
    cleanMonthly.signals.push({
      id: 'release:vllm-project/vllm@v0.9.2',
      section: 'releases',
      title_en: 'vllm-project/vllm v0.9.2 — Legacy release',
      title_zh: 'vLLM v0.9.2 旧版发版条目',
      summary_zh: '旧数据中残留的发版信号。',
      tags: ['推理优化'],
      translation_status: 'llm_ok',
      url: 'https://github.com/vllm-project/vllm/releases/tag/v0.9.2',
      published_at: '2026-12-16T12:00:00Z',
      first_seen_at: '2026-12-16',
      last_seen_at: '2026-12-17',
      primary_metric: {
        source: 'GitHub Releases',
        source_id: 'github_releases',
        kind: 'release',
        baseline: 0,
        current: 1,
        delta_24h: 1,
        delta_month: 1,
        delta_kind: 'event',
        unit_label: '版本',
        badge: 'v0.9.2',
      },
      sources: {
        github_releases: {
          label: 'GitHub Releases',
          value: 'v0.9.2',
          url: 'https://github.com/vllm-project/vllm/releases/tag/v0.9.2',
        },
      },
      co_sources: [],
      related_ids: [],
      is_newborn_month: true,
    });

    fs.writeFileSync(path.join(legacyDataDir, 'editions/index.json'), JSON.stringify(cleanIndex));
    fs.writeFileSync(
      path.join(legacyDataDir, 'editions/monthly/2026-12.json'),
      JSON.stringify(cleanMonthly),
    );

    execFileSync(ASTRO_BIN, ['build', '--outDir', outDir], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JOMO_DATA_DIR: legacyDataDir,
      },
      stdio: 'pipe',
    });

    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf-8');
    expect(html).toContain('YouTube / 博客');
    expect(html).not.toContain('工具链发版');
    expect(html).not.toContain('vLLM v0.9.2 旧版发版条目');
  });

  it('publishes ONLY index.json, latest_month, and prev_month into public dist/editions/ and omits older historical archives (2025-12..2026-10)', () => {
    const multiMonthDataDir = makeTempDir('jomo-tiered-data-');
    const outDir = makeTempDir('jomo-tiered-dist-');
    fs.mkdirSync(path.join(multiMonthDataDir, 'editions/monthly'), { recursive: true });

    const baseIndex = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/index.json'), 'utf-8'),
    );
    const dec2026 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-12.json'), 'utf-8'),
    );
    const nov2026 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-11.json'), 'utf-8'),
    );

    // Add older historical months (2026-10 and 2025-12) that MUST stay private
    const oct2026 = { ...nov2026, period: '2026-10' };
    const dec2025 = { ...nov2026, period: '2025-12' };
    baseIndex.months.push(
      {
        ...baseIndex.months[1],
        period: '2026-10',
        label: '2026 年 10 月',
        path: 'editions/monthly/2026-10.json',
      },
      {
        ...baseIndex.months[1],
        period: '2025-12',
        label: '2025 年 12 月',
        path: 'editions/monthly/2025-12.json',
      },
    );

    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/index.json'),
      JSON.stringify(baseIndex),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-12.json'),
      JSON.stringify(dec2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-11.json'),
      JSON.stringify(nov2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-10.json'),
      JSON.stringify(oct2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2025-12.json'),
      JSON.stringify(dec2025),
    );

    execFileSync(ASTRO_BIN, ['build', '--outDir', outDir], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JOMO_DATA_DIR: multiMonthDataDir,
      },
      stdio: 'pipe',
    });

    // Public static output MUST contain ONLY index.json, latest (2026-12), and prev (2026-11)
    expect(fs.existsSync(path.join(outDir, 'editions/index.json'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'editions/monthly/2026-12.json'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'editions/monthly/2026-11.json'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'editions/monthly/2026-10.json'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'editions/monthly/2025-12.json'))).toBe(false);

    const emittedMonthlyFiles = fs.readdirSync(path.join(outDir, 'editions/monthly')).sort();
    expect(emittedMonthlyFiles).toEqual(['2026-11.json', '2026-12.json']);
  });

  it('builds Vercel hybrid output with public-only .vercel/output/static/editions, private server archives bundled inside _render.func, and zero forbidden external domains', () => {
    const multiMonthDataDir = makeTempDir('jomo-vercel-data-');
    fs.mkdirSync(path.join(multiMonthDataDir, 'editions/monthly'), { recursive: true });

    const baseIndex = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/index.json'), 'utf-8'),
    );
    const dec2026 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-12.json'), 'utf-8'),
    );
    const nov2026 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-11.json'), 'utf-8'),
    );

    baseIndex.months.push(
      {
        ...baseIndex.months[1],
        period: '2026-10',
        label: '2026 年 10 月',
        path: 'editions/monthly/2026-10.json',
      },
      {
        ...baseIndex.months[1],
        period: '2025-12',
        label: '2025 年 12 月',
        path: 'editions/monthly/2025-12.json',
      },
    );

    fs.writeFileSync(path.join(multiMonthDataDir, 'editions/index.json'), JSON.stringify(baseIndex));
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-12.json'),
      JSON.stringify(dec2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-11.json'),
      JSON.stringify(nov2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-10.json'),
      JSON.stringify({ ...nov2026, period: '2026-10' }),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2025-12.json'),
      JSON.stringify({ ...nov2026, period: '2025-12' }),
    );

    const vercelDir = path.join(ROOT_DIR, '.vercel');
    const privateArchiveDir = path.join(ROOT_DIR, '.jomo-private-archives');

    try {
      execFileSync(ASTRO_BIN, ['build'], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          JOMO_DEPLOY_TARGET: 'vercel',
          JOMO_SITE_BASE: '/',
          JOMO_DATA_DIR: multiMonthDataDir,
          VERCEL_ENV: 'production',
        },
        stdio: 'pipe',
      });

      const vercelStaticDir = path.join(vercelDir, 'output/static');
      const vercelFuncDir = path.join(vercelDir, 'output/functions/_render.func');

      expect(fs.existsSync(path.join(vercelStaticDir, 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(vercelStaticDir, 'editions/index.json'))).toBe(true);
      expect(fs.readdirSync(path.join(vercelStaticDir, 'editions/monthly')).sort()).toEqual([
        '2026-11.json',
        '2026-12.json',
      ]);

      // Private archive files bundled inside Vercel serverless function (without double-bundling data/ or fixtures/)
      const bundledPrivateDir = path.join(vercelFuncDir, '.jomo-private-archives');
      expect(fs.existsSync(path.join(bundledPrivateDir, 'index.json'))).toBe(true);
      expect(fs.existsSync(path.join(vercelFuncDir, 'data'))).toBe(false);
      expect(fs.existsSync(path.join(vercelFuncDir, 'fixtures'))).toBe(false);
      expect(fs.readdirSync(path.join(bundledPrivateDir, 'monthly')).sort()).toEqual([
        '2025-12.json',
        '2026-10.json',
        '2026-11.json',
        '2026-12.json',
      ]);

      // Vercel config routes /api/* endpoints to _render function AND injects top-level security headers route
      const vercelConfig = fs.readFileSync(path.join(vercelDir, 'output/config.json'), 'utf-8');
      expect(vercelConfig).toContain('/api/vip/me');
      expect(vercelConfig).toContain('/api/vip/redeem');
      expect(vercelConfig).toContain('/api/vip/auth/github/start');
      expect(vercelConfig).toContain('/api/vip/auth/github/callback');
      expect(vercelConfig).toContain('/api/archive/');

      const parsedVercelConfig = JSON.parse(vercelConfig) as {
        routes?: Array<{ src?: string; headers?: Record<string, string>; continue?: boolean }>;
      };
      const topRoute = parsedVercelConfig.routes?.[0];
      expect(topRoute?.continue).toBe(true);
      expect(topRoute?.headers?.['Content-Security-Policy']).toContain("default-src 'self'");
      expect(topRoute?.headers?.['Content-Security-Policy']).toContain("frame-ancestors 'none'");
      expect(topRoute?.headers?.['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
      expect(topRoute?.headers?.['X-Content-Type-Options']).toBe('nosniff');
      expect(topRoute?.headers?.['X-Frame-Options']).toBe('DENY');
      // VERCEL_ENV=production MUST NOT emit X-Robots-Tag
      expect(topRoute?.headers?.['X-Robots-Tag']).toBeUndefined();

      // Zero forbidden external domains in Vercel static output
      const staticAssets = walkFiles(vercelStaticDir).filter((f) =>
        /\.(html|css|js|mjs)$/i.test(f),
      );
      expect(staticAssets.length).toBeGreaterThan(0);
      for (const assetPath of staticAssets) {
        const content = fs.readFileSync(assetPath, 'utf-8');
        for (const domain of FORBIDDEN_EXTERNAL_DOMAINS) {
          expect(content).not.toContain(domain);
        }
      }
    } finally {
      fs.rmSync(vercelDir, { recursive: true, force: true });
      fs.rmSync(privateArchiveDir, { recursive: true, force: true });
    }
  });

  it('ships valid vercel.json and runs scripts/vercel-build.mjs end-to-end with root base, public/private tiering, and zero-external-assets verification', () => {
    const vercelJsonPath = path.join(ROOT_DIR, 'vercel.json');
    expect(fs.existsSync(vercelJsonPath)).toBe(true);
    const vercelConfig = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf-8')) as Record<
      string,
      unknown
    >;
    expect(vercelConfig.framework).toBe('astro');
    expect(vercelConfig.buildCommand).toBe('npm run build:vercel');
    expect(vercelConfig.outputDirectory).toBeUndefined();

    const multiMonthDataDir = makeTempDir('jomo-vercel-script-data-');
    fs.mkdirSync(path.join(multiMonthDataDir, 'editions/monthly'), { recursive: true });

    const baseIndex = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/index.json'), 'utf-8'),
    );
    const dec2026 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-12.json'), 'utf-8'),
    );
    const nov2026 = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'fixtures/editions/monthly/2026-11.json'), 'utf-8'),
    );

    baseIndex.months.push({
      ...baseIndex.months[1],
      period: '2026-10',
      label: '2026 年 10 月',
      path: 'editions/monthly/2026-10.json',
    });

    fs.writeFileSync(path.join(multiMonthDataDir, 'editions/index.json'), JSON.stringify(baseIndex));
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-12.json'),
      JSON.stringify(dec2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-11.json'),
      JSON.stringify(nov2026),
    );
    fs.writeFileSync(
      path.join(multiMonthDataDir, 'editions/monthly/2026-10.json'),
      JSON.stringify({ ...nov2026, period: '2026-10' }),
    );

    const vercelDir = path.join(ROOT_DIR, '.vercel');
    const privateArchiveDir = path.join(ROOT_DIR, '.jomo-private-archives');

    try {
      const output = execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts/vercel-build.mjs')], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          JOMO_DATA_DIR: multiMonthDataDir,
        },
        encoding: 'utf-8',
      });

      expect(output).toContain('[zero-external-assets] PASS');

      const vercelStaticDir = path.join(vercelDir, 'output/static');
      const vercelFuncDir = path.join(vercelDir, 'output/functions/_render.func');
      expect(fs.readdirSync(path.join(vercelStaticDir, 'editions/monthly')).sort()).toEqual([
        '2026-11.json',
        '2026-12.json',
      ]);
      expect(
        fs.readdirSync(path.join(vercelFuncDir, '.jomo-private-archives/monthly')).sort(),
      ).toEqual(['2026-10.json', '2026-11.json', '2026-12.json']);

      // All 4 static legal pages are prerendered under .vercel/output/static with root base links
      for (const slug of ['terms', 'privacy', 'vip', 'disclaimer']) {
        const legalPath = path.join(vercelStaticDir, 'legal', slug, 'index.html');
        expect(fs.existsSync(legalPath), `Missing Vercel legal page /legal/${slug}`).toBe(true);
        const legalHtml = fs.readFileSync(legalPath, 'utf-8');
        expect(legalHtml).toContain('href="/legal/terms"');
        expect(legalHtml).toContain('href="/legal/privacy"');
        expect(legalHtml).toContain('href="/legal/vip"');
        expect(legalHtml).toContain('href="/legal/disclaimer"');
        expect(legalHtml).not.toMatch(/href="https?:\/\//i);
      }
    } finally {
      fs.rmSync(vercelDir, { recursive: true, force: true });
      fs.rmSync(privateArchiveDir, { recursive: true, force: true });
    }
  });

  it('builds 4 zero-external-link legal pages with JOMO_CONTACT_EMAIL & default fallback, required disclosures, security headers in vercel.json, WCAG CSS, and preview noindex meta', () => {
    // 1. Verify vercel.json security headers
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf-8'),
    ) as {
      headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };
    const catchAllRule = vercelConfig.headers?.find((rule) => rule.source === '/(.*)');
    expect(catchAllRule).toBeTruthy();
    const headerMap = new Map(
      (catchAllRule?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(headerMap.get('content-security-policy')).toContain("default-src 'self'");
    expect(headerMap.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(headerMap.get('content-security-policy')).toContain("object-src 'none'");
    expect(headerMap.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headerMap.get('x-content-type-options')).toBe('nosniff');
    expect(headerMap.get('x-frame-options')).toBe('DENY');

    // 2. Build with default contact email (no JOMO_CONTACT_EMAIL) under /jomo-ai basePath + VERCEL_ENV=production
    const defaultOutDir = makeTempDir('jomo-legal-default-');
    const defaultEnv = { ...process.env };
    delete defaultEnv.JOMO_CONTACT_EMAIL;
    delete defaultEnv.VERCEL_ENV;
    delete defaultEnv.BASE_URL;
    execFileSync(ASTRO_BIN, ['build', '--outDir', defaultOutDir], {
      cwd: ROOT_DIR,
      env: {
        ...defaultEnv,
        JOMO_DATA_DIR: path.join(defaultOutDir, 'nonexistent'),
        JOMO_SITE_BASE: '/jomo-ai',
      },
      stdio: 'pipe',
    });

    const mainIndexHtml = fs.readFileSync(path.join(defaultOutDir, 'index.html'), 'utf-8');
    expect(mainIndexHtml).not.toContain('name="robots"');
    expect(mainIndexHtml).toContain('<meta name="referrer" content="strict-origin-when-cross-origin"');
    expect(mainIndexHtml).not.toContain('<footer');

    const legalSlugs = ['terms', 'privacy', 'vip', 'disclaimer'] as const;
    const legalContents: Record<string, string> = {};
    for (const slug of legalSlugs) {
      const pagePath = path.join(defaultOutDir, 'legal', slug, 'index.html');
      expect(fs.existsSync(pagePath), `Missing /legal/${slug}/index.html`).toBe(true);
      const html = fs.readFileSync(pagePath, 'utf-8');
      legalContents[slug] = html;

      // Semantic structure, operator signature, default email, zero external links
      expect(html).toContain('<main');
      expect(html).toContain('<h1');
      expect(html).toContain('<nav');
      expect(html).toContain('JOMO 站点维护者（独立开发者）');
      expect(html).toContain('hello@jomo-ai.dev');
      expect(html).not.toMatch(/href="https?:\/\//i);

      // Every <a href="..."> resolves cleanly to an existing page under /jomo-ai (zero dead links)
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
      for (const href of hrefs) {
        if (href.startsWith('data:') || href.startsWith('#')) continue;
        if (href.startsWith('/jomo-ai/_astro/')) continue;
        expect(href.startsWith('/jomo-ai/'), `Unexpected href "${href}" on /legal/${slug}`).toBe(
          true,
        );
        const rel = href.slice('/jomo-ai/'.length).replace(/\/+$/, '');
        const resolvedTarget = rel
          ? path.join(defaultOutDir, rel, 'index.html')
          : path.join(defaultOutDir, 'index.html');
        expect(
          fs.existsSync(resolvedTarget),
          `Dead link "${href}" on /legal/${slug} (missing ${resolvedTarget})`,
        ).toBe(true);
      }

      // Cross-links between all 4 legal pages
      for (const targetSlug of legalSlugs) {
        expect(html).toContain(`href="/jomo-ai/legal/${targetSlug}"`);
      }
    }

    // Required compliance disclosures across the 4 pages
    const allLegalText = Object.values(legalContents).join('\n');
    expect(legalContents.privacy).toContain('零第三方广告');
    expect(legalContents.privacy).toContain('14');
    expect(legalContents.vip).toContain('暂不支持开票');
    expect(legalContents.vip).toContain('自动续费');
    expect(legalContents.vip).toContain('30');
    expect(legalContents.vip).toContain('49');
    expect(legalContents.vip).toContain('7 天');
    expect(legalContents.disclaimer).toContain('AI 辅助');
    expect(legalContents.disclaimer).toContain('版权');
    expect(allLegalText).toContain('15 个工作日');

    // WCAG CSS: :focus-visible & global prefers-reduced-motion
    const cssFiles = walkFiles(defaultOutDir).filter((f) => /\.css$/i.test(f));
    const allCss = cssFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');
    expect(allCss).toContain(':focus-visible');
    expect(allCss).toMatch(/prefers-reduced-motion:\s*reduce/);
    expect(allCss).toContain('transition-duration');

    // Zero external assets gate passes on defaultOutDir
    const verifyOut = execFileSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts/verify-zero-external-assets.mjs'), defaultOutDir],
      { cwd: ROOT_DIR, encoding: 'utf-8' },
    );
    expect(verifyOut).toContain('[zero-external-assets] PASS');

    // 3. Build with custom JOMO_CONTACT_EMAIL and VERCEL_ENV=preview -> injects email & emits noindex meta
    const previewOutDir = makeTempDir('jomo-legal-preview-');
    execFileSync(ASTRO_BIN, ['build', '--outDir', previewOutDir], {
      cwd: ROOT_DIR,
      env: {
        ...defaultEnv,
        JOMO_DATA_DIR: path.join(previewOutDir, 'nonexistent'),
        JOMO_CONTACT_EMAIL: 'ops@custom-jomo.dev',
        VERCEL_ENV: 'preview',
      },
      stdio: 'pipe',
    });

    const previewIndex = fs.readFileSync(path.join(previewOutDir, 'index.html'), 'utf-8');
    expect(previewIndex).toContain('<meta name="robots" content="noindex, nofollow"');
    const previewTerms = fs.readFileSync(
      path.join(previewOutDir, 'legal/terms/index.html'),
      'utf-8',
    );
    expect(previewTerms).toContain('ops@custom-jomo.dev');
    expect(previewTerms).not.toContain('hello@jomo-ai.dev');
    expect(previewTerms).toContain('<meta name="robots" content="noindex, nofollow"');
    expect(previewTerms).toContain('<meta name="referrer" content="strict-origin-when-cross-origin"');

    // 4. Vercel Preview build emits all 4 security headers AND X-Robots-Tag: noindex, nofollow in .vercel/output/config.json
    const vercelDir = path.join(ROOT_DIR, '.vercel');
    const privateArchiveDir = path.join(ROOT_DIR, '.jomo-private-archives');
    try {
      execFileSync(ASTRO_BIN, ['build'], {
        cwd: ROOT_DIR,
        env: {
          ...defaultEnv,
          JOMO_DEPLOY_TARGET: 'vercel',
          JOMO_SITE_BASE: '/',
          JOMO_DATA_DIR: path.join(previewOutDir, 'nonexistent'),
          VERCEL_ENV: 'preview',
        },
        stdio: 'pipe',
      });
      const previewConfig = JSON.parse(
        fs.readFileSync(path.join(vercelDir, 'output/config.json'), 'utf-8'),
      ) as {
        routes?: Array<{ src?: string; headers?: Record<string, string>; continue?: boolean }>;
      };
      const topRoute = previewConfig.routes?.[0];
      expect(topRoute?.continue).toBe(true);
      expect(topRoute?.headers?.['Content-Security-Policy']).toContain("default-src 'self'");
      expect(topRoute?.headers?.['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
      expect(topRoute?.headers?.['X-Content-Type-Options']).toBe('nosniff');
      expect(topRoute?.headers?.['X-Frame-Options']).toBe('DENY');
      expect(topRoute?.headers?.['X-Robots-Tag']).toBe('noindex, nofollow');
    } finally {
      fs.rmSync(vercelDir, { recursive: true, force: true });
      fs.rmSync(privateArchiveDir, { recursive: true, force: true });
    }
  });
});
