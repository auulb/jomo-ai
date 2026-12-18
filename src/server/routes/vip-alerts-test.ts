import type { APIRoute } from 'astro';
import { handleVipAlertsTest } from '@src/server/api/vip-alerts';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleVipAlertsTest(request, createDefaultVipApiDeps());
};
