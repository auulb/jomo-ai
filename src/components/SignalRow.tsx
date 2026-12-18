import type { Signal } from '@shared/index';
import { makeSignalSelectionKey } from '@src/lib/archive-view';
import { formatSignalMetric, type SourceSignalGroup } from '@src/lib/signals-view';
import {
  coBadgeMatchesSource,
  metricValueClass,
  resolveCoSourceUrl,
  truncateEnglishSnippet,
} from './workbench-helpers';

export interface SignalRowProps {
  sig: Signal;
  idx: number;
  sourceContext: string | null;
  period: string;
  selectedKey: string | undefined;
  onSelectRow: (rowKey: string, openDrawer: boolean) => void;
}

export function SignalRow({
  sig,
  idx,
  sourceContext,
  period,
  selectedKey,
  onSelectRow,
}: SignalRowProps) {
  const rowKey = makeSignalSelectionKey(period, sig.id);
  const metric = formatSignalMetric(sig, sourceContext);
  const isSelected = selectedKey === rowKey;
  const primarySourceLabel = sig.primary_metric.source;
  const displayedCoSources = sourceContext
    ? sig.co_sources.filter((co) => !coBadgeMatchesSource(co, sourceContext)).slice(0, 2)
    : sig.co_sources.slice(0, 2);

  return (
    <div
      class={`vb-list-row ${isSelected ? 'is-selected' : ''}`}
      data-signal-id={sig.id}
      data-signal-period={period}
      onClick={() => onSelectRow(rowKey, true)}
    >
      <span class={`rank-num ${idx < 3 ? 'rank-num--top' : ''}`}>
        {String(idx + 1).padStart(2, '0')}
      </span>

      <div class="vb-row-main">
        <a
          class="vb-row-title-link"
          href={sig.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.stopPropagation();
            onSelectRow(rowKey, false);
          }}
          title={`新标签页打开原文：${sig.title_en}`}
        >
          {sig.title_zh}
        </a>
        <div class={`vb-row-summary ${sig.summary_zh === null ? 'vb-row-summary--en' : ''}`}>
          {sig.summary_zh ?? truncateEnglishSnippet(sig.raw_summary_en, 140)}
        </div>
        <div class="vb-row-meta">
          <a
            class="chip chip--link mono"
            href={metric.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.stopPropagation();
              onSelectRow(rowKey, false);
            }}
          >
            {metric.sourceLabel} ↗
          </a>
          {metric.isRecalled && (
            <a
              class="chip chip--co"
              href={sig.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                onSelectRow(rowKey, false);
              }}
              title={`跨源共现 · 主来源：${primarySourceLabel}`}
            >
              共现 · {primarySourceLabel}
            </a>
          )}
          {sig.is_newborn_month && <span class="chip chip--new">本月新发</span>}
          {sig.translation_status === 'mt_fallback' && (
            <span class="chip chip--warn" title="LLM 通道降级，仅机翻标题，不编造中文看点">
              机翻标题
            </span>
          )}
          {sig.translation_status === 'pending' && (
            <span class="chip chip--warn" title="保留英文原文，待次日自动补译">
              待译
            </span>
          )}
          {sig.papers_cool_url && (
            <a
              class="chip chip--link"
              href={sig.papers_cool_url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                onSelectRow(rowKey, false);
              }}
            >
              Papers.cool 精读 ↗
            </a>
          )}
          {displayedCoSources.map((co) => (
            <a
              key={co}
              class="chip chip--co"
              href={resolveCoSourceUrl(sig, co)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                onSelectRow(rowKey, false);
              }}
              title={`新标签页打开共现来源：${co}`}
            >
              {co}
            </a>
          ))}
        </div>
      </div>

      <div class="vb-row-metric">
        <div class={metricValueClass(metric.tone)}>{metric.main}</div>
        <div class="delta-sub">{metric.sub}</div>
      </div>
    </div>
  );
}

export interface SourceGroupListProps {
  groups: readonly SourceSignalGroup[];
  period: string;
  keyPrefix?: string;
  selectedKey: string | undefined;
  onSelectSourcePill: (sourceId: string) => void;
  onSelectRow: (rowKey: string, openDrawer: boolean) => void;
}

export function SourceGroupList({
  groups,
  period,
  keyPrefix = '',
  selectedKey,
  onSelectSourcePill,
  onSelectRow,
}: SourceGroupListProps) {
  return (
    <div class="vb-source-groups">
      {groups.map((group) => (
        <section
          key={`${keyPrefix}${group.sourceId}`}
          class="vb-source-group"
          data-source-group={group.sourceId}
          aria-label={`${group.label} 网站分块`}
        >
          <div class="vb-source-group-head">
            <div class="vb-source-group-meta">
              <strong class="vb-source-group-name">{group.label}</strong>
              <span class="mono vb-source-group-count">{group.signals.length} 条</span>
              {group.isEventSource && <span class="chip">按最新发布排序</span>}
            </div>
            <button
              type="button"
              class="vb-source-group-focus"
              onClick={() => onSelectSourcePill(group.sourceId)}
            >
              仅看此站 →
            </button>
          </div>
          <div>
            {group.signals.map((sig, idx) => (
              <SignalRow
                key={makeSignalSelectionKey(period, sig.id)}
                sig={sig}
                idx={idx}
                sourceContext={null}
                period={period}
                selectedKey={selectedKey}
                onSelectRow={onSelectRow}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
