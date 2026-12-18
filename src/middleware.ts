import { defineMiddleware } from 'astro:middleware';
import { withPreviewRobotsHeader } from './server/api/http';

export const onRequest = defineMiddleware(async (_context, next) => {
  const response = await next();
  return withPreviewRobotsHeader(response);
});
