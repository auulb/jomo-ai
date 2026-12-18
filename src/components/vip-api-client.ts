import {
  stripLegacySectionsFromEdition,
  validateEdition,
  type ArchiveApiResponse,
  type ArchiveLockedResponse,
  type Edition,
  type RedeemResponse,
  type SectionId,
  type VipAlertSummary,
  type VipMeResponse,
  type WebhookChannel,
} from '@shared/index';
import { buildEditionUrl } from './workbench-helpers';

export const ANONYMOUS_VIP_ME: VipMeResponse = {
  authenticated: false,
  tier: 'free',
  isPro: false,
  email: null,
  maskedEmail: null,
  founderNo: null,
  activatedAt: null,
  expiresAt: null,
  hasApiToken: false,
  alert: null,
};

export type ExportFormat = 'markdown' | 'llms' | 'json';

export function buildApiUrl(basePath: string, apiPath: string): string {
  return buildEditionUrl(basePath, apiPath);
}

async function safeParseJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === 'object' &&
    'error' in payload &&
    typeof (payload as { error?: unknown }).error === 'string' &&
    (payload as { error: string }).error.trim().length > 0
  ) {
    return (payload as { error: string }).error.trim();
  }
  return fallback;
}

function isVipMePayload(value: unknown): value is VipMeResponse {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.authenticated === 'boolean' &&
    typeof obj.isPro === 'boolean' &&
    (obj.tier === 'free' || obj.tier === 'pro_annual' || obj.tier === 'pro_lifetime')
  );
}

export async function fetchVipMe(
  basePath: string,
): Promise<{ available: boolean; session: VipMeResponse }> {
  if (typeof fetch !== 'function') {
    return { available: false, session: ANONYMOUS_VIP_ME };
  }
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/me'), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return { available: false, session: ANONYMOUS_VIP_ME };
    }
    const data = await safeParseJson<unknown>(response);
    if (!isVipMePayload(data)) {
      return { available: false, session: ANONYMOUS_VIP_ME };
    }
    return { available: true, session: data };
  } catch {
    return { available: false, session: ANONYMOUS_VIP_ME };
  }
}

export async function redeemVipCode(
  basePath: string,
  email: string,
  code: string,
): Promise<{ ok: true; data: RedeemResponse } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/redeem'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ email: email.trim(), code: code.trim() }),
    });
    const payload = await safeParseJson<unknown>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(
          payload,
          response.status === 404
            ? '当前镜像站点为纯静态只读模式，请在主站激活兑换码'
            : `激活失败（HTTP ${response.status}）`,
        ),
      };
    }
    if (
      payload &&
      typeof payload === 'object' &&
      'account' in payload &&
      isVipMePayload((payload as { account?: unknown }).account)
    ) {
      return { ok: true, data: payload as RedeemResponse };
    }
    return { ok: false, error: '服务端返回数据格式异常，请稍后重试' };
  } catch {
    return { ok: false, error: '网络连接失败，请稍后重试' };
  }
}

export async function requestVipOtp(
  basePath: string,
  email: string,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/auth/request-otp'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ email: email.trim() }),
    });
    const payload = await safeParseJson<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(
          payload,
          response.status === 404
            ? '当前镜像站点为纯静态只读模式，暂不支持在线登录'
            : `发送验证码失败（HTTP ${response.status}）`,
        ),
      };
    }
    const msg =
      typeof payload?.message === 'string' && payload.message.trim().length > 0
        ? payload.message.trim()
        : '6 位一次性验证码已发送至邮箱，15 分钟内有效。';
    return { ok: true, message: msg };
  } catch {
    return { ok: false, error: '网络连接失败，请稍后重试' };
  }
}

export async function verifyVipOtp(
  basePath: string,
  email: string,
  code: string,
): Promise<{ ok: true; session: VipMeResponse } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/auth/verify-otp'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ email: email.trim(), code: code.trim() }),
    });
    const payload = await safeParseJson<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, `验证码校验失败（HTTP ${response.status}）`),
      };
    }
    if (payload && isVipMePayload(payload.account)) {
      return { ok: true, session: payload.account };
    }
    if (isVipMePayload(payload)) {
      return { ok: true, session: payload };
    }
    const refreshed = await fetchVipMe(basePath);
    return { ok: true, session: refreshed.session };
  } catch {
    return { ok: false, error: '网络连接失败，请稍后重试' };
  }
}

export async function logoutVipSession(basePath: string): Promise<boolean> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/logout'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    return response.ok;
  } catch {
    return false;
  }
}

export type ArchivePeriodFetchResult =
  | { kind: 'full'; edition: Edition }
  | { kind: 'locked'; preview: ArchiveLockedResponse }
  | { kind: 'unavailable' };

