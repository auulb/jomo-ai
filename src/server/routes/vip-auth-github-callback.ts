import type { APIRoute } from 'astro';
import { handleVipGithubCallback } from '@src/server/api/vip-auth-github';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  return handleVipGithubCallback(request, createDefaultVipApiDeps());
};
