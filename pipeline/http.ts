import type { HttpClient, HttpRequest, HttpResponse } from './types';

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException('Request aborted', 'AbortError'),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException('Request aborted', 'AbortError'),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(String(signal.reason ?? 'Request aborted'), 'AbortError');
}

export function createFetchHttpClient(maxRetries = 2): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      const timeoutMs = req.timeoutMs ?? 15_000;
      const callerSignal = req.signal;
      let lastError: unknown;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (callerSignal?.aborted) {
          throw createAbortError(callerSignal);
        }

        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new Error(`HTTP request timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        const combinedSignal = callerSignal
          ? AbortSignal.any([controller.signal, callerSignal])
          : controller.signal;

        try {
          const res = await fetch(req.url, {
            method: req.method ?? 'GET',
            headers: req.headers,
            body: req.body,
            signal: combinedSignal,
          });
          clearTimeout(timer);

          const text = await res.text();
          const headers: Record<string, string> = {};
          res.headers.forEach((value, key) => {
            headers[key.toLowerCase()] = value;
          });

          if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
            if (callerSignal?.aborted) {
              throw createAbortError(callerSignal);
            }
            await sleepWithSignal(500 * 2 ** attempt, callerSignal);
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
          if (callerSignal?.aborted) {
            throw createAbortError(callerSignal);
          }
          lastError = err;
          if (attempt < maxRetries) {
            await sleepWithSignal(500 * 2 ** attempt, callerSignal);
          }
        }
      }

      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    },
  };
}
