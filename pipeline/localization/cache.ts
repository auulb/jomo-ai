import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ControlledTag, SectionId, TranslationStatus } from '@shared/index';
import { daysBetweenDates } from '../rollup';
import { writeJsonAtomic } from '../storage';

export const TRANSLATION_CACHE_RETENTION_DAYS = 60;
export const STANDARD_INPUT_MAX_CHARS = 600;
export const EXTENDED_INPUT_MAX_CHARS = 800;

export interface TranslationCacheEntry {
  canonical_id: string;
  content_hash: string;
  title_zh: string;
  summary_zh: string | null;
  tags: ControlledTag[];
  translation_status: TranslationStatus;
  provider: string;
  translated_at: string;
  last_used_at: string;
}

export interface TranslationCache {
  schema_version: 1;
  updated_at: string;
  entries: Record<string, TranslationCacheEntry>;
}

export function maxInputSummaryCharsForSection(section: SectionId): number {
  return section === 'papers' || section === 'releases'
    ? EXTENDED_INPUT_MAX_CHARS
    : STANDARD_INPUT_MAX_CHARS;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

/**
 * Strips HTML tags and Markdown noise (images, links, code fences, headings, emphasis)
 * and truncates to `maxChars`.
 */
export function cleanTextForLocalization(raw: string, maxChars?: number): string {
  let text = raw || '';
  // Strip fenced code blocks (keep inner text without fences)
  text = text.replace(/```[a-zA-Z0-9_-]*\s*([\s\S]*?)```/g, ' $1 ');
  text = text.replace(/```/g, ' ');
  // Strip HTML tags
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeHtmlEntities(text);
  // Strip Markdown images ![alt](url) -> alt
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, ' ');
  // Convert Markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Strip inline backticks, headings, blockquotes, bold/italic markers
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/(^|\s)#{1,6}\s+/g, ' ');
  text = text.replace(/(^|\n)\s*>\s*/g, ' ');
  text = text.replace(/(\*\*|__|\*|_)/g, '');
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();

  if (maxChars !== undefined && text.length > maxChars) {
    text = text.slice(0, maxChars).trimEnd();
  }
  return text;
}

export function normalizeTitleForHash(titleEn: string): string {
  return cleanTextForLocalization(titleEn);
}

export function prepareSummaryForLocalization(rawSummaryEn: string, section: SectionId): string {
  return cleanTextForLocalization(rawSummaryEn, maxInputSummaryCharsForSection(section));
}

/**
 * Computes deterministic SHA-256 content hash:
 * sha256(normalized_title_en + "\n" + truncated_raw_summary_en)
 */
export function computeContentHash(
  titleEn: string,
  rawSummaryEn: string,
  section: SectionId,
): string {
  const normalizedTitle = normalizeTitleForHash(titleEn);
  const truncatedSummary = prepareSummaryForLocalization(rawSummaryEn, section);
  return crypto
    .createHash('sha256')
    .update(`${normalizedTitle}\n${truncatedSummary}`, 'utf-8')
    .digest('hex');
}

export function createEmptyTranslationCache(isoStr: string): TranslationCache {
  return {
    schema_version: 1,
    updated_at: isoStr,
    entries: {},
  };
}

export function getTranslationCachePath(dataDir: string): string {
  return path.join(dataDir, 'state/translation-cache.json');
}

export function loadTranslationCache(dataDir: string, isoStr: string): TranslationCache {
  const cachePath = getTranslationCachePath(dataDir);
  if (!fs.existsSync(cachePath)) {
    return createEmptyTranslationCache(isoStr);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as TranslationCache;
    if (parsed && parsed.schema_version === 1 && parsed.entries && typeof parsed.entries === 'object') {
      return parsed;
    }
  } catch {
    // Corrupt cache -> start fresh gracefully
  }
  return createEmptyTranslationCache(isoStr);
}

export function saveTranslationCache(
  dataDir: string,
  cache: TranslationCache,
  isoStr: string,
): void {
  cache.updated_at = isoStr;
  writeJsonAtomic(getTranslationCachePath(dataDir), cache);
}

/**
 * Returns a reusable cached entry ONLY when `content_hash` matches AND `translation_status === 'llm_ok'`.
 */
export function lookupReusableCacheEntry(
  cache: TranslationCache,
  canonicalId: string,
  contentHash: string,
  todayDate: string,
): TranslationCacheEntry | null {
  const entry = cache.entries[canonicalId];
  if (!entry) return null;
  if (entry.content_hash !== contentHash) return null;
  if (entry.translation_status !== 'llm_ok') return null;

  entry.last_used_at = todayDate;
  return entry;
}

/**
 * Prunes cache entries whose last_used_at (or translated_at) is older than `retentionDays` (default 60).
 */
export function pruneTranslationCache(
  cache: TranslationCache,
  todayDate: string,
  retentionDays = TRANSLATION_CACHE_RETENTION_DAYS,
): string[] {
  const removed: string[] = [];
  for (const [id, entry] of Object.entries(cache.entries)) {
    const refDate = (entry.last_used_at || entry.translated_at || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(refDate)) {
      delete cache.entries[id];
      removed.push(id);
      continue;
    }
    if (daysBetweenDates(refDate, todayDate) > retentionDays) {
      delete cache.entries[id];
      removed.push(id);
    }
  }
  return removed;
}
