import type { AccountDeleteResponse } from '@shared/index';
import type { VipApiDeps } from '@src/server/vip/runtime';
import {
  buildClearSessionCookieHeader,
  resolveAuthenticatedAccount,
} from '@src/server/vip/session';
import { errorResponse, jsonResponse, readJsonBody } from './http';

function isAllowedOrigin(request: Request, deps: VipApiDeps): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const originHeader = request.headers.get('origin')?.trim();
  if (!originHeader) {
    return true;
  }

  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(request.url).origin);
  } catch {
    return false;
  }
  if (deps.siteUrl?.trim()) {
    try {
      allowedOrigins.add(new URL(deps.siteUrl.trim()).origin);
    } catch {
      // Ignore malformed siteUrl
    }
  }

  return allowedOrigins.has(originHeader);
}

export async function handleVipAccountDelete(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  if (!isAllowedOrigin(request, deps)) {
    return errorResponse(403, '拒绝跨站账号注销请求', 'CSRF_REJECTED');
  }

  const auth = await resolveAuthenticatedAccount(request, deps);
  if (!auth.authenticated || !auth.account) {
    return errorResponse(401, '请先登录账号后再执行注销操作', 'UNAUTHORIZED');
  }

  if (auth.authMethod !== 'cookie') {
    return errorResponse(
      403,
      '个人只读 API Token 不可执行账号注销，请通过网页端会话登录后操作',
      'READ_ONLY_TOKEN',
    );
  }

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return errorResponse(
      400,
      '账号注销请求必须使用 application/json 并包含二次确认参数',
      'INVALID_CONTENT_TYPE',
    );
  }

  const parsed = await readJsonBody<{ confirm?: unknown }>(request);
  if (!parsed.ok) {
    return parsed.response;
  }
  if (parsed.data.confirm !== true) {
    return errorResponse(
      400,
      '请提供明确确认参数 { "confirm": true } 以执行账号注销',
      'CONFIRMATION_REQUIRED',
    );
  }

  const nowIso = deps.clock.now().toISOString();
  await deps.store.deleteAccountAndAnonymize(auth.account.email, nowIso);

  const clearCookie = buildClearSessionCookieHeader({
    secure: Boolean(deps.isProduction),
  });

  const payload: AccountDeleteResponse = {
    ok: true,
    deleted: true,
  };

  return jsonResponse(payload, {
    status: 200,
    headers: {
      'Set-Cookie': clearCookie,
      'Cache-Control': 'no-store',
    },
  });
}
