import fs from 'node:fs';
import path from 'node:path';
import { isSuspiciousFakeDelta, normalizeAndValidateRepoSlug } from './cleaning';
import type { ParsedLegacyObservation } from './types';

function parseCompactDate(yyyymmdd: string): { date: string; month: string } | null {
  if (!/^\d{8}$/.test(yyyymmdd)) return null;
  const year = yyyymmdd.slice(0, 4);
  const month = yyyymmdd.slice(4, 6);
  const day = yyyymmdd.slice(6, 8);
  const mNum = Number(month);
  const dNum = Number(day);
  if (mNum < 1 || mNum > 12 || dNum < 1 || dNum > 31) return null;
  return {
    date: `${year}-${month}-${day}`,
    month: `${year}-${month}`,
  };
}

function parseIntCell(raw: string): number {
  const cleaned = raw.replace(/[,+*\s]/g, '');
  const match = cleaned.match(/-?\d+/);
  if (!match) return 0;
  const n = Number.parseInt(match[0], 10);
  return Number.isFinite(n) ? n : 0;
}

function extractRepoFromMarkdownCell(cell: string): { fullName: string; slug: string; url: string } | null {
  // Prefer markdown link [owner/repo](https://github.com/owner/repo)
  const mdLink = cell.match(/\[([^\]]+)\]\((https?:\/\/github\.com\/[^)\s]+)\)/i);
  if (mdLink) {
    const fromUrl = normalizeAndValidateRepoSlug(mdLink[2]!);
    if (fromUrl) {
      return {
        ...fromUrl,
        url: `https://github.com/${fromUrl.fullName}`,
      };
    }
    const fromLabel = normalizeAndValidateRepoSlug(mdLink[1]!);
    if (fromLabel) {
      return {
        ...fromLabel,
        url: `https://github.com/${fromLabel.fullName}`,
      };
    }
    return null;
  }

  // Fallback bare owner/repo or github URL
  const bare = normalizeAndValidateRepoSlug(cell.replace(/[`*]/g, '').trim());
  if (!bare) return null;
  return {
    ...bare,
    url: `https://github.com/${bare.fullName}`,
  };
}

function splitMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  const inner = trimmed.slice(1, -1);
  // Skip separator rows like |---|---|---:|
  if (/^[\s|:-]+$/.test(inner)) return null;
  return inner.split('|').map((cell) => cell.trim());
}

/**
 * Parses `jwj330` Format 1: `content/post/githubYYYYMMDD/index.md`
 * Per-language Top 10 Markdown tables with stars & description.
 */
export function parseJwj330LangTop10Markdown(
  markdown: string,
  date: string,
  month: string,
): ParsedLegacyObservation[] {
  const results: ParsedLegacyObservation[] = [];
  let currentLanguage: string | undefined;

  for (const line of markdown.split(/\r?\n/)) {
    const headingMatch = line.match(/^##\s+([A-Za-z0-9#+._ -]+?)\s+语言/i);
    if (headingMatch?.[1]) {
      currentLanguage = headingMatch[1].trim();
      continue;
    }

    const cells = splitMarkdownTableRow(line);
    if (!cells || cells.length < 4) continue;
    // Skip table header rows
    if (/排名|仓库名称|stars/i.test(cells[0]!) || /仓库名称|repo/i.test(cells[1]!)) continue;

    const repo = extractRepoFromMarkdownCell(cells[1]!);
    if (!repo) continue;

    const stars = parseIntCell(cells[2]!);
    const description = (cells[3] ?? '').trim();

    results.push({
      origin: 'jwj330',
      recordKind: 'lang_top10_md',
      date,
      month,
      fullName: repo.fullName,
      slug: repo.slug,
      stars,
      ...(description ? { description } : {}),
      ...(currentLanguage ? { language: currentLanguage } : {}),
      url: repo.url,
    });
  }

  return results;
}

/**
 * Parses `jwj330` Format 2: `scriptData/github_top_1000_YYYYMMDD.json` and
 * `scriptData/github_top_5000_YYYYMMDD.json`.
 */
export function parseJwj330SnapshotJson(
  rawJson: string,
  kind: 'top1000_json' | 'top5000_json',
  date: string,
  month: string,
): ParsedLegacyObservation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const results: ParsedLegacyObservation[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const rawName = typeof obj.full_name === 'string' ? obj.full_name : '';
    const repo = normalizeAndValidateRepoSlug(rawName);
    if (!repo) continue;

    const stars = typeof obj.stars === 'number' && Number.isFinite(obj.stars) ? obj.stars : 0;
    const description = typeof obj.description === 'string' ? obj.description.trim() : '';
    const createdAt = typeof obj.created_at === 'string' ? obj.created_at.trim() : '';

    results.push({
      origin: 'jwj330',
      recordKind: kind,
      date,
      month,
      fullName: repo.fullName,
      slug: repo.slug,
      stars,
      ...(description ? { description } : {}),
      ...(createdAt ? { createdAt } : {}),
      url: `https://github.com/${repo.fullName}`,
    });
  }
  return results;
}

