import dns from 'node:dns';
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

  if (parsed.port !== '' && parsed.port !== '443') {
    return {
      ok: false,
      error: 'Webhook 地址仅允许使用标准 HTTPS 443 端口',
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

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
  return false;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.split('%')[0]!.toLowerCase();
  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(tok);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim();
  const ipVersion = isIP(trimmed);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(trimmed);
  }
  if (ipVersion !== 6) {
    return true;
  }

  const groups = parseIpv6Groups(trimmed);
  if (!groups) return true;

  const isAllZeroPrefix6 =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (isAllZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const hi = groups[6]!;
    const lo = groups[7]!;
    return isPrivateOrReservedIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    const hi = groups[6]!;
    const lo = groups[7]!;
    return isPrivateOrReservedIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }

  const first = groups[0]!;
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true; // 100::/64 discard
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation

  return false;
}

async function defaultDnsLookup(hostname: string): Promise<string[]> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records.map((rec) => rec.address);
}

export function validateAlertTarget(
  channel: WebhookChannel,
  rawTarget: string,
  options: { allowedEmail?: string } = {},
): TargetValidationResult {
  if (channel === 'email') {
    if (!isValidEmail(rawTarget)) {
      return {
        ok: false,
        error: '请输入有效的接收邮箱地址',
        code: 'INVALID_ALERT_TARGET',
      };
    }
    const normalized = normalizeEmail(rawTarget);
    if (options.allowedEmail && normalized !== normalizeEmail(options.allowedEmail)) {
      return {
        ok: false,
        error: '邮件推送仅支持发送至当前 Pro 账号绑定的本人邮箱',
        code: 'EMAIL_TARGET_MISMATCH',
      };
    }
    return { ok: true, normalized };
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
    if (!deps.emailSender) {
      return { ok: false, error: '邮件发信服务未配置（缺少 EmailSender）' };
    }
    const digest = buildEmailDigest(period, signals, siteUrl, isTest);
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

  // Re-enforce SSRF guard immediately before outbound delivery
  const check = validateWebhookUrl(target);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  // Resolve DNS and block any private/loopback/CGNAT/link-local/ULA/multicast address (anti-DNS-rebinding)
  const parsedTarget = new URL(check.normalized);
  const lookup = deps.dnsLookup ?? defaultDnsLookup;
  let resolvedIps: string[];
  try {
    resolvedIps = await lookup(parsedTarget.hostname);
  } catch (err) {
    return {
      ok: false,
      error: `Webhook 域名 DNS 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!Array.isArray(resolvedIps) || resolvedIps.length === 0) {
    return { ok: false, error: 'Webhook 域名未解析到有效公网 IP 地址' };
  }
  for (const ip of resolvedIps) {
    if (isPrivateOrReservedIp(ip)) {
      return {
        ok: false,
        error: 'Webhook 目标域名解析到内网或保留 IP 地址，已被 SSRF 防护拦截',
      };
    }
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
