import * as cheerio from 'cheerio';
import { normalizeRepoSlug } from '../canonical';
import type { AdapterContext, EventPriorTier, RawSourceItem, SourceAdapter } from '../types';
import { loadEtagCache, saveEtagCache } from './etag-cache';

export type SemverBump = 'major' | 'minor' | 'patch';

export interface ParsedGitHubRelease {
  repoSlug: string;
  tagName: string;
  title: string;
  htmlUrl: string;
  publishedAt: string;
  body: string;
  prerelease: boolean;
  draft: boolean;
}

interface RawGitHubReleaseJson {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  created_at?: unknown;
  body?: unknown;
  prerelease?: unknown;
  draft?: unknown;
}

const DEFAULT_ATOM_REPOS = ['openai/codex', 'ggml-org/llama.cpp', 'ollama/ollama'];
const PRERELEASE_PATTERN =
  /(?:^|[-._+@/\s])(alpha|beta|rc|canary|nightly|dev|preview|pre|snapshot|next)(?:$|[-._+\d\s])/i;

function stripHtmlAndCollapse(raw: string): string {
  if (!raw) return '';
  const $ = cheerio.load(raw);
  return $.text().replace(/\s+/g, ' ').trim();
}

export function isPrereleaseRelease(tagName: string, title = '', prereleaseFlag = false): boolean {
  if (prereleaseFlag) return true;
  return PRERELEASE_PATTERN.test(tagName) || PRERELEASE_PATTERN.test(title);
}

/**
 * Classifies a release tag as major, minor, or patch for event prior scoring:
 * - major (X.0.0 where X >= 1): tier1, prior 70 (range 68..72)
 * - minor (X.Y.0 where Y >= 1): tier3, prior 53 (upper tier3, range 44..54)
 * - patch (X.Y.Z where Z >= 1, or non-semver build tag): tier3, prior 46 (lower tier3)
 */
export function classifySemverBump(tagName: string): {
  bump: SemverBump;
  tier: EventPriorTier;
  priorScore: number;
} {
  const m = tagName.match(/(?:^|[^0-9])v?(\d+)\.(\d+)(?:\.(\d+))?(?:$|[^0-9])/i);
  if (m) {
    const major = Number.parseInt(m[1]!, 10);
    const minor = Number.parseInt(m[2]!, 10);
    const patch = m[3] !== undefined ? Number.parseInt(m[3], 10) : 0;

    if (major >= 1 && minor === 0 && patch === 0) {
      return { bump: 'major', tier: 'tier1', priorScore: 70 };
    }
    if (minor >= 1 && patch === 0) {
      return { bump: 'minor', tier: 'tier3', priorScore: 53 };
    }
  }
  return { bump: 'patch', tier: 'tier3', priorScore: 46 };
}

function isMonorepoSubpackageTag(repoSlug: string, tagName: string): boolean {
  if (repoSlug === 'vercel/ai') {
    return !/^ai@\d+/i.test(tagName) && !/^v?\d+\.\d+/i.test(tagName);
  }
  return false;
}

