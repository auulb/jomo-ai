import { createHash, randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import {
  ANNUAL_DURATION_DAYS,
  FOUNDER_LIFETIME_CAP,
  UPGRADE_CREDIT_CNY,
  UPGRADE_CREDIT_WINDOW_DAYS,
  isSectionId,
  normalizeEmail,
  type AlertSubscription,
  type OtpCodeRecord,
  type PaymentLedgerRecord,
  type PaymentProviderId,
  type RedeemCodeRecord,
  type RedeemCodeStatus,
  type SectionId,
  type VipAccount,
  type VipPlan,
  type VipTier,
  type WebhookChannel,
} from '@shared/index';

export interface MintCodesInput {
  plan: VipPlan;
  batch: string;
  codes: string[];
  nowIso: string;
}

export interface ClaimRedeemCodeInput {
  email: string;
  code: string;
  nowIso: string;
}

export type ClaimRedeemCodeResult =
  | {
      ok: true;
      account: VipAccount;
      plan: VipPlan;
      founderNo: number | null;
      upgradeCreditCny: number;
    }
  | {
      ok: false;
      reason: 'invalid_code' | 'already_redeemed' | 'revoked';
    };

export interface ListRedeemCodesFilter {
  batch?: string;
  status?: RedeemCodeStatus;
}

export interface SaveOtpInput {
  email: string;
  codeHash: string;
  expiresAt: string;
  nowIso: string;
}

export type VerifyOtpResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'expired' | 'too_many_attempts' | 'invalid_code' | 'consumed' };

export interface GrantPlanInput {
  email: string;
  plan: VipPlan;
  nowIso: string;
}

export interface GrantPlanResult {
  account: VipAccount;
  founderNo: number | null;
  upgradeCreditCny: number;
}

export interface ClaimPaymentOrderResult {
  claimed: boolean;
  record: PaymentLedgerRecord;
}

export interface OtpRateLimitInput {
  email: string;
  clientIp: string;
  nowIso: string;
  cooldownSeconds: number;
  emailWindowSeconds: number;
  emailWindowLimit: number;
  ipWindowSeconds: number;
  ipWindowLimit: number;
}

export type OtpRateLimitResult =
  | { ok: true; recordId: string }
  | {
      ok: false;
      reason: 'email_cooldown' | 'email_hourly_limit' | 'ip_rate_limited';
      retryAfterSeconds: number;
    };

export interface DeleteAccountResult {
  deleted: boolean;
  anonymizedId: string;
}

export interface VipStore {
  getAccountByEmail(email: string): Promise<VipAccount | null>;
  getAccountByApiTokenHash(tokenHash: string): Promise<VipAccount | null>;
  ensureAccountExists(email: string, nowIso?: string): Promise<VipAccount>;
  upsertAccount(account: VipAccount): Promise<VipAccount>;
  grantPlanToAccount(input: GrantPlanInput): Promise<GrantPlanResult>;
  setApiTokenHash(email: string, tokenHash: string | null): Promise<VipAccount | null>;
  deleteAccountAndAnonymize(email: string, nowIso: string): Promise<DeleteAccountResult>;

  mintRedeemCodes(input: MintCodesInput): Promise<RedeemCodeRecord[]>;
  claimRedeemCode(input: ClaimRedeemCodeInput): Promise<ClaimRedeemCodeResult>;
  listRedeemCodes(filter?: ListRedeemCodesFilter): Promise<RedeemCodeRecord[]>;
  revokeRedeemCode(code: string, nowIso: string): Promise<RedeemCodeRecord | null>;

  getOtpCode(email: string): Promise<OtpCodeRecord | null>;
  saveOtpCode(input: SaveOtpInput): Promise<void>;
  deleteOtpCode(email: string): Promise<void>;
  verifyOtpCode(
    email: string,
    codeHash: string,
    nowIso: string,
    maxAttempts?: number,
  ): Promise<VerifyOtpResult>;
  recordOtpRequestAndCheckRateLimit(input: OtpRateLimitInput): Promise<OtpRateLimitResult>;
  deleteOtpRateLimitRecord(recordId: string): Promise<void>;

  getAlertSubscription(email: string): Promise<AlertSubscription | null>;
  upsertAlertSubscription(sub: AlertSubscription): Promise<AlertSubscription>;
  listEnabledAlertSubscriptions(): Promise<AlertSubscription[]>;
  markAlertDispatched(email: string, dispatchedAt: string): Promise<void>;

