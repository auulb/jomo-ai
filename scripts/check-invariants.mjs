import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

const ROOT = process.cwd();
const errors = [];

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.astro') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function normalizeFeedUrl(raw) {
  return String(raw).trim().toLowerCase().replace(/\/+$/, '');
}

// 1. Ban test-environment branches in production code (pipeline/, src/, shared/)
const TEST_ENV_PATTERNS = [
  /\bVITEST\b/,
  /\bNODE_ENV\s*===?\s*['"]test['"]/,
  /['"]test['"]\s*===?\s*(?:process\.env|ctx\.env|env)\.NODE_ENV\b/,
];

for (const dirName of ['pipeline', 'src', 'shared']) {
  const files = walkFiles(path.join(ROOT, dirName), ['.ts', '.tsx', '.astro', '.mjs', '.js']);
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const lines = fs.readFileSync(file, 'utf-8').split('\n');
    lines.forEach((line, idx) => {
      if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
      for (const re of TEST_ENV_PATTERNS) {
        if (re.test(line)) {
          errors.push(
            `[test-env-in-prod] ${rel}:${idx + 1} references test environment (${re.source}). Inject Clock/sleep/env via AdapterContext instead.`,
          );
        }
      }
    });
  }
}

// 2. Cross-config uniqueness: sources.yaml vs creators.yaml (no duplicate feed URLs or section-owned RSS in creators.yaml)
const sourcesRaw = fs.readFileSync(path.join(ROOT, 'config/sources.yaml'), 'utf-8');
const creatorsRaw = fs.readFileSync(path.join(ROOT, 'config/creators.yaml'), 'utf-8');
const sourcesCfg = parseYaml(sourcesRaw);
const creatorsCfg = parseYaml(creatorsRaw);

const sectionOwnedFeeds = new Map();

// Guard against retired `releases` Section re-appearing in config/sources.yaml
if (
  sourcesCfg?.sources?.github_releases ||
  sourcesCfg?.sources?.cursor_changelog ||
  'github_releases_repos' in (sourcesCfg ?? {}) ||
  'github_releases_atom_repos' in (sourcesCfg ?? {}) ||
  Object.values(sourcesCfg?.sources ?? {}).some((entry) => entry?.section === 'releases')
) {
  errors.push(
    '[8-section-simplification] config/sources.yaml must not declare retired releases section, github_releases, cursor_changelog, or github_releases_repos.',
  );
}

const seenCreatorFeeds = new Map();
const allCreatorBuckets = [
  ...(creatorsCfg?.creators ?? []),
  ...(creatorsCfg?.official_labs ?? []),
  ...(creatorsCfg?.podcasts ?? []),
];

for (const entry of allCreatorBuckets) {
  const id = entry?.id ?? '<unknown>';
  const blogUrls = (entry?.blogs ?? []).map((b) => (typeof b === 'string' ? b : b?.url)).filter(Boolean);
  const urls = [...blogUrls, ...(entry?.podcast_rss ? [entry.podcast_rss] : [])];
  for (const url of urls) {
    const norm = normalizeFeedUrl(url);
    if (sectionOwnedFeeds.has(norm)) {
      errors.push(
        `[duplicate-feed-url] config/creators.yaml (${id}) duplicates section-owned feed "${url}" already owned by ${sectionOwnedFeeds.get(norm)}.`,
      );
    }
    if (seenCreatorFeeds.has(norm)) {
      errors.push(
        `[duplicate-feed-url] config/creators.yaml (${id}) duplicates feed "${url}" already declared by "${seenCreatorFeeds.get(norm)}".`,
      );
    } else {
      seenCreatorFeeds.set(norm, id);
    }
  }
}

// 3. Adapter timeout budget invariant: creators_labs wall-clock budget must exceed worst-case serial YouTube pacing
const youtubeChannelsCount = allCreatorBuckets.filter(
  (e) => e?.youtube_channel_id || e?.youtube_handle,
).length;
const creatorsAdapterSrc = fs.readFileSync(
  path.join(ROOT, 'pipeline/adapters/creators-labs.ts'),
  'utf-8',
);
const ytDelayMatch = creatorsAdapterSrc.match(/DEFAULT_YOUTUBE_DELAY_MS\s*=\s*([0-9_]+)/);
const creatorsTimeoutMatch = creatorsAdapterSrc.match(
  /id:\s*['"]creators_labs['"][\s\S]{0,200}?timeoutMs:\s*([0-9_]+)/,
);
const ytDelayMs = ytDelayMatch ? Number(ytDelayMatch[1].replaceAll('_', '')) : 2200;
const creatorsTimeoutMs = creatorsTimeoutMatch
  ? Number(creatorsTimeoutMatch[1].replaceAll('_', ''))
  : 15000;
const worstCaseSerialSleepMs = Math.max(0, youtubeChannelsCount - 1) * ytDelayMs;
const minBudgetMs = worstCaseSerialSleepMs + 15000;

if (creatorsTimeoutMs < minBudgetMs) {
  errors.push(
    `[adapter-timeout-budget] creators_labs timeoutMs (${creatorsTimeoutMs}ms) is too small for ${youtubeChannelsCount} YouTube channels (${worstCaseSerialSleepMs}ms serial sleeps + >=15000ms HTTP headroom; need >= ${minBudgetMs}ms).`,
  );
}

// 4. Single source of truth for forbidden external asset domains
const forbiddenJsonPath = path.join(ROOT, 'shared/forbidden-domains.json');
if (!fs.existsSync(forbiddenJsonPath)) {
  errors.push('[single-source-of-truth] Missing shared/forbidden-domains.json');
} else {
  const domains = JSON.parse(fs.readFileSync(forbiddenJsonPath, 'utf-8'));
  if (!Array.isArray(domains) || domains.length === 0) {
    errors.push('[single-source-of-truth] shared/forbidden-domains.json must be a non-empty array');
  }
  for (const consumer of ['shared/constants.ts', 'scripts/verify-zero-external-assets.mjs']) {
    const content = fs.readFileSync(path.join(ROOT, consumer), 'utf-8');
    if (!content.includes('forbidden-domains.json')) {
      errors.push(
        `[single-source-of-truth] ${consumer} must load domains from shared/forbidden-domains.json instead of duplicating the list.`,
      );
    }
  }
}

// 5. ADR 0004: Monthly-only Editions & zero synthetic JOMO Score in production code and fixtures
const DEPRECATED_CONTRACT_PATTERNS = [
  /\bjomo_score\b/,
  /\bscore_breakdown\b/,
  /\btop_jomo_score\b/,
  /\bcooldown_hidden_count\b/,
  /\bcooldown_break\b/,
  /\blatest_daily\b/,
  /\bdaily_dates\b/,
  /editions\/daily/,
];

for (const dirName of ['pipeline', 'src', 'shared']) {
  const files = walkFiles(path.join(ROOT, dirName), ['.ts', '.tsx', '.astro', '.mjs', '.js']);
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    // shared/validators.ts intentionally enumerates deprecated field names to reject them at runtime
    if (rel === 'shared/validators.ts') continue;
    const lines = fs.readFileSync(file, 'utf-8').split('\n');
    lines.forEach((line, idx) => {
      if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
      for (const re of DEPRECATED_CONTRACT_PATTERNS) {
        if (re.test(line)) {
          errors.push(
            `[adr-0004-monthly-native] ${rel}:${idx + 1} references deprecated synthetic-score/daily field (${re.source}).`,
          );
        }
      }
    });
  }
}

if (fs.existsSync(path.join(ROOT, 'fixtures/editions/daily'))) {
  errors.push('[adr-0004-monthly-native] Deprecated fixtures/editions/daily directory must be removed.');
}

const fixtureIndexPath = path.join(ROOT, 'fixtures/editions/index.json');
if (fs.existsSync(fixtureIndexPath)) {
  const idx = JSON.parse(fs.readFileSync(fixtureIndexPath, 'utf-8'));
  if ('latest_daily' in idx || 'daily_dates' in idx) {
    errors.push('[adr-0004-monthly-native] fixtures/editions/index.json must not contain latest_daily or daily_dates.');
  }
  if (!Array.isArray(idx.months) || idx.months.some((m) => !m || typeof m.section_counts !== 'object')) {
    errors.push('[adr-0004-monthly-native] fixtures/editions/index.json months[] entries must include section_counts.');
  }
  if (Array.isArray(idx.months) && idx.months.some((m) => m?.section_counts && 'releases' in m.section_counts)) {
    errors.push('[8-section-simplification] fixtures/editions/index.json must not contain retired section_counts.releases.');
  }
}

const fixtureMonthlyFiles = walkFiles(path.join(ROOT, 'fixtures/editions/monthly'), ['.json']);
for (const file of fixtureMonthlyFiles) {
  const rel = path.relative(ROOT, file);
  const content = fs.readFileSync(file, 'utf-8');
  for (const re of DEPRECATED_CONTRACT_PATTERNS) {
    if (re.test(content)) {
      errors.push(`[adr-0004-monthly-native] ${rel} contains deprecated field (${re.source}).`);
    }
  }
  const parsed = JSON.parse(content);
  if (
    parsed?.meta?.stats?.section_counts &&
    'releases' in parsed.meta.stats.section_counts
  ) {
    errors.push(`[8-section-simplification] ${rel} must not contain retired section_counts.releases.`);
  }
  if (Array.isArray(parsed?.signals) && parsed.signals.some((s) => s?.section === 'releases')) {
    errors.push(`[8-section-simplification] ${rel} must not contain retired releases signals.`);
  }
}

if (errors.length > 0) {
  console.error(`Static invariant check FAILED (${errors.length} issue(s)):\n`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `Static invariant check passed (${youtubeChannelsCount} YouTube channels within ${creatorsTimeoutMs}ms budget, ${seenCreatorFeeds.size} unique creator feeds, zero prod test-env branches).`,
);
