import { isSectionId, type SectionId, type VipErrorResponse } from '@shared/index';

export const PERIOD_RE = /^\d{4}-\d{2}$/;

export function parseSectionParam(
  raw: string | null,
  options: { allowAll: true },
): { ok: true; section: SectionId | 'all' } | { ok: false; response: Response };
export function parseSectionParam(
  raw: string | null,
  options?: { allowAll?: false },
): { ok: true; section: SectionId | null } | { ok: false; response: Response };
export function parseSectionParam(
  raw: string | null,
  options: { allowAll?: boolean } = {},
): { ok: true; section: SectionId | 'all' | null } | { ok: false; response: Response } {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '' || (options.allowAll && trimmed === 'all')) {
    return { ok: true, section: options.allowAll ? 'all' : null };
  }
  if (isSectionId(trimmed)) {
    return { ok: true, section: trimmed };
  }
  return {
    ok: false,
    response: errorResponse(400, `无效的栏目 ID: ${trimmed}`, 'INVALID_SECTION'),
  };
}

export function isPreviewEnvironment(env?: Record<string, string | undefined>): boolean {
  const raw = env !== undefined ? env.VERCEL_ENV : process.env.VERCEL_ENV;
  return (raw ?? '').trim().toLowerCase() === 'preview';
}

export function withPreviewRobotsHeader(
  response: Response,
  env?: Record<string, string | undefined>,
): Response {
  if (!isPreviewEnvironment(env)) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (!headers.has('X-Robots-Tag')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
  }
  if (isPreviewEnvironment() && !headers.has('X-Robots-Tag')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return new Response(JSON.stringify(body), {
    ...init,
    headers,
  });
}

export function errorResponse(
  status: number,
  error: string,
  code?: string,
  extra?: Partial<VipErrorResponse>,
  headers?: HeadersInit,
): Response {
  const payload: VipErrorResponse = {
    error,
    ...(code ? { code } : {}),
    ...extra,
  };
  const mergedHeaders = new Headers(headers);
  mergedHeaders.set('Cache-Control', 'no-store');
  return jsonResponse(payload, {
    status,
    headers: mergedHeaders,
  });
}

export async function readJsonBody<T = Record<string, unknown>>(
  request: Request,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  try {
    const parsed = (await request.json()) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        response: errorResponse(400, '请求体必须为 JSON 对象', 'INVALID_JSON'),
      };
    }
    return { ok: true, data: parsed as T };
  } catch {
    return {
      ok: false,
      response: errorResponse(400, '无法解析请求体 JSON', 'INVALID_JSON'),
    };
  }
}
