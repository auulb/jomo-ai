import type { APIRoute } from 'astro';
import { handleVipMe } from '@src/server/api/vip-me';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  return handleVipMe(request, createDefaultVipApiDeps());
};
