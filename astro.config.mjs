import { defineConfig, passthroughImageService } from 'astro/config';
import preact from '@astrojs/preact';
import vercel from '@astrojs/vercel';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRIVATE_ARCHIVES_DIR_NAME,
  copyPublicEditions,
  isPublicArchivePeriod,
  listRelativeFiles,
  readLatestMonthFromEditionsDir,
  resolveEditionsDir,
  stagePrivateArchives,
} from './shared/editions-dir.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PRIVATE_ARCHIVES_DIR = path.resolve(ROOT_DIR, PRIVATE_ARCHIVES_DIR_NAME);
const IS_VERCEL = process.env.JOMO_DEPLOY_TARGET === 'vercel' || process.env.VERCEL === '1';

const SITE_URL = (process.env.JOMO_SITE_URL || 'https://auulb.github.io').trim();
const defaultBase = IS_VERCEL ? '/' : '/jomo-ai';
const rawSiteBase = (process.env.JOMO_SITE_BASE || defaultBase).trim();
const normalizedBase = rawSiteBase.startsWith('/') ? rawSiteBase : `/${rawSiteBase}`;
const SITE_BASE = normalizedBase === '/' ? '/' : normalizedBase.replace(/\/+$/, '');

const SERVER_API_ROUTES = [
  { pattern: '/api/vip/me', entrypoint: './src/server/routes/vip-me.ts' },
  { pattern: '/api/vip/redeem', entrypoint: './src/server/routes/vip-redeem.ts' },
  { pattern: '/api/vip/auth/request-otp', entrypoint: './src/server/routes/vip-auth-request-otp.ts' },
  { pattern: '/api/vip/auth/verify-otp', entrypoint: './src/server/routes/vip-auth-verify-otp.ts' },
  { pattern: '/api/vip/auth/github/start', entrypoint: './src/server/routes/vip-auth-github-start.ts' },
  { pattern: '/api/vip/auth/github/callback', entrypoint: './src/server/routes/vip-auth-github-callback.ts' },
  { pattern: '/api/vip/logout', entrypoint: './src/server/routes/vip-logout.ts' },
  { pattern: '/api/vip/account/delete', entrypoint: './src/server/routes/vip-account-delete.ts' },
  { pattern: '/api/vip/webhooks/afdian', entrypoint: './src/server/routes/vip-webhooks-afdian.ts' },
  { pattern: '/api/vip/token/rotate', entrypoint: './src/server/routes/vip-token-rotate.ts' },
  { pattern: '/api/vip/alerts', entrypoint: './src/server/routes/vip-alerts.ts' },
  { pattern: '/api/vip/alerts/test', entrypoint: './src/server/routes/vip-alerts-test.ts' },
  { pattern: '/api/archive/[period]', entrypoint: './src/server/routes/archive-period.ts' },
  { pattern: '/api/export', entrypoint: './src/server/routes/export.ts' },
  { pattern: '/api/rss', entrypoint: './src/server/routes/rss.ts' },
  { pattern: '/api/mcp', entrypoint: './src/server/routes/mcp.ts' },
  { pattern: '/api/cron/dispatch-alerts', entrypoint: './src/server/routes/cron-dispatch-alerts.ts' },
];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getSourceEditionsDir() {
  return resolveEditionsDir(ROOT_DIR, { allowFallbackWithoutIndex: true });
}

function prepareVercelIncludeFiles() {
  if (!IS_VERCEL) return [];
  const sourceDir = getSourceEditionsDir();
  stagePrivateArchives(sourceDir, PRIVATE_ARCHIVES_DIR);
  return listRelativeFiles(PRIVATE_ARCHIVES_DIR, ROOT_DIR);
}

function prepareVercelExcludeFiles() {
  if (!IS_VERCEL) return [];
  return [
    ...listRelativeFiles(path.join(ROOT_DIR, 'data'), ROOT_DIR),
    ...listRelativeFiles(path.join(ROOT_DIR, 'fixtures'), ROOT_DIR),
  ];
}

function buildVercelSecurityHeaderRoute() {
  const headersMap = {};
  const vercelJsonPath = path.join(ROOT_DIR, 'vercel.json');
  if (fs.existsSync(vercelJsonPath)) {
    const parsed = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf-8'));
    const catchAll = Array.isArray(parsed?.headers)
      ? parsed.headers.find((rule) => rule?.source === '/(.*)')
      : null;
    if (Array.isArray(catchAll?.headers)) {
      for (const item of catchAll.headers) {
        if (item && typeof item.key === 'string' && typeof item.value === 'string') {
          headersMap[item.key] = item.value;
        }
      }
    }
  }
  const isPreview = (process.env.VERCEL_ENV ?? '').trim().toLowerCase() === 'preview';
  if (isPreview) {
    headersMap['X-Robots-Tag'] = 'noindex, nofollow';
  }
  if (Object.keys(headersMap).length === 0) {
    return null;
  }
  return {
    src: '^/(.*)$',
    headers: headersMap,
    continue: true,
  };
}

