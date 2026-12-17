import type { HttpClient, HttpRequest, HttpResponse } from './types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createFetchHttpClient(maxRetries = 2): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      const timeoutMs = req.timeoutMs ?? 15_000;
      let lastError: unknown;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(req.url, {
            method: req.method ?? 'GET',
            headers: req.headers,
            body: req.body,
            signal: controller.signal,
          });
          clearTimeout(timer);

          const text = await res.text();
          const headers: Record<string, string> = {};
          res.headers.forEach((value, key) => {
            headers[key.toLowerCase()] = value;
          });

          if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
            await sleep(500 * 2 ** attempt);
            continue;
          }

          return {
            status: res.status,
            ok: res.ok,
            headers,
            text,
          };
        } catch (err) {
          clearTimeout(timer);
          lastError = err;
          if (attempt < maxRetries) {
            await sleep(500 * 2 ** attempt);
          }
        }
      }

      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    },
  };
}
