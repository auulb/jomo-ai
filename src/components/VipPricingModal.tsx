import { useEffect, useState } from 'preact/hooks';
import {
  ANNUAL_ORIGINAL_PRICE_CNY,
  ANNUAL_PRICE_CNY,
  FOUNDER_LIFETIME_CAP,
  LIFETIME_ORIGINAL_PRICE_CNY,
  LIFETIME_PRICE_CNY,
  UPGRADE_CREDIT_CNY,
  UPGRADE_CREDIT_WINDOW_DAYS,
  type RedeemResponse,
  type VipMeResponse,
} from '@shared/index';
import { buildPageUrl } from '@src/lib/legal';
import { GitHubIcon } from './Icons';
import {
  LEGAL_CONSENT_REQUIRED_MESSAGE,
  LegalConsentCheckbox,
} from './LegalConsentCheckbox';
import { CrownIcon } from './VipProButton';
import { buildGithubOAuthStartUrl } from './vip-api-client';

export type VipModalTab = 'upgrade' | 'redeem' | 'login';

export interface VipPricingModalProps {
  basePath: string;
  initialTab: VipModalTab;
  initialError?: string | null;
  vipSession: VipMeResponse;
  apiAvailable: boolean;
  onClose: () => void;
  onClearInitialError?: () => void;
  onRedeem: (
    email: string,
    code: string,
  ) => Promise<{ ok: true; data: RedeemResponse } | { ok: false; error: string }>;
  onSendOtp: (
    email: string,
  ) => Promise<{ ok: true; message: string } | { ok: false; error: string }>;
  onVerifyOtp: (
    email: string,
    code: string,
  ) => Promise<{ ok: true; session: VipMeResponse } | { ok: false; error: string }>;
  onLogout: () => Promise<void>;
  onDeleteAccount: () => Promise<{ ok: true } | { ok: false; error: string }>;
}

function formatFounderNo(founderNo: number | null): string | null {
  if (founderNo === null || !Number.isFinite(founderNo)) return null;
  return `#${String(founderNo).padStart(3, '0')}`;
}

