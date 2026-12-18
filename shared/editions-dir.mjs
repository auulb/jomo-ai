import fs from 'node:fs';
import path from 'node:path';

export const PRIVATE_ARCHIVES_DIR_NAME = '.jomo-private-archives';

const PERIOD_RE = /^(\d{4})-(\d{2})$/;

/**
 * Computes the calendar month immediately preceding a `YYYY-MM` period.
 */
export function getPreviousMonthPeriodRaw(period) {
  const match = String(period ?? '').trim().match(PERIOD_RE);
  if (!match) return String(period ?? '');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month <= 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

/**
 * Returns the set of public monthly edition periods (`本月` and `上月`)
 * derived from `latestMonth` in `editions/index.json`.
 */
export function getPublicArchivePeriods(latestMonth) {
  const trimmed = String(latestMonth ?? '').trim();
  if (!PERIOD_RE.test(trimmed)) {
    return new Set();
  }
  return new Set([trimmed, getPreviousMonthPeriodRaw(trimmed)]);
}

/**
 * Checks whether a `YYYY-MM` period is publicly readable without Pro auth (`本月` or `上月`).
 */
export function isPublicArchivePeriod(period, latestMonth) {
  const trimmed = String(period ?? '').trim();
  if (!PERIOD_RE.test(trimmed)) return false;
  return getPublicArchivePeriods(latestMonth).has(trimmed);
}

/**
 * Reads `latest_month` from `<sourceDir>/index.json`. Returns `null` if unavailable.
 */
export function readLatestMonthFromEditionsDir(sourceDir) {
  const indexPath = path.join(sourceDir, 'index.json');
  if (!fs.existsSync(indexPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    return typeof parsed?.latest_month === 'string' && PERIOD_RE.test(parsed.latest_month)
      ? parsed.latest_month
      : null;
  } catch {
    return null;
  }
}

/**
 * Copies ONLY public editions artifacts (`index.json`, `monthly/<latest>.json`,
 * and `monthly/<prev>.json` if present) into `destDir`.
 * Historical months earlier than `prev` are strictly excluded from public static output.
 */
export function copyPublicEditions(sourceDir, destDir) {
  if (!fs.existsSync(sourceDir)) {
    return { copied: [] };
  }

  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(destDir, 'monthly'), { recursive: true });

  const copied = [];
  const srcIndex = path.join(sourceDir, 'index.json');
  if (fs.existsSync(srcIndex)) {
    fs.copyFileSync(srcIndex, path.join(destDir, 'index.json'));
    copied.push('index.json');
  }

  const latestMonth = readLatestMonthFromEditionsDir(sourceDir);
  const publicPeriods = getPublicArchivePeriods(latestMonth);

  for (const period of publicPeriods) {
    const srcMonth = path.join(sourceDir, 'monthly', `${period}.json`);
    if (fs.existsSync(srcMonth)) {
      fs.copyFileSync(srcMonth, path.join(destDir, 'monthly', `${period}.json`));
      copied.push(`monthly/${period}.json`);
    }
  }

  return { copied, latestMonth, publicPeriods: [...publicPeriods] };
}

/**
 * Stages the full editions archive (`index.json` + all `monthly/*.json`) into a
 * private server-only directory (e.g. `.jomo-private-archives/`) for Vercel Serverless
 * bundling via `includeFiles`.
 */
export function stagePrivateArchives(sourceDir, privateDir) {
  fs.rmSync(privateDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(privateDir, 'monthly'), { recursive: true });

  if (!fs.existsSync(sourceDir)) {
    return [];
  }

  const staged = [];
  const srcIndex = path.join(sourceDir, 'index.json');
  if (fs.existsSync(srcIndex)) {
    fs.copyFileSync(srcIndex, path.join(privateDir, 'index.json'));
    staged.push('index.json');
  }

  const srcMonthlyDir = path.join(sourceDir, 'monthly');
  if (fs.existsSync(srcMonthlyDir)) {
    for (const entry of fs.readdirSync(srcMonthlyDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      fs.copyFileSync(
        path.join(srcMonthlyDir, entry.name),
        path.join(privateDir, 'monthly', entry.name),
      );
      staged.push(`monthly/${entry.name}`);
    }
  }

  return staged;
}

/**
 * Lists all files inside `targetDir` as POSIX paths relative to `rootDir`.
 */
export function listRelativeFiles(targetDir, rootDir) {
  if (!fs.existsSync(targetDir)) return [];
  const results = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  };
  walk(targetDir);
  return results.sort();
}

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