/**
 * Parses `jwj330` Format 3: `scriptData/gharchive_growth_{past_month,past_week,past_24_hours}_YYYYMMDD.json`.
 */
export function parseJwj330GhArchiveGrowthJson(
  rawJson: string,
  kind: 'gharchive_growth_month' | 'gharchive_growth_week' | 'gharchive_growth_day',
  date: string,
  month: string,
): ParsedLegacyObservation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const results: ParsedLegacyObservation[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const rawName = typeof obj.full_name === 'string' ? obj.full_name : '';
    const repo = normalizeAndValidateRepoSlug(rawName);
    if (!repo) continue;

    const growth = typeof obj.growth === 'number' && Number.isFinite(obj.growth) ? obj.growth : 0;
    const stars = typeof obj.stars === 'number' && Number.isFinite(obj.stars) ? obj.stars : 0;
    const description = typeof obj.description === 'string' ? obj.description.trim() : '';

    if (growth <= 0) continue;
    if (stars > 0 && growth > stars) continue;
    // Defer the `growth >= stars * 0.95` fake-delta check until AFTER Step 2 GitHub metadata
    // enrichment populates `created_at`, so genuine newborn viral AI repos are not dropped here.

    results.push({
      origin: 'jwj330',
      recordKind: kind,
      date,
      month,
      fullName: repo.fullName,
      slug: repo.slug,
      stars,
      growth,
      ...(description ? { description } : {}),
      url: `https://github.com/${repo.fullName}`,
    });
  }
  return results;
}

/**
 * Parses `jwj330` Format 4: `content/post/anagithubYYYYMMDD/index.md`
 * Supports both embedded ECharts JS (`var dataMap = { 'daily': ..., 'weekly': ..., 'monthly': ... }`)
 * and Top 500 Markdown tables, while STRICTLY skipping `2025-12-29` Day-1 full-baseline fake deltas.
 */
