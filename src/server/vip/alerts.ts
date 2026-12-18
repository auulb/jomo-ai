import { isIP } from 'node:net';
import {
  SECTION_MAP,
  SITE_ORIGIN,
  isValidEmail,
  normalizeEmail,
  type Edition,
  type SectionId,
  type Signal,
  type WebhookChannel,
} from '@shared/index';
import { formatSignalMetric, sortSignalsForSource } from '@src/lib/signals-view';
import type { VipApiDeps } from './runtime';

export const SUPPORTED_WEBHOOK_CHANNELS: readonly WebhookChannel[] = [
  'feishu',
  'wecom',
  'dingtalk',
  'email',
];

const DEFAULT_WEBHOOK_TIMEOUT_MS = 8_000;
const NUMERIC_OR_HEX_IP_RE = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*$/i;
const VALID_DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FORBIDDEN_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.arpa',
];

export function isWebhookChannel(value: unknown): value is WebhookChannel {
  return (
    value === 'feishu' || value === 'wecom' || value === 'dingtalk' || value === 'email'
  );
}

export type TargetValidationResult =
  | { ok: true; normalized: string }
  | { ok: false; error: string; code: string };

/**
 * Strict SSRF guard for user-supplied outbound Webhook URLs:
 * - Strictly requires `https://`
 * - Rejects embedded credentials (`user:pass@host`)
 * - Rejects `localhost`, single-label hosts, `.local` / `.internal` / `.arpa` suffixes
 * - Rejects ALL IPv4/IPv6 literals (including loopback, RFC1918, link-local, CGNAT,
 *   IPv4-mapped IPv6, decimal/hex/octal obfuscated IPs, and raw public IP literals)
 */
export function validateWebhookUrl(rawUrl: string): TargetValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, error: '请输入有效的 HTTPS Webhook 地址', code: 'INVALID_WEBHOOK_URL' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Webhook URL 格式无效', code: 'INVALID_WEBHOOK_URL' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: '仅支持 https:// 安全协议的公网 Webhook 地址',
      code: 'SSRF_BLOCKED',
    };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      error: 'Webhook 地址不允许携带内嵌凭据',
      code: 'SSRF_BLOCKED',
    };
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  const unwrappedHost =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (!unwrappedHost) {
    return { ok: false, error: 'Webhook 主机名不能为空', code: 'INVALID_WEBHOOK_URL' };
  }

  if (
    unwrappedHost === 'localhost' ||
    FORBIDDEN_HOST_SUFFIXES.some((suffix) => unwrappedHost.endsWith(suffix))
  ) {
    return {
      ok: false,
      error: '禁止使用本地回环或内网保留域名作为 Webhook 目标',
      code: 'SSRF_BLOCKED',
    };
  }

  // Reject any IPv4/IPv6 literal or obfuscated numeric/hex IP address
  if (
    isIP(unwrappedHost) !== 0 ||
    unwrappedHost.includes(':') ||
    NUMERIC_OR_HEX_IP_RE.test(unwrappedHost)
  ) {
    return {
      ok: false,
      error: '禁止使用 IP 字面量或私网地址，请填写公网 HTTPS 域名',
      code: 'SSRF_BLOCKED',
    };
  }

  const labels = unwrappedHost.split('.');
  if (labels.length < 2 || labels.some((label) => !VALID_DOMAIN_LABEL_RE.test(label))) {
    return {
      ok: false,
      error: 'Webhook 目标必须是合法的公网完整域名',
      code: 'SSRF_BLOCKED',
    };
  }

  const tld = labels[labels.length - 1]!;
  if (/^\d+$/.test(tld) || tld.length < 2) {
    return {
      ok: false,
      error: 'Webhook 域名后缀无效',
      code: 'SSRF_BLOCKED',
    };
  }

  return { ok: true, normalized: parsed.toString() };
}

export function validateAlertTarget(
  channel: WebhookChannel,
  rawTarget: string,
): TargetValidationResult {
  if (channel === 'email') {
    if (!isValidEmail(rawTarget)) {
      return {
        ok: false,
        error: '请输入有效的接收邮箱地址',
        code: 'INVALID_ALERT_TARGET',
      };
    }
    return { ok: true, normalized: normalizeEmail(rawTarget) };
  }
  return validateWebhookUrl(rawTarget);
}

export function selectAlertSignals(
  edition: Edition,
  sections: readonly SectionId[],
  limit = 6,
): Signal[] {
  const allowed = sections.length > 0 ? new Set<SectionId>(sections) : null;
  const filtered = allowed
    ? edition.signals.filter((sig) => allowed.has(sig.section))
    : edition.signals;
  return sortSignalsForSource(filtered, 'delta', null).slice(0, limit);
}

function buildSignalLines(signals: readonly Signal[]): string[] {
  return signals.map((sig, idx) => {
    const metric = formatSignalMetric(sig);
    const secName = SECTION_MAP[sig.section].name;
    const title = sig.title_zh || sig.title_en;
    return `${idx + 1}. [${secName}] [${title}](${sig.url}) — **${metric.main}** (${metric.sourceLabel})`;
  });
}

