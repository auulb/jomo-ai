import type { APIRoute } from 'astro';
import { handleRss } from '@src/server/api/rss';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  return handleRss(request, createDefaultVipApiDeps());
};
