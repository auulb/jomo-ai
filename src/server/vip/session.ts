import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  isProTier,
  maskEmail,
  normalizeEmail,
  type AlertSubscription,
  type VipAccount,
  type VipMeResponse,
  type VipTier,
} from '@shared/index';
import type { VipStore } from './store';

export const VIP_SESSION_COOKIE_NAME = 'jomo_vip_session';
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface SessionPayload {
  email: string;
  iat: number;
  exp: number;
}

export interface ResolvedAuth {
  authenticated: boolean;
  authMethod: 'cookie' | 'bearer' | null;
  account: VipAccount | null;
  effectiveTier: VipTier;
  isPro: boolean;
}

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

function computeHmacSignature(payloadB64: string, secret: string): string {
  return toBase64Url(createHmac('sha256', secret).update(payloadB64).digest());
}

export function hashSecretToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function signSessionToken(
  email: string,
  secret: string,
  nowMs: number,
  ttlSeconds = DEFAULT_SESSION_TTL_SECONDS,
): string {
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    email: normalizeEmail(email),
    iat,
    exp: iat + ttlSeconds,
  };
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sigB64 = computeHmacSignature(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number,
): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = computeHmacSignature(payloadB64, secret);
  const actualBuf = Buffer.from(sigB64, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(fromBase64Url(payloadB64).toString('utf-8')) as Partial<SessionPayload>;
    if (
      typeof decoded.email !== 'string' ||
      !decoded.email ||
      typeof decoded.iat !== 'number' ||
      typeof decoded.exp !== 'number'
    ) {
      return null;
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (decoded.exp <= nowSec) {
      return null;
    }
    return {
      email: normalizeEmail(decoded.email),
      iat: decoded.iat,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        // Ignore malformed percent-encoding instead of throwing URIError
      }
    }
  }
  return result;
}

export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function buildSessionCookieHeader(
  token: string,
  options: { secure?: boolean; maxAgeSeconds?: number } = {},
): string {
  const maxAge = options.maxAgeSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const parts = [
    `${VIP_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(options: { secure?: boolean } = {}): string {
  const parts = [
    `${VIP_SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function computeEffectiveTier(account: VipAccount, nowIso: string): VipTier {
  if (account.tier === 'pro_lifetime') {
    return 'pro_lifetime';
  }
  if (account.tier === 'pro_annual') {
    if (!account.expiresAt) return 'free';
    const expiresMs = Date.parse(account.expiresAt);
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(expiresMs) || !Number.isFinite(nowMs) || expiresMs <= nowMs) {
      return 'free';
    }
    return 'pro_annual';
  }
  return 'free';
}

export function buildVipMeResponse(
  account: VipAccount | null,
  nowIso: string,
  alert: AlertSubscription | null = null,
  options: { githubOauthEnabled?: boolean } = {},
): VipMeResponse {
  const githubOauthEnabled = Boolean(options.githubOauthEnabled);
  if (!account) {
    return {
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
      github_oauth_enabled: githubOauthEnabled,
    };
  }

  const effectiveTier = computeEffectiveTier(account, nowIso);
  return {
    authenticated: true,
    tier: effectiveTier,
    isPro: isProTier(effectiveTier),
    email: account.email,
    maskedEmail: maskEmail(account.email),
    founderNo: account.founderNo,
    activatedAt: account.activatedAt,
    expiresAt: account.expiresAt,
    hasApiToken: Boolean(account.apiTokenHash),
    alert: alert
      ? {
          enabled: alert.enabled,
          channel: alert.channel,
          target: alert.target,
          sections: [...alert.sections],
          lastDispatchedAt: alert.lastDispatchedAt,
        }
      : null,
    github_oauth_enabled: githubOauthEnabled,
  };
}

export async function resolveAuthenticatedAccount(
  request: Request,
  deps: { store: VipStore; sessionSecret: string; clock: { now(): Date } },
): Promise<ResolvedAuth> {
  const nowDate = deps.clock.now();
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  // 1. Check Bearer API token (used by CLI / RSS / MCP / programmatic archive clients)
  const bearerToken = extractBearerToken(request);
  if (bearerToken) {
    const tokenHash = hashSecretToken(bearerToken);
    const account = await deps.store.getAccountByApiTokenHash(tokenHash);
    if (account) {
      const effectiveTier = computeEffectiveTier(account, nowIso);
      return {
        authenticated: true,
        authMethod: 'bearer',
        account: { ...account, tier: effectiveTier },
        effectiveTier,
        isPro: isProTier(effectiveTier),
      };
    }
  }

  // 2. Check signed HttpOnly session Cookie
  const cookies = parseCookies(request.headers.get('cookie'));
  const sessionToken = cookies[VIP_SESSION_COOKIE_NAME];
  if (!sessionToken) {
    return {
      authenticated: false,
      authMethod: null,
      account: null,
      effectiveTier: 'free',
      isPro: false,
    };
  }

  const verified = verifySessionToken(sessionToken, deps.sessionSecret, nowMs);
  if (!verified) {
    return {
      authenticated: false,
      authMethod: null,
      account: null,
      effectiveTier: 'free',
      isPro: false,
    };
  }

  const account = await deps.store.getAccountByEmail(verified.email);
  if (!account) {
    return {
      authenticated: false,
      authMethod: null,
      account: null,
      effectiveTier: 'free',
      isPro: false,
    };
  }

  if (account.createdAt) {
    const createdAtMs = Date.parse(account.createdAt);
    if (Number.isFinite(createdAtMs) && verified.iat < Math.floor(createdAtMs / 1000)) {
      return {
        authenticated: false,
        authMethod: null,
        account: null,
        effectiveTier: 'free',
        isPro: false,
      };
    }
  }

  const effectiveTier = computeEffectiveTier(account, nowIso);
  return {
    authenticated: true,
    authMethod: 'cookie',
    account: { ...account, tier: effectiveTier },
    effectiveTier,
    isPro: isProTier(effectiveTier),
  };
}
