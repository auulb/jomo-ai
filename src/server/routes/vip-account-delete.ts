import type { APIRoute } from 'astro';
import { handleVipAccountDelete } from '@src/server/api/vip-account-delete';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleVipAccountDelete(request, createDefaultVipApiDeps());
};