export async function fetchArchivePeriodFromApi(
  basePath: string,
  period: string,
  section: SectionId | null,
): Promise<ArchivePeriodFetchResult> {
  try {
    const query = section ? `?section=${encodeURIComponent(section)}` : '';
    const url = `${buildApiUrl(basePath, `/api/archive/${encodeURIComponent(period)}`)}${query}`;
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return { kind: 'unavailable' };
    }
    const raw = await safeParseJson<ArchiveApiResponse>(response);
    if (!raw || typeof raw !== 'object') {
      return { kind: 'unavailable' };
    }
    if (raw.locked === true) {
      return { kind: 'locked', preview: raw };
    }
    const cleaned = stripLegacySectionsFromEdition(raw);
    const validated = validateEdition(cleaned);
    if (!validated.ok || !validated.value) {
      return { kind: 'unavailable' };
    }
    return { kind: 'full', edition: validated.value };
  } catch {
    return { kind: 'unavailable' };
  }
}

export async function fetchProExport(
  basePath: string,
  params: { format: ExportFormat; section: SectionId; period: string },
): Promise<{ ok: true; text: string; filename: string } | { ok: false; error: string }> {
  try {
    const qs = new URLSearchParams({
      format: params.format,
      section: params.section,
      period: params.period,
    });
    const url = `${buildApiUrl(basePath, '/api/export')}?${qs.toString()}`;
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!response.ok) {
      const payload = await safeParseJson<unknown>(response);
      return {
        ok: false,
        error: extractErrorMessage(payload, `导出失败（HTTP ${response.status}）`),
      };
    }
    const text = await response.text();
    const ext = params.format === 'json' ? 'json' : params.format === 'llms' ? 'txt' : 'md';
    const filename =
      params.format === 'llms'
        ? `jomo-${params.section}-${params.period}-llms.txt`
        : `jomo-${params.section}-${params.period}.${ext}`;
    return { ok: true, text, filename };
  } catch {
    return { ok: false, error: '导出请求失败，请稍后重试' };
  }
}

export async function rotateProApiToken(
  basePath: string,
): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/token/rotate'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const payload = await safeParseJson<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, `重置 Token 失败（HTTP ${response.status}）`),
      };
    }
    const token =
      typeof payload?.token === 'string'
        ? payload.token
        : typeof payload?.apiToken === 'string'
          ? payload.apiToken
          : '';
    if (!token) {
      return { ok: false, error: '未收到有效 API Token，请稍后重试' };
    }
    return { ok: true, token };
  } catch {
    return { ok: false, error: '网络连接失败，请稍后重试' };
  }
}

export async function fetchProAlerts(
  basePath: string,
): Promise<{ ok: true; alert: VipAlertSummary | null } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/alerts'), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const payload = await safeParseJson<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, `读取推送配置失败（HTTP ${response.status}）`),
      };
    }
    const rawAlert =
      payload && 'alert' in payload
        ? (payload.alert as VipAlertSummary | null)
        : payload && 'subscription' in payload
          ? (payload.subscription as VipAlertSummary | null)
          : (payload as unknown as VipAlertSummary | null);
    return { ok: true, alert: rawAlert ?? null };
  } catch {
    return { ok: false, error: '读取推送配置失败' };
  }
}

export interface SaveAlertsPayload {
  enabled: boolean;
  channel: WebhookChannel;
  target: string;
  sections: SectionId[];
}

export async function saveProAlerts(
  basePath: string,
  body: SaveAlertsPayload,
): Promise<{ ok: true; alert: VipAlertSummary } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/alerts'), {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    const payload = await safeParseJson<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, `保存推送配置失败（HTTP ${response.status}）`),
      };
    }
    const saved =
      (payload?.alert as VipAlertSummary | undefined) ??
      (payload?.subscription as VipAlertSummary | undefined) ?? {
        ...body,
        lastDispatchedAt: null,
      };
    return { ok: true, alert: saved };
  } catch {
    return { ok: false, error: '保存推送配置失败，请检查网络' };
  }
}

export async function testProAlert(
  basePath: string,
  body?: Partial<SaveAlertsPayload>,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    const response = await fetch(buildApiUrl(basePath, '/api/vip/alerts/test'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body ?? {}),
    });
    const payload = await safeParseJson<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, `测试推送失败（HTTP ${response.status}）`),
      };
    }
    const message =
      typeof payload?.message === 'string' && payload.message.trim().length > 0
        ? payload.message.trim()
        : '测试推送已发送，请查收目标通道消息。';
    return { ok: true, message };
  } catch {
    return { ok: false, error: '测试推送网络异常，请稍后重试' };
  }
}
