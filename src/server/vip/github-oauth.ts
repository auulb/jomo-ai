import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  GITHUB_OAUTH_STATE_TTL_SECONDS,
  isValidEmail,
  normalizeEmail,
  type GithubAuthErrorCode,
} from '@shared/index';
import type { VipApiDeps } from './runtime';

export const GITHUB_OAUTH_STATE_COOKIE_NAME = 'jomo_github_oauth_state';
export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const GITHUB_USER_EMAILS_URL = 'https://api.github.com/user/emails';
export const GITHUB_OAUTH_SCOPE = 'read:user user:email';

const STATE_HMAC_DOMAIN = 'jomo-github-oauth-state:';
const DUMMY_ORIGIN = 'https://jomo.local';

export interface GithubOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GithubOAuthStatePayload {
  state: string;
  returnTo: string;
  iat: number;
  exp: number;
}

export interface GithubEmailEntry {
  email?: unknown;
  primary?: unknown;
  verified?: unknown;
  visibility?: unknown;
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

function computeStateHmac(payloadB64: string, secret: string): string {
  return toBase64Url(
    createHmac('sha256', secret).update(`${STATE_HMAC_DOMAIN}${payloadB64}`).digest(),
  );
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf-8');
  const bBuf = Buffer.from(b, 'utf-8');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return timingSafeEqual(aBuf, bBuf);
}

export function isGithubOAuthEnabled(deps: Pick<VipApiDeps, 'env'>): boolean {
  const clientId = deps.env?.GITHUB_OAUTH_CLIENT_ID?.trim() ?? '';
  const clientSecret = deps.env?.GITHUB_OAUTH_CLIENT_SECRET?.trim() ?? '';
  return clientId.length > 0 && clientSecret.length > 0;
}

function resolveRedirectUri(
  deps: Pick<VipApiDeps, 'env' | 'siteUrl'>,
  request: Request,
): string {
  const explicit = deps.env?.GITHUB_OAUTH_REDIRECT_URI?.trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      // Fall through to siteUrl / request origin
    }
  }

  const configuredSite = deps.siteUrl?.trim();
  if (configuredSite) {
    try {
      const parsed = new URL(configuredSite);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return `${parsed.origin}/api/vip/auth/github/callback`;
      }
    } catch {
      // Fall through to request origin
    }
  }

  const reqUrl = new URL(request.url);
  return `${reqUrl.origin}/api/vip/auth/github/callback`;
}

export function resolveGithubOAuthConfig(
  deps: Pick<VipApiDeps, 'env' | 'siteUrl'>,
  request: Request,
): GithubOAuthConfig | null {
  const clientId = deps.env?.GITHUB_OAUTH_CLIENT_ID?.trim() ?? '';
  const clientSecret = deps.env?.GITHUB_OAUTH_CLIENT_SECRET?.trim() ?? '';
  if (!clientId || !clientSecret) {
    return null;
  }
  return {
    clientId,
    clientSecret,
    redirectUri: resolveRedirectUri(deps, request),
  };
}

export function sanitizeReturnTo(raw: string | null | undefined, fallback = '/'): string {
  if (typeof raw !== 'string') return fallback;
  // Reject control characters (CR, LF, NUL, tabs, etc.) and backslashes
  if (/[\x00-\x1f\x7f\\]/.test(raw)) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, DUMMY_ORIGIN);
    if (
      parsed.origin !== DUMMY_ORIGIN ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//')
    ) {
      return fallback;
    }
    parsed.searchParams.delete('vip_auth_error');
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function appendAuthErrorToReturnTo(
  returnTo: string,
  errorCode: GithubAuthErrorCode,
): string {
  const safePath = sanitizeReturnTo(returnTo, '/');
  const parsed = new URL(safePath, DUMMY_ORIGIN);
  parsed.searchParams.set('vip_auth_error', errorCode);
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function generateOAuthStateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function signGithubOAuthStateCookie(
  state: string,
  returnTo: string,
  secret: string,
  nowMs: number,
  ttlSeconds = GITHUB_OAUTH_STATE_TTL_SECONDS,
): string {
  const iat = Math.floor(nowMs / 1000);
  const payload: GithubOAuthStatePayload = {
    state,
    returnTo: sanitizeReturnTo(returnTo, '/'),
    iat,
    exp: iat + ttlSeconds,
  };
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sigB64 = computeStateHmac(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

export function verifyGithubOAuthStateCookie(
  cookieValue: string,
  secret: string,
  nowMs: number,
  maxTtlSeconds = GITHUB_OAUTH_STATE_TTL_SECONDS,
): GithubOAuthStatePayload | null {
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = computeStateHmac(payloadB64, secret);
  if (!constantTimeEqualStrings(sigB64, expectedSig)) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      fromBase64Url(payloadB64).toString('utf-8'),
    ) as Partial<GithubOAuthStatePayload>;
    if (
      typeof decoded.state !== 'string' ||
      decoded.state.length < 16 ||
      typeof decoded.returnTo !== 'string' ||
      typeof decoded.iat !== 'number' ||
      typeof decoded.exp !== 'number' ||
      !Number.isFinite(decoded.iat) ||
      !Number.isFinite(decoded.exp)
    ) {
      return null;
    }

    const nowSec = Math.floor(nowMs / 1000);
    if (decoded.exp <= nowSec) {
      return null;
    }
    if (decoded.exp - decoded.iat > maxTtlSeconds || decoded.exp <= decoded.iat) {
      return null;
    }

    return {
      state: decoded.state,
      returnTo: sanitizeReturnTo(decoded.returnTo, '/'),
      iat: decoded.iat,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function buildGithubOAuthStateCookieHeader(
  signedValue: string,
  options: { secure?: boolean; maxAgeSeconds?: number } = {},
): string {
  const maxAge = options.maxAgeSeconds ?? GITHUB_OAUTH_STATE_TTL_SECONDS;
  const parts = [
    `${GITHUB_OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(signedValue)}`,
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

export function buildClearGithubOAuthStateCookieHeader(
  options: { secure?: boolean } = {},
): string {
  const parts = [
    `${GITHUB_OAUTH_STATE_COOKIE_NAME}=`,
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

export function buildGithubAuthorizeUrl(config: GithubOAuthConfig, state: string): string {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('scope', GITHUB_OAUTH_SCOPE);
  url.searchParams.set('state', state);
  return url.toString();
}

export function selectVerifiedPrimaryGithubEmail(emails: unknown): string | null {
  if (!Array.isArray(emails)) return null;
  for (const item of emails as GithubEmailEntry[]) {
    if (
      item &&
      typeof item === 'object' &&
      item.primary === true &&
      item.verified === true &&
      typeof item.email === 'string' &&
      isValidEmail(item.email)
    ) {
      return normalizeEmail(item.email);
    }
  }
  return null;
}

export async function exchangeGithubCodeForToken(
  code: string,
  config: GithubOAuthConfig,
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<string | null> {
  try {
    const response = await fetchFn(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'jomo-ai',
      },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: config.redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as Record<string, unknown>;
    if (payload.error || typeof payload.access_token !== 'string') {
      return null;
    }
    const token = payload.access_token.trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export async function fetchGithubUserEmails(
  accessToken: string,
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<GithubEmailEntry[] | null> {
  try {
    const response = await fetchFn(GITHUB_USER_EMAILS_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'jomo-ai',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as unknown;
    return Array.isArray(payload) ? (payload as GithubEmailEntry[]) : null;
  } catch {
    return null;
  }
}
