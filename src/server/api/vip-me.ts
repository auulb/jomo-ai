import { isGithubOAuthEnabled } from '@src/server/vip/github-oauth';
import { buildVipMeResponse, resolveAuthenticatedAccount } from '@src/server/vip/session';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { errorResponse, jsonResponse } from './http';

export async function handleVipMe(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const nowIso = deps.clock.now().toISOString();
  const githubOauthEnabled = isGithubOAuthEnabled(deps);
  const auth = await resolveAuthenticatedAccount(request, deps);

  if (!auth.authenticated || !auth.account) {
    return jsonResponse(buildVipMeResponse(null, nowIso, null, { githubOauthEnabled }), {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const alert = await deps.store.getAlertSubscription(auth.account.email);
  const rawAccount = await deps.store.getAccountByEmail(auth.account.email);

  return jsonResponse(
    buildVipMeResponse(rawAccount ?? auth.account, nowIso, alert, { githubOauthEnabled }),
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
