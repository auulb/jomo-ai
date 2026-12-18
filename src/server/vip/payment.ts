import { timingSafeEqual } from 'node:crypto';
import {
  ANNUAL_PRICE_CNY,
  LIFETIME_PRICE_CNY,
  UPGRADE_CREDIT_CNY,
  UPGRADE_CREDIT_WINDOW_DAYS,
  isValidEmail,
  normalizeEmail,
  type PaymentLedgerRecord,
  type PaymentProviderId,
  type VipAccount,
  type VipPlan,
} from '@shared/index';
import { isWithinUpgradeCreditWindow, type ClaimRedeemCodeResult, type VipStore } from './store';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UpgradeCreditQuote {
  eligible: boolean;
  creditCny: number;
  listPriceCny: number;
  payableCny: number;
  annualActivatedAt: string | null;
  windowExpiresAt: string | null;
}

export interface VerifiedPaymentOrder {
  orderId: string;
  provider: PaymentProviderId;
  email: string;
  plan: VipPlan;
  grossAmountCny?: number;
  externalOrderId?: string | null;
  redeemCode?: string | null;
}

export type ParsePaymentOrderResult =
  | { ok: true; order: VerifiedPaymentOrder }
  | { ok: false; status: number; code: string; error: string };

export interface ParseOrderContext {
  store?: VipStore;
  clock?: { now(): Date };
}

export interface PaymentProvider {
  readonly id: PaymentProviderId;
  parseAndVerifyOrder(
    request: Request,
    env?: Record<string, string | undefined>,
    context?: ParseOrderContext,
  ): Promise<ParsePaymentOrderResult>;
}

export interface FulfillVipOrderResult {
  ok: true;
  idempotent: boolean;
  account: VipAccount;
  plan: VipPlan;
  founderNo: number | null;
  upgradeCreditCny: number;
  ledger: PaymentLedgerRecord;
}

export type RedeemCodeOrderResult =
  | {
      ok: true;
      account: VipAccount;
      plan: VipPlan;
      founderNo: number | null;
      upgradeCreditCny: number;
      ledger: PaymentLedgerRecord;
    }
  | Extract<ClaimRedeemCodeResult, { ok: false }>;

export function getListPriceCny(plan: VipPlan): number {
  return plan === 'lifetime' ? LIFETIME_PRICE_CNY : ANNUAL_PRICE_CNY;
}

export function evaluateAnnualToLifetimeUpgrade(
  account: VipAccount | null,
  nowIso: string,
): UpgradeCreditQuote {
  if (!account || account.tier !== 'pro_annual' || !account.activatedAt) {
    return {
      eligible: false,
      creditCny: 0,
      listPriceCny: LIFETIME_PRICE_CNY,
      payableCny: LIFETIME_PRICE_CNY,
      annualActivatedAt: null,
      windowExpiresAt: null,
    };
  }

  const activatedMs = Date.parse(account.activatedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(activatedMs) || !Number.isFinite(nowMs)) {
    return {
      eligible: false,
      creditCny: 0,
      listPriceCny: LIFETIME_PRICE_CNY,
      payableCny: LIFETIME_PRICE_CNY,
      annualActivatedAt: account.activatedAt,
      windowExpiresAt: null,
    };
  }

  const windowMs = UPGRADE_CREDIT_WINDOW_DAYS * DAY_MS;
  const windowExpiresAt = new Date(activatedMs + windowMs).toISOString();
  const eligible = isWithinUpgradeCreditWindow(account, nowIso);
  const creditCny = eligible ? UPGRADE_CREDIT_CNY : 0;

  return {
    eligible,
    creditCny,
    listPriceCny: LIFETIME_PRICE_CNY,
    payableCny: Math.max(0, LIFETIME_PRICE_CNY - creditCny),
    annualActivatedAt: account.activatedAt,
    windowExpiresAt,
  };
}

