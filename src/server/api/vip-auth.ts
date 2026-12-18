import { randomInt } from 'node:crypto';
import {
  OTP_COOLDOWN_SECONDS,
  OTP_EMAIL_HOURLY_LIMIT,
  OTP_EMAIL_WINDOW_SECONDS,
  OTP_IP_WINDOW_LIMIT,
  OTP_IP_WINDOW_SECONDS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  isValidEmail,
  maskEmail,
  normalizeEmail,
  type LogoutResponse,
  type OtpRequestResponse,
} from '@shared/index';
import { InMemoryEmailSender, UnconfiguredEmailSender } from '@src/server/vip/email';
import { isGithubOAuthEnabled } from '@src/server/vip/github-oauth';
import type { VipApiDeps } from '@src/server/vip/runtime';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  buildVipMeResponse,
  hashSecretToken,
  signSessionToken,
} from '@src/server/vip/session';
import { errorResponse, jsonResponse, readJsonBody } from './http';

interface RequestOtpBody {
  email?: unknown;
}

interface VerifyOtpBody {
  email?: unknown;
  code?: unknown;
}

function generateSixDigitOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function hashOtpCode(email: string, code: string): string {
  return hashSecretToken(`jomo-otp:${normalizeEmail(email)}:${code}`);
}

function extractClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const firstHop = forwarded
      .split(',')
      .map((part) => part.trim())
      .find((part) => part.length > 0);
    if (firstHop) return firstHop.slice(0, 128);
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 128);
  const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
  if (vercelForwarded) {
    const first = vercelForwarded
      .split(',')
      .map((part) => part.trim())
      .find((part) => part.length > 0);
    if (first) return first.slice(0, 128);
  }
  return 'unknown';
}

