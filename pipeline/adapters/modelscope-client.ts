import type { HttpClient, HttpRequest, HttpResponse } from '../types';

export const MODELSCOPE_PRIMARY_ORIGIN = 'https://modelscope.ai';
export const MODELSCOPE_FALLBACK_ORIGIN = 'https://modelscope.cn';

/**
 * Rewrites any ModelScope international (.ai) URL to domestic direct-access https://modelscope.cn/...
 */
export function normalizeModelScopeUrl(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\/(?:www\.)?modelscope\.ai(?:\/|$)/i.test(trimmed)) {
    return trimmed.replace(/^https?:\/\/(?:www\.)?modelscope\.ai/i, MODELSCOPE_FALLBACK_ORIGIN);
  }
  if (/^http:\/\/(?:www\.)?modelscope\.cn(?:\/|$)/i.test(trimmed)) {
    return trimmed.replace(/^http:\/\/(?:www\.)?modelscope\.cn/i, MODELSCOPE_FALLBACK_ORIGIN);
  }
  return trimmed;
}

export function buildModelScopePublicUrl(
  kind: 'models' | 'studios' | 'datasets',
  slug: string,
): string {
  const cleanSlug = slug.replace(/^\/+/, '').replace(/\/+$/, '');
  return normalizeModelScopeUrl(`${MODELSCOPE_FALLBACK_ORIGIN}/${kind}/${cleanSlug}`);
}

export function epochToIsoString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      const ms = numeric > 1e12 ? numeric : numeric * 1000;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
}

function isValidModelScopeJsonResponse(res: HttpResponse): boolean {
  if (!res.ok) return false;
  try {
    const parsed = JSON.parse(res.text) as { Code?: unknown; Success?: unknown };
    if (typeof parsed.Code === 'number' && parsed.Code !== 200) {
      return false;
    }
    if (parsed.Success === false) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface ModelScopeFetchResult {
  response: HttpResponse;
  originUsed: typeof MODELSCOPE_PRIMARY_ORIGIN | typeof MODELSCOPE_FALLBACK_ORIGIN;
  usedFallback: boolean;
}

/**
 * Dual-domain ModelScope fetcher:
 * 1. Tries https://modelscope.ai first (better connectivity from overseas GitHub Actions).
 * 2. On network error, non-2xx HTTP status, WAF/HTML response, or non-200 API Code,
 *    automatically falls back to https://modelscope.cn.
 */
export const MODELSCOPE_PRIMARY_TIMEOUT_MS = 10_000;

export async function requestModelScopeWithFallback(
  httpClient: HttpClient,
  pathAndQuery: string,
  init: Omit<HttpRequest, 'url'> = {},
): Promise<ModelScopeFetchResult> {
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
    Accept: 'application/json',
    ...init.headers,
  };

  let primaryErr: string | undefined;
  try {
    const primaryRes = await httpClient.request({
      ...init,
      url: `${MODELSCOPE_PRIMARY_ORIGIN}${normalizedPath}`,
      headers: baseHeaders,
      timeoutMs: Math.min(init.timeoutMs ?? MODELSCOPE_PRIMARY_TIMEOUT_MS, MODELSCOPE_PRIMARY_TIMEOUT_MS),
    });
    if (isValidModelScopeJsonResponse(primaryRes)) {
      return {
        response: primaryRes,
        originUsed: MODELSCOPE_PRIMARY_ORIGIN,
        usedFallback: false,
      };
    }
    primaryErr = `HTTP ${primaryRes.status}`;
  } catch (err) {
    primaryErr = err instanceof Error ? err.message : String(err);
  }

  let fallbackErr: string | undefined;
  try {
    const fallbackRes = await httpClient.request({
      ...init,
      url: `${MODELSCOPE_FALLBACK_ORIGIN}${normalizedPath}`,
      headers: baseHeaders,
      timeoutMs: init.timeoutMs ?? 15_000,
    });
    if (isValidModelScopeJsonResponse(fallbackRes)) {
      return {
        response: fallbackRes,
        originUsed: MODELSCOPE_FALLBACK_ORIGIN,
        usedFallback: true,
      };
    }
    fallbackErr = `HTTP ${fallbackRes.status}`;
  } catch (err) {
    fallbackErr = err instanceof Error ? err.message : String(err);
  }

  throw new Error(
    `ModelScope request failed on both domains for ${normalizedPath} (modelscope.ai: ${primaryErr}; modelscope.cn: ${fallbackErr})`,
  );
}
