import { useState } from 'preact/hooks';
import {
  ANNUAL_PRICE_CNY,
  LIFETIME_PRICE_CNY,
  type RedeemResponse,
} from '@shared/index';
import {
  LEGAL_CONSENT_REQUIRED_MESSAGE,
  LegalConsentCheckbox,
} from './LegalConsentCheckbox';
import type { VipModalTab } from './VipPricingModal';
import { CrownIcon } from './VipProButton';

export interface VipArchiveGateProps {
  basePath: string;
  sectionName: string;
  totalMonths: number;
  totalItems: number;
  apiAvailable: boolean;
  onOpenModal: (tab: VipModalTab) => void;
  onRedeem: (
    email: string,
    code: string,
  ) => Promise<{ ok: true; data: RedeemResponse } | { ok: false; error: string }>;
}

export function VipArchiveGate({
  basePath,
  sectionName,
  totalMonths,
  totalItems,
  apiAvailable,
  onOpenModal,
  onRedeem,
}: VipArchiveGateProps) {
  const [quickEmail, setQuickEmail] = useState('');
  const [quickCode, setQuickCode] = useState('');
  const [quickConsent, setQuickConsent] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [quickMsg, setQuickMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const handleQuickRedeem = async (e: Event) => {
    e.preventDefault();
    if (submitting) return;
    if (!quickConsent) {
      setConsentError(LEGAL_CONSENT_REQUIRED_MESSAGE);
      return;
    }
    setConsentError(null);
    setSubmitting(true);
    setQuickMsg(null);
    const result = await onRedeem(quickEmail, quickCode);
    setSubmitting(false);
    if (!result.ok) {
      setQuickMsg({ text: result.error, isError: true });
      return;
    }
    setQuickMsg({ text: '已激活 Pro 会员！正在展开全部历史归档…', isError: false });
  };

  return (
    <div class="vip-gate-a-wrap" data-vip-gate="A">
      <div class="vip-gate-a-fade" aria-hidden="true" />
      <div class="vip-gate-a-card">
        <div class="vip-gate-a-head">
          <span class="vip-badge-gold mono">
            <CrownIcon /> PRO 归档
          </span>
          <span class="vip-gate-a-reassure">本月与上月榜单永久免费</span>
        </div>

        <h3 class="vip-gate-a-title">
          解锁「{sectionName}」全部 {totalMonths} 个月（{totalItems} 条）历史归档与跨月检索
        </h3>

        <ul class="vip-gate-a-perks">
          <li>✓ 服务端鉴权完整下发全量历史冻结月刊与跨月对比检索</li>
          <li>✓ 一键导出 Markdown / JSON / llms.txt 与个人只读 RSS / MCP Token</li>
          <li>✓ 飞书 / 企微 / 钉钉 / 邮件每日爆款异动自动推送（无自动续费）</li>
        </ul>

        <div class="vip-gate-a-actions">
          <button
            type="button"
            class="vip-btn-gold vip-btn-gold--lg"
            onClick={() => onOpenModal('upgrade')}
          >
            <CrownIcon /> 开通 Pro 解锁（年付 ¥{ANNUAL_PRICE_CNY} · 终身 ¥{LIFETIME_PRICE_CNY}）
          </button>
          <button type="button" class="vip-btn-ghost" onClick={() => onOpenModal('login')}>
            已开通？邮箱登录
          </button>
        </div>

        <form class="vip-quick-redeem" onSubmit={(e) => void handleQuickRedeem(e)}>
          <span class="vip-quick-redeem-label">已有爱发电兑换码：</span>
          <input
            type="email"
            required
            class="vip-inline-input"
            aria-label="快捷兑换邮箱"
            placeholder="你的常用邮箱"
            value={quickEmail}
            onInput={(e) => setQuickEmail((e.target as HTMLInputElement).value)}
          />
          <input
            type="text"
            required
            class="vip-inline-input mono"
            aria-label="快捷兑换码"
            placeholder="输入 Pro 兑换码"
            value={quickCode}
            onInput={(e) => setQuickCode((e.target as HTMLInputElement).value)}
          />
          <LegalConsentCheckbox
            basePath={basePath}
            compact
            checked={quickConsent}
            error={consentError}
            onChange={(next) => {
              setQuickConsent(next);
              if (next) setConsentError(null);
            }}
          />
          <button type="submit" class="vip-inline-submit" disabled={submitting}>
            {submitting ? '激活中…' : '激活'}
          </button>
          {!apiAvailable && !quickMsg && (
            <span class="vip-quick-msg">当前为纯静态免费镜像，请前往主站激活 Pro</span>
          )}
          {quickMsg && (
            <span class={`vip-quick-msg ${quickMsg.isError ? 'is-error' : ''}`} role="status">
              {quickMsg.text}
            </span>
          )}
        </form>
      </div>
    </div>
  );
}
