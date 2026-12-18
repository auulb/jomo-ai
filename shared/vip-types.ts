import type { SectionId } from './constants';
import type { Edition, Signal } from './types';

export type VipTier = 'free' | 'pro_annual' | 'pro_lifetime';
export type VipPlan = 'annual' | 'lifetime';
export type WebhookChannel = 'feishu' | 'wecom' | 'dingtalk' | 'email';
export type RedeemCodeStatus = 'unused' | 'redeemed' | 'revoked';
export type PaymentProviderId = 'afdian_redeem' | 'afdian_webhook' | 'stripe' | 'creem';

export const ARCHIVE_PREVIEW_LIMIT = 3;
export const FOUNDER_LIFETIME_CAP = 500;
export const ANNUAL_DURATION_DAYS = 365;
export const UPGRADE_CREDIT_WINDOW_DAYS = 30;
export const UPGRADE_CREDIT_CNY = 49;
export const ANNUAL_PRICE_CNY = 49;
export const ANNUAL_ORIGINAL_PRICE_CNY = 69;
export const LIFETIME_PRICE_CNY = 129;
export const LIFETIME_ORIGINAL_PRICE_CNY = 199;
export const AFDIAN_CREATOR_URL = 'https://ifdian.net/a/joy101';
export const AFDIAN_ANNUAL_ITEM_URL = 'https://ifdian.net/item/cc69a38cfad811f1b7d1525400c8052f';
export const AFDIAN_LIFETIME_ITEM_URL = 'https://ifdian.net/item/d8e681a2fad811f18a1352540083324c';
export const OTP_TTL_SECONDS = 15 * 60;
export const OTP_COOLDOWN_SECONDS = 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_EMAIL_HOURLY_LIMIT = 5;
export const OTP_EMAIL_WINDOW_SECONDS = 60 * 60;
export const OTP_IP_WINDOW_LIMIT = 10;
export const OTP_IP_WINDOW_SECONDS = 15 * 60;
export const GITHUB_OAUTH_STATE_TTL_SECONDS = 10 * 60;

export type GithubAuthErrorCode =
  | 'github_not_configured'
  | 'github_access_denied'
  | 'github_invalid_state'
  | 'github_missing_code'
  | 'github_token_exchange_failed'
  | 'github_email_fetch_failed'
  | 'github_unverified_email'
  | 'github_auth_failed';

export interface VipAccount {
  email: string;
  tier: VipTier;
  founderNo: number | null;
  activatedAt: string | null;
  expiresAt: string | null;
  apiTokenHash: string | null;
  createdAt?: string | null;
  annualUpgradedFromAt?: string | null;
  upgradeCreditCny?: number | null;
}

export interface AlertSubscription {
  email: string;
  enabled: boolean;
  channel: WebhookChannel;
  target: string;
  sections: SectionId[];
  lastDispatchedAt: string | null;
}

export interface RedeemCodeRecord {
  code: string;
  plan: VipPlan;
  batch: string;
  status: RedeemCodeStatus;
  createdAt: string;
  redeemedBy: string | null;
  redeemedAt: string | null;
  revokedAt: string | null;
}

export interface OtpCodeRecord {
  email: string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  consumedAt: string | null;
  createdAt: string;
}

export interface PaymentLedgerRecord {
  orderId: string;
  provider: PaymentProviderId;
  email: string;
  plan: VipPlan;
  grossAmountCny: number;
  upgradeCreditCny: number;
  netAmountCny: number;
  founderNo: number | null;
  redeemCode: string | null;
  externalOrderId: string | null;
  createdAt: string;
}

export interface VipAlertSummary {
  enabled: boolean;
  channel: WebhookChannel;
  target: string;
  sections: SectionId[];
  lastDispatchedAt: string | null;
}

export interface VipMeResponse {
  authenticated: boolean;
  tier: VipTier;
  isPro: boolean;
  email: string | null;
  maskedEmail: string | null;
  founderNo: number | null;
  activatedAt: string | null;
  expiresAt: string | null;
  hasApiToken: boolean;
  alert: VipAlertSummary | null;
  github_oauth_enabled: boolean;
}

export interface RedeemResponse {
  ok: true;
  account: VipMeResponse;
  plan: VipPlan;
  founderNo: number | null;
  upgradeCreditCny: number;
}

export interface OtpRequestResponse {
  ok: true;
  maskedEmail: string;
  expiresInSeconds: number;
}

export type VerifyOtpResponse = VipMeResponse;

export interface LogoutResponse {
  ok: true;
}

export interface AccountDeleteResponse {
  ok: true;
  deleted: true;
}

export interface ArchiveLockedResponse {
  locked: true;
  preview_limit: number;
  total_in_section: number;
  period: string;
  label: string;
  frozen: boolean;
  section: SectionId | null;
  preview_signals: Signal[];
}

export type ArchiveFullResponse = Edition & {
  locked: false;
  label?: string;
};

export type ArchiveApiResponse = ArchiveLockedResponse | ArchiveFullResponse;

export interface VipErrorResponse {
  error: string;
  code?: string;
  retryAfterSeconds?: number;
}

export function isProTier(tier: VipTier): boolean {
  return tier === 'pro_annual' || tier === 'pro_lifetime';
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  if (normalized.length < 5 || normalized.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized);
}

export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) return normalized;
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (local.length <= 2) {
    return `${local[0] ?? '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***@${domain}`;
}

export interface TokenRotateResponse {
  ok: true;
  token: string;
  tokenPrefix: string;
  rotatedAt: string;
}

export interface VipAlertConfigResponse {
  alert: VipAlertSummary | null;
  supportedChannels: WebhookChannel[];
}

export interface AlertTestResponse {
  ok: true;
  channel: WebhookChannel;
  target: string;
  sentAt: string;
  signalCount: number;
}

export interface AlertDispatchErrorItem {
  email: string;
  channel: WebhookChannel;
  error: string;
}

export interface AlertDispatchSummary {
  ok: true;
  period: string;
  dispatched: number;
  failed: number;
  skipped: number;
  errors: AlertDispatchErrorItem[];
}
