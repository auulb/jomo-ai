import {
  SECTION_MAP,
  resolveWebsiteSourceId,
  type ControlledTag,
  type Signal,
} from '@shared/index';
import { buildPageUrl } from '@src/lib/legal';
import { getPrimarySourceId, type FormattedMetric } from '@src/lib/signals-view';
import { metricValueClass } from './workbench-helpers';

export interface SignalInspectorProps {
  basePath: string;
  signal: Signal;
  metric: FormattedMetric;
  selectedPeriod: string;
  showPeriodBadge: boolean;
  inspectorSourceContext: string | null;
  relatedSignals: readonly Signal[];
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  onSelectTag: (tag: ControlledTag) => void;
  onNavigateRelated: (rel: Signal) => void;
}

export function SignalInspector({
  basePath,
  signal,
  metric,
  selectedPeriod,
  showPeriodBadge,
  inspectorSourceContext,
  relatedSignals,
  drawerOpen,
  onCloseDrawer,
  onSelectTag,
  onNavigateRelated,
}: SignalInspectorProps) {
  return (
    <>
      <div
        class={`vb-drawer-backdrop ${drawerOpen ? 'is-open' : ''}`}
        aria-hidden="true"
        onClick={onCloseDrawer}
      />
      <aside
        class={`vb-inspector bracket-box ${drawerOpen ? 'is-drawer-open' : ''}`}
        data-drawer-open={drawerOpen ? 'true' : 'false'}
        aria-label="双语详情检视台"
      >
        <div class="vb-insp-head">
          <div class="vb-insp-badges">
            <span class="chip chip--co">{SECTION_MAP[signal.section].name}</span>
            <span class="chip mono">{metric.sourceLabel}</span>
            {showPeriodBadge && (
              <span class="chip mono" data-inspector-period={selectedPeriod}>
                {selectedPeriod}
              </span>
            )}
            {signal.is_newborn_month && <span class="chip chip--new">本月新发</span>}
            {signal.translation_status === 'mt_fallback' && (
              <span class="chip chip--warn" title="LLM 通道降级，仅机翻标题，不编造中文看点">
                机翻标题
              </span>
            )}
            {signal.translation_status === 'pending' && (
              <span class="chip chip--warn" title="保留英文原文，待次日自动补译">
                待译
              </span>
            )}
          </div>
          <div class="vb-insp-head-right">
            <span class="mono delta-sub">{signal.published_at.slice(0, 10)}</span>
            <button
              type="button"
              class="icon-btn vb-drawer-close"
              aria-label="关闭双语检视抽屉"
              onClick={onCloseDrawer}
            >
              关闭 ✕
            </button>
          </div>
        </div>

        <h2 class="vb-insp-title-zh">
          <a href={signal.url} target="_blank" rel="noopener noreferrer">
            {signal.title_zh} ↗
          </a>
        </h2>

        <div class="vb-insp-title-en">
          <div class="vb-insp-en-label">ORIGINAL ENGLISH TITLE</div>
          <div>{signal.title_en}</div>
        </div>

        <div class="vb-insp-badges">
          {signal.tags.map((tag) => (
            <button
              key={tag}
              type="button"
              class="chip chip--link"
              onClick={() => onSelectTag(tag)}
            >
              # {tag}
            </button>
          ))}
        </div>

        <div>
          <div class="vb-insp-section-label">核心看点 · WHY IT MATTERS</div>
          <p class="vb-insp-summary">
            {signal.summary_zh ?? signal.raw_summary_en ?? '暂无摘要'}
          </p>
        </div>

        <div class="vb-metric-box">
          <div class="vb-metric-row">
            <strong>
              原生热度 · <span class="mono">{metric.sourceLabel}</span>
            </strong>
            <span class={metricValueClass(metric.tone)}>{metric.main}</span>
          </div>
          <div class="vb-metric-row">
            <span>
              {metric.kindLabel}：
              <strong class="mono">{metric.interval}</strong>
            </span>
            {signal.co_sources.length > 0 && (
              <span class="mono delta-sub">共现 {signal.co_sources.length} 源</span>
            )}
          </div>
          {!metric.isRecalled && signal.primary_metric.appearances && (
            <div class="vb-metric-row">
              <span class="delta-sub">
                历史观测记录 · 上榜 {signal.primary_metric.appearances} 天
              </span>
            </div>
          )}
        </div>

        <div>
          <div class="vb-insp-section-label">多源共现与原始遥测</div>
          <div class="vb-source-list">
            {Object.entries(signal.sources).map(([key, src]) => {
              const resolvedKey = resolveWebsiteSourceId(key, signal.id);
              const isFocused =
                inspectorSourceContext !== null && resolvedKey === inspectorSourceContext;
              const isPrimary = resolvedKey === getPrimarySourceId(signal);
              return (
                <div key={key} class={`vb-source-item ${isFocused ? 'is-focused' : ''}`}>
                  <div class="vb-source-item-label">
                    <strong>{src.label}</strong>
                    {isPrimary && <span class="chip">主源</span>}
                  </div>
                  <span class="mono">
                    {src.delta && src.delta !== src.value && src.delta !== `+${src.value}`
                      ? `${src.delta} · ${src.value}`
                      : (src.delta ?? src.value)}
                  </span>
                  {src.url ? (
                    <a
                      class="chip chip--link"
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      新标签打开 ↗
                    </a>
                  ) : (
                    <span class="mono" />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {relatedSignals.length > 0 && (
          <div>
            <div class="vb-insp-section-label">关联实体（related_ids）</div>
            <div class="vb-source-list">
              {relatedSignals.map((rel) => (
                <button
                  key={rel.id}
                  type="button"
                  class="vb-source-item vb-source-item--btn"
                  onClick={() => onNavigateRelated(rel)}
                >
                  <span>{rel.title_zh}</span>
                  <span class="mono">切换 →</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div class="vb-insp-actions">
          <a class="cta-pill" href={signal.url} target="_blank" rel="noopener noreferrer">
            原文直达 ↗
          </a>
          {signal.papers_cool_url && (
            <a
              class="icon-btn"
              href={signal.papers_cool_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Papers.cool 精读 ↗
            </a>
          )}
        </div>

        <div class="vb-insp-disclaimer">
          元数据源自公开平台 · 中文看点由 AI 辅助译介仅供参考 ·{' '}
          <a
            href={buildPageUrl(basePath, '/legal/disclaimer')}
            target="_blank"
            rel="noopener noreferrer"
          >
            版权/纠错联系
          </a>
        </div>
      </aside>
    </>
  );
}
