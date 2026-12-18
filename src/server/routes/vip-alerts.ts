import type { APIRoute } from 'astro';
import { handleVipAlerts } from '@src/server/api/vip-alerts';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  return handleVipAlerts(request, createDefaultVipApiDeps());
};

export const PUT: APIRoute = async ({ request }) => {
  return handleVipAlerts(request, createDefaultVipApiDeps());
};