export async function fulfillVipOrder(
  order: VerifiedPaymentOrder,
  deps: { store: VipStore; clock: { now(): Date } },
): Promise<FulfillVipOrderResult> {
  const nowIso = deps.clock.now().toISOString();
  const normalizedEmail = normalizeEmail(order.email);
  const grossAmountCny = order.grossAmountCny ?? getListPriceCny(order.plan);

  // Atomically claim the orderId ledger row FIRST (ON CONFLICT DO NOTHING) before granting plan
  // so concurrent webhook retries can NEVER double-extend annual plans or double-allocate founderNo.
  const claimResult = await deps.store.claimPaymentOrder({
    orderId: order.orderId,
    provider: order.provider,
    email: normalizedEmail,
    plan: order.plan,
    grossAmountCny,
    upgradeCreditCny: 0,
    netAmountCny: grossAmountCny,
    founderNo: null,
    redeemCode: order.redeemCode ?? null,
    externalOrderId: order.externalOrderId ?? null,
    createdAt: nowIso,
  });

  if (!claimResult.claimed) {
    const existingLedger = claimResult.record;
    const existingAccount =
      (await deps.store.getAccountByEmail(existingLedger.email)) ?? {
        email: existingLedger.email,
        tier: existingLedger.plan === 'lifetime' ? 'pro_lifetime' : 'pro_annual',
        founderNo: existingLedger.founderNo,
        activatedAt: existingLedger.createdAt,
        expiresAt: null,
        apiTokenHash: null,
      };
    return {
      ok: true,
      idempotent: true,
      account: existingAccount,
      plan: existingLedger.plan,
      founderNo: existingLedger.founderNo,
      upgradeCreditCny: existingLedger.upgradeCreditCny,
      ledger: existingLedger,
    };
  }

  let granted;
  try {
    granted = await deps.store.grantPlanToAccount({
      email: normalizedEmail,
      plan: order.plan,
      nowIso,
    });
  } catch (err) {
    await deps.store.deletePaymentOrder(order.orderId).catch(() => {});
    throw err;
  }

  const netAmountCny = Math.max(0, grossAmountCny - granted.upgradeCreditCny);
  const ledger = await deps.store.updatePaymentOrder({
    ...claimResult.record,
    grossAmountCny,
    upgradeCreditCny: granted.upgradeCreditCny,
    netAmountCny,
    founderNo: granted.founderNo,
  });

  return {
    ok: true,
    idempotent: false,
    account: granted.account,
    plan: order.plan,
    founderNo: granted.founderNo,
    upgradeCreditCny: granted.upgradeCreditCny,
    ledger,
  };
}

export async function redeemCodeOrder(
  input: { email: string; code: string },
  deps: { store: VipStore; clock: { now(): Date } },
): Promise<RedeemCodeOrderResult> {
  const nowIso = deps.clock.now().toISOString();
  const normalizedCode = input.code.trim().toUpperCase();
  const normalizedEmail = normalizeEmail(input.email);

  const claimed = await deps.store.claimRedeemCode({
    email: normalizedEmail,
    code: normalizedCode,
    nowIso,
  });

  if (!claimed.ok) {
    return claimed;
  }

  const grossAmountCny = getListPriceCny(claimed.plan);
  const netAmountCny = Math.max(0, grossAmountCny - claimed.upgradeCreditCny);

  const ledger = await deps.store.recordPaymentOrder({
    orderId: `redeem:${normalizedCode}`,
    provider: 'afdian_redeem',
    email: claimed.account.email,
    plan: claimed.plan,
    grossAmountCny,
    upgradeCreditCny: claimed.upgradeCreditCny,
    netAmountCny,
    founderNo: claimed.founderNo,
    redeemCode: normalizedCode,
    externalOrderId: null,
    createdAt: nowIso,
  });

  return {
    ok: true,
    account: claimed.account,
    plan: claimed.plan,
    founderNo: claimed.founderNo,
    upgradeCreditCny: claimed.upgradeCreditCny,
    ledger,
  };
}

function timingSafeMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractWebhookSecret(request: Request): string | null {
  const headerSecret = request.headers.get('x-afdian-secret')?.trim();
  if (headerSecret) return headerSecret;

  const authHeader = request.headers.get('authorization')?.trim();
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) return match[1].trim();
  }

  const url = new URL(request.url);
  const queryToken = url.searchParams.get('token')?.trim();
  return queryToken || null;
}

function extractEmailFromText(raw: string): string | null {
  const trimmed = raw.trim();
  if (isValidEmail(trimmed)) {
    return normalizeEmail(trimmed);
  }
  const match = trimmed.match(/[^\s@:：,;，；<>()]+@[^\s@:：,;，；<>()]+\.[^\s@:：,;，；<>()]{2,}/);
  if (match && match[0] && isValidEmail(match[0])) {
    return normalizeEmail(match[0]);
  }
  return null;
}

interface AfdianOrderPayload {
  out_trade_no?: unknown;
  plan_id?: unknown;
  total_amount?: unknown;
  remark?: unknown;
  email?: unknown;
  plan?: unknown;
}

interface AfdianWebhookBody {
  data?: {
    type?: unknown;
    order?: AfdianOrderPayload;
  };
}

