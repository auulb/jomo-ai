import {
  isSectionId,
  type AlertSubscription,
  type AlertTestResponse,
  type SectionId,
  type VipAlertConfigResponse,
  type WebhookChannel,
} from '@shared/index';
import {
  SUPPORTED_WEBHOOK_CHANNELS,
  deliverAlert,
  isWebhookChannel,
  selectAlertSignals,
  validateAlertTarget,
} from '@src/server/vip/alerts';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { requireProAccount } from './auth-guard';
import { errorResponse, jsonResponse, readJsonBody } from './http';

interface AlertUpdateBody {
  enabled?: unknown;
  channel?: unknown;
  target?: unknown;
  sections?: unknown;
}

function parseSectionsInput(
  raw: unknown,
): { ok: true; sections: SectionId[] } | { ok: false; response: Response } {
  if (raw === undefined || raw === null) {
    return { ok: true, sections: [] };
  }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      response: errorResponse(400, 'sections 必须为栏目 ID 数组', 'INVALID_SECTION'),
    };
  }
  const deduped: SectionId[] = [];
  const seen = new Set<SectionId>();
  for (const item of raw) {
    if (typeof item !== 'string' || !isSectionId(item)) {
      return {
        ok: false,
        response: errorResponse(400, `无效的栏目 ID: ${String(item)}`, 'INVALID_SECTION'),
      };
    }
    if (!seen.has(item)) {
      seen.add(item);
      deduped.push(item);
    }
  }
  return { ok: true, sections: deduped };
}

export async function handleVipAlerts(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'PUT') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const guard = await requireProAccount(request, deps, {
    requireCookieSession: request.method === 'PUT',
    proRequiredMessage: '每日爆款推送订阅仅限有效 Pro 会员使用',
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (request.method === 'GET') {
    const existing = await deps.store.getAlertSubscription(guard.account.email);
    const payload: VipAlertConfigResponse = {
      alert: existing
        ? {
            enabled: existing.enabled,
            channel: existing.channel,
            target: existing.target,
            sections: [...existing.sections],
            lastDispatchedAt: existing.lastDispatchedAt,
          }
        : null,
      supportedChannels: [...SUPPORTED_WEBHOOK_CHANNELS],
    };
    return jsonResponse(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  // PUT /api/vip/alerts
  const parsed = await readJsonBody<AlertUpdateBody>(request);
  if (!parsed.ok) {
    return parsed.response;
  }

  if (!isWebhookChannel(parsed.data.channel)) {
    return errorResponse(
      400,
      '无效的推送渠道，仅支持 feishu、wecom、dingtalk 或 email',
      'INVALID_CHANNEL',
    );
  }
  const channel: WebhookChannel = parsed.data.channel;

  const rawTarget = typeof parsed.data.target === 'string' ? parsed.data.target : '';
  const targetCheck = validateAlertTarget(channel, rawTarget, {
    allowedEmail: guard.account.email,
  });
  if (!targetCheck.ok) {
    return errorResponse(400, targetCheck.error, targetCheck.code);
  }

  const sectionsCheck = parseSectionsInput(parsed.data.sections);
  if (!sectionsCheck.ok) {
    return sectionsCheck.response;
  }

  const enabled = typeof parsed.data.enabled === 'boolean' ? parsed.data.enabled : true;
  const existing = await deps.store.getAlertSubscription(guard.account.email);

  const sub: AlertSubscription = {
    email: guard.account.email,
    enabled,
    channel,
    target: targetCheck.normalized,
    sections: sectionsCheck.sections,
    lastDispatchedAt: existing?.lastDispatchedAt ?? null,
  };

  const saved = await deps.store.upsertAlertSubscription(sub);

  return jsonResponse(
    {
      ok: true,
      alert: {
        enabled: saved.enabled,
        channel: saved.channel,
        target: saved.target,
        sections: [...saved.sections],
        lastDispatchedAt: saved.lastDispatchedAt,
      },
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

export async function handleVipAlertsTest(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const guard = await requireProAccount(request, deps, {
    requireCookieSession: true,
    proRequiredMessage: '每日爆款测试推送仅限有效 Pro 会员使用',
  });
  if (!guard.ok) {
    return guard.response;
  }

  const saved = await deps.store.getAlertSubscription(guard.account.email);

  // Allow optional JSON body (testing unsaved values) OR empty body (testing saved config)
  let body: AlertUpdateBody = {};
  const rawBodyText = await request.text();
  if (rawBodyText.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawBodyText) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return errorResponse(400, '请求体必须为 JSON 对象', 'INVALID_JSON');
      }
      body = parsed as AlertUpdateBody;
    } catch {
      return errorResponse(400, '无法解析请求体 JSON', 'INVALID_JSON');
    }
  }

  const rawChannel = body.channel !== undefined ? body.channel : saved?.channel;
  if (!isWebhookChannel(rawChannel)) {
    return errorResponse(
      400,
      '请先配置有效的推送渠道（feishu / wecom / dingtalk / email）',
      'ALERT_NOT_CONFIGURED',
    );
  }
  const channel: WebhookChannel = rawChannel;

  const rawTarget =
    typeof body.target === 'string'
      ? body.target
      : body.target === undefined
        ? (saved?.target ?? '')
        : '';
  const targetCheck = validateAlertTarget(channel, rawTarget, {
    allowedEmail: guard.account.email,
  });
  if (!targetCheck.ok) {
    return errorResponse(400, targetCheck.error, targetCheck.code);
  }

  const sectionsInput = body.sections !== undefined ? body.sections : (saved?.sections ?? []);
  const sectionsCheck = parseSectionsInput(sectionsInput);
  if (!sectionsCheck.ok) {
    return sectionsCheck.response;
  }

  const index = await deps.archiveRepo.getIndex();
  const edition = await deps.archiveRepo.getEdition(index.latest_month);
  if (!edition) {
    return errorResponse(404, '未找到当期榜单数据，无法发送测试推送', 'ARCHIVE_NOT_FOUND');
  }

  const signals = selectAlertSignals(edition, sectionsCheck.sections, 5);
  const delivery = await deliverAlert({
    channel,
    target: targetCheck.normalized,
    period: edition.period,
    signals,
    isTest: true,
    deps,
  });

  if (!delivery.ok) {
    return errorResponse(502, `测试推送失败：${delivery.error}`, 'ALERT_DELIVERY_FAILED');
  }

  const responsePayload: AlertTestResponse = {
    ok: true,
    channel,
    target: targetCheck.normalized,
    sentAt: deps.clock.now().toISOString(),
    signalCount: signals.length,
  };

  return jsonResponse(responsePayload, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