  claimPaymentOrder(record: PaymentLedgerRecord): Promise<ClaimPaymentOrderResult>;
  updatePaymentOrder(record: PaymentLedgerRecord): Promise<PaymentLedgerRecord>;
  deletePaymentOrder(orderId: string): Promise<void>;
  recordPaymentOrder(record: PaymentLedgerRecord): Promise<PaymentLedgerRecord>;
  getPaymentOrderById(orderId: string): Promise<PaymentLedgerRecord | null>;
  listPaymentOrders(email?: string): Promise<PaymentLedgerRecord[]>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_OTP_MAX_ATTEMPTS = 5;

function buildDeletedAnonymizedId(): string {
  return `deleted:${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function hashRateLimitKey(scope: 'email' | 'ip', value: string): string {
  return createHash('sha256').update(`otp-rl:${scope}:${value}`).digest('hex');
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function addDaysIso(baseIso: string, days: number): string {
  const baseMs = Date.parse(baseIso);
  const effectiveMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(effectiveMs + days * DAY_MS).toISOString();
}

export function isWithinUpgradeCreditWindow(existing: VipAccount | null, nowIso: string): boolean {
  if (!existing || existing.tier !== 'pro_annual' || !existing.activatedAt) {
    return false;
  }
  const activatedMs = Date.parse(existing.activatedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(activatedMs) || !Number.isFinite(nowMs)) {
    return false;
  }
  const elapsed = nowMs - activatedMs;
  return elapsed >= 0 && elapsed <= UPGRADE_CREDIT_WINDOW_DAYS * DAY_MS;
}

function computeUpgradedAccount(
  existing: VipAccount | null,
  email: string,
  plan: VipPlan,
  nowIso: string,
  allocateFounderNo: () => number | null,
): GrantPlanResult {
  const normalized = normalizeEmail(email);

  if (plan === 'lifetime') {
    const eligibleForCredit = isWithinUpgradeCreditWindow(existing, nowIso);
    const upgradeCreditCny = eligibleForCredit ? UPGRADE_CREDIT_CNY : 0;
    const founderNo = existing?.founderNo ?? allocateFounderNo();
    const account: VipAccount = {
      email: normalized,
      tier: 'pro_lifetime',
      founderNo,
      activatedAt: existing?.tier === 'pro_lifetime' ? (existing.activatedAt ?? nowIso) : nowIso,
      expiresAt: null,
      apiTokenHash: existing?.apiTokenHash ?? null,
      createdAt: existing?.createdAt ?? nowIso,
      annualUpgradedFromAt: eligibleForCredit
        ? (existing?.activatedAt ?? null)
        : (existing?.annualUpgradedFromAt ?? null),
      upgradeCreditCny: eligibleForCredit
        ? UPGRADE_CREDIT_CNY
        : (existing?.upgradeCreditCny ?? null),
    };
    return { account, founderNo, upgradeCreditCny };
  }

  // Annual plan: never downgrade an existing lifetime account
  if (existing?.tier === 'pro_lifetime') {
    return {
      account: { ...existing },
      founderNo: existing.founderNo,
      upgradeCreditCny: 0,
    };
  }

  const nowMs = Date.parse(nowIso);
  const existingExpMs = existing?.expiresAt ? Date.parse(existing.expiresAt) : Number.NaN;
  const isActiveAnnual =
    existing?.tier === 'pro_annual' &&
    Number.isFinite(existingExpMs) &&
    Number.isFinite(nowMs) &&
    existingExpMs > nowMs;
  const extendBaseIso = isActiveAnnual ? existing!.expiresAt! : nowIso;

  const account: VipAccount = {
    email: normalized,
    tier: 'pro_annual',
    founderNo: existing?.founderNo ?? null,
    activatedAt: isActiveAnnual && existing!.activatedAt ? existing!.activatedAt : nowIso,
    expiresAt: addDaysIso(extendBaseIso, ANNUAL_DURATION_DAYS),
    apiTokenHash: existing?.apiTokenHash ?? null,
    createdAt: existing?.createdAt ?? nowIso,
    annualUpgradedFromAt: existing?.annualUpgradedFromAt ?? null,
    upgradeCreditCny: existing?.upgradeCreditCny ?? null,
  };
  return { account, founderNo: account.founderNo, upgradeCreditCny: 0 };
}

function cloneAccount(account: VipAccount): VipAccount {
  return { ...account };
}

function cloneRedeemCode(record: RedeemCodeRecord): RedeemCodeRecord {
  return { ...record };
}

function cloneAlert(sub: AlertSubscription): AlertSubscription {
  return { ...sub, sections: [...sub.sections] };
}

function clonePaymentOrder(order: PaymentLedgerRecord): PaymentLedgerRecord {
  return { ...order };
}

interface InMemoryOtpRateLimitEntry {
  id: string;
  emailHash: string;
  ipHash: string;
  createdAtMs: number;
}

export class InMemoryVipStore implements VipStore {
  private readonly accounts = new Map<string, VipAccount>();
  private readonly redeemCodes = new Map<string, RedeemCodeRecord>();
  private readonly otpCodes = new Map<string, OtpCodeRecord>();
  private readonly alerts = new Map<string, AlertSubscription>();
  private readonly paymentOrders = new Map<string, PaymentLedgerRecord>();
  private readonly otpRateLimits: InMemoryOtpRateLimitEntry[] = [];
  private founderCounter = 0;

  private allocateFounderNo(): number | null {
    if (this.founderCounter >= FOUNDER_LIFETIME_CAP) {
      return null;
    }
    this.founderCounter += 1;
    return this.founderCounter;
  }

  async getAccountByEmail(email: string): Promise<VipAccount | null> {
    const found = this.accounts.get(normalizeEmail(email));
    return found ? cloneAccount(found) : null;
  }

  async getAccountByApiTokenHash(tokenHash: string): Promise<VipAccount | null> {
    for (const account of this.accounts.values()) {
      if (account.apiTokenHash && account.apiTokenHash === tokenHash) {
        return cloneAccount(account);
      }
    }
    return null;
  }

  async ensureAccountExists(email: string, nowIso?: string): Promise<VipAccount> {
    const normalized = normalizeEmail(email);
    const existing = this.accounts.get(normalized);
    if (existing) {
      return cloneAccount(existing);
    }
    const created: VipAccount = {
      email: normalized,
      tier: 'free',
      founderNo: null,
      activatedAt: null,
      expiresAt: null,
      apiTokenHash: null,
      ...(nowIso ? { createdAt: nowIso } : {}),
    };
    this.accounts.set(normalized, cloneAccount(created));
    return cloneAccount(created);
  }

  async upsertAccount(account: VipAccount): Promise<VipAccount> {
    const email = normalizeEmail(account.email);
    const existing = this.accounts.get(email);
    const createdAt = account.createdAt !== undefined ? account.createdAt : existing?.createdAt;
    const normalized: VipAccount = {
      ...account,
      email,
      ...(createdAt !== undefined ? { createdAt } : {}),
    };
    if (normalized.founderNo !== null && normalized.founderNo > this.founderCounter) {
      this.founderCounter = normalized.founderNo;
    }
    this.accounts.set(normalized.email, cloneAccount(normalized));
    return cloneAccount(normalized);
  }

  async grantPlanToAccount(input: GrantPlanInput): Promise<GrantPlanResult> {
    const normalized = normalizeEmail(input.email);
    const existing = this.accounts.get(normalized) ?? null;
    const result = computeUpgradedAccount(
      existing,
      normalized,
      input.plan,
      input.nowIso,
      () => this.allocateFounderNo(),
    );
    this.accounts.set(normalized, cloneAccount(result.account));
    return {
      account: cloneAccount(result.account),
      founderNo: result.founderNo,
      upgradeCreditCny: result.upgradeCreditCny,
    };
  }

  async setApiTokenHash(email: string, tokenHash: string | null): Promise<VipAccount | null> {
    const normalized = normalizeEmail(email);
    const existing = this.accounts.get(normalized);
    if (!existing) return null;
    const updated: VipAccount = { ...existing, apiTokenHash: tokenHash };
    this.accounts.set(normalized, cloneAccount(updated));
    return cloneAccount(updated);
  }

  async deleteAccountAndAnonymize(email: string, _nowIso: string): Promise<DeleteAccountResult> {
    const normalized = normalizeEmail(email);
    const anonymizedId = buildDeletedAnonymizedId();
    const deleted = this.accounts.delete(normalized);
    this.alerts.delete(normalized);
    this.otpCodes.delete(normalized);

    for (const rec of this.redeemCodes.values()) {
      if (rec.redeemedBy === normalized) {
        rec.redeemedBy = anonymizedId;
      }
    }
    for (const order of this.paymentOrders.values()) {
      if (order.email === normalized) {
        order.email = anonymizedId;
      }
    }
    return { deleted, anonymizedId };
  }

  async mintRedeemCodes(input: MintCodesInput): Promise<RedeemCodeRecord[]> {
    const created: RedeemCodeRecord[] = [];
    for (const rawCode of input.codes) {
      const code = normalizeCode(rawCode);
      if (!code || this.redeemCodes.has(code)) {
        continue;
      }
      const record: RedeemCodeRecord = {
        code,
        plan: input.plan,
        batch: input.batch.trim() || 'default',
        status: 'unused',
        createdAt: input.nowIso,
        redeemedBy: null,
        redeemedAt: null,
        revokedAt: null,
      };
      this.redeemCodes.set(code, record);
      created.push(cloneRedeemCode(record));
    }
    return created;
  }

  async claimRedeemCode(input: ClaimRedeemCodeInput): Promise<ClaimRedeemCodeResult> {
    const code = normalizeCode(input.code);
    const email = normalizeEmail(input.email);
    const existingCode = this.redeemCodes.get(code);
    if (!existingCode) {
      return { ok: false, reason: 'invalid_code' };
    }
    if (existingCode.status === 'redeemed') {
      return { ok: false, reason: 'already_redeemed' };
    }
    if (existingCode.status === 'revoked') {
      return { ok: false, reason: 'revoked' };
    }

    existingCode.status = 'redeemed';
    existingCode.redeemedBy = email;
    existingCode.redeemedAt = input.nowIso;

    const granted = await this.grantPlanToAccount({
      email,
      plan: existingCode.plan,
      nowIso: input.nowIso,
    });

    return {
      ok: true,
      account: granted.account,
      plan: existingCode.plan,
      founderNo: granted.founderNo,
      upgradeCreditCny: granted.upgradeCreditCny,
    };
  }

  async listRedeemCodes(filter?: ListRedeemCodesFilter): Promise<RedeemCodeRecord[]> {
    const results: RedeemCodeRecord[] = [];
    for (const rec of this.redeemCodes.values()) {
      if (filter?.batch && rec.batch !== filter.batch) continue;
      if (filter?.status && rec.status !== filter.status) continue;
      results.push(cloneRedeemCode(rec));
    }
    return results.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.code.localeCompare(b.code));
  }

  async revokeRedeemCode(code: string, nowIso: string): Promise<RedeemCodeRecord | null> {
    const normalized = normalizeCode(code);
    const rec = this.redeemCodes.get(normalized);
    if (!rec) return null;
    if (rec.status === 'unused') {
      rec.status = 'revoked';
      rec.revokedAt = nowIso;
    }
    return cloneRedeemCode(rec);
  }

  async getOtpCode(email: string): Promise<OtpCodeRecord | null> {
    const found = this.otpCodes.get(normalizeEmail(email));
    return found ? { ...found } : null;
  }

  async saveOtpCode(input: SaveOtpInput): Promise<void> {
    const email = normalizeEmail(input.email);
    this.otpCodes.set(email, {
      email,
      codeHash: input.codeHash,
      expiresAt: input.expiresAt,
      attempts: 0,
      consumedAt: null,
      createdAt: input.nowIso,
    });
  }

  async deleteOtpCode(email: string): Promise<void> {
    this.otpCodes.delete(normalizeEmail(email));
  }

  async verifyOtpCode(
    email: string,
    codeHash: string,
    nowIso: string,
    maxAttempts = DEFAULT_OTP_MAX_ATTEMPTS,
  ): Promise<VerifyOtpResult> {
    const normalized = normalizeEmail(email);
    const rec = this.otpCodes.get(normalized);
    if (!rec) {
      return { ok: false, reason: 'not_found' };
    }
    if (rec.consumedAt !== null) {
      return { ok: false, reason: 'consumed' };
    }
    if (Date.parse(rec.expiresAt) <= Date.parse(nowIso)) {
      return { ok: false, reason: 'expired' };
    }
    if (rec.attempts >= maxAttempts) {
      return { ok: false, reason: 'too_many_attempts' };
    }
    if (rec.codeHash !== codeHash) {
      rec.attempts += 1;
      return { ok: false, reason: 'invalid_code' };
    }
    rec.consumedAt = nowIso;
    return { ok: true };
  }

  async recordOtpRequestAndCheckRateLimit(input: OtpRateLimitInput): Promise<OtpRateLimitResult> {
    const nowMs = Date.parse(input.nowIso);
    const emailHash = hashRateLimitKey('email', normalizeEmail(input.email));
    const ipHash = hashRateLimitKey('ip', input.clientIp.trim().toLowerCase() || 'unknown');
    const maxWindowMs = Math.max(input.emailWindowSeconds, input.ipWindowSeconds, input.cooldownSeconds) * 1000;

    // Prune stale entries outside all active windows
    for (let i = this.otpRateLimits.length - 1; i >= 0; i -= 1) {
      if (nowMs - this.otpRateLimits[i]!.createdAtMs >= maxWindowMs) {
        this.otpRateLimits.splice(i, 1);
      }
    }

    // 1. Per-email cooldown check (e.g. 60s)
    const cooldownMs = input.cooldownSeconds * 1000;
    const emailWindowMs = input.emailWindowSeconds * 1000;
    const ipWindowMs = input.ipWindowSeconds * 1000;

    const recentEmailEntries = this.otpRateLimits
      .filter((entry) => entry.emailHash === emailHash && nowMs - entry.createdAtMs < emailWindowMs)
      .sort((a, b) => a.createdAtMs - b.createdAtMs);

    const latestEmailEntry = recentEmailEntries[recentEmailEntries.length - 1];
    if (latestEmailEntry && nowMs - latestEmailEntry.createdAtMs < cooldownMs) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((latestEmailEntry.createdAtMs + cooldownMs - nowMs) / 1000),
      );
      return { ok: false, reason: 'email_cooldown', retryAfterSeconds };
    }

    // 2. Per-email rolling hourly cap (e.g. 5/hour)
    if (recentEmailEntries.length >= input.emailWindowLimit) {
      const oldest = recentEmailEntries[0]!;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest.createdAtMs + emailWindowMs - nowMs) / 1000),
      );
      return { ok: false, reason: 'email_hourly_limit', retryAfterSeconds };
    }

    // 3. Per-IP sliding window cap (e.g. 10/15min)
    const recentIpEntries = this.otpRateLimits
      .filter((entry) => entry.ipHash === ipHash && nowMs - entry.createdAtMs < ipWindowMs)
      .sort((a, b) => a.createdAtMs - b.createdAtMs);

    if (recentIpEntries.length >= input.ipWindowLimit) {
      const oldest = recentIpEntries[0]!;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest.createdAtMs + ipWindowMs - nowMs) / 1000),
      );
      return { ok: false, reason: 'ip_rate_limited', retryAfterSeconds };
    }

    const recordId = randomUUID();
    this.otpRateLimits.push({
      id: recordId,
      emailHash,
      ipHash,
      createdAtMs: nowMs,
    });
    return { ok: true, recordId };
  }

  async deleteOtpRateLimitRecord(recordId: string): Promise<void> {
    const idx = this.otpRateLimits.findIndex((entry) => entry.id === recordId);
    if (idx >= 0) {
      this.otpRateLimits.splice(idx, 1);
    }
  }

  async getAlertSubscription(email: string): Promise<AlertSubscription | null> {
    const found = this.alerts.get(normalizeEmail(email));
    return found ? cloneAlert(found) : null;
  }

  async upsertAlertSubscription(sub: AlertSubscription): Promise<AlertSubscription> {
    const normalized: AlertSubscription = {
      ...sub,
      email: normalizeEmail(sub.email),
      sections: [...sub.sections],
    };
    this.alerts.set(normalized.email, cloneAlert(normalized));
    return cloneAlert(normalized);
  }

  async listEnabledAlertSubscriptions(): Promise<AlertSubscription[]> {
    const results: AlertSubscription[] = [];
    for (const sub of this.alerts.values()) {
      if (sub.enabled) {
        results.push(cloneAlert(sub));
      }
    }
    return results;
  }

  async markAlertDispatched(email: string, dispatchedAt: string): Promise<void> {
    const found = this.alerts.get(normalizeEmail(email));
    if (found) {
      found.lastDispatchedAt = dispatchedAt;
    }
  }

  async claimPaymentOrder(record: PaymentLedgerRecord): Promise<ClaimPaymentOrderResult> {
    const existing = this.paymentOrders.get(record.orderId);
    if (existing) {
      return { claimed: false, record: clonePaymentOrder(existing) };
    }
    const normalized: PaymentLedgerRecord = {
      ...record,
      email: normalizeEmail(record.email),
    };
    this.paymentOrders.set(normalized.orderId, clonePaymentOrder(normalized));
    return { claimed: true, record: clonePaymentOrder(normalized) };
  }

  async updatePaymentOrder(record: PaymentLedgerRecord): Promise<PaymentLedgerRecord> {
    const normalized: PaymentLedgerRecord = {
      ...record,
      email: normalizeEmail(record.email),
    };
    this.paymentOrders.set(normalized.orderId, clonePaymentOrder(normalized));
    return clonePaymentOrder(normalized);
  }

  async deletePaymentOrder(orderId: string): Promise<void> {
    this.paymentOrders.delete(orderId);
  }

  async recordPaymentOrder(record: PaymentLedgerRecord): Promise<PaymentLedgerRecord> {
    const res = await this.claimPaymentOrder(record);
    return res.record;
  }

  async getPaymentOrderById(orderId: string): Promise<PaymentLedgerRecord | null> {
    const found = this.paymentOrders.get(orderId);
    return found ? clonePaymentOrder(found) : null;
  }

  async listPaymentOrders(email?: string): Promise<PaymentLedgerRecord[]> {
    const targetEmail = email ? normalizeEmail(email) : null;
    const results: PaymentLedgerRecord[] = [];
    for (const order of this.paymentOrders.values()) {
      if (targetEmail && order.email !== targetEmail) continue;
      results.push(clonePaymentOrder(order));
    }
    return results.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.orderId.localeCompare(b.orderId),
    );
  }
}

interface SqlAccountRow {
  email: string;
  tier: string;
  founder_no: number | null;
  activated_at: string | null;
  expires_at: string | null;
  api_token_hash: string | null;
  created_at: string | null;
  annual_upgraded_from_at: string | null;
  upgrade_credit_cny: number | null;
}

interface SqlRedeemCodeRow {
  code: string;
  plan: string;
  batch: string;
  status: string;
  created_at: string;
  redeemed_by: string | null;
  redeemed_at: string | null;
  revoked_at: string | null;
}

interface SqlOtpRow {
  email: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  consumed_at: string | null;
  created_at: string;
}

interface SqlAlertRow {
  email: string;
  enabled: boolean;
  channel: string;
  target: string;
  sections: unknown;
  last_dispatched_at: string | null;
}

interface SqlPaymentOrderRow {
  order_id: string;
  provider: string;
  email: string;
  plan: string;
  gross_amount_cny: number;
  upgrade_credit_cny: number;
  net_amount_cny: number;
  founder_no: number | null;
  redeem_code: string | null;
  external_order_id: string | null;
  created_at: string;
}

function mapAccountRow(row: SqlAccountRow): VipAccount {
  const tier: VipTier =
    row.tier === 'pro_annual' || row.tier === 'pro_lifetime' ? row.tier : 'free';
  return {
    email: row.email,
    tier,
    founderNo: row.founder_no ?? null,
    activatedAt: row.activated_at ?? null,
    expiresAt: row.expires_at ?? null,
    apiTokenHash: row.api_token_hash ?? null,
    createdAt: row.created_at ?? null,
    annualUpgradedFromAt: row.annual_upgraded_from_at ?? null,
    upgradeCreditCny: row.upgrade_credit_cny ?? null,
  };
}

function mapRedeemCodeRow(row: SqlRedeemCodeRow): RedeemCodeRecord {
  const plan: VipPlan = row.plan === 'lifetime' ? 'lifetime' : 'annual';
  const status: RedeemCodeStatus =
    row.status === 'redeemed' || row.status === 'revoked' ? row.status : 'unused';
  return {
    code: row.code,
    plan,
    batch: row.batch,
    status,
    createdAt: row.created_at,
    redeemedBy: row.redeemed_by ?? null,
    redeemedAt: row.redeemed_at ?? null,
    revokedAt: row.revoked_at ?? null,
  };
}

function mapAlertRow(row: SqlAlertRow): AlertSubscription {
  const channel: WebhookChannel =
    row.channel === 'feishu' ||
    row.channel === 'wecom' ||
    row.channel === 'dingtalk' ||
    row.channel === 'email'
      ? row.channel
      : 'feishu';
  const parsedSections: SectionId[] = Array.isArray(row.sections)
    ? row.sections.filter((item): item is SectionId => isSectionId(item))
    : [];
  return {
    email: row.email,
    enabled: Boolean(row.enabled),
    channel,
    target: row.target,
    sections: parsedSections,
    lastDispatchedAt: row.last_dispatched_at ?? null,
  };
}

function mapPaymentOrderRow(row: SqlPaymentOrderRow): PaymentLedgerRecord {
  const provider: PaymentProviderId =
    row.provider === 'afdian_redeem' ||
    row.provider === 'afdian_webhook' ||
    row.provider === 'stripe' ||
    row.provider === 'creem'
      ? row.provider
      : 'afdian_redeem';
  const plan: VipPlan = row.plan === 'lifetime' ? 'lifetime' : 'annual';
  return {
    orderId: row.order_id,
    provider,
    email: row.email,
    plan,
    grossAmountCny: Number(row.gross_amount_cny),
    upgradeCreditCny: Number(row.upgrade_credit_cny),
    netAmountCny: Number(row.net_amount_cny),
    founderNo: row.founder_no ?? null,
    redeemCode: row.redeem_code ?? null,
    externalOrderId: row.external_order_id ?? null,
    createdAt: row.created_at,
  };
}

export class NeonVipStore implements VipStore {
  private readonly sql: ReturnType<typeof neon>;
  private schemaReadyPromise: Promise<void> | null = null;

  constructor(databaseUrl: string) {
    this.sql = neon(databaseUrl);
  }

  private async ensureSchema(): Promise<void> {
    if (!this.schemaReadyPromise) {
      this.schemaReadyPromise = (async () => {
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_accounts (
            email TEXT PRIMARY KEY,
            tier TEXT NOT NULL DEFAULT 'free',
            founder_no INTEGER UNIQUE,
            activated_at TEXT,
            expires_at TEXT,
            api_token_hash TEXT UNIQUE,
            created_at TEXT,
            annual_upgraded_from_at TEXT,
            upgrade_credit_cny INTEGER
          )
        `;
        await this.sql`
          ALTER TABLE vip_accounts
          ADD COLUMN IF NOT EXISTS created_at TEXT
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_redeem_codes (
            code TEXT PRIMARY KEY,
            plan TEXT NOT NULL,
            batch TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'unused',
            created_at TEXT NOT NULL,
            redeemed_by TEXT,
            redeemed_at TEXT,
            revoked_at TEXT
          )
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_otp_codes (
            email TEXT PRIMARY KEY,
            code_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            consumed_at TEXT,
            created_at TEXT NOT NULL
          )
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_alert_subscriptions (
            email TEXT PRIMARY KEY,
            enabled BOOLEAN NOT NULL DEFAULT false,
            channel TEXT NOT NULL,
            target TEXT NOT NULL,
            sections JSONB NOT NULL DEFAULT '[]'::jsonb,
            last_dispatched_at TEXT
          )
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_counters (
            name TEXT PRIMARY KEY,
            current_val INTEGER NOT NULL DEFAULT 0
          )
        `;
        await this.sql`
          INSERT INTO vip_counters (name, current_val)
          VALUES ('founder_no', 0)
          ON CONFLICT (name) DO NOTHING
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_payment_orders (
            order_id TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            email TEXT NOT NULL,
            plan TEXT NOT NULL,
            gross_amount_cny INTEGER NOT NULL,
            upgrade_credit_cny INTEGER NOT NULL DEFAULT 0,
            net_amount_cny INTEGER NOT NULL,
            founder_no INTEGER,
            redeem_code TEXT,
            external_order_id TEXT,
            created_at TEXT NOT NULL
          )
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS vip_otp_rate_limits (
            id TEXT PRIMARY KEY,
            email_hash TEXT NOT NULL,
            ip_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
          )
        `;
        await this.sql`
          CREATE INDEX IF NOT EXISTS idx_vip_otp_rl_email_created
          ON vip_otp_rate_limits (email_hash, created_at)
        `;
        await this.sql`
          CREATE INDEX IF NOT EXISTS idx_vip_otp_rl_ip_created
          ON vip_otp_rate_limits (ip_hash, created_at)
        `;
      })().catch((err) => {
        this.schemaReadyPromise = null;
        throw err;
      });
    }
    await this.schemaReadyPromise;
  }

  async getAccountByEmail(email: string): Promise<VipAccount | null> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    const rows = (await this.sql`
      SELECT email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
      FROM vip_accounts
      WHERE email = ${normalized}
      LIMIT 1
    `) as SqlAccountRow[];
    return rows[0] ? mapAccountRow(rows[0]) : null;
  }

  async getAccountByApiTokenHash(tokenHash: string): Promise<VipAccount | null> {
    await this.ensureSchema();
    const rows = (await this.sql`
      SELECT email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
      FROM vip_accounts
      WHERE api_token_hash = ${tokenHash}
      LIMIT 1
    `) as SqlAccountRow[];
    return rows[0] ? mapAccountRow(rows[0]) : null;
  }

  async ensureAccountExists(email: string, nowIso?: string): Promise<VipAccount> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    const createdAt = nowIso ?? new Date().toISOString();
    const [, selectRows] = await this.sql.transaction((txn) => [
      txn`
        INSERT INTO vip_accounts (
          email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
        )
        VALUES (${normalized}, 'free', NULL, NULL, NULL, NULL, ${createdAt}, NULL, NULL)
        ON CONFLICT (email) DO NOTHING
      `,
      txn`
        SELECT email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
        FROM vip_accounts
        WHERE email = ${normalized}
        LIMIT 1
      `,
    ]);
    const rows = selectRows as SqlAccountRow[];
    return mapAccountRow(rows[0]!);
  }

  async upsertAccount(account: VipAccount): Promise<VipAccount> {
    await this.ensureSchema();
    const normalized = normalizeEmail(account.email);
    const createdAt = account.createdAt ?? new Date().toISOString();
    const rows = (await this.sql`
      INSERT INTO vip_accounts (
        email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
      )
      VALUES (
        ${normalized},
        ${account.tier},
        ${account.founderNo},
        ${account.activatedAt},
        ${account.expiresAt},
        ${account.apiTokenHash},
        ${createdAt},
        ${account.annualUpgradedFromAt ?? null},
        ${account.upgradeCreditCny ?? null}
      )
      ON CONFLICT (email) DO UPDATE SET
        tier = EXCLUDED.tier,
        founder_no = EXCLUDED.founder_no,
        activated_at = EXCLUDED.activated_at,
        expires_at = EXCLUDED.expires_at,
        api_token_hash = EXCLUDED.api_token_hash,
        created_at = COALESCE(vip_accounts.created_at, EXCLUDED.created_at),
        annual_upgraded_from_at = EXCLUDED.annual_upgraded_from_at,
        upgrade_credit_cny = EXCLUDED.upgrade_credit_cny
      RETURNING email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
    `) as SqlAccountRow[];
    return mapAccountRow(rows[0]!);
  }

  async grantPlanToAccount(input: GrantPlanInput): Promise<GrantPlanResult> {
    await this.ensureSchema();
    const normalized = normalizeEmail(input.email);
    const nowIso = input.nowIso;
    const plan = input.plan;

    const [, grantedRows] = await this.sql.transaction((txn) => [
      txn`SELECT pg_advisory_xact_lock(hashtext(${normalized}))`,
      txn`
        WITH existing AS (
          SELECT email, tier, founder_no, activated_at, expires_at, api_token_hash,
                 created_at, annual_upgraded_from_at, upgrade_credit_cny
          FROM vip_accounts
          WHERE email = ${normalized}
          FOR UPDATE
        ),
        flags AS (
          SELECT
            e.tier AS ex_tier,
            e.founder_no AS ex_founder_no,
            e.activated_at AS ex_activated_at,
            e.expires_at AS ex_expires_at,
            e.api_token_hash AS ex_api_token_hash,
            e.created_at AS ex_created_at,
            e.annual_upgraded_from_at AS ex_annual_upgraded_from_at,
            e.upgrade_credit_cny AS ex_upgrade_credit_cny,
            (
              e.tier = 'pro_annual'
              AND e.activated_at IS NOT NULL
              AND (${nowIso}::timestamptz >= e.activated_at::timestamptz)
              AND (${nowIso}::timestamptz <= e.activated_at::timestamptz + (${UPGRADE_CREDIT_WINDOW_DAYS}::int * INTERVAL '1 day'))
            ) AS eligible_credit,
            (
              e.tier = 'pro_annual'
              AND e.expires_at IS NOT NULL
              AND e.expires_at::timestamptz > ${nowIso}::timestamptz
            ) AS is_active_annual
          FROM (SELECT 1) AS anchor
          LEFT JOIN existing e ON TRUE
        ),
        allocated AS (
          UPDATE vip_counters
          SET current_val = current_val + 1
          WHERE name = 'founder_no'
            AND current_val < ${FOUNDER_LIFETIME_CAP}
            AND EXISTS (
              SELECT 1 FROM flags f WHERE ${plan} = 'lifetime' AND f.ex_founder_no IS NULL
            )
          RETURNING current_val
        ),
        computed AS (
          SELECT
            CASE
              WHEN ${plan} = 'lifetime' AND f.eligible_credit THEN ${UPGRADE_CREDIT_CNY}
              ELSE 0
            END AS granted_credit,
            CASE
              WHEN ${plan} = 'lifetime' THEN 'pro_lifetime'
              WHEN f.ex_tier = 'pro_lifetime' THEN 'pro_lifetime'
              ELSE 'pro_annual'
            END AS next_tier,
            CASE
              WHEN ${plan} = 'lifetime' THEN COALESCE(f.ex_founder_no, (SELECT current_val FROM allocated))
              ELSE f.ex_founder_no
            END AS next_founder_no,
            CASE
              WHEN ${plan} = 'lifetime' THEN
                CASE WHEN f.ex_tier = 'pro_lifetime' THEN COALESCE(f.ex_activated_at, ${nowIso}) ELSE ${nowIso} END
              WHEN f.ex_tier = 'pro_lifetime' THEN f.ex_activated_at
              WHEN f.is_active_annual AND f.ex_activated_at IS NOT NULL THEN f.ex_activated_at
              ELSE ${nowIso}
            END AS next_activated_at,
            CASE
              WHEN ${plan} = 'lifetime' THEN NULL
              WHEN f.ex_tier = 'pro_lifetime' THEN NULL
              ELSE to_char(
                (
                  CASE WHEN f.is_active_annual THEN f.ex_expires_at::timestamptz ELSE ${nowIso}::timestamptz END
                  + (${ANNUAL_DURATION_DAYS}::int * INTERVAL '1 day')
                ) AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
              )
            END AS next_expires_at,
            f.ex_api_token_hash AS next_api_token_hash,
            COALESCE(f.ex_created_at, ${nowIso}) AS next_created_at,
            CASE
              WHEN ${plan} = 'lifetime' AND f.eligible_credit THEN f.ex_activated_at
              ELSE f.ex_annual_upgraded_from_at
            END AS next_annual_upgraded_from_at,
            CASE
              WHEN ${plan} = 'lifetime' AND f.eligible_credit THEN ${UPGRADE_CREDIT_CNY}
              ELSE f.ex_upgrade_credit_cny
            END AS next_upgrade_credit_cny
          FROM flags f
        ),
        upserted AS (
          INSERT INTO vip_accounts (
            email, tier, founder_no, activated_at, expires_at, api_token_hash,
            created_at, annual_upgraded_from_at, upgrade_credit_cny
          )
          SELECT
            ${normalized}, next_tier, next_founder_no, next_activated_at, next_expires_at,
            next_api_token_hash, next_created_at, next_annual_upgraded_from_at, next_upgrade_credit_cny
          FROM computed
          ON CONFLICT (email) DO UPDATE SET
            tier = EXCLUDED.tier,
            founder_no = EXCLUDED.founder_no,
            activated_at = EXCLUDED.activated_at,
            expires_at = EXCLUDED.expires_at,
            api_token_hash = EXCLUDED.api_token_hash,
            created_at = COALESCE(vip_accounts.created_at, EXCLUDED.created_at),
            annual_upgraded_from_at = EXCLUDED.annual_upgraded_from_at,
            upgrade_credit_cny = EXCLUDED.upgrade_credit_cny
          RETURNING email, tier, founder_no, activated_at, expires_at, api_token_hash,
                    created_at, annual_upgraded_from_at, upgrade_credit_cny
        )
        SELECT u.*, c.granted_credit
        FROM upserted u
        CROSS JOIN computed c
      `,
    ]);

    const row = (grantedRows as Array<SqlAccountRow & { granted_credit: number }>)[0]!;
    const saved = mapAccountRow(row);
    return {
      account: saved,
      founderNo: saved.founderNo,
      upgradeCreditCny: Number(row.granted_credit ?? 0),
    };
  }

  async setApiTokenHash(email: string, tokenHash: string | null): Promise<VipAccount | null> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    const rows = (await this.sql`
      UPDATE vip_accounts
      SET api_token_hash = ${tokenHash}
      WHERE email = ${normalized}
      RETURNING email, tier, founder_no, activated_at, expires_at, api_token_hash, created_at, annual_upgraded_from_at, upgrade_credit_cny
    `) as SqlAccountRow[];
    return rows[0] ? mapAccountRow(rows[0]) : null;
  }

  async mintRedeemCodes(input: MintCodesInput): Promise<RedeemCodeRecord[]> {
    await this.ensureSchema();
    const created: RedeemCodeRecord[] = [];
    const batch = input.batch.trim() || 'default';

    for (const rawCode of input.codes) {
      const code = normalizeCode(rawCode);
      if (!code) continue;
      const rows = (await this.sql`
        INSERT INTO vip_redeem_codes (code, plan, batch, status, created_at)
        VALUES (${code}, ${input.plan}, ${batch}, 'unused', ${input.nowIso})
        ON CONFLICT (code) DO NOTHING
        RETURNING code, plan, batch, status, created_at, redeemed_by, redeemed_at, revoked_at
      `) as SqlRedeemCodeRow[];
      if (rows[0]) {
        created.push(mapRedeemCodeRow(rows[0]));
      }
    }
    return created;
  }

  async claimRedeemCode(input: ClaimRedeemCodeInput): Promise<ClaimRedeemCodeResult> {
    await this.ensureSchema();
    const code = normalizeCode(input.code);
    const email = normalizeEmail(input.email);
    const nowIso = input.nowIso;

    // Single atomic Neon SQL transaction: claim redeem code + allocate founder_no + upsert account
    // so partial failure rolls back cleanly without burning the code or double-allocating founder slots.
    const [, claimedRows] = await this.sql.transaction((txn) => [
      txn`SELECT pg_advisory_xact_lock(hashtext(${email}))`,
      txn`
        WITH claimed AS (
          UPDATE vip_redeem_codes
          SET status = 'redeemed',
              redeemed_by = ${email},
              redeemed_at = ${nowIso}
          WHERE code = ${code} AND status = 'unused'
          RETURNING code, plan
        ),
        existing AS (
          SELECT email, tier, founder_no, activated_at, expires_at, api_token_hash,
                 created_at, annual_upgraded_from_at, upgrade_credit_cny
          FROM vip_accounts
          WHERE email = ${email}
          FOR UPDATE
        ),
        flags AS (
          SELECT
            c.code,
            c.plan,
            e.tier AS ex_tier,
            e.founder_no AS ex_founder_no,
            e.activated_at AS ex_activated_at,
            e.expires_at AS ex_expires_at,
            e.api_token_hash AS ex_api_token_hash,
            e.created_at AS ex_created_at,
            e.annual_upgraded_from_at AS ex_annual_upgraded_from_at,
            e.upgrade_credit_cny AS ex_upgrade_credit_cny,
            (
              e.tier = 'pro_annual'
              AND e.activated_at IS NOT NULL
              AND (${nowIso}::timestamptz >= e.activated_at::timestamptz)
              AND (${nowIso}::timestamptz <= e.activated_at::timestamptz + (${UPGRADE_CREDIT_WINDOW_DAYS}::int * INTERVAL '1 day'))
            ) AS eligible_credit,
            (
              e.tier = 'pro_annual'
              AND e.expires_at IS NOT NULL
              AND e.expires_at::timestamptz > ${nowIso}::timestamptz
            ) AS is_active_annual
          FROM claimed c
          LEFT JOIN existing e ON TRUE
        ),
        allocated AS (
          UPDATE vip_counters
          SET current_val = current_val + 1
          WHERE name = 'founder_no'
            AND current_val < ${FOUNDER_LIFETIME_CAP}
            AND EXISTS (
              SELECT 1 FROM flags f WHERE f.plan = 'lifetime' AND f.ex_founder_no IS NULL
            )
          RETURNING current_val
        ),
        computed AS (
          SELECT
            f.plan,
            CASE
              WHEN f.plan = 'lifetime' AND f.eligible_credit THEN ${UPGRADE_CREDIT_CNY}
              ELSE 0
            END AS granted_credit,
            CASE
              WHEN f.plan = 'lifetime' THEN 'pro_lifetime'
              WHEN f.ex_tier = 'pro_lifetime' THEN 'pro_lifetime'
              ELSE 'pro_annual'
            END AS next_tier,
            CASE
              WHEN f.plan = 'lifetime' THEN COALESCE(f.ex_founder_no, (SELECT current_val FROM allocated))
              ELSE f.ex_founder_no
            END AS next_founder_no,
            CASE
              WHEN f.plan = 'lifetime' THEN
                CASE WHEN f.ex_tier = 'pro_lifetime' THEN COALESCE(f.ex_activated_at, ${nowIso}) ELSE ${nowIso} END
              WHEN f.ex_tier = 'pro_lifetime' THEN f.ex_activated_at
              WHEN f.is_active_annual AND f.ex_activated_at IS NOT NULL THEN f.ex_activated_at
              ELSE ${nowIso}
            END AS next_activated_at,
            CASE
              WHEN f.plan = 'lifetime' THEN NULL
              WHEN f.ex_tier = 'pro_lifetime' THEN NULL
              ELSE to_char(
                (
                  CASE WHEN f.is_active_annual THEN f.ex_expires_at::timestamptz ELSE ${nowIso}::timestamptz END
                  + (${ANNUAL_DURATION_DAYS}::int * INTERVAL '1 day')
                ) AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
              )
            END AS next_expires_at,
            f.ex_api_token_hash AS next_api_token_hash,
            COALESCE(f.ex_created_at, ${nowIso}) AS next_created_at,
            CASE
              WHEN f.plan = 'lifetime' AND f.eligible_credit THEN f.ex_activated_at
              ELSE f.ex_annual_upgraded_from_at
            END AS next_annual_upgraded_from_at,
            CASE
              WHEN f.plan = 'lifetime' AND f.eligible_credit THEN ${UPGRADE_CREDIT_CNY}
              ELSE f.ex_upgrade_credit_cny
            END AS next_upgrade_credit_cny
          FROM flags f
        ),
        upserted AS (
          INSERT INTO vip_accounts (
            email, tier, founder_no, activated_at, expires_at, api_token_hash,
            created_at, annual_upgraded_from_at, upgrade_credit_cny
          )
          SELECT
            ${email}, next_tier, next_founder_no, next_activated_at, next_expires_at,
            next_api_token_hash, next_created_at, next_annual_upgraded_from_at, next_upgrade_credit_cny
          FROM computed
          ON CONFLICT (email) DO UPDATE SET
            tier = EXCLUDED.tier,
            founder_no = EXCLUDED.founder_no,
            activated_at = EXCLUDED.activated_at,
            expires_at = EXCLUDED.expires_at,
            api_token_hash = EXCLUDED.api_token_hash,
            created_at = COALESCE(vip_accounts.created_at, EXCLUDED.created_at),
            annual_upgraded_from_at = EXCLUDED.annual_upgraded_from_at,
            upgrade_credit_cny = EXCLUDED.upgrade_credit_cny
          RETURNING email, tier, founder_no, activated_at, expires_at, api_token_hash,
                    created_at, annual_upgraded_from_at, upgrade_credit_cny
        )
        SELECT u.*, c.plan AS claimed_plan, c.granted_credit
        FROM upserted u
        CROSS JOIN computed c
      `,
    ]);

    const rows = claimedRows as Array<
      SqlAccountRow & { claimed_plan: string; granted_credit: number }
    >;
    if (!rows[0]) {
      const checkRows = (await this.sql`
        SELECT status FROM vip_redeem_codes WHERE code = ${code} LIMIT 1
      `) as Array<{ status: string }>;
      if (!checkRows[0]) {
        return { ok: false, reason: 'invalid_code' };
      }
      if (checkRows[0].status === 'revoked') {
        return { ok: false, reason: 'revoked' };
      }
      return { ok: false, reason: 'already_redeemed' };
    }

    const row = rows[0];
    const plan: VipPlan = row.claimed_plan === 'lifetime' ? 'lifetime' : 'annual';
    const account = mapAccountRow(row);
    return {
      ok: true,
      account,
      plan,
      founderNo: account.founderNo,
      upgradeCreditCny: Number(row.granted_credit ?? 0),
    };
  }

  async listRedeemCodes(filter?: ListRedeemCodesFilter): Promise<RedeemCodeRecord[]> {
    await this.ensureSchema();
    const batch = filter?.batch ?? null;
    const status = filter?.status ?? null;
    const rows = (await this.sql`
      SELECT code, plan, batch, status, created_at, redeemed_by, redeemed_at, revoked_at
      FROM vip_redeem_codes
      WHERE (${batch}::text IS NULL OR batch = ${batch})
        AND (${status}::text IS NULL OR status = ${status})
      ORDER BY created_at ASC, code ASC
    `) as SqlRedeemCodeRow[];
    return rows.map(mapRedeemCodeRow);
  }

  async revokeRedeemCode(code: string, nowIso: string): Promise<RedeemCodeRecord | null> {
    await this.ensureSchema();
    const normalized = normalizeCode(code);
    const updated = (await this.sql`
      UPDATE vip_redeem_codes
      SET status = 'revoked', revoked_at = ${nowIso}
      WHERE code = ${normalized} AND status = 'unused'
      RETURNING code, plan, batch, status, created_at, redeemed_by, redeemed_at, revoked_at
    `) as SqlRedeemCodeRow[];
    if (updated[0]) {
      return mapRedeemCodeRow(updated[0]);
    }
    const existing = (await this.sql`
      SELECT code, plan, batch, status, created_at, redeemed_by, redeemed_at, revoked_at
      FROM vip_redeem_codes
      WHERE code = ${normalized}
      LIMIT 1
    `) as SqlRedeemCodeRow[];
    return existing[0] ? mapRedeemCodeRow(existing[0]) : null;
  }

  async getOtpCode(email: string): Promise<OtpCodeRecord | null> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    const rows = (await this.sql`
      SELECT email, code_hash, expires_at, attempts, consumed_at, created_at
      FROM vip_otp_codes
      WHERE email = ${normalized}
      LIMIT 1
    `) as SqlOtpRow[];
    const rec = rows[0];
    if (!rec) return null;
    return {
      email: rec.email,
      codeHash: rec.code_hash,
      expiresAt: rec.expires_at,
      attempts: Number(rec.attempts),
      consumedAt: rec.consumed_at ?? null,
      createdAt: rec.created_at,
    };
  }

  async saveOtpCode(input: SaveOtpInput): Promise<void> {
    await this.ensureSchema();
    const email = normalizeEmail(input.email);
    await this.sql`
      INSERT INTO vip_otp_codes (email, code_hash, expires_at, attempts, consumed_at, created_at)
      VALUES (${email}, ${input.codeHash}, ${input.expiresAt}, 0, NULL, ${input.nowIso})
      ON CONFLICT (email) DO UPDATE SET
        code_hash = EXCLUDED.code_hash,
        expires_at = EXCLUDED.expires_at,
        attempts = 0,
        consumed_at = NULL,
        created_at = EXCLUDED.created_at
    `;
  }

  async deleteOtpCode(email: string): Promise<void> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    await this.sql`
      DELETE FROM vip_otp_codes
      WHERE email = ${normalized}
    `;
  }

  async verifyOtpCode(
    email: string,
    codeHash: string,
    nowIso: string,
    maxAttempts = DEFAULT_OTP_MAX_ATTEMPTS,
  ): Promise<VerifyOtpResult> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);

    // Single atomic conditional UPDATE prevents OTP replay & brute-force TOCTOU races
    const consumed = (await this.sql`
      UPDATE vip_otp_codes
      SET consumed_at = ${nowIso}
      WHERE email = ${normalized}
        AND code_hash = ${codeHash}
        AND attempts < ${maxAttempts}
        AND expires_at::timestamptz > ${nowIso}::timestamptz
        AND consumed_at IS NULL
      RETURNING email
    `) as Array<{ email: string }>;
    if (consumed[0]) {
      return { ok: true };
    }

    const incremented = (await this.sql`
      UPDATE vip_otp_codes
      SET attempts = attempts + 1
      WHERE email = ${normalized}
        AND code_hash <> ${codeHash}
        AND attempts < ${maxAttempts}
        AND expires_at::timestamptz > ${nowIso}::timestamptz
        AND consumed_at IS NULL
      RETURNING email
    `) as Array<{ email: string }>;
    if (incremented[0]) {
      return { ok: false, reason: 'invalid_code' };
    }

    const rows = (await this.sql`
      SELECT email, code_hash, expires_at, attempts, consumed_at, created_at
      FROM vip_otp_codes
      WHERE email = ${normalized}
      LIMIT 1
    `) as SqlOtpRow[];

    const rec = rows[0];
    if (!rec) {
      return { ok: false, reason: 'not_found' };
    }
    if (rec.consumed_at !== null) {
      return { ok: false, reason: 'consumed' };
    }
    if (Date.parse(rec.expires_at) <= Date.parse(nowIso)) {
      return { ok: false, reason: 'expired' };
    }
    if (rec.attempts >= maxAttempts) {
      return { ok: false, reason: 'too_many_attempts' };
    }
    return { ok: false, reason: 'invalid_code' };
  }

  async getAlertSubscription(email: string): Promise<AlertSubscription | null> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    const rows = (await this.sql`
      SELECT email, enabled, channel, target, sections, last_dispatched_at
      FROM vip_alert_subscriptions
      WHERE email = ${normalized}
      LIMIT 1
    `) as SqlAlertRow[];
    return rows[0] ? mapAlertRow(rows[0]) : null;
  }

  async upsertAlertSubscription(sub: AlertSubscription): Promise<AlertSubscription> {
    await this.ensureSchema();
    const normalized = normalizeEmail(sub.email);
    const sectionsJson = JSON.stringify(sub.sections);
    const rows = (await this.sql`
      INSERT INTO vip_alert_subscriptions (email, enabled, channel, target, sections, last_dispatched_at)
      VALUES (${normalized}, ${sub.enabled}, ${sub.channel}, ${sub.target}, ${sectionsJson}::jsonb, ${sub.lastDispatchedAt})
      ON CONFLICT (email) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        channel = EXCLUDED.channel,
        target = EXCLUDED.target,
        sections = EXCLUDED.sections,
        last_dispatched_at = EXCLUDED.last_dispatched_at
      RETURNING email, enabled, channel, target, sections, last_dispatched_at
    `) as SqlAlertRow[];
    return mapAlertRow(rows[0]!);
  }

  async listEnabledAlertSubscriptions(): Promise<AlertSubscription[]> {
    await this.ensureSchema();
    const rows = (await this.sql`
      SELECT email, enabled, channel, target, sections, last_dispatched_at
      FROM vip_alert_subscriptions
      WHERE enabled = true
    `) as SqlAlertRow[];
    return rows.map(mapAlertRow);
  }

  async markAlertDispatched(email: string, dispatchedAt: string): Promise<void> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    await this.sql`
      UPDATE vip_alert_subscriptions
      SET last_dispatched_at = ${dispatchedAt}
      WHERE email = ${normalized}
    `;
  }

  async claimPaymentOrder(record: PaymentLedgerRecord): Promise<ClaimPaymentOrderResult> {
    await this.ensureSchema();
    const normalizedEmail = normalizeEmail(record.email);
    const inserted = (await this.sql`
      INSERT INTO vip_payment_orders (
        order_id, provider, email, plan, gross_amount_cny, upgrade_credit_cny, net_amount_cny,
        founder_no, redeem_code, external_order_id, created_at
      )
      VALUES (
        ${record.orderId},
        ${record.provider},
        ${normalizedEmail},
        ${record.plan},
        ${record.grossAmountCny},
        ${record.upgradeCreditCny},
        ${record.netAmountCny},
        ${record.founderNo},
        ${record.redeemCode},
        ${record.externalOrderId},
        ${record.createdAt}
      )
      ON CONFLICT (order_id) DO NOTHING
      RETURNING order_id, provider, email, plan, gross_amount_cny, upgrade_credit_cny, net_amount_cny,
                founder_no, redeem_code, external_order_id, created_at
    `) as SqlPaymentOrderRow[];

    if (inserted[0]) {
      return { claimed: true, record: mapPaymentOrderRow(inserted[0]) };
    }
    const existing = await this.getPaymentOrderById(record.orderId);
    if (!existing) {
      throw new Error(`Failed to persist payment order ${record.orderId}`);
    }
    return { claimed: false, record: existing };
  }

  async updatePaymentOrder(record: PaymentLedgerRecord): Promise<PaymentLedgerRecord> {
    await this.ensureSchema();
    const rows = (await this.sql`
      UPDATE vip_payment_orders
      SET gross_amount_cny = ${record.grossAmountCny},
          upgrade_credit_cny = ${record.upgradeCreditCny},
          net_amount_cny = ${record.netAmountCny},
          founder_no = ${record.founderNo}
      WHERE order_id = ${record.orderId}
      RETURNING order_id, provider, email, plan, gross_amount_cny, upgrade_credit_cny, net_amount_cny,
                founder_no, redeem_code, external_order_id, created_at
    `) as SqlPaymentOrderRow[];
    if (!rows[0]) {
      throw new Error(`Payment order ${record.orderId} not found for update`);
    }
    return mapPaymentOrderRow(rows[0]);
  }

  async deletePaymentOrder(orderId: string): Promise<void> {
    await this.ensureSchema();
    await this.sql`
      DELETE FROM vip_payment_orders
      WHERE order_id = ${orderId}
    `;
  }

  async recordPaymentOrder(record: PaymentLedgerRecord): Promise<PaymentLedgerRecord> {
    const res = await this.claimPaymentOrder(record);
    return res.record;
  }

  async getPaymentOrderById(orderId: string): Promise<PaymentLedgerRecord | null> {
    await this.ensureSchema();
    const rows = (await this.sql`
      SELECT order_id, provider, email, plan, gross_amount_cny, upgrade_credit_cny, net_amount_cny,
             founder_no, redeem_code, external_order_id, created_at
      FROM vip_payment_orders
      WHERE order_id = ${orderId}
      LIMIT 1
    `) as SqlPaymentOrderRow[];
    return rows[0] ? mapPaymentOrderRow(rows[0]) : null;
  }

  async listPaymentOrders(email?: string): Promise<PaymentLedgerRecord[]> {
    await this.ensureSchema();
    const targetEmail = email ? normalizeEmail(email) : null;
    const rows = (await this.sql`
      SELECT order_id, provider, email, plan, gross_amount_cny, upgrade_credit_cny, net_amount_cny,
             founder_no, redeem_code, external_order_id, created_at
      FROM vip_payment_orders
      WHERE (${targetEmail}::text IS NULL OR email = ${targetEmail})
      ORDER BY created_at ASC, order_id ASC
    `) as SqlPaymentOrderRow[];
    return rows.map(mapPaymentOrderRow);
  }

  async deleteAccountAndAnonymize(email: string, _nowIso: string): Promise<DeleteAccountResult> {
    await this.ensureSchema();
    const normalized = normalizeEmail(email);
    const anonymizedId = buildDeletedAnonymizedId();

    const [, , , , , deletedRows] = await this.sql.transaction((txn) => [
      txn`SELECT pg_advisory_xact_lock(hashtext(${normalized}))`,
      txn`DELETE FROM vip_alert_subscriptions WHERE email = ${normalized}`,
      txn`DELETE FROM vip_otp_codes WHERE email = ${normalized}`,
      txn`UPDATE vip_redeem_codes SET redeemed_by = ${anonymizedId} WHERE redeemed_by = ${normalized}`,
      txn`UPDATE vip_payment_orders SET email = ${anonymizedId} WHERE email = ${normalized}`,
      txn`DELETE FROM vip_accounts WHERE email = ${normalized} RETURNING email`,
    ]);

    const rows = deletedRows as Array<{ email: string }>;
    return { deleted: rows.length > 0, anonymizedId };
  }

  async recordOtpRequestAndCheckRateLimit(input: OtpRateLimitInput): Promise<OtpRateLimitResult> {
    await this.ensureSchema();
    const nowMs = Date.parse(input.nowIso);
    const canonicalNowIso = new Date(nowMs).toISOString();
    const emailHash = hashRateLimitKey('email', normalizeEmail(input.email));
    const ipHash = hashRateLimitKey('ip', input.clientIp.trim().toLowerCase() || 'unknown');

    const cooldownMs = input.cooldownSeconds * 1000;
    const emailWindowMs = input.emailWindowSeconds * 1000;
    const ipWindowMs = input.ipWindowSeconds * 1000;
    const maxWindowMs = Math.max(cooldownMs, emailWindowMs, ipWindowMs);

    const pruneBeforeIso = new Date(nowMs - maxWindowMs).toISOString();
    const cooldownCutoffIso = new Date(nowMs - cooldownMs).toISOString();
    const emailCutoffIso = new Date(nowMs - emailWindowMs).toISOString();
    const ipCutoffIso = new Date(nowMs - ipWindowMs).toISOString();

    const lockKeyA = `otp-rl:email:${emailHash}`;
    const lockKeyB = `otp-rl:ip:${ipHash}`;
    const [firstLockKey, secondLockKey] =
      lockKeyA <= lockKeyB ? [lockKeyA, lockKeyB] : [lockKeyB, lockKeyA];

    const recordId = randomUUID();
    const [, , , decisionRows] = await this.sql.transaction((txn) => [
      txn`SELECT pg_advisory_xact_lock(hashtext(${firstLockKey}))`,
      txn`SELECT pg_advisory_xact_lock(hashtext(${secondLockKey}))`,
      txn`
        DELETE FROM vip_otp_rate_limits
        WHERE created_at <= ${pruneBeforeIso}
      `,
      txn`
        WITH cooldown_recent AS (
          SELECT MAX(created_at) AS latest_created_at
          FROM vip_otp_rate_limits
          WHERE email_hash = ${emailHash}
            AND created_at > ${cooldownCutoffIso}
        ),
        email_recent AS (
          SELECT COUNT(*)::int AS email_count, MIN(created_at) AS oldest_created_at
          FROM vip_otp_rate_limits
          WHERE email_hash = ${emailHash}
            AND created_at > ${emailCutoffIso}
        ),
        ip_recent AS (
          SELECT COUNT(*)::int AS ip_count, MIN(created_at) AS oldest_created_at
          FROM vip_otp_rate_limits
          WHERE ip_hash = ${ipHash}
            AND created_at > ${ipCutoffIso}
        ),
        decision AS (
          SELECT
            CASE
              WHEN c.latest_created_at IS NOT NULL THEN 'email_cooldown'
              WHEN e.email_count >= ${input.emailWindowLimit} THEN 'email_hourly_limit'
              WHEN i.ip_count >= ${input.ipWindowLimit} THEN 'ip_rate_limited'
              ELSE NULL
            END AS reason,
            c.latest_created_at AS email_latest,
            e.oldest_created_at AS email_oldest,
            i.oldest_created_at AS ip_oldest
          FROM cooldown_recent c
          CROSS JOIN email_recent e
          CROSS JOIN ip_recent i
        ),
        inserted AS (
          INSERT INTO vip_otp_rate_limits (id, email_hash, ip_hash, created_at)
          SELECT ${recordId}, ${emailHash}, ${ipHash}, ${canonicalNowIso}
          FROM decision
          WHERE reason IS NULL
          RETURNING id
        )
        SELECT
          d.reason,
          d.email_latest,
          d.email_oldest,
          d.ip_oldest,
          (SELECT id FROM inserted LIMIT 1) AS inserted_id
        FROM decision d
      `,
    ]);

    const row = (
      decisionRows as Array<{
        reason: 'email_cooldown' | 'email_hourly_limit' | 'ip_rate_limited' | null;
        email_latest: string | null;
        email_oldest: string | null;
        ip_oldest: string | null;
        inserted_id: string | null;
      }>
    )[0];

    if (row?.reason === 'email_cooldown') {
      const latestMs = row.email_latest ? Date.parse(row.email_latest) : Number.NaN;
      const retryAfterSeconds = Number.isFinite(latestMs)
        ? Math.max(1, Math.ceil((latestMs + cooldownMs - nowMs) / 1000))
        : input.cooldownSeconds;
      return { ok: false, reason: 'email_cooldown', retryAfterSeconds };
    }
    if (row?.reason === 'email_hourly_limit') {
      const oldestMs = row.email_oldest ? Date.parse(row.email_oldest) : Number.NaN;
      const retryAfterSeconds = Number.isFinite(oldestMs)
        ? Math.max(1, Math.ceil((oldestMs + emailWindowMs - nowMs) / 1000))
        : input.emailWindowSeconds;
      return { ok: false, reason: 'email_hourly_limit', retryAfterSeconds };
    }
    if (row?.reason === 'ip_rate_limited') {
      const oldestMs = row.ip_oldest ? Date.parse(row.ip_oldest) : Number.NaN;
      const retryAfterSeconds = Number.isFinite(oldestMs)
        ? Math.max(1, Math.ceil((oldestMs + ipWindowMs - nowMs) / 1000))
        : input.ipWindowSeconds;
      return { ok: false, reason: 'ip_rate_limited', retryAfterSeconds };
    }

    return { ok: true, recordId: row?.inserted_id ?? recordId };
  }

  async deleteOtpRateLimitRecord(recordId: string): Promise<void> {
    await this.ensureSchema();
    await this.sql`
      DELETE FROM vip_otp_rate_limits
      WHERE id = ${recordId}
    `;
  }
}