function resolveAfdianPlan(
  order: AfdianOrderPayload,
  env: Record<string, string | undefined>,
  existingAccount: VipAccount | null,
  nowIso: string,
): VipPlan | null {
  if (order.plan === 'annual' || order.plan === 'lifetime') {
    return order.plan;
  }

  const planId = typeof order.plan_id === 'string' ? order.plan_id.trim() : '';
  const lifetimePlanId = env.AFDIAN_LIFETIME_PLAN_ID?.trim();
  const annualPlanId = env.AFDIAN_ANNUAL_PLAN_ID?.trim();

  if (lifetimePlanId && planId === lifetimePlanId) {
    return 'lifetime';
  }
  if (annualPlanId && planId === annualPlanId) {
    return 'annual';
  }

  const totalAmount = Number(order.total_amount);
  if (Number.isFinite(totalAmount) && totalAmount > 0) {
    if (totalAmount >= LIFETIME_PRICE_CNY) {
      return 'lifetime';
    }
    const upgradeQuote = evaluateAnnualToLifetimeUpgrade(existingAccount, nowIso);
    if (upgradeQuote.eligible && totalAmount >= LIFETIME_PRICE_CNY - UPGRADE_CREDIT_CNY) {
      return 'lifetime';
    }
    if (totalAmount >= ANNUAL_PRICE_CNY) {
      return 'annual';
    }
  }

  return null;
}

export class AfdianWebhookPaymentProvider implements PaymentProvider {
  readonly id: PaymentProviderId = 'afdian_webhook';

  async parseAndVerifyOrder(
    request: Request,
    env: Record<string, string | undefined> = {},
    context?: ParseOrderContext,
  ): Promise<ParsePaymentOrderResult> {
    const expectedSecret = env.AFDIAN_WEBHOOK_SECRET?.trim();
    if (!expectedSecret) {
      return {
        ok: false,
        status: 503,
        code: 'WEBHOOK_NOT_CONFIGURED',
        error: 'Afdian webhook secret is not configured',
      };
    }

    const providedSecret = extractWebhookSecret(request);
    if (!providedSecret || !timingSafeMatch(providedSecret, expectedSecret)) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_WEBHOOK_SECRET',
        error: 'Invalid Afdian webhook signature or secret',
      };
    }

    let body: AfdianWebhookBody;
    try {
      const parsed = (await request.json()) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_PAYLOAD',
          error: 'Webhook body must be a JSON object',
        };
      }
      body = parsed as AfdianWebhookBody;
    } catch {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_JSON',
        error: 'Failed to parse Afdian webhook JSON',
      };
    }

    const order = body.data?.order;
    if (body.data?.type !== 'order' || !order || typeof order !== 'object') {
      return {
        ok: false,
        status: 400,
        code: 'UNSUPPORTED_EVENT',
        error: 'Expected Afdian order event payload',
      };
    }

    const outTradeNo = typeof order.out_trade_no === 'string' ? order.out_trade_no.trim() : '';
    if (!outTradeNo) {
      return {
        ok: false,
        status: 400,
        code: 'MISSING_ORDER_ID',
        error: 'Missing out_trade_no in Afdian order payload',
      };
    }

    const emailCandidate =
      (typeof order.email === 'string' ? extractEmailFromText(order.email) : null) ??
      (typeof order.remark === 'string' ? extractEmailFromText(order.remark) : null);

    if (!emailCandidate) {
      return {
        ok: false,
        status: 400,
        code: 'MISSING_BUYER_EMAIL',
        error: 'Could not extract a valid buyer email from order email/remark',
      };
    }

    const existingAccount = context?.store
      ? await context.store.getAccountByEmail(emailCandidate)
      : null;
    const nowIso = (context?.clock?.now() ?? new Date()).toISOString();
    const plan = resolveAfdianPlan(order, env, existingAccount, nowIso);
    if (!plan) {
      return {
        ok: false,
        status: 400,
        code: 'UNKNOWN_PLAN',
        error: 'Could not determine VIP plan from Afdian order',
      };
    }

    return {
      ok: true,
      order: {
        orderId: `afdian:${outTradeNo}`,
        provider: this.id,
        email: emailCandidate,
        plan,
        grossAmountCny: getListPriceCny(plan),
        externalOrderId: outTradeNo,
      },
    };
  }
}

export async function processPaymentWebhook(
  provider: PaymentProvider,
  request: Request,
  deps: { store: VipStore; clock: { now(): Date }; env?: Record<string, string | undefined> },
): Promise<
  | { ok: true; fulfilled: FulfillVipOrderResult }
  | { ok: false; status: number; code: string; error: string }
> {
  const parsed = await provider.parseAndVerifyOrder(request, deps.env ?? {}, {
    store: deps.store,
    clock: deps.clock,
  });
  if (!parsed.ok) {
    return parsed;
  }

  const fulfilled = await fulfillVipOrder(parsed.order, {
    store: deps.store,
    clock: deps.clock,
  });

  return { ok: true, fulfilled };
}
