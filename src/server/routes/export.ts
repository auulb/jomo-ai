import type { APIRoute } from 'astro';
import { handleExport } from '@src/server/api/export';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  return handleExport(request, createDefaultVipApiDeps());
};
