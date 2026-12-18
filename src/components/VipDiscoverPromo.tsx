import { ANNUAL_PRICE_CNY, LIFETIME_PRICE_CNY } from '@shared/index';
import { CrownIcon } from './VipProButton';

export interface VipDiscoverPromoProps {
  isPro: boolean;
  onOpenUpgrade: () => void;
}

export function VipDiscoverPromo({ isPro, onOpenUpgrade }: VipDiscoverPromoProps) {
  if (isPro) return null;

  return (
    <section class="vip-discover-promo" aria-label="JOMO Pro 会员权益">
      <div class="vip-discover-promo-left">
        <span class="vip-badge-gold mono">
          <CrownIcon /> JOMO PRO
        </span>
        <h3>把 12 个月 AI 开源与论文脉搏接入你的工作流</h3>
        <p>
          本月与上月永久免费浏览 · 升级 Pro 解锁全部 12 个月历史归档、Markdown / llms.txt / MCP
          一键导出，以及每日飞书/企微爆款推送。
        </p>
      </div>
      <div class="vip-discover-promo-right">
        <div class="vip-discover-price mono">
          <strong>¥{ANNUAL_PRICE_CNY}</strong>
          <span>/ 年 · 终身 ¥{LIFETIME_PRICE_CNY}</span>
        </div>
        <button type="button" class="vip-btn-gold" onClick={onOpenUpgrade}>
          <CrownIcon /> 查看 Pro 方案 →
        </button>
      </div>
    </section>
  );
}
