import { SECTION_IDS, type Edition, type Signal } from '@shared/index';
import type { AlertDispatchResult, HttpClient } from './types';

const PER_SECTION_DIGEST_CAP = 8;

function selectTopDigestSignals(edition: Edition): Signal[] {
  const bySection = new Map<string, Signal[]>();
  for (const sig of edition.signals) {
    const bucket = bySection.get(sig.section);
    if (bucket) {
      bucket.push(sig);
    } else {
      bySection.set(sig.section, [sig]);
    }
  }

  const selected: Signal[] = [];
  for (const sectionId of SECTION_IDS) {
    const bucket = bySection.get(sectionId);
    if (!bucket || bucket.length === 0) continue;
    const sorted = [...bucket].sort(
      (a, b) =>
        b.primary_metric.delta_month - a.primary_metric.delta_month ||
        b.primary_metric.current - a.primary_metric.current ||
        b.published_at.localeCompare(a.published_at),
    );
    selected.push(...sorted.slice(0, PER_SECTION_DIGEST_CAP));
  }
  return selected;
}

export async function triggerProAlertDispatch(params: {
  dateStr: string;
  monthStr: string;
  monthlyEdition: Edition;
  httpClient: HttpClient;
  env: Record<string, string | undefined>;
}): Promise<AlertDispatchResult> {
  const dispatchUrl = params.env.JOMO_ALERT_DISPATCH_URL?.trim();
  const dispatchSecret = params.env.ALERT_DISPATCH_SECRET?.trim();
  if (!dispatchUrl || !dispatchSecret) {
    return {
      triggered: false,
      ok: true,
      reason: 'not_configured',
    };
  }

  const topDigestSignals = selectTopDigestSignals(params.monthlyEdition);

  try {
    const response = await params.httpClient.request({
      url: dispatchUrl,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dispatchSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        date: params.dateStr,
        month: params.monthStr,
        period: params.monthlyEdition.period,
        signals: topDigestSignals,
      }),
      timeoutMs: 15_000,
    });

    if (!response.ok) {
      const errMsg = `Alert dispatch endpoint returned HTTP ${response.status}`;
      console.warn(`[JOMO pipeline] Pro alert dispatch warning: ${errMsg}`);
      return {
        triggered: true,
        ok: false,
        status: response.status,
        error: errMsg,
      };
    }

    let dispatched: number | undefined;
    let failed: number | undefined;
    let skipped: number | undefined;
    try {
      const parsed = JSON.parse(response.text) as Record<string, unknown>;
      if (typeof parsed.dispatched === 'number') dispatched = parsed.dispatched;
      if (typeof parsed.failed === 'number') failed = parsed.failed;
      if (typeof parsed.skipped === 'number') skipped = parsed.skipped;
    } catch {
      // Non-JSON 2xx response is still considered delivered
    }

    return {
      triggered: true,
      ok: true,
      status: response.status,
      ...(dispatched !== undefined ? { dispatched } : {}),
      ...(failed !== undefined ? { failed } : {}),
      ...(skipped !== undefined ? { skipped } : {}),
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn(`[JOMO pipeline] Pro alert dispatch warning (non-blocking): ${errMsg}`);
    return {
      triggered: true,
      ok: false,
      error: errMsg,
    };
  }
}
