import type { APIRoute } from 'astro';
import { handleArchivePeriod } from '@src/server/api/archive';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const GET: APIRoute = async ({ request, params }) => {
  return handleArchivePeriod(request, params.period ?? '', createDefaultVipApiDeps());
};