function buildWebhookPayload(
  channel: Exclude<WebhookChannel, 'email'>,
  period: string,
  signals: readonly Signal[],
  siteUrl: string,
  isTest: boolean,
): Record<string, unknown> {
  const heading = isTest
    ? `JOMO Pro 每日爆款推送（测试）· ${period}`
    : `JOMO AI 每日爆款精选 · ${period}`;
  const mdLines = buildSignalLines(signals);
  const footer = `\n\n查看完整榜单与双语详情：[打开 JOMO](${siteUrl})`;
  const markdownContent = `### ${heading}\n\n${mdLines.join('\n')}${footer}`;

  if (channel === 'feishu') {
    return {
      msg_type: 'interactive',
      card: {
        header: {
          title: { tag: 'plain_text', content: heading },
          template: 'amber',
        },
        elements: [
          {
            tag: 'markdown',
            content: `${mdLines.join('\n')}${footer}`,
          },
        ],
      },
    };
  }

  if (channel === 'wecom') {
    return {
      msgtype: 'markdown',
      markdown: {
        content: markdownContent,
      },
    };
  }

  // dingtalk
  return {
    msgtype: 'markdown',
    markdown: {
      title: heading,
      text: markdownContent,
    },
  };
}

function buildEmailDigest(
  period: string,
  signals: readonly Signal[],
  siteUrl: string,
  isTest: boolean,
): { subject: string; text: string; html: string } {
  const subject = isTest
    ? `[测试] JOMO AI 每日爆款推送 · ${period}`
    : `JOMO AI 每日爆款推送 · ${period}`;
  const textLines = signals.map((sig, idx) => {
    const metric = formatSignalMetric(sig);
    const secName = SECTION_MAP[sig.section].name;
    const title = sig.title_zh || sig.title_en;
    return `${idx + 1}. [${secName}] ${title} (${metric.main} · ${metric.sourceLabel})\n   ${sig.url}`;
  });
  const text = `${subject}\n\n${textLines.join('\n\n')}\n\n查看完整榜单: ${siteUrl}`;

  const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const htmlItems = signals
    .map((sig) => {
      const metric = formatSignalMetric(sig);
      const secName = SECTION_MAP[sig.section].name;
      const title = sig.title_zh || sig.title_en;
      return `<li><strong>[${escapeHtml(secName)}]</strong> <a href="${escapeHtml(sig.url)}">${escapeHtml(title)}</a> — <code>${escapeHtml(metric.main)}</code> (${escapeHtml(metric.sourceLabel)})</li>`;
    })
    .join('');
  const html = `<h2>${escapeHtml(subject)}</h2><ol>${htmlItems}</ol><p><a href="${escapeHtml(siteUrl)}">打开 JOMO 查看完整榜单</a></p>`;

  return { subject, text, html };
}

export async function deliverAlert(params: {
  channel: WebhookChannel;
  target: string;
  period: string;
  signals: readonly Signal[];
  isTest: boolean;
  deps: VipApiDeps;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { channel, target, period, signals, isTest, deps } = params;
  const siteUrl = deps.siteUrl?.trim() || SITE_ORIGIN;

  if (channel === 'email') {
    const digest = buildEmailDigest(period, signals, siteUrl, isTest);
    if (deps.emailSender) {
      try {
        const res = await deps.emailSender.send({
          to: target,
          subject: digest.subject,
          text: digest.text,
          html: digest.html,
        });
        if (!res.ok) {
          return { ok: false, error: res.error ?? '邮件发送失败' };
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '邮件发送异常',
        };
      }
    }

    const resendKey = process.env.RESEND_API_KEY?.trim();
    if (!resendKey) {
      return { ok: false, error: '邮件发信服务未配置（缺少 EmailSender 或 RESEND_API_KEY）' };
    }
    const fromEmail = process.env.RESEND_FROM_EMAIL?.trim() || 'JOMO AI <alerts@jomo.dev>';
    const fetchFn = deps.webhookFetch ?? globalThis.fetch;
    try {
      const response = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [target],
          subject: digest.subject,
          text: digest.text,
          html: digest.html,
        }),
      });
      if (!response.ok) {
        return { ok: false, error: `Resend 邮件发送失败: HTTP ${response.status}` };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Resend 邮件发送异常',
      };
    }
  }

  // Re-enforce SSRF guard immediately before outbound delivery
  const check = validateWebhookUrl(target);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const payload = buildWebhookPayload(channel, period, signals, siteUrl, isTest);
  const fetchFn = deps.webhookFetch ?? globalThis.fetch;
  const timeoutMs = deps.webhookTimeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`Webhook request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const response = await Promise.race([
      fetchFn(check.normalized, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': 'JOMO-Pro-AlertBot/1.0',
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);

    if (!response.ok) {
      return {
        ok: false,
        error: `Webhook 返回非 2xx 状态码: HTTP ${response.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Webhook 网络请求失败',
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
