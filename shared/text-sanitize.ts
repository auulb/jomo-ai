import { FORBIDDEN_EXTERNAL_DOMAINS } from './constants';
import type { Edition } from './types';

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const FORBIDDEN_DOMAIN_ALTERNATION = FORBIDDEN_EXTERNAL_DOMAINS.map(escapeRegex).join('|');
const FORBIDDEN_MD_LINK_REGEX = new RegExp(
  `\\[([^\\]]+)\\]\\(https?:\\/\\/[^)\\s]*(?:${FORBIDDEN_DOMAIN_ALTERNATION})[^)\\s]*\\)`,
  'gi',
);
const FORBIDDEN_URL_REGEX = new RegExp(
  `https?:\\/\\/[^\\s)"'<>]*(?:${FORBIDDEN_DOMAIN_ALTERNATION})[^\\s)"'<>]*`,
  'gi',
);
const FORBIDDEN_BARE_DOMAIN_REGEX = new RegExp(`(?:${FORBIDDEN_DOMAIN_ALTERNATION})`, 'gi');

/**
 * Strips raw HTML tags/comments (e.g. RSS-leaked GTM tracking iframes), Markdown image badges,
 * and forbidden external asset URLs/domains so serialized static HTML and published JSON
 * always respect the Zero-External-Assets guardrail (`shared/forbidden-domains.json`).
 */
export function sanitizeSignalText(raw: string): string {
  if (!raw) return '';
  let text = raw;
  // Strip complete HTML comments properly without stopping at interior "--"
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  // Strip unclosed trailing HTML comments
  text = text.replace(/<!--[\s\S]*$/g, ' ');
  // Strip embedded tracking/media tags along with their inner bodies
  text = text.replace(/<(iframe|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  // Strip any remaining raw HTML tags
  text = text.replace(/<\/?[a-z][a-z0-9-]*(?:\s+[^<>]*)?\/?>/gi, ' ');
  // Strip nested linked Markdown image badges and standalone Markdown images BEFORE link/URL cleanup
  text = text.replace(/\[\s*!\[[^\]]*\]\([^)]*\)\s*\]\([^)]*\)/g, ' ');
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  // Preserve link label when a Markdown link points to a forbidden external domain
  text = text.replace(FORBIDDEN_MD_LINK_REGEX, '$1');
  // Strip bare forbidden external URLs and domain mentions
  text = text.replace(FORBIDDEN_URL_REGEX, ' ');
  text = text.replace(FORBIDDEN_BARE_DOMAIN_REGEX, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

export function sanitizeEditionText(edition: Edition): Edition {
  return {
    ...edition,
    signals: edition.signals.map((sig) => ({
      ...sig,
      title_en: sanitizeSignalText(sig.title_en),
      title_zh: sanitizeSignalText(sig.title_zh),
      summary_zh: sig.summary_zh !== null ? sanitizeSignalText(sig.summary_zh) : null,
      ...(sig.raw_summary_en !== undefined
        ? { raw_summary_en: sanitizeSignalText(sig.raw_summary_en) }
        : {}),
    })),
  };
}