export function VipPricingModal({
  basePath,
  initialTab,
  initialError = null,
  vipSession,
  apiAvailable,
  onClose,
  onClearInitialError,
  onRedeem,
  onSendOtp,
  onVerifyOtp,
  onLogout,
  onDeleteAccount,
}: VipPricingModalProps) {
  const [tab, setTab] = useState<VipModalTab>(initialTab);
  const [email, setEmail] = useState(vipSession.email ?? '');
  const [code, setCode] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [upgradeConsent, setUpgradeConsent] = useState(false);
  const [upgradeConsentError, setUpgradeConsentError] = useState<string | null>(null);
  const [redeemConsent, setRedeemConsent] = useState(false);
  const [redeemConsentError, setRedeemConsentError] = useState<string | null>(null);
  const [loginConsent, setLoginConsent] = useState(false);
  const [loginConsentError, setLoginConsentError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteAck, setDeleteAck] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError: boolean } | null>(() =>
    initialError ? { text: initialError, isError: true } : null,
  );

  useEffect(() => {
    setTab(initialTab);
    setStatusMsg(initialError ? { text: initialError, isError: true } : null);
  }, [initialTab, initialError]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const founderTag = formatFounderNo(vipSession.founderNo);

  const handleProceedToRedeem = () => {
    if (!upgradeConsent) {
      setUpgradeConsentError(LEGAL_CONSENT_REQUIRED_MESSAGE);
      return;
    }
    setUpgradeConsentError(null);
    setTab('redeem');
    setStatusMsg(null);
  };

  const handleRedeemSubmit = async (e: Event) => {
    e.preventDefault();
    if (submitting) return;
    if (!redeemConsent) {
      setRedeemConsentError(LEGAL_CONSENT_REQUIRED_MESSAGE);
      return;
    }
    setRedeemConsentError(null);
    setSubmitting(true);
    setStatusMsg(null);
    const result = await onRedeem(email, code);
    setSubmitting(false);
    if (!result.ok) {
      setStatusMsg({ text: result.error, isError: true });
      return;
    }
    onClose();
  };

  const handleOtpSubmit = async (e: Event) => {
    e.preventDefault();
    if (submitting) return;
    if (!loginConsent) {
      setLoginConsentError(LEGAL_CONSENT_REQUIRED_MESSAGE);
      return;
    }
    setLoginConsentError(null);
    setSubmitting(true);
    setStatusMsg(null);
    if (!otpSent) {
      const res = await onSendOtp(email);
      setSubmitting(false);
      if (!res.ok) {
        setStatusMsg({ text: res.error, isError: true });
        return;
      }
      setOtpSent(true);
      setStatusMsg({ text: res.message, isError: false });
      return;
    }

    const verified = await onVerifyOtp(email, otpCode);
    setSubmitting(false);
    if (!verified.ok) {
      setStatusMsg({ text: verified.error, isError: true });
      return;
    }
    onClose();
  };

  const handleGithubLoginClick = (e: MouseEvent) => {
    if (!loginConsent) {
      e.preventDefault();
      setLoginConsentError(LEGAL_CONSENT_REQUIRED_MESSAGE);
      return;
    }
    setLoginConsentError(null);
  };

  const handleLogoutClick = async () => {
    if (submitting) return;
    setSubmitting(true);
    await onLogout();
    setSubmitting(false);
    onClose();
  };

  const handleConfirmDeleteAccount = async () => {
    if (submitting || !deleteAck) return;
    setSubmitting(true);
    setDeleteError(null);
    const result = await onDeleteAccount();
    setSubmitting(false);
    if (!result.ok) {
      setDeleteError(result.error);
      return;
    }
    onClose();
  };

  const tierLabel =
    vipSession.tier === 'pro_lifetime'
      ? `终身早鸟会员${founderTag ? ` ${founderTag}` : ''}`
      : vipSession.tier === 'pro_annual'
        ? `Pro 年付会员${vipSession.expiresAt ? `（有效期至 ${vipSession.expiresAt.slice(0, 10)}）` : ''}`
        : '免费版用户';

  return (
    <div
      class="vip-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="JOMO Pro 会员与登录"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="vip-modal">
        <div class="vip-modal-head">
          <div class="vip-modal-tabs" role="tablist" aria-label="会员操作标签">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'upgrade'}
              class={`vip-modal-tab ${tab === 'upgrade' ? 'is-active' : ''}`}
              onClick={() => {
                setTab('upgrade');
                setStatusMsg(null);
                onClearInitialError?.();
              }}
            >
              <CrownIcon /> 开通 Pro
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'redeem'}
              class={`vip-modal-tab ${tab === 'redeem' ? 'is-active' : ''}`}
              onClick={() => {
                setTab('redeem');
                setStatusMsg(null);
                onClearInitialError?.();
              }}
            >
              兑换码激活
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'login'}
              class={`vip-modal-tab ${tab === 'login' ? 'is-active' : ''}`}
              onClick={() => {
                setTab('login');
                setStatusMsg(null);
                onClearInitialError?.();
              }}
            >
              邮箱登录
            </button>
          </div>
          <button type="button" class="icon-btn" onClick={onClose} aria-label="关闭弹窗">
            ✕
          </button>
        </div>

        {tab === 'upgrade' && (
          <div class="vip-modal-body">
            {vipSession.authenticated && (
              <>
                <div class="vip-member-status">
                  <div>
                    <strong>{vipSession.maskedEmail ?? vipSession.email}</strong>
                    <span>{tierLabel}</span>
                  </div>
                  <div class="vip-member-actions">
                    <button
                      type="button"
                      class="chip"
                      disabled={submitting}
                      onClick={() => void handleLogoutClick()}
                    >
                      退出登录
                    </button>
                    <button
                      type="button"
                      class="vip-delete-trigger"
                      disabled={submitting}
                      onClick={() => {
                        setShowDeleteConfirm((prev) => !prev);
                        setDeleteAck(false);
                        setDeleteError(null);
                      }}
                    >
                      注销账号
                    </button>
                  </div>
                </div>

                {showDeleteConfirm && (
                  <div
                    class="vip-delete-confirm"
                    role="region"
                    aria-label="注销账号二次确认"
                  >
                    <h3>确认永久注销账号？</h3>
                    <p>
                      注销操作<strong>不可逆</strong>，系统将一次性彻底删除您的账户记录、Webhook
                      推送订阅、登录验证码与个人只读 API Token（仅保留哈希脱敏后的已核销兑换码状态以防重放）。
                    </p>
                    <p>
                      <strong>未到期的 Pro 会员权益将同步作废且不予退费</strong>；如您符合 7
                      天未导出全额退款条件，请先查阅
                      <a
                        href={buildPageUrl(basePath, '/legal/vip')}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        《Pro 会员与退款说明》
                      </a>
                      并联系退款后再执行注销。
                    </p>
                    <label class="vip-delete-confirm-check">
                      <input
                        type="checkbox"
                        checked={deleteAck}
                        onChange={(e) => setDeleteAck((e.target as HTMLInputElement).checked)}
                      />
                      <span>我已了解注销不可逆，且未到期 Pro 权益作废不退费</span>
                    </label>
                    {deleteError && (
                      <div class="vip-form-msg is-error" role="alert">
                        {deleteError}
                      </div>
                    )}
                    <div class="vip-delete-confirm-actions">
                      <button
                        type="button"
                        class="chip"
                        disabled={submitting}
                        onClick={() => {
                          setShowDeleteConfirm(false);
                          setDeleteAck(false);
                          setDeleteError(null);
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        class="vip-btn-danger"
                        disabled={!deleteAck || submitting}
                        onClick={() => void handleConfirmDeleteAccount()}
                      >
                        {submitting ? '正在注销…' : '确认永久注销'}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            <div class="vip-modal-intro">
              <h2>一次买断，无自动续费 · 实时解锁全站 Pro 能力</h2>
              <p>
                无需提前注册：通过爱发电微信 / 支付宝一次性付款获取兑换码，回到此处填入常用邮箱即可一步激活；
                {UPGRADE_CREDIT_WINDOW_DAYS} 天内年付升级终身全额抵扣 ¥{UPGRADE_CREDIT_CNY}。
              </p>
            </div>

            <div class="vip-tier-grid">
              <div class="vip-tier-card">
                <div class="vip-tier-name">免费版</div>
                <div class="vip-tier-price mono">
                  <strong>¥0</strong>
                  <span>永久免费</span>
                </div>
                <ul class="vip-tier-list">
                  <li>✓ 本月全站 8 栏目原生榜单</li>
                  <li>✓ 上月冻结月刊与双语检视</li>
                  <li>✓ 历史归档前 3 条真实预览</li>
                  <li class="is-muted">— 完整 12 个月归档与工作流导出</li>
                </ul>
                <button type="button" class="vip-tier-btn" onClick={onClose}>
                  {vipSession.isPro ? '包含全部免费权益' : '当前免费使用'}
                </button>
              </div>

              <div class="vip-tier-card vip-tier-card--featured">
                <div class="vip-tier-ribbon mono">学生开发者首选</div>
                <div class="vip-tier-name">Pro 年付</div>
                <div class="vip-tier-price mono">
                  <strong>¥{ANNUAL_PRICE_CNY}</strong>
                  <s>¥{ANNUAL_ORIGINAL_PRICE_CNY}</s>
                  <span>/ 12 个月 · 不自动续费</span>
                </div>
                <ul class="vip-tier-list">
                  <li>✓ 解锁全部 12 个月历史归档与跨月检索</li>
                  <li>✓ 无限导出 Markdown / JSON / llms.txt</li>
                  <li>✓ 个人 RSS 与只读 CLI / MCP Token</li>
                  <li>✓ 飞书 / 企微 / 钉钉 / 邮件每日推送</li>
                </ul>
                <button
                  type="button"
                  class="vip-btn-gold vip-btn-block"
                  onClick={handleProceedToRedeem}
                >
                  凭兑换码激活年付（¥{ANNUAL_PRICE_CNY}）
                </button>
              </div>

              <div class="vip-tier-card vip-tier-card--lifetime">
                <div class="vip-tier-ribbon vip-tier-ribbon--teal mono">
                  早鸟前 {FOUNDER_LIFETIME_CAP} 名
                </div>
                <div class="vip-tier-name">终身早鸟版</div>
                <div class="vip-tier-price mono">
                  <strong>¥{LIFETIME_PRICE_CNY}</strong>
                  <s>¥{LIFETIME_ORIGINAL_PRICE_CNY}</s>
                  <span>一次性买断 · 永久有效</span>
                </div>
                <ul class="vip-tier-list">
                  <li>✓ 包含 Pro 年付全部权益永久有效</li>
                  <li>✓ 未来所有新增历史月份与归档</li>
                  <li>✓ 前 {FOUNDER_LIFETIME_CAP} 名专属创始编号徽章</li>
                  <li>
                    ✓ {UPGRADE_CREDIT_WINDOW_DAYS} 天内年付升级全额抵扣 ¥{UPGRADE_CREDIT_CNY}
                  </li>
                </ul>
                <button
                  type="button"
                  class="vip-btn-emerald vip-btn-block"
                  onClick={handleProceedToRedeem}
                >
                  凭兑换码激活终身早鸟（¥{LIFETIME_PRICE_CNY}）
                </button>
              </div>
            </div>

            <LegalConsentCheckbox
              basePath={basePath}
              checked={upgradeConsent}
              error={upgradeConsentError}
              onChange={(next) => {
                setUpgradeConsent(next);
                if (next) setUpgradeConsentError(null);
              }}
            />

            <div class="vip-modal-foot">
              <span>
                支持国内微信 / 支付宝（爱发电发码） · 暂不支持开票 · {UPGRADE_CREDIT_WINDOW_DAYS}{' '}
                天内年付升级全额抵扣 ¥{UPGRADE_CREDIT_CNY} · 7 天未导出无理由退款
              </span>
            </div>
          </div>
        )}

        {tab === 'redeem' && (
          <form class="vip-auth-form" onSubmit={(e) => void handleRedeemSubmit(e)}>
            <h3>兑换码一步激活（免预先注册）</h3>
            <p class="vip-auth-hint">
              在爱发电下单后填入常用邮箱（QQ / 163 / 企业邮箱均可）与一次性兑换码，系统将自动创建或升级会员账号并签发安全会话凭证。
            </p>
            {!apiAvailable && (
              <div class="vip-form-msg is-error" role="status">
                当前站点运行在纯静态只读镜像环境（无在线鉴权后端）；如需激活 Pro，请访问 Vercel 主站。
              </div>
            )}
            <label class="vip-field">
              <span>绑定邮箱</span>
              <input
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
              />
            </label>
            <label class="vip-field">
              <span>Pro 兑换码</span>
              <input
                type="text"
                required
                class="mono"
                placeholder="例如 JOMO-A-XXXX-XXXX"
                value={code}
                onInput={(e) => setCode((e.target as HTMLInputElement).value)}
              />
            </label>
            <LegalConsentCheckbox
              basePath={basePath}
              checked={redeemConsent}
              error={redeemConsentError}
              onChange={(next) => {
                setRedeemConsent(next);
                if (next) setRedeemConsentError(null);
              }}
            />
            {statusMsg && (
              <div class={`vip-form-msg ${statusMsg.isError ? 'is-error' : ''}`} role="status">
                {statusMsg.text}
              </div>
            )}
            <button type="submit" class="vip-btn-gold vip-btn-block" disabled={submitting}>
              {submitting ? '正在验证并激活…' : '立即验证并激活 Pro'}
            </button>
          </form>
        )}

        {tab === 'login' && (
          <form class="vip-auth-form" onSubmit={(e) => void handleOtpSubmit(e)}>
            <h3>邮箱免密登录（6 位一次性验证码）</h3>
            <p class="vip-auth-hint">
              换设备或清缓存后输入绑定邮箱获取 6 位验证码（15 分钟有效），校验通过即自动恢复你的 Pro 会员权益与推送配置。
            </p>
            {!apiAvailable && (
              <div class="vip-form-msg is-error" role="status">
                当前站点运行在纯静态只读镜像环境（无在线登录后端）；如需登录会员，请访问 Vercel 主站。
              </div>
            )}
            {apiAvailable && vipSession.github_oauth_enabled === true && (
              <div class="vip-oauth-box">
                <a
                  class="vip-btn-github vip-btn-block"
                  href={buildGithubOAuthStartUrl(basePath)}
                  aria-disabled={!loginConsent ? 'true' : undefined}
                  onClick={handleGithubLoginClick}
                >
                  <GitHubIcon />
                  <span>使用 GitHub 一键登录</span>
                </a>
                <div class="vip-auth-divider" aria-hidden="true">
                  <span>或使用邮箱验证码登录</span>
                </div>
              </div>
            )}
            <label class="vip-field">
              <span>会员邮箱</span>
              <input
                type="email"
                required
                placeholder="member@qq.com"
                value={email}
                disabled={otpSent}
                onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
              />
            </label>
            {otpSent && (
              <label class="vip-field">
                <span>6 位一次性验证码</span>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  class="mono"
                  placeholder="输入邮件中的 6 位数字"
                  value={otpCode}
                  onInput={(e) => setOtpCode((e.target as HTMLInputElement).value)}
                />
              </label>
            )}
            <LegalConsentCheckbox
              basePath={basePath}
              checked={loginConsent}
              error={loginConsentError}
              onChange={(next) => {
                setLoginConsent(next);
                if (next) setLoginConsentError(null);
              }}
            />
            {statusMsg && (
              <div class={`vip-form-msg ${statusMsg.isError ? 'is-error' : ''}`} role="status">
                {statusMsg.text}
              </div>
            )}
            <button type="submit" class="vip-btn-emerald vip-btn-block" disabled={submitting}>
              {submitting
                ? '正在处理…'
                : otpSent
                  ? '验证并登录会员'
                  : '发送邮箱登录验证码'}
            </button>
            {otpSent && (
              <button
                type="button"
                class="vip-btn-ghost vip-btn-block"
                onClick={() => {
                  setOtpSent(false);
                  setOtpCode('');
                  setStatusMsg(null);
                }}
              >
                更换邮箱或重新发送
              </button>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
