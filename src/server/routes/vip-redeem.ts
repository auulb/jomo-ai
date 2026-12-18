import type { APIRoute } from 'astro';
import { handleVipRedeem } from '@src/server/api/vip-redeem';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleVipRedeem(request, createDefaultVipApiDeps());
};
