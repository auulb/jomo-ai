import { createHash, timingSafeEqual } from 'node:crypto';
import {
  isProTier,
  type AlertDispatchErrorItem,
  type AlertDispatchSummary,
  type AlertSubscription,
} from '@shared/index';
import { deliverAlert, selectAlertSignals, validateAlertTarget } from '@src/server/vip/alerts';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { computeEffectiveTier, extractBearerToken } from '@src/server/vip/session';
import { errorResponse, jsonResponse } from './http';

const DEFAULT_CONCURRENCY = 5;

function verifySharedSecret(provided: string | null, expected: string | undefined): boolean {
  const expectedTrimmed = expected?.trim() ?? '';
  if (!expectedTrimmed || !provided) {
    return false;
  }
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expectedTrimmed).digest();
  return timingSafeEqual(a, b);
}

async function runWithBoundedConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]!);
    }
  }

  const workers = Array.from({ length: limit }, () => next());
  await Promise.all(workers);
}

export async function handleCronDispatchAlerts(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const bearer = extractBearerToken(request);
  if (!verifySharedSecret(bearer, deps.alertDispatchSecret)) {
    return errorResponse(401, '未授权的派发请求（缺少或无效的派发密钥）', 'UNAUTHORIZED');
  }

  const nowIso = deps.clock.now().toISOString();
  const index = await deps.archiveRepo.getIndex();
  const edition = await deps.archiveRepo.getEdition(index.latest_month);

  if (!edition) {
    const emptySummary: AlertDispatchSummary = {
      ok: true,
      period: index.latest_month,
      dispatched: 0,
      failed: 0,
      skipped: 0,
      errors: [],
    };
    return jsonResponse(emptySummary, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const subscriptions = await deps.store.listEnabledAlertSubscriptions();
  const concurrency = deps.alertConcurrency ?? DEFAULT_CONCURRENCY;

  let dispatched = 0;
  let failed = 0;
  let skipped = 0;
  const errors: AlertDispatchErrorItem[] = [];

  await runWithBoundedConcurrency<AlertSubscription>(subscriptions, concurrency, async (sub) => {
    try {
      const account = await deps.store.getAccountByEmail(sub.email);
      if (!account || !isProTier(computeEffectiveTier(account, nowIso))) {
        skipped += 1;
        return;
      }

      const targetCheck = validateAlertTarget(sub.channel, sub.target);
      if (!targetCheck.ok) {
        failed += 1;
        errors.push({ email: sub.email, channel: sub.channel, error: targetCheck.error });
        return;
      }

      const signals = selectAlertSignals(edition, sub.sections, 8);
      if (signals.length === 0) {
        skipped += 1;
        return;
      }

      const result = await deliverAlert({
        channel: sub.channel,
        target: targetCheck.normalized,
        period: edition.period,
        signals,
        isTest: false,
        deps,
      });

      if (!result.ok) {
        failed += 1;
        errors.push({ email: sub.email, channel: sub.channel, error: result.error });
        return;
      }

      await deps.store.markAlertDispatched(sub.email, nowIso);
      dispatched += 1;
    } catch (err) {
      failed += 1;
      errors.push({
        email: sub.email,
        channel: sub.channel,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const summary: AlertDispatchSummary = {
    ok: true,
    period: edition.period,
    dispatched,
    failed,
    skipped,
    errors,
  };

  return jsonResponse(summary, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
