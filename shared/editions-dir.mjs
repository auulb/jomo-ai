import fs from 'node:fs';
import path from 'node:path';

/**
 * Single source of truth for resolving the published `editions/` directory
 * across both Astro build/dev (`astro.config.mjs`) and SSG page loaders (`src/lib/editions-loader.ts`).
 *
 * Resolution order:
 * 1. Explicit `JOMO_DATA_DIR/editions` (when `JOMO_DATA_DIR` env var is set)
 * 2. Local `<rootDir>/data/editions` (when `JOMO_DATA_DIR` is not set)
 * 3. Bundled fallback `<rootDir>/fixtures/editions`
 */
export function resolveEditionsDir(rootDir = process.cwd(), options = {}) {
  const { allowFallbackWithoutIndex = false } = options;
  const candidates = [];
  if (process.env.JOMO_DATA_DIR) {
    candidates.push(path.resolve(process.env.JOMO_DATA_DIR, 'editions'));
  } else {
    candidates.push(path.resolve(rootDir, 'data', 'editions'));
  }
  candidates.push(path.resolve(rootDir, 'fixtures', 'editions'));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.json'))) {
      return dir;
    }
  }

  if (allowFallbackWithoutIndex) {
    return path.resolve(rootDir, 'fixtures', 'editions');
  }

  throw new Error(`No valid editions/index.json found in: ${candidates.join(', ')}`);
}
