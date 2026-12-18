import type { VipErrorResponse } from '@shared/index';

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
  }
  return new Response(JSON.stringify(body), {
    ...init,
    headers,
  });
}

export function errorResponse(status: number, error: string, code?: string): Response {
  const payload: VipErrorResponse = code ? { error, code } : { error };
  return jsonResponse(payload, {
    status,
    headers: { 'Cache-Control': 'no-store' },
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