export async function handleVipRequestOtp(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const parsed = await readJsonBody<RequestOtpBody>(request);
  if (!parsed.ok) {
    return parsed.response;
  }

  const rawEmail = typeof parsed.data.email === 'string' ? parsed.data.email : '';
  if (!isValidEmail(rawEmail)) {
    return errorResponse(400, '请输入有效的邮箱地址', 'INVALID_EMAIL');
  }

  const email = normalizeEmail(rawEmail);
  const clientIp = extractClientIp(request);
  const nowDate = deps.clock.now();
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  // Enforce per-email 60s cooldown, 5/hour email cap, and per-IP sliding window rate limit
  const rateLimit = await deps.store.recordOtpRequestAndCheckRateLimit({
    email,
    clientIp,
    nowIso,
    cooldownSeconds: OTP_COOLDOWN_SECONDS,
    emailWindowSeconds: OTP_EMAIL_WINDOW_SECONDS,
    emailWindowLimit: OTP_EMAIL_HOURLY_LIMIT,
    ipWindowSeconds: OTP_IP_WINDOW_SECONDS,
    ipWindowLimit: OTP_IP_WINDOW_LIMIT,
  });

  if (!rateLimit.ok) {
    const retryAfterSeconds = Math.max(1, rateLimit.retryAfterSeconds);
    if (rateLimit.reason === 'email_cooldown') {
      return errorResponse(
        429,
        `验证码发送过于频繁，请 ${retryAfterSeconds} 秒后再试`,
        'OTP_COOLDOWN',
        { retryAfterSeconds },
        { 'Retry-After': String(retryAfterSeconds) },
      );
    }
    if (rateLimit.reason === 'email_hourly_limit') {
      const retryMinutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
      return errorResponse(
        429,
        `该邮箱 1 小时内验证码请求已达上限，请约 ${retryMinutes} 分钟后再试`,
        'OTP_EMAIL_HOURLY_LIMIT',
        { retryAfterSeconds },
        { 'Retry-After': String(retryAfterSeconds) },
      );
    }
    const retryMinutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return errorResponse(
      429,
      `当前网络请求验证码过于频繁，请约 ${retryMinutes} 分钟后再试`,
      'OTP_IP_RATE_LIMITED',
      { retryAfterSeconds },
      { 'Retry-After': String(retryAfterSeconds) },
    );
  }

  const expiresAt = new Date(nowMs + OTP_TTL_SECONDS * 1000).toISOString();

  const otpCode = generateSixDigitOtp();
  const codeHash = hashOtpCode(email, otpCode);

  await deps.store.saveOtpCode({
    email,
    codeHash,
    expiresAt,
    nowIso,
  });

  const sender =
    deps.emailSender ??
    (deps.isProduction ? new UnconfiguredEmailSender() : new InMemoryEmailSender(() => nowIso));
  let sendResult: { ok: boolean; error?: string };
  try {
    sendResult = await sender.send({
      to: email,
      subject: `JOMO 登录验证码：${otpCode}`,
      text: `您正在登录 JOMO AI 追踪，本次 6 位一次性验证码为：${otpCode}\n\n验证码 15 分钟内有效，请勿向他人泄露。如非本人操作，请忽略此邮件。`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827;"><h2 style="margin:0 0 12px;font-size:18px;">JOMO 登录验证码</h2><p style="margin:0 0 16px;font-size:14px;color:#4b5563;">您正在使用邮箱免密登录 JOMO，本次 6 位一次性验证码为：</p><div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:14px 18px;background:#fefce8;border:1px solid #f59e0b;border-radius:8px;text-align:center;color:#171104;">${otpCode}</div><p style="margin:16px 0 0;font-size:12px;color:#6b7280;">验证码 15 分钟内有效（最多尝试 5 次），如非本人操作请忽略。</p></div>`,
    });
  } catch (err) {
    sendResult = { ok: false, error: err instanceof Error ? err.message : 'Email send error' };
  }

  if (!sendResult.ok) {
    // Roll back persisted OTP and rate-limit record so failed sends never trigger cooldown or consume quota
    await deps.store.deleteOtpCode(email);
    await deps.store.deleteOtpRateLimitRecord(rateLimit.recordId);
    return errorResponse(
      502,
      '验证码邮件发送失败，请稍后重试',
      'EMAIL_SEND_FAILED',
    );
  }

  const payload: OtpRequestResponse = {
    ok: true,
    maskedEmail: maskEmail(email),
    expiresInSeconds: OTP_TTL_SECONDS,
  };

  return jsonResponse(payload, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function handleVipVerifyOtp(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const parsed = await readJsonBody<VerifyOtpBody>(request);
  if (!parsed.ok) {
    return parsed.response;
  }

  const rawEmail = typeof parsed.data.email === 'string' ? parsed.data.email : '';
  const rawCode = typeof parsed.data.code === 'string' ? parsed.data.code.trim() : '';

  if (!isValidEmail(rawEmail)) {
    return errorResponse(400, '请输入有效的邮箱地址', 'INVALID_EMAIL');
  }
  if (!/^\d{6}$/.test(rawCode)) {
    return errorResponse(400, '请输入 6 位数字验证码', 'INVALID_OTP');
  }

  const email = normalizeEmail(rawEmail);
  const nowDate = deps.clock.now();
  const nowIso = nowDate.toISOString();
  const codeHash = hashOtpCode(email, rawCode);

  const verified = await deps.store.verifyOtpCode(email, codeHash, nowIso, OTP_MAX_ATTEMPTS);
  if (!verified.ok) {
    if (verified.reason === 'too_many_attempts') {
      return errorResponse(429, '验证码错误次数过多，请重新获取验证码', 'TOO_MANY_ATTEMPTS');
    }
    if (verified.reason === 'expired') {
      return errorResponse(400, '验证码已过期，请重新获取', 'OTP_EXPIRED');
    }
    if (verified.reason === 'consumed') {
      return errorResponse(400, '验证码已使用，请重新获取', 'OTP_CONSUMED');
    }
    if (verified.reason === 'not_found') {
      return errorResponse(400, '请先获取邮箱验证码', 'OTP_NOT_FOUND');
    }
    return errorResponse(400, '验证码错误，请重试', 'INVALID_OTP');
  }

  const account = await deps.store.ensureAccountExists(email);

  const alert = await deps.store.getAlertSubscription(account.email);
  const sessionToken = signSessionToken(
    account.email,
    deps.sessionSecret,
    nowDate.getTime(),
  );
  const setCookie = buildSessionCookieHeader(sessionToken, {
    secure: Boolean(deps.isProduction),
  });

  return jsonResponse(
    buildVipMeResponse(account, nowIso, alert, {
      githubOauthEnabled: isGithubOAuthEnabled(deps),
    }),
    {
      status: 200,
      headers: {
        'Set-Cookie': setCookie,
        'Cache-Control': 'no-store',
      },
    },
  );
}

export async function handleVipLogout(
  request: Request,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const clearCookie = buildClearSessionCookieHeader({
    secure: Boolean(deps.isProduction),
  });

  const payload: LogoutResponse = { ok: true };
  return jsonResponse(payload, {
    status: 200,
    headers: {
      'Set-Cookie': clearCookie,
      'Cache-Control': 'no-store',
    },
  });
}
