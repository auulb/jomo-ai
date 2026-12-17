import { normalizeArxivId, normalizeRepoSlug } from '../canonical';

const GITHUB_URL_REGEX = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi;
const RESERVED_GITHUB_OWNERS = new Set([
  'trending',
  'search',
  'topics',
  'explore',
  'marketplace',
  'features',
  'sponsors',
  'orgs',
  'settings',
  'login',
  'join',
  'about',
  'site',
]);

/**
 * Extracts normalized `repo:<owner/repo>` canonical IDs from GitHub URLs found in
 * paper metadata fields, abstracts, or arXiv comments.
 */
export function extractGitHubRepoIds(texts: ReadonlyArray<string | null | undefined>): string[] {
  const found = new Set<string>();

  for (const text of texts) {
    if (!text) continue;
    GITHUB_URL_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = GITHUB_URL_REGEX.exec(text)) !== null) {
      const rawSlug = match[1]!.replace(/[.,;:!?)\]}'"]+$/, '');
      const slug = normalizeRepoSlug(rawSlug);
      const [owner, repo] = slug.split('/');
      if (!owner || !repo || RESERVED_GITHUB_OWNERS.has(owner)) {
        continue;
      }
      found.add(`repo:${owner}/${repo}`);
    }
  }

  return [...found];
}

export function buildPapersCoolUrl(bareArxivId: string): string {
  return `https://papers.cool/arxiv/${normalizeArxivId(bareArxivId)}`;
}

export function extractBareArxivId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/(?:arxiv\.org\/(?:abs|pdf|html)\/|oai:arxiv\.org:|arxiv:)(\d{4}\.\d{4,5}(?:v\d+)?)/i);
  if (urlMatch?.[1]) {
    return normalizeArxivId(urlMatch[1]);
  }
  const bareMatch = trimmed.match(/^(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
  if (bareMatch?.[1]) {
    return normalizeArxivId(bareMatch[1]);
  }
  return null;
}