export function parseJwj330AnaGithubMarkdown(
  markdown: string,
  date: string,
  month: string,
): ParsedLegacyObservation[] {
  // Explicitly reject anagithub20251229 Day-1 full-baseline fake deltas (+452,853 etc.)
  if (date === '2025-12-29') {
    return [];
  }

  const results: ParsedLegacyObservation[] = [];

  // 1. Check for embedded ECharts JS dataMap
  const echartsPeriods: Array<{
    key: 'monthly' | 'weekly' | 'daily';
    recordKind: 'anagithub_echarts_month' | 'anagithub_echarts_week' | 'anagithub_echarts_day';
  }> = [
    { key: 'monthly', recordKind: 'anagithub_echarts_month' },
    { key: 'weekly', recordKind: 'anagithub_echarts_week' },
    { key: 'daily', recordKind: 'anagithub_echarts_day' },
  ];

  let foundEcharts = false;
  for (const { key, recordKind } of echartsPeriods) {
    const pattern = new RegExp(`['"]${key}['"]\\s*:\\s*(\\{[^\\n\\r]*\\})`, 'm');
    const match = markdown.match(pattern);
    if (!match?.[1]) continue;

    try {
      const block = JSON.parse(match[1]) as { categories?: unknown[]; data?: unknown[] };
      if (!Array.isArray(block.categories) || !Array.isArray(block.data)) continue;
      foundEcharts = true;
      const len = Math.min(block.categories.length, block.data.length);
      for (let i = 0; i < len; i += 1) {
        const catItem = block.categories[i];
        const dataItem = block.data[i];
        const rawSlug = typeof catItem === 'string' ? catItem : '';
        const growthVal = typeof dataItem === 'number' ? dataItem : 0;
        const repo = normalizeAndValidateRepoSlug(rawSlug);
        if (!repo || !Number.isFinite(growthVal) || growthVal <= 0) continue;

        results.push({
          origin: 'jwj330',
          recordKind,
          date,
          month,
          fullName: repo.fullName,
          slug: repo.slug,
          stars: 0, // Enriched from metadata cache or snapshots
          growth: growthVal,
          url: `https://github.com/${repo.fullName}`,
        });
      }
    } catch {
      // Ignore malformed JSON block
    }
  }

  if (foundEcharts) {
    return results;
  }

  // 2. Fallback: Top 500 Markdown table (| 排名 | 仓库 | Stars | 增长 | 创建时间 | 最后更新 |)
  for (const line of markdown.split(/\r?\n/)) {
    const cells = splitMarkdownTableRow(line);
    if (!cells || cells.length < 4) continue;
    if (/排名|仓库|stars/i.test(cells[0]!) || /仓库|repo/i.test(cells[1]!)) continue;

    const repo = extractRepoFromMarkdownCell(cells[1]!);
    if (!repo) continue;

    const stars = parseIntCell(cells[2]!);
    const growth = parseIntCell(cells[3]!);
    const createdAt = cells[4]?.trim() || undefined;

    if (isSuspiciousFakeDelta({ stars, growth, month, createdAt })) {
      continue;
    }

    results.push({
      origin: 'jwj330',
      recordKind: 'anagithub_table_md',
      date,
      month,
      fullName: repo.fullName,
      slug: repo.slug,
      stars,
      growth,
      ...(createdAt && /^\d{4}-\d{2}-\d{2}/.test(createdAt) ? { createdAt } : {}),
      url: repo.url,
    });
  }

  return results;
}

/**
 * Parses `auulb/todayJob` Trending Markdown (`github-trending-YYYY-MM-DD/index.md`).
 * Deduplicates same-day appearances across 日榜 / 周榜 / 月榜 into one day record with max stars.
 */
export function parseTodayJobTrendingMarkdown(
  markdown: string,
  date: string,
  month: string,
): ParsedLegacyObservation[] {
  const bySlug = new Map<string, ParsedLegacyObservation>();

  for (const line of markdown.split(/\r?\n/)) {
    const cells = splitMarkdownTableRow(line);
    if (!cells || cells.length < 3) continue;
    if (/仓库名|repo/i.test(cells[0]!) || /^stars$/i.test(cells[1]!)) continue;

    const repo = extractRepoFromMarkdownCell(cells[0]!);
    if (!repo) continue;

    const stars = parseIntCell(cells[1]!);
    const rawLang = (cells[2] ?? '').trim();
    const language = rawLang && rawLang !== '-' && rawLang !== 'Unknown' ? rawLang : undefined;

    const prev = bySlug.get(repo.slug);
    if (!prev || stars > prev.stars) {
      bySlug.set(repo.slug, {
        origin: 'todayJob',
        recordKind: 'todayjob_trending_md',
        date,
        month,
        fullName: repo.fullName,
        slug: repo.slug,
        stars,
        ...(language ? { language } : prev?.language ? { language: prev.language } : {}),
        url: repo.url,
      });
    }
  }

  return [...bySlug.values()];
}

/**
 * Walks a local `jwj330/jwj330.github.io` clone directory and parses all 4 historical formats,
 * skipping non-data Hugo demo posts and `anagithub20251229`.
 */