export function parseGitHubReleaseLatestJson(
  jsonText: string,
  repoSlug: string,
): ParsedGitHubRelease | null {
  const raw = JSON.parse(jsonText) as RawGitHubReleaseJson;
  if (!raw || typeof raw.tag_name !== 'string' || !raw.tag_name.trim()) {
    return null;
  }

  const normalizedSlug = normalizeRepoSlug(repoSlug);
  const tagName = raw.tag_name.trim();
  const title =
    typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `${normalizedSlug} ${tagName}`;
  const htmlUrl =
    typeof raw.html_url === 'string' && raw.html_url.trim()
      ? raw.html_url.trim()
      : `https://github.com/${normalizedSlug}/releases/tag/${encodeURIComponent(tagName)}`;
  const publishedAt =
    (typeof raw.published_at === 'string' && raw.published_at.trim()) ||
    (typeof raw.created_at === 'string' && raw.created_at.trim()) ||
    '';
  const body =
    typeof raw.body === 'string'
      ? raw.body.replace(/[#*`>_]/g, ' ').replace(/\s+/g, ' ').trim()
      : '';

  return {
    repoSlug: normalizedSlug,
    tagName,
    title,
    htmlUrl,
    publishedAt,
    body,
    prerelease: raw.prerelease === true,
    draft: raw.draft === true,
  };
}

export function parseGitHubReleasesAtom(
  xmlText: string,
  repoSlug: string,
): ParsedGitHubRelease[] {
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const normalizedSlug = normalizeRepoSlug(repoSlug);
  const releases: ParsedGitHubRelease[] = [];

  $('entry').each((_, elem) => {
    const entry = $(elem);
    const linkHref = entry.find('link[rel="alternate"]').attr('href')?.trim() ||
      entry.find('link').first().attr('href')?.trim() ||
      '';
    const titleText = entry.find('title').first().text().trim();
    const updatedText = entry.find('updated').first().text().trim();
    const contentRaw = entry.find('content').first().text().trim();

    let tagName = '';
    const tagFromLink = linkHref.match(/\/releases\/tag\/([^/?#]+)/i)?.[1];
    if (tagFromLink) {
      tagName = decodeURIComponent(tagFromLink);
    } else {
      const idText = entry.find('id').first().text().trim();
      const idParts = idText.split('/');
      tagName = idParts[idParts.length - 1] || titleText;
    }

    if (!tagName) return;

    const htmlUrl =
      linkHref ||
      `https://github.com/${normalizedSlug}/releases/tag/${encodeURIComponent(tagName)}`;

    releases.push({
      repoSlug: normalizedSlug,
      tagName,
      title: titleText || `${normalizedSlug} ${tagName}`,
      htmlUrl,
      publishedAt: updatedText,
      body: stripHtmlAndCollapse(contentRaw),
      prerelease: isPrereleaseRelease(tagName, titleText, false),
      draft: false,
    });
  });

  return releases;
}

function isWithinMaxAge(publishedAt: string, nowMs: number, maxAgeDays: number): boolean {
  if (!publishedAt) return true;
  const ts = Date.parse(publishedAt);
  if (Number.isNaN(ts)) return true;
  const ageDays = (nowMs - ts) / 86_400_000;
  return ageDays <= maxAgeDays;
}

export const githubReleasesAdapter: SourceAdapter = {
  id: 'github_releases',
  name: 'GitHub Releases',
  section: 'releases',
  timeoutMs: 60_000,

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.github_releases;
    const quota = sourceCfg?.daily_quota ?? 25;
    const maxAgeDays = sourceCfg?.thresholds?.max_age_days ?? 30;
    const repos = ctx.sourcesConfig.github_releases_repos ?? [];
    if (repos.length === 0) return [];

    const atomRepos = new Set(
      (ctx.sourcesConfig.github_releases_atom_repos ?? DEFAULT_ATOM_REPOS).map((r) =>
        normalizeRepoSlug(r),
      ),
    );
    const token = ctx.env.GITHUB_TOKEN?.trim();
    const now = ctx.clock.now();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const etagStore = loadEtagCache(ctx.dataDir);
    let etagDirty = false;
    const items: RawSourceItem[] = [];
    let respondedRepos = 0;
    let lastError: Error | null = null;

    const restHeadersBase: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'JOMO-AI-Tracker/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) {
      restHeadersBase.Authorization = `Bearer ${token}`;
    }

    const atomHeadersBase: Record<string, string> = {
      Accept: 'application/atom+xml,application/xml,text/xml',
      'User-Agent': 'JOMO-AI-Tracker/1.0',
    };

    const fetchViaAtom = async (
      repoDisplay: string,
      repoSlug: string,
    ): Promise<{ release: ParsedGitHubRelease | null; notModified: boolean }> => {
      const atomUrl = `https://github.com/${repoDisplay}/releases.atom`;
      const cacheKey = `gh_release_atom:${repoSlug}`;
      const cached = etagStore.entries[cacheKey];
      const headers: Record<string, string> = { ...atomHeadersBase };
      if (cached?.etag) {
        headers['If-None-Match'] = cached.etag;
      }

      const res = await ctx.httpClient.request({
        url: atomUrl,
        method: 'GET',
        headers,
        timeoutMs: 15_000,
      });

      if (res.status === 304) {
        return { release: null, notModified: true };
      }
      if (!res.ok) {
        throw new Error(`GitHub Releases Atom HTTP ${res.status} for ${repoDisplay}`);
      }

      const candidates = parseGitHubReleasesAtom(res.text, repoSlug);
      const formal = candidates.find(
        (rel) =>
          !rel.draft &&
          !isPrereleaseRelease(rel.tagName, rel.title, rel.prerelease) &&
          !isMonorepoSubpackageTag(repoSlug, rel.tagName) &&
          isWithinMaxAge(rel.publishedAt, nowMs, maxAgeDays),
      );

      const newEtag = res.headers.etag;
      if (newEtag) {
        etagStore.entries[cacheKey] = {
          etag: newEtag,
          ...(formal ? { lastTag: formal.tagName } : {}),
          updatedAt: nowIso,
        };
        etagDirty = true;
      }

      if (formal && cached?.lastTag && cached.lastTag === formal.tagName) {
        return { release: null, notModified: true };
      }

      return { release: formal ?? null, notModified: false };
    };

    for (const repoRaw of repos) {
      const repoDisplay = repoRaw.trim().replace(/^\/+|\/+$/g, '');
      const repoSlug = normalizeRepoSlug(repoDisplay);
      if (!repoSlug.includes('/')) continue;

      try {
        let selected: ParsedGitHubRelease | null = null;

        if (atomRepos.has(repoSlug)) {
          const atomOutcome = await fetchViaAtom(repoDisplay, repoSlug);
          respondedRepos += 1;
          selected = atomOutcome.release;
        } else {
          const restUrl = `https://api.github.com/repos/${repoDisplay}/releases/latest`;
          const cacheKey = `gh_release_rest:${repoSlug}`;
          const cached = etagStore.entries[cacheKey];
          const headers: Record<string, string> = { ...restHeadersBase };
          if (cached?.etag) {
            headers['If-None-Match'] = cached.etag;
          }

          const res = await ctx.httpClient.request({
            url: restUrl,
            method: 'GET',
            headers,
            timeoutMs: 15_000,
          });

          if (res.status === 304) {
            respondedRepos += 1;
            continue;
          }

          if (res.ok) {
            respondedRepos += 1;
            const parsed = parseGitHubReleaseLatestJson(res.text, repoSlug);
            const newEtag = res.headers.etag;
            if (newEtag || parsed) {
              etagStore.entries[cacheKey] = {
                etag: newEtag ?? cached?.etag ?? '',
                ...(parsed ? { lastTag: parsed.tagName } : {}),
                updatedAt: nowIso,
              };
              etagDirty = true;
            }
            if (parsed && cached?.lastTag && cached.lastTag === parsed.tagName) {
              continue;
            }
            if (
              parsed &&
              !parsed.draft &&
              !isPrereleaseRelease(parsed.tagName, parsed.title, parsed.prerelease) &&
              !isMonorepoSubpackageTag(repoSlug, parsed.tagName) &&
              isWithinMaxAge(parsed.publishedAt, nowMs, maxAgeDays)
            ) {
              selected = parsed;
            }
          } else if (res.status === 404 || res.status === 403) {
            // Repo may have only prereleases or hit REST limit -> try zero-quota Atom fallback
            try {
              const atomOutcome = await fetchViaAtom(repoDisplay, repoSlug);
              respondedRepos += 1;
              selected = atomOutcome.release;
            } catch {
              // Treat missing release feed as no recent formal release (404 is normal)
              if (res.status === 404) {
                respondedRepos += 1;
              } else {
                lastError = new Error(`GitHub Releases HTTP ${res.status} for ${repoDisplay}`);
              }
            }
          } else {
            lastError = new Error(`GitHub Releases HTTP ${res.status} for ${repoDisplay}`);
          }
        }

        if (!selected) continue;

        const { tier, priorScore } = classifySemverBump(selected.tagName);
        const titleEn = selected.title.includes(selected.tagName)
          ? `${repoDisplay} ${selected.title}`
          : `${repoDisplay} ${selected.tagName} — ${selected.title}`;
        const summaryEn = selected.body
          ? selected.body.slice(0, 800)
          : `Formal release ${selected.tagName} of ${repoDisplay}.`;

        items.push({
          canonicalId: `release:${repoSlug}@${selected.tagName}`,
          section: 'releases',
          sourceId: 'github_releases',
          sourceLabel: 'GitHub Releases',
          titleEn,
          rawSummaryEn: summaryEn,
          url: selected.htmlUrl,
          publishedAt: selected.publishedAt || nowIso,
          metricKind: 'release',
          metricValue: 1,
          nativeDelta24h: 1,
          unitLabel: '版本',
          badge: selected.tagName,
          isEventSource: true,
          eventPriorTier: tier,
          eventPriorScore: priorScore,
          sourceEntry: {
            label: 'GitHub Releases',
            value: selected.tagName,
            url: selected.htmlUrl,
          },
          aiFilterRequired: sourceCfg?.ai_filter ?? false,
        });
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (etagDirty) {
      saveEtagCache(ctx.dataDir, etagStore);
    }

    if (respondedRepos === 0 && lastError) {
      throw lastError;
    }

    items.sort(
      (a, b) =>
        (b.eventPriorScore ?? 0) - (a.eventPriorScore ?? 0) ||
        b.publishedAt.localeCompare(a.publishedAt),
    );
    return items.slice(0, quota);
  },
};
