import type { VipApiDeps } from '@src/server/vip/runtime';
import { handleArchivePeriod } from './archive';
import { handleCronDispatchAlerts } from './cron-dispatch-alerts';
import { handleExport } from './export';
import { errorResponse, withPreviewRobotsHeader } from './http';
import { handleMcp } from './mcp';
import { handleRss } from './rss';
import { handleVipAccountDelete } from './vip-account-delete';
import { handleVipAlerts, handleVipAlertsTest } from './vip-alerts';
import { handleVipLogout, handleVipRequestOtp, handleVipVerifyOtp } from './vip-auth';
import { handleVipGithubCallback, handleVipGithubStart } from './vip-auth-github';
import { handleVipMe } from './vip-me';
import { handleVipRedeem } from './vip-redeem';
import { handleVipTokenRotate } from './vip-token-rotate';
import { handleAfdianWebhook } from './vip-webhooks-afdian';

export { handleArchivePeriod } from './archive';
export { handleCronDispatchAlerts } from './cron-dispatch-alerts';
export { handleExport } from './export';
export { handleMcp } from './mcp';
export { handleRss } from './rss';
export { handleVipAccountDelete } from './vip-account-delete';
export { handleVipAlerts, handleVipAlertsTest } from './vip-alerts';
export { handleVipLogout, handleVipRequestOtp, handleVipVerifyOtp } from './vip-auth';
export { handleVipGithubCallback, handleVipGithubStart } from './vip-auth-github';
export { handleVipMe } from './vip-me';
export { handleVipRedeem } from './vip-redeem';
export { handleVipTokenRotate } from './vip-token-rotate';
export { handleAfdianWebhook } from './vip-webhooks-afdian';

function normalizeApiPath(pathname: string): string {
  const idx = pathname.indexOf('/api/');
  const apiPath = idx >= 0 ? pathname.slice(idx) : pathname;
  return apiPath.length > 1 ? apiPath.replace(/\/+$/, '') : apiPath;
}

async function dispatchVipApiRequest(request: Request, deps: VipApiDeps): Promise<Response> {
  const url = new URL(request.url);
  const apiPath = normalizeApiPath(url.pathname);

  if (apiPath === '/api/vip/me') {
    return handleVipMe(request, deps);
  }
  if (apiPath === '/api/vip/redeem') {
    return handleVipRedeem(request, deps);
  }
  if (apiPath === '/api/vip/auth/request-otp') {
    return handleVipRequestOtp(request, deps);
  }
  if (apiPath === '/api/vip/auth/verify-otp') {
    return handleVipVerifyOtp(request, deps);
  }
  if (apiPath === '/api/vip/auth/github/start') {
    return handleVipGithubStart(request, deps);
  }
  if (apiPath === '/api/vip/auth/github/callback') {
    return handleVipGithubCallback(request, deps);
  }
  if (apiPath === '/api/vip/logout') {
    return handleVipLogout(request, deps);
  }
  if (apiPath === '/api/vip/account/delete') {
    return handleVipAccountDelete(request, deps);
  }
  if (apiPath === '/api/vip/webhooks/afdian') {
    return handleAfdianWebhook(request, deps);
  }
  if (apiPath === '/api/vip/token/rotate') {
    return handleVipTokenRotate(request, deps);
  }
  if (apiPath === '/api/vip/alerts') {
    return handleVipAlerts(request, deps);
  }
  if (apiPath === '/api/vip/alerts/test') {
    return handleVipAlertsTest(request, deps);
  }
  if (apiPath === '/api/export') {
    return handleExport(request, deps);
  }
  if (apiPath === '/api/rss') {
    return handleRss(request, deps);
  }
  if (apiPath === '/api/mcp') {
    return handleMcp(request, deps);
  }
  if (apiPath === '/api/cron/dispatch-alerts') {
    return handleCronDispatchAlerts(request, deps);
  }
  const archiveMatch = apiPath.match(/^\/api\/archive\/([^/]+)$/);
  if (archiveMatch && archiveMatch[1]) {
    let decodedPeriod: string;
    try {
      decodedPeriod = decodeURIComponent(archiveMatch[1]);
    } catch {
      return errorResponse(400, '无效的归档月份编码', 'INVALID_PERIOD');
    }
    return handleArchivePeriod(request, decodedPeriod, deps);
  }

  return errorResponse(404, `Unknown API route: ${apiPath}`, 'NOT_FOUND');
}

export async function handleVipApiRequest(request: Request, deps: VipApiDeps): Promise<Response> {
  const response = await dispatchVipApiRequest(request, deps);
  return withPreviewRobotsHeader(response, deps.env);
}
