import type { APIRoute } from 'astro';
import { handleMcp } from '@src/server/api/mcp';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleMcp(request, createDefaultVipApiDeps());
};
