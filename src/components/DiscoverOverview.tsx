import type { SectionId, Signal } from '@shared/index';
import { formatSignalMetric, type DiscoverWebsiteCard } from '@src/lib/signals-view';
import { metricValueClass, truncateEnglishSnippet } from './workbench-helpers';

export interface DiscoverOverviewProps {
  latestMonth: string;
  frozen: boolean;
  cards: readonly DiscoverWebsiteCard[];
  selectedSignalId: string | null;
  drawerOpen: boolean;
  onDrillDown: (sectionId: SectionId, sourceId: string) => void;
  onInspectSignal: (sig: Signal, sourceId: string) => void;
}

export function DiscoverOverview({
  latestMonth,
  frozen,
  cards,
  selectedSignalId,
  drawerOpen,
  onDrillDown,
  onInspectSignal,
}: DiscoverOverviewProps) {
  return (
    <div class="discover-section" aria-label="发现各来源网站榜单概览">
      <div class="discover-header">
        <div>
          <strong class="vb-toolbar-title">发现 · 核心来源网站 Top 5</strong>
          <span class="vb-toolbar-hint">
            按网站分列展示真实原生指标 · 点击标题或「查看全部」进入对应栏目
          </span>
        </div>
        <div class="vb-toolbar-controls">
          <span class="chip mono">
            {latestMonth} · {frozen ? '已冻结' : '当月实时'}
          </span>
        </div>
      </div>

      {cards.length === 0 ? (
        <div class="vb-table-card">
          <div class="empty-state">当期暂未收录可展示的信号条目</div>
        </div>
      ) : (
        <div class="discover-grid">
          {cards.map((card) => (
            <article
              key={`${card.section}:${card.sourceId}`}
              class="discover-card bracket-box"
              data-discover-section={card.section}
              data-discover-source={card.sourceId}
            >
              <div class="discover-card-head">
                <button
                  type="button"
                  class="discover-card-title"
                  onClick={() => onDrillDown(card.section, card.sourceId)}
                >
                  <span class="discover-card-name">{card.sourceLabel}</span>
                  <span class="chip">{card.sectionName}</span>
                  <span class="mono discover-card-count">{card.totalCount} 条</span>
                </button>
                <button
                  type="button"
                  class="discover-card-more"
                  onClick={() => onDrillDown(card.section, card.sourceId)}
                >
                  查看全部 →
                </button>
              </div>

              <div class="discover-card-list">
                {card.signals.map((sig, idx) => {
                  const metric = formatSignalMetric(sig, card.sourceId);
                  const isSelected = selectedSignalId === sig.id && drawerOpen;
                  return (
                    <div
                      key={sig.id}
                      class={`discover-item ${isSelected ? 'is-selected' : ''}`}
                      data-signal-id={sig.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onInspectSignal(sig, card.sourceId)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onInspectSignal(sig, card.sourceId);
                        }
                      }}
                    >
                      <span class={`rank-num ${idx < 3 ? 'rank-num--top' : ''}`}>
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div class="discover-item-main">
                        <div class="discover-item-title" title={sig.title_en}>
                          {sig.title_zh}
                        </div>
                        <div class="discover-item-sub">
                          {sig.summary_zh ||
                            truncateEnglishSnippet(sig.raw_summary_en, 90) ||
                            sig.title_en}
                        </div>
                      </div>
                      <div class="discover-item-metric">
                        <div class={metricValueClass(metric.tone)}>{metric.main}</div>
                        <div class="delta-sub">{metric.sub}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
