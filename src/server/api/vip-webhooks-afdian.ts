import { isGithubOAuthEnabled } from '@src/server/vip/github-oauth';
import { AfdianWebhookPaymentProvider, processPaymentWebhook } from '@src/server/vip/payment';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { buildVipMeResponse } from '@src/server/vip/session';
import { errorResponse, jsonResponse } from './http';

const afdianWebhookProvider = new AfdianWebhookPaymentProvider();

export async function handleAfdianWebhook(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const result = await processPaymentWebhook(afdianWebhookProvider, request, {
    store: deps.store,
    clock: deps.clock,
    env: deps.env,
  });

  if (!result.ok) {
    return errorResponse(result.status, result.error, result.code);
  }

  const nowIso = deps.clock.now().toISOString();
  const { fulfilled } = result;
  const alert = await deps.store.getAlertSubscription(fulfilled.account.email);

  return jsonResponse(
    {
      ec: 200,
      em: '',
      ok: true,
      idempotent: fulfilled.idempotent,
      orderId: fulfilled.ledger.orderId,
      plan: fulfilled.plan,
      founderNo: fulfilled.founderNo,
      upgradeCreditCny: fulfilled.upgradeCreditCny,
      netAmountCny: fulfilled.ledger.netAmountCny,
      account: buildVipMeResponse(fulfilled.account, nowIso, alert, {
        githubOauthEnabled: isGithubOAuthEnabled(deps),
      }),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
