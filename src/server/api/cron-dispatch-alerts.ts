import { createHash, timingSafeEqual } from 'node:crypto';
import {
  isProTier,
  validateSignal,
  type AlertDispatchErrorItem,
  type AlertDispatchSummary,
  type AlertSubscription,
  type Edition,
  type Signal,
} from '@shared/index';
import { deliverAlert, selectAlertSignals, validateAlertTarget } from '@src/server/vip/alerts';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { computeEffectiveTier, extractBearerToken } from '@src/server/vip/session';
import { PERIOD_RE, errorResponse, jsonResponse } from './http';

const DEFAULT_CONCURRENCY = 5;

interface DispatchRequestBody {
  period?: unknown;
  signals?: unknown;
}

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

async function parseOptionalFreshEdition(
  request: Request,
  nowIso: string,
): Promise<
  { ok: true; edition: Edition | null } | { ok: false; response: Response }
> {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    return { ok: true, edition: null };
  }

  let body: DispatchRequestBody;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        response: errorResponse(400, '派发请求体必须为 JSON 对象', 'INVALID_JSON'),
      };
    }
    body = parsed as DispatchRequestBody;
  } catch {
    return {
      ok: false,
      response: errorResponse(400, '无法解析派发请求体 JSON', 'INVALID_JSON'),
    };
  }

  if (body.signals === undefined) {
    return { ok: true, edition: null };
  }

  const period = typeof body.period === 'string' ? body.period.trim() : '';
  if (!PERIOD_RE.test(period)) {
    return {
      ok: false,
      response: errorResponse(400, '携带 signals 时必须提供有效的 YYYY-MM period', 'INVALID_PERIOD'),
    };
  }
  if (!Array.isArray(body.signals)) {
    return {
      ok: false,
      response: errorResponse(400, 'signals 必须为数组', 'INVALID_SIGNALS'),
    };
  }

  const validatedSignals: Signal[] = [];
  for (const item of body.signals) {
    const check = validateSignal(item);
    if (!check.ok || !check.value) {
      return {
        ok: false,
        response: errorResponse(400, `无效的信号条目: ${check.errors[0] ?? 'unknown'}`, 'INVALID_SIGNALS'),
      };
    }
    validatedSignals.push(check.value);
  }

  const syntheticEdition: Edition = {
    schema_version: 1,
    type: 'monthly',
    period,
    generated_at: nowIso,
    frozen: false,
    meta: {
      stats: {
        total_signals: validatedSignals.length,
        published_signals: validatedSignals.length,
        covered_sources: 0,
        healthy_sources: 0,
        total_sources: 0,
        section_counts: {},
      },
    },
    signals: validatedSignals,
    packages: { pypi: [], npm: [] },
  };
  return { ok: true, edition: syntheticEdition };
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
  const parsedFresh = await parseOptionalFreshEdition(request, nowIso);
  if (!parsedFresh.ok) {
    return parsedFresh.response;
  }

  let edition = parsedFresh.edition;
  let fallbackPeriod = edition?.period ?? '';
  if (!edition) {
    const index = await deps.archiveRepo.getIndex();
    fallbackPeriod = index.latest_month;
    edition = await deps.archiveRepo.getEdition(index.latest_month);
  }

  if (!edition) {
    const emptySummary: AlertDispatchSummary = {
      ok: true,
      period: fallbackPeriod,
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

  const activeEdition = edition;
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

      const targetCheck = validateAlertTarget(sub.channel, sub.target, {
        allowedEmail: sub.email,
      });
      if (!targetCheck.ok) {
        failed += 1;
        errors.push({ email: sub.email, channel: sub.channel, error: targetCheck.error });
        return;
      }

      const signals = selectAlertSignals(activeEdition, sub.sections, 8);
      if (signals.length === 0) {
        skipped += 1;
        return;
      }

      const result = await deliverAlert({
        channel: sub.channel,
        target: targetCheck.normalized,
        period: activeEdition.period,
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
    period: activeEdition.period,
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
