import type { APIRoute } from 'astro';
import { handleVipTokenRotate } from '@src/server/api/vip-token-rotate';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleVipTokenRotate(request, createDefaultVipApiDeps());
};