function jomoEditionsAndApiIntegration() {
  return {
    name: 'jomo-editions-and-api',
    hooks: {
      'astro:config:setup': ({ command, injectRoute }) => {
        if (IS_VERCEL || command === 'dev') {
          for (const route of SERVER_API_ROUTES) {
            injectRoute({
              pattern: route.pattern,
              entrypoint: route.entrypoint,
              prerender: false,
            });
          }
        }
      },
      'astro:server:setup': ({ server }) => {
        const basePrefix = SITE_BASE === '/' ? '' : `(?:${escapeRegex(SITE_BASE.slice(1))}\\/)?`;
        const editionsPattern = new RegExp(`^\\/${basePrefix}editions\\/(.+?)(?:\\?.*)?$`);
        server.middlewares.use((req, res, next) => {
          const rawUrl = req.url || '';
          const match = rawUrl.match(editionsPattern);
          if (!match) {
            next();
            return;
          }
          let relPath;
          try {
            relPath = decodeURIComponent(match[1]).replace(/^\/+/, '');
          } catch {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Invalid URI encoding' }));
            return;
          }
          const sourceDir = getSourceEditionsDir();

          // Mirror production public/private archive tiering in local dev:
          // allow ONLY index.json and public monthly/<latest|prev>.json
          let allowed = relPath === 'index.json';
          const monthMatch = relPath.match(/^monthly\/(\d{4}-\d{2})\.json$/);
          if (monthMatch) {
            const latestMonth = readLatestMonthFromEditionsDir(sourceDir);
            allowed = isPublicArchivePeriod(monthMatch[1], latestMonth);
          }

          if (!allowed) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Not found' }));
            return;
          }

          const fullPath = path.resolve(sourceDir, relPath);
          if (!fullPath.startsWith(sourceDir) || !fs.existsSync(fullPath)) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Not found' }));
            return;
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          fs.createReadStream(fullPath).pipe(res);
        });
      },
      'astro:build:start': () => {
        if (IS_VERCEL) {
          stagePrivateArchives(getSourceEditionsDir(), PRIVATE_ARCHIVES_DIR);
        }
      },
      'astro:build:done': ({ dir }) => {
        const sourceDir = getSourceEditionsDir();
        const outDir = fileURLToPath(dir);
        copyPublicEditions(sourceDir, path.join(outDir, 'editions'));

        if (IS_VERCEL) {
          const vercelStaticDir = path.resolve(ROOT_DIR, '.vercel/output/static');
          if (fs.existsSync(vercelStaticDir)) {
            copyPublicEditions(sourceDir, path.join(vercelStaticDir, 'editions'));
          }

          const vercelConfigPath = path.resolve(ROOT_DIR, '.vercel/output/config.json');
          if (fs.existsSync(vercelConfigPath)) {
            const headerRoute = buildVercelSecurityHeaderRoute();
            if (headerRoute) {
              const configObj = JSON.parse(fs.readFileSync(vercelConfigPath, 'utf-8'));
              const existingRoutes = Array.isArray(configObj.routes) ? configObj.routes : [];
              configObj.routes = [headerRoute, ...existingRoutes];
              fs.writeFileSync(
                vercelConfigPath,
                `${JSON.stringify(configObj, null, 2)}\n`,
                'utf-8',
              );
            }
          }
        }
      },
    },
  };
}

const vercelIncludeFiles = prepareVercelIncludeFiles();
const vercelExcludeFiles = prepareVercelExcludeFiles();

export default defineConfig({
  site: SITE_URL,
  base: SITE_BASE,
  output: 'static',
  ...(IS_VERCEL
    ? {
        adapter: vercel({
          includeFiles: vercelIncludeFiles,
          excludeFiles: vercelExcludeFiles,
        }),
      }
    : {}),
  image: {
    service: passthroughImageService(),
  },
  integrations: [preact(), jomoEditionsAndApiIntegration()],
  vite: {
    resolve: {
      alias: {
        '@shared': path.resolve(ROOT_DIR, 'shared'),
        '@pipeline': path.resolve(ROOT_DIR, 'pipeline'),
        '@src': path.resolve(ROOT_DIR, 'src'),
      },
    },
  },
});
