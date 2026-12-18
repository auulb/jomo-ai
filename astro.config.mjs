import { defineConfig, passthroughImageService } from 'astro/config';
import preact from '@astrojs/preact';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEditionsDir } from './shared/editions-dir.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SITE_URL = (process.env.JOMO_SITE_URL || 'https://auulb.github.io').trim();
const rawSiteBase = (process.env.JOMO_SITE_BASE || '/jomo-ai').trim();
const normalizedBase = rawSiteBase.startsWith('/') ? rawSiteBase : `/${rawSiteBase}`;
const SITE_BASE = normalizedBase === '/' ? '/' : normalizedBase.replace(/\/+$/, '');

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function copyEditionsIntegration() {
  const getSourceDir = () => resolveEditionsDir(ROOT_DIR, { allowFallbackWithoutIndex: true });
  return {
    name: 'jomo-copy-editions',
    hooks: {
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
          const relPath = decodeURIComponent(match[1]);
          const sourceDir = getSourceDir();
          const fullPath = path.resolve(sourceDir, relPath);
          if (!fullPath.startsWith(sourceDir) || !fs.existsSync(fullPath)) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'Not found' }));
            return;
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          fs.createReadStream(fullPath).pipe(res);
        });
      },
      'astro:build:done': ({ dir }) => {
        const sourceDir = getSourceDir();
        const outDir = fileURLToPath(dir);
        const destDir = path.join(outDir, 'editions');
        if (fs.existsSync(sourceDir)) {
          fs.cpSync(sourceDir, destDir, { recursive: true, force: true });
        }
      },
    },
  };
}

export default defineConfig({
  site: SITE_URL,
  base: SITE_BASE,
  output: 'static',
  image: {
    service: passthroughImageService(),
  },
  integrations: [preact(), copyEditionsIntegration()],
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
