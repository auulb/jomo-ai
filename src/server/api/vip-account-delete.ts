import type { AccountDeleteResponse } from '@shared/index';
import type { VipApiDeps } from '@src/server/vip/runtime';
import {
  buildClearSessionCookieHeader,
  resolveAuthenticatedAccount,
} from '@src/server/vip/session';
import { errorResponse, jsonResponse } from './http';

export async function handleVipAccountDelete(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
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