export function scanJwj330Directory(jwj330Dir: string): ParsedLegacyObservation[] {
  const observations: ParsedLegacyObservation[] = [];
  if (!fs.existsSync(jwj330Dir)) return observations;

  // 1. Structured JSON under scriptData/
  const scriptDataDir = path.join(jwj330Dir, 'scriptData');
  if (fs.existsSync(scriptDataDir)) {
    const files = fs.readdirSync(scriptDataDir).sort();
    for (const file of files) {
      const fullPath = path.join(scriptDataDir, file);
      if (!fs.statSync(fullPath).isFile()) continue;

      let match = file.match(/^github_top_1000_(\d{8})\.json$/);
      if (match?.[1]) {
        const dt = parseCompactDate(match[1]);
        if (dt) {
          observations.push(
            ...parseJwj330SnapshotJson(
              fs.readFileSync(fullPath, 'utf-8'),
              'top1000_json',
              dt.date,
              dt.month,
            ),
          );
        }
        continue;
      }

      match = file.match(/^github_top_5000_(\d{8})\.json$/);
      if (match?.[1]) {
        const dt = parseCompactDate(match[1]);
        if (dt) {
          observations.push(
            ...parseJwj330SnapshotJson(
              fs.readFileSync(fullPath, 'utf-8'),
              'top5000_json',
              dt.date,
              dt.month,
            ),
          );
        }
        continue;
      }

      match = file.match(/^gharchive_growth_(past_month|past_week|past_24_hours)_(\d{8})\.json$/);
      if (match?.[1] && match[2]) {
        const dt = parseCompactDate(match[2]);
        if (dt) {
          const kind =
            match[1] === 'past_month'
              ? 'gharchive_growth_month'
              : match[1] === 'past_week'
                ? 'gharchive_growth_week'
                : 'gharchive_growth_day';
          observations.push(
            ...parseJwj330GhArchiveGrowthJson(
              fs.readFileSync(fullPath, 'utf-8'),
              kind,
              dt.date,
              dt.month,
            ),
          );
        }
      }
    }
  }

  // 2. Markdown posts under content/post/
  const postsDir = path.join(jwj330Dir, 'content/post');
  if (fs.existsSync(postsDir)) {
    const entries = fs.readdirSync(postsDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      // Strictly match githubYYYYMMDD or anagithubYYYYMMDD; ignores Hugo sample posts
      const langMatch = entry.name.match(/^github(\d{8})(?:\.md)?$/);
      const anaMatch = entry.name.match(/^anagithub(\d{8})(?:\.md)?$/);
      if (!langMatch && !anaMatch) continue;

      const mdPath = entry.isDirectory()
        ? path.join(postsDir, entry.name, 'index.md')
        : path.join(postsDir, entry.name);
      if (!fs.existsSync(mdPath)) continue;

      const rawMd = fs.readFileSync(mdPath, 'utf-8');
      if (langMatch?.[1]) {
        const dt = parseCompactDate(langMatch[1]);
        if (dt) {
          observations.push(...parseJwj330LangTop10Markdown(rawMd, dt.date, dt.month));
        }
      } else if (anaMatch?.[1]) {
        const dt = parseCompactDate(anaMatch[1]);
        if (dt) {
          observations.push(...parseJwj330AnaGithubMarkdown(rawMd, dt.date, dt.month));
        }
      }
    }
  }

  return observations;
}

/**
 * Walks a local `auulb/todayJob` clone directory and parses ONLY `github-trending-YYYY-MM-DD`
 * Markdown files (strictly ignoring 51job and all other non-GitHub posts).
 */
export function scanTodayJobDirectory(todayJobDir: string): ParsedLegacyObservation[] {
  const observations: ParsedLegacyObservation[] = [];
  if (!fs.existsSync(todayJobDir)) return observations;

  const candidateDirs = [path.join(todayJobDir, 'content/post'), todayJobDir];
  const seenFiles = new Set<string>();

  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const match = entry.name.match(/^github-trending-(\d{4}-\d{2}-\d{2})(?:\.md)?$/);
      if (!match?.[1]) continue;

      const date = match[1];
      const month = date.slice(0, 7);
      const mdPath = entry.isDirectory()
        ? path.join(dir, entry.name, 'index.md')
        : path.join(dir, entry.name);
      const resolved = path.resolve(mdPath);
      if (seenFiles.has(resolved) || !fs.existsSync(resolved)) continue;
      seenFiles.add(resolved);

      const rawMd = fs.readFileSync(resolved, 'utf-8');
      observations.push(...parseTodayJobTrendingMarkdown(rawMd, date, month));
    }
  }

  return observations;
}
