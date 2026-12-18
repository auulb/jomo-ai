import type { APIRoute } from 'astro';
import { handleAfdianWebhook } from '@src/server/api/vip-webhooks-afdian';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleAfdianWebhook(request, createDefaultVipApiDeps());
};
