import { isProTier, type VipAccount } from '@shared/index';
import type { VipApiDeps } from '@src/server/vip/runtime';
import {
  computeEffectiveTier,
  hashSecretToken,
  resolveAuthenticatedAccount,
  type ResolvedAuth,
} from '@src/server/vip/session';
import { errorResponse } from './http';

export type RequireProResult =
  | {
      ok: true;
      auth: ResolvedAuth;
      account: VipAccount;
    }
  | {
      ok: false;
      response: Response;
    };

export async function requireProAccount(
  request: Request,
  deps: VipApiDeps,
  options: {
    allowQueryToken?: boolean;
    requireCookieSession?: boolean;
    proRequiredMessage?: string;
  } = {},
): Promise<RequireProResult> {
  const nowIso = deps.clock.now().toISOString();

  // Optional ?token=<pat> query parameter (used by RSS readers that cannot set Authorization header)
  if (options.allowQueryToken && !options.requireCookieSession) {
    const url = new URL(request.url);
    const queryToken = url.searchParams.get('token')?.trim();
    if (queryToken) {
      const account = await deps.store.getAccountByApiTokenHash(hashSecretToken(queryToken));
      if (!account) {
        return {
          ok: false,
          response: errorResponse(401, '个人访问 Token 无效或已重置', 'INVALID_TOKEN'),
        };
      }
      const effectiveTier = computeEffectiveTier(account, nowIso);
      const isPro = isProTier(effectiveTier);
      if (!isPro) {
        return {
          ok: false,
          response: errorResponse(
            403,
            options.proRequiredMessage ?? '该功能仅限有效 Pro 会员使用',
            'PRO_REQUIRED',
          ),
        };
      }
      const resolvedAccount: VipAccount = { ...account, tier: effectiveTier };
      return {
        ok: true,
        auth: {
          authenticated: true,
          authMethod: 'bearer',
          account: resolvedAccount,
          effectiveTier,
          isPro: true,
        },
        account: resolvedAccount,
      };
    }
  }

  const auth = await resolveAuthenticatedAccount(request, deps);
  if (!auth.authenticated || !auth.account) {
    return {
      ok: false,
      response: errorResponse(401, '请先登录 Pro 会员账号或提供有效个人 Token', 'UNAUTHORIZED'),
    };
  }
  if (options.requireCookieSession && auth.authMethod !== 'cookie') {
    return {
      ok: false,
      response: errorResponse(
        403,
        '个人只读 API Token 不可执行写操作，请通过网页端会话登录后操作',
        'READ_ONLY_TOKEN',
      ),
    };
  }
  if (!auth.isPro) {
    return {
      ok: false,
      response: errorResponse(
        403,
        options.proRequiredMessage ?? '该功能仅限有效 Pro 会员使用',
        'PRO_REQUIRED',
      ),
    };
  }

  return {
    ok: true,
    auth,
    account: auth.account,
  };
}
