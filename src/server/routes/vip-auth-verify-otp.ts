import type { APIRoute } from 'astro';
import { handleVipVerifyOtp } from '@src/server/api/vip-auth';
import { createDefaultVipApiDeps } from '@src/server/vip/runtime';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  return handleVipVerifyOtp(request, createDefaultVipApiDeps());
};
