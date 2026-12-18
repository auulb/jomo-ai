import fs from 'node:fs';
import { writeJsonAtomic } from '../storage';
import type { HttpClient } from '../types';
import type { RepoMetadataCache, RepoMetadataCacheEntry } from './types';

export function createEmptyMetadataCache(isoStr: string): RepoMetadataCache {
  return {
    schema_version: 1,
    updated_at: isoStr,
    repos: {},
  };
}

export function loadMetadataCache(cachePath: string, isoStr: string): RepoMetadataCache {
  if (!fs.existsSync(cachePath)) {
    return createEmptyMetadataCache(isoStr);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as RepoMetadataCache;
    if (parsed && parsed.schema_version === 1 && parsed.repos && typeof parsed.repos === 'object') {
      return parsed;
    }
  } catch {
    // Corrupt cache -> start cleanly
  }
  return createEmptyMetadataCache(isoStr);
}

export function saveMetadataCache(
  cachePath: string,
  cache: RepoMetadataCache,
  isoStr: string,
): void {
  cache.updated_at = isoStr;
  writeJsonAtomic(cachePath, cache);
}

interface GitHubApiRepoResponse {
  full_name?: unknown;
  description?: unknown;
  topics?: unknown;
  language?: unknown;
  stargazers_count?: unknown;
  created_at?: unknown;
  archived?: unknown;
}

export interface EnrichMetadataOptions {
  slugsToEnrich: readonly string[];
  cachePath: string;
  httpClient: HttpClient;
  isoStr: string;
  githubToken?: string;
  maxConcurrency?: number;
  skipFetch?: boolean;
}

export interface EnrichMetadataResult {
  cache: RepoMetadataCache;
  fetchedFromApi: number;
  reusedFromCache: number;
  rateLimitStopped: boolean;
}

/**
 * Enriches unique GitHub `owner/repo` slugs missing description or topics via GitHub REST API,
 * persisting every resolved entry (including 404 `not_found: true`) to `cachePath` so reruns
 * make zero duplicate API requests.
 */
export async function enrichRepoMetadataWithCache(
  options: EnrichMetadataOptions,
): Promise<EnrichMetadataResult> {
  const { cachePath, httpClient, isoStr, githubToken } = options;
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? 6);
  const cache = loadMetadataCache(cachePath, isoStr);

  const uniqueSlugs = [...new Set(options.slugsToEnrich.map((s) => s.toLowerCase()))];
  const uncachedSlugs: string[] = [];
  let reusedFromCache = 0;

  for (const slug of uniqueSlugs) {
    if (cache.repos[slug]) {
      reusedFromCache += 1;
    } else {
      uncachedSlugs.push(slug);
    }
  }

  if (options.skipFetch || uncachedSlugs.length === 0) {
    if (!fs.existsSync(cachePath)) {
      saveMetadataCache(cachePath, cache, isoStr);
    }
    return {
      cache,
      fetchedFromApi: 0,
      reusedFromCache,
      rateLimitStopped: false,
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JOMO-AI-Tracker/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }

  let fetchedFromApi = 0;
  let rateLimitStopped = false;
  let nextIndex = 0;
  let dirtyCount = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      if (rateLimitStopped) return;
      const idx = nextIndex;
      if (idx >= uncachedSlugs.length) return;
      nextIndex += 1;

      const slug = uncachedSlugs[idx]!;
      try {
        const res = await httpClient.request({
          url: `https://api.github.com/repos/${slug}`,
          method: 'GET',
          headers,
          timeoutMs: 15_000,
        });

        const remainingHeader = res.headers['x-ratelimit-remaining'];
        const retryAfterHeader = res.headers['retry-after'];
        if (remainingHeader !== undefined && Number(remainingHeader) === 0) {
          rateLimitStopped = true;
        }

        const isRateLimited403 =
          res.status === 403 &&
          ((remainingHeader !== undefined && Number(remainingHeader) === 0) ||
            Boolean(retryAfterHeader) ||
            /rate\s*limit|abuse\s*detection/i.test(res.text));

        if (res.status === 429 || isRateLimited403) {
          // Rate-limited -> do NOT poison cache; stop further calls cleanly
          rateLimitStopped = true;
          return;
        }

        if (res.status === 403 || res.status === 404 || res.status === 410 || res.status === 451) {
          cache.repos[slug] = {
            full_name: slug,
            description: '',
            topics: [],
            language: null,
            stargazers_count: 0,
            created_at: null,
            archived: false,
            not_found: true,
            fetched_at: isoStr,
          };
          fetchedFromApi += 1;
          dirtyCount += 1;
        } else if (res.ok) {
          let payload: GitHubApiRepoResponse = {};
          try {
            payload = JSON.parse(res.text) as GitHubApiRepoResponse;
          } catch {
            continue;
          }
          const entry: RepoMetadataCacheEntry = {
            full_name:
              typeof payload.full_name === 'string' && payload.full_name.includes('/')
                ? payload.full_name
                : slug,
            description:
              typeof payload.description === 'string' ? payload.description.trim() : '',
            topics: Array.isArray(payload.topics)
              ? payload.topics.filter((t): t is string => typeof t === 'string' && t.length > 0)
              : [],
            language: typeof payload.language === 'string' ? payload.language : null,
            stargazers_count:
              typeof payload.stargazers_count === 'number' &&
              Number.isFinite(payload.stargazers_count)
                ? payload.stargazers_count
                : 0,
            created_at: typeof payload.created_at === 'string' ? payload.created_at : null,
            archived: payload.archived === true,
            not_found: false,
            fetched_at: isoStr,
          };
          cache.repos[slug] = entry;
          fetchedFromApi += 1;
          dirtyCount += 1;
        }

        if (dirtyCount >= 25) {
          dirtyCount = 0;
          saveMetadataCache(cachePath, cache, isoStr);
        }
      } catch {
        // Transient network error: leave uncached for next rerun
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(maxConcurrency, uncachedSlugs.length) },
    () => worker(),
  );
  await Promise.all(workers);

  saveMetadataCache(cachePath, cache, isoStr);

  return {
    cache,
    fetchedFromApi,
    reusedFromCache,
    rateLimitStopped,
  };
}
