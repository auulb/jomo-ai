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

    // Prerendered readable Monthly Edition content without executing JS
    expect(html).toContain('JOMO 错过AI不焦虑');
    expect(html).toContain('本月增长榜');
    expect(html).toContain('今日新增');
    expect(html).toContain('claude-agent-sandbox：零配置轻量级 Coding Agent 微虚拟机沙盒');
    expect(html).toContain('提供 120ms 冷启动的本地隔离运行环境');
    expect(html).toContain('当期收录去重');
    expect(html).toContain('97 / 100');
    expect(html).toContain('https://github.com/trending');
    expect(html).toContain('https://modelscope.cn/models');
    expect(html).toContain('https://huggingface.co/papers');
    // Respects /jomo-ai base path
    expect(html).toContain('/jomo-ai/');

    // Early inline theme script in <head> prevents FOUC flash
    const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
    expect(headMatch).toBeTruthy();
    expect(headMatch![1]).toContain("localStorage.getItem('jomo-theme')");
    expect(headMatch![1]).toContain('prefers-color-scheme: dark');

    // Prerendered Variant B polish controls: search trigger, sort controls, mobile pill strip, domestic footer & repo link
    expect(html).toContain('全局检索');
    expect(html).toContain('JOMO 分');
    expect(html).toContain('原生增量');
    expect(html).toContain('最新发布');
    expect(html).toContain('移动端栏目切换');
    expect(html).toContain('4/4 源正常');
    expect(html).toContain('高校校园网 IPv6 直连更佳；点击原文外链前往海外源站时按需使用网络工具');
    expect(html).toContain('https://github.com/auulb/jomo-ai');

    // Same-origin static editions JSON assets copied into output (current + frozen history + dailies)
    const editionsIndexPath = path.join(outDir, 'editions/index.json');
    const monthlyEditionPath = path.join(outDir, 'editions/monthly/2026-12.json');
    const frozenMonthlyPath = path.join(outDir, 'editions/monthly/2026-11.json');
    const daily17Path = path.join(outDir, 'editions/daily/2026-12-17.json');
    const daily16Path = path.join(outDir, 'editions/daily/2026-12-16.json');
    expect(fs.existsSync(editionsIndexPath)).toBe(true);
    expect(fs.existsSync(monthlyEditionPath)).toBe(true);
    expect(fs.existsSync(frozenMonthlyPath)).toBe(true);
    expect(fs.existsSync(daily17Path)).toBe(true);
    expect(fs.existsSync(daily16Path)).toBe(true);

    expect(validateEditionIndex(JSON.parse(fs.readFileSync(editionsIndexPath, 'utf-8'))).ok).toBe(
      true,
    );
    expect(validateEdition(JSON.parse(fs.readFileSync(monthlyEditionPath, 'utf-8'))).ok).toBe(true);
    expect(validateEdition(JSON.parse(fs.readFileSync(frozenMonthlyPath, 'utf-8'))).ok).toBe(true);
    expect(validateEdition(JSON.parse(fs.readFileSync(daily17Path, 'utf-8'))).ok).toBe(true);
    expect(validateEdition(JSON.parse(fs.readFileSync(daily16Path, 'utf-8'))).ok).toBe(true);

    // Responsive breakpoints (1240px drawer + 960px mobile strip) compiled into built CSS
    const cssFiles = walkFiles(outDir).filter((f) => /\.css$/i.test(f));
    expect(cssFiles.length).toBeGreaterThan(0);
    const allCss = cssFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');
    expect(allCss).toMatch(/max-width:\s*1240px/);
    expect(allCss).toMatch(/max-width:\s*960px/);
    expect(allCss).toContain('is-drawer-open');
    expect(allCss).toContain('vb-mobile-sections');

    // Strictly scan ALL HTML/CSS/JS build artifacts for zero forbidden external domains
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
    expect(html).toContain('同源路径 /editions/');
    expect(html).toContain('class="brand" href="/"');
    expect(fs.existsSync(path.join(outDir, 'editions/index.json'))).toBe(true);

    // deploy-pages.yml rebuilds with JOMO_SITE_BASE=/ before mirror deploys
    const deployYml = fs.readFileSync(
      path.join(ROOT_DIR, '.github/workflows/deploy-pages.yml'),
      'utf-8',
    );
    expect(deployYml).toContain('JOMO_SITE_BASE=/');
  });
});
