import type { VipApiDeps } from '@src/server/vip/runtime';
import { handleArchivePeriod } from './archive';
import { errorResponse } from './http';
import { handleVipMe } from './vip-me';
import { handleVipRedeem } from './vip-redeem';

export { handleArchivePeriod } from './archive';
export { handleVipMe } from './vip-me';
export { handleVipRedeem } from './vip-redeem';

function normalizeApiPath(pathname: string): string {
  const idx = pathname.indexOf('/api/');
  const apiPath = idx >= 0 ? pathname.slice(idx) : pathname;
  return apiPath.length > 1 ? apiPath.replace(/\/+$/, '') : apiPath;
}

export async function handleVipApiRequest(request: Request, deps: VipApiDeps): Promise<Response> {
  const url = new URL(request.url);
  const apiPath = normalizeApiPath(url.pathname);

  if (apiPath === '/api/vip/me') {
    return handleVipMe(request, deps);
  }
  if (apiPath === '/api/vip/redeem') {
    return handleVipRedeem(request, deps);
  }
  const archiveMatch = apiPath.match(/^\/api\/archive\/([^/]+)$/);
  if (archiveMatch && archiveMatch[1]) {
    return handleArchivePeriod(request, decodeURIComponent(archiveMatch[1]), deps);
  }

  return errorResponse(404, `Unknown API route: ${apiPath}`, 'NOT_FOUND');
}
