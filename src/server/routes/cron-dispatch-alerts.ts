import type { APIRoute } from 'astro';
import { handleCronDispatchAlerts } from '@src/server/api/cron-dispatch-alerts';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleCronDispatchAlerts(request, createDefaultVipApiDeps());
};
