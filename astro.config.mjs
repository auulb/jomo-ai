import { defineConfig, passthroughImageService } from 'astro/config';
import preact from '@astrojs/preact';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveEditionsSourceDir() {
  const candidates = [];
  if (process.env.JOMO_DATA_DIR) {
    candidates.push(path.resolve(process.env.JOMO_DATA_DIR, 'editions'));
  }
  candidates.push(path.resolve(ROOT_DIR, 'data', 'editions'));
  candidates.push(path.resolve(ROOT_DIR, 'fixtures', 'editions'));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.json'))) {
      return dir;
    }
  }
  return path.resolve(ROOT_DIR, 'fixtures', 'editions');
}

function copyEditionsIntegration() {
  return {
    name: 'jomo-copy-editions',
    hooks: {
      'astro:server:setup': ({ server }) => {
        server.middlewares.use((req, res, next) => {
          const rawUrl = req.url || '';
          const match = rawUrl.match(/^\/(?:jomo-ai\/)?editions\/(.+?)(?:\?.*)?$/);
          if (!match) {
            next();
            return;
          }
          const relPath = decodeURIComponent(match[1]);
          const sourceDir = resolveEditionsSourceDir();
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
        const sourceDir = resolveEditionsSourceDir();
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
  site: 'https://auulb.github.io',
  base: '/jomo-ai',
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
