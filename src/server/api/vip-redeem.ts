import { isValidEmail, normalizeEmail, type RedeemResponse } from '@shared/index';
import { isGithubOAuthEnabled } from '@src/server/vip/github-oauth';
import { redeemCodeOrder } from '@src/server/vip/payment';
import type { VipApiDeps } from '@src/server/vip/runtime';
import {
  buildSessionCookieHeader,
  buildVipMeResponse,
  resolveAuthenticatedAccount,
  signSessionToken,
} from '@src/server/vip/session';
import { errorResponse, jsonResponse, readJsonBody } from './http';

interface RedeemRequestBody {
  email?: unknown;
  code?: unknown;
}

export async function handleVipRedeem(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const parsed = await readJsonBody<RedeemRequestBody>(request);
  if (!parsed.ok) {
    return parsed.response;
  }

  const rawEmail = typeof parsed.data.email === 'string' ? parsed.data.email : '';
  const rawCode = typeof parsed.data.code === 'string' ? parsed.data.code.trim() : '';

  if (!isValidEmail(rawEmail)) {
    return errorResponse(400, '请输入有效的邮箱地址', 'INVALID_EMAIL');
  }
  if (rawCode.length < 4) {
    return errorResponse(400, '请输入有效的兑换码', 'INVALID_CODE');
  }

  const email = normalizeEmail(rawEmail);
  const nowDate = deps.clock.now();
  const nowIso = nowDate.toISOString();

  // Prevent Account Takeover: if an account already exists for `email`,
  // require an active Cookie session belonging to that exact email before redeeming.
  const existingAccount = await deps.store.getAccountByEmail(email);
  if (existingAccount) {
    const auth = await resolveAuthenticatedAccount(request, deps);
    if (!auth.authenticated || auth.authMethod !== 'cookie' || auth.account?.email !== email) {
      return errorResponse(
        403,
        '该邮箱已存在 JOMO 账号，请先通过邮箱验证码登录后再使用兑换码续费或升级',
        'EXISTING_ACCOUNT_LOGIN_REQUIRED',
      );
    }
  }

  const claimed = await redeemCodeOrder(
    { email, code: rawCode },
    { store: deps.store, clock: deps.clock },
  );

  if (!claimed.ok) {
    if (claimed.reason === 'already_redeemed') {
      return errorResponse(409, '该兑换码已被核销，不可重复使用', 'ALREADY_REDEEMED');
    }
    if (claimed.reason === 'revoked') {
      return errorResponse(409, '该兑换码已作废', 'CODE_REVOKED');
    }
    return errorResponse(400, '兑换码无效，请检查拼写后重试', 'INVALID_CODE');
  }

  const alert = await deps.store.getAlertSubscription(claimed.account.email);
  const sessionToken = signSessionToken(
    claimed.account.email,
    deps.sessionSecret,
    nowDate.getTime(),
  );
  const setCookie = buildSessionCookieHeader(sessionToken, {
    secure: Boolean(deps.isProduction),
  });

  const payload: RedeemResponse = {
    ok: true,
    account: buildVipMeResponse(claimed.account, nowIso, alert, {
      githubOauthEnabled: isGithubOAuthEnabled(deps),
    }),
    plan: claimed.plan,
    founderNo: claimed.founderNo,
    upgradeCreditCny: claimed.upgradeCreditCny,
  };

  return jsonResponse(payload, {
    status: 200,
    headers: {
      'Set-Cookie': setCookie,
      'Cache-Control': 'no-store',
    },
  });
}
