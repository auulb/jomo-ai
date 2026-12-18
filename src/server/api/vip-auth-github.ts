import type { GithubAuthErrorCode } from '@shared/index';
import {
  GITHUB_OAUTH_STATE_COOKIE_NAME,
  appendAuthErrorToReturnTo,
  buildClearGithubOAuthStateCookieHeader,
  buildGithubAuthorizeUrl,
  buildGithubOAuthStateCookieHeader,
  constantTimeEqualStrings,
  exchangeGithubCodeForToken,
  fetchGithubUserEmails,
  generateOAuthStateToken,
  resolveGithubOAuthConfig,
  sanitizeReturnTo,
  selectVerifiedPrimaryGithubEmail,
  signGithubOAuthStateCookie,
  verifyGithubOAuthStateCookie,
} from '@src/server/vip/github-oauth';
import type { VipApiDeps } from '@src/server/vip/runtime';
import {
  buildSessionCookieHeader,
  parseCookies,
  signSessionToken,
} from '@src/server/vip/session';
import { errorResponse } from './http';

function redirectResponse(location: string, setCookies: string[]): Response {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'no-store',
  });
  for (const cookie of setCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(null, {
    status: 302,
    headers,
  });
}

export async function handleVipGithubStart(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const config = resolveGithubOAuthConfig(deps, request);
  if (!config) {
    return errorResponse(
      503,
      'GitHub OAuth 登录尚未在服务端启用',
      'GITHUB_OAUTH_NOT_CONFIGURED',
    );
  }

  const reqUrl = new URL(request.url);
  const returnTo = sanitizeReturnTo(reqUrl.searchParams.get('returnTo'), '/');
  const state = generateOAuthStateToken();
  const nowMs = deps.clock.now().getTime();
  const signedState = signGithubOAuthStateCookie(state, returnTo, deps.sessionSecret, nowMs);
  const stateCookie = buildGithubOAuthStateCookieHeader(signedState, {
    secure: Boolean(deps.isProduction),
  });
  const authorizeUrl = buildGithubAuthorizeUrl(config, state);

  return redirectResponse(authorizeUrl, [stateCookie]);
}

export async function handleVipGithubCallback(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const secure = Boolean(deps.isProduction);
  const clearStateCookie = buildClearGithubOAuthStateCookieHeader({ secure });

  const config = resolveGithubOAuthConfig(deps, request);
  if (!config) {
    return errorResponse(
      503,
      'GitHub OAuth 登录尚未在服务端启用',
      'GITHUB_OAUTH_NOT_CONFIGURED',
      undefined,
      { 'Set-Cookie': clearStateCookie },
    );
  }

  const reqUrl = new URL(request.url);
  const nowDate = deps.clock.now();
  const nowMs = nowDate.getTime();
  const cookies = parseCookies(request.headers.get('cookie'));
  const rawStateCookie = cookies[GITHUB_OAUTH_STATE_COOKIE_NAME] ?? '';
  const verifiedStateCookie = rawStateCookie
    ? verifyGithubOAuthStateCookie(rawStateCookie, deps.sessionSecret, nowMs)
    : null;
  const safeReturnTo = verifiedStateCookie?.returnTo ?? '/';

  const failRedirect = (code: GithubAuthErrorCode): Response =>
    redirectResponse(appendAuthErrorToReturnTo(safeReturnTo, code), [clearStateCookie]);

  const queryState = reqUrl.searchParams.get('state') ?? '';
  if (
    !verifiedStateCookie ||
    !queryState ||
    !constantTimeEqualStrings(queryState, verifiedStateCookie.state)
  ) {
    return failRedirect('github_invalid_state');
  }

  const githubError = reqUrl.searchParams.get('error');
  if (githubError) {
    return failRedirect(
      githubError === 'access_denied' ? 'github_access_denied' : 'github_auth_failed',
    );
  }

  const code = (reqUrl.searchParams.get('code') ?? '').trim();
  if (!code) {
    return failRedirect('github_missing_code');
  }

  const fetchFn = deps.oauthFetch ?? fetch;
  const accessToken = await exchangeGithubCodeForToken(code, config, fetchFn);
  if (!accessToken) {
    return failRedirect('github_token_exchange_failed');
  }

  const emails = await fetchGithubUserEmails(accessToken, fetchFn);
  if (!emails) {
    return failRedirect('github_email_fetch_failed');
  }

  const verifiedPrimaryEmail = selectVerifiedPrimaryGithubEmail(emails);
  if (!verifiedPrimaryEmail) {
    return failRedirect('github_unverified_email');
  }

  const account = await deps.store.ensureAccountExists(verifiedPrimaryEmail, nowDate.toISOString());
  const sessionToken = signSessionToken(account.email, deps.sessionSecret, nowMs);
  const sessionCookie = buildSessionCookieHeader(sessionToken, { secure });

  return redirectResponse(safeReturnTo, [clearStateCookie, sessionCookie]);
}
