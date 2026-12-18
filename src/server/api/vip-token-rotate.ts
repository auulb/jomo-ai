import { randomBytes } from 'node:crypto';
import type { TokenRotateResponse } from '@shared/index';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { hashSecretToken } from '@src/server/vip/session';
import { requireProAccount } from './auth-guard';
import { errorResponse, jsonResponse } from './http';

const PAT_PREFIX = 'jomo_pat_';

function generatePersonalAccessToken(): string {
  return `${PAT_PREFIX}${randomBytes(24).toString('base64url')}`;
}

export async function handleVipTokenRotate(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const guard = await requireProAccount(request, deps, {
    requireCookieSession: true,
    proRequiredMessage: '个人只读 API Token 仅限有效 Pro 会员使用',
  });
  if (!guard.ok) {
    return guard.response;
  }

  const plaintext = generatePersonalAccessToken();
  const tokenHash = hashSecretToken(plaintext);
  const updated = await deps.store.setApiTokenHash(guard.account.email, tokenHash);
  if (!updated) {
    return errorResponse(404, '未找到对应会员账户', 'ACCOUNT_NOT_FOUND');
  }

  const payload: TokenRotateResponse = {
    ok: true,
    token: plaintext,
    tokenPrefix: plaintext.slice(0, 14),
    rotatedAt: deps.clock.now().toISOString(),
  };

  return jsonResponse(payload, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
