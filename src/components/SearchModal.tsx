import type { RefObject } from 'preact';
import { SECTION_MAP, type Signal } from '@shared/index';
import { formatSignalMetric } from '@src/lib/signals-view';
import { SearchIcon } from './Icons';
import { metricValueClass } from './workbench-helpers';

export interface SearchHit {
  signal: Signal;
  period: string;
}

export interface SearchModalProps {
  inputRef: RefObject<HTMLInputElement>;
  query: string;
  hits: readonly SearchHit[];
  showPeriodBadge?: boolean;
  activeIdx: number;
  onChangeQuery: (value: string) => void;
  onChangeActiveIdx: (idx: number) => void;
  onSelectHit: (hit: SearchHit) => void;
  onClose: () => void;
}

export function SearchModal({
  inputRef,
  query,
  hits,
  showPeriodBadge = false,
  activeIdx,
  onChangeQuery,
  onChangeActiveIdx,
  onSelectHit,
  onClose,
}: SearchModalProps) {
  return (
    <div
      class="modal-backdrop is-open"
      role="dialog"
      aria-modal="true"
      aria-label="全局检索"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div class="modal-panel">
        <div class="modal-input-wrap">
          <SearchIcon />
          <input
            ref={inputRef}
            type="search"
            class="modal-input"
            value={query}
            onInput={(e) => onChangeQuery((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                onChangeActiveIdx(hits.length === 0 ? 0 : Math.min(hits.length - 1, activeIdx + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                onChangeActiveIdx(Math.max(0, activeIdx - 1));
              } else if (e.key === 'Enter') {
                const hit = hits[activeIdx];
                if (hit) {
                  e.preventDefault();
                  onSelectHit(hit);
                }
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="搜索中文标题、英文原名、核心看点、来源或 Tag（如 MCP、vLLM、AlphaXiv）…"
            autocomplete="off"
            aria-label="搜索当前榜单信号条目"
          />
          <button type="button" class="kbd" onClick={onClose} aria-label="关闭全局检索">
            ESC
          </button>
        </div>
        <div class="modal-results" role="listbox" aria-label="检索结果">
          {hits.length === 0 ? (
            <div class="empty-state">未找到与「{query.trim()}」匹配的信号条目</div>
          ) : (
            hits.map((hit, idx) => {
              const sig = hit.signal;
              const delta = formatSignalMetric(sig, null);
              const secMeta = SECTION_MAP[sig.section];
              const isActive = idx === activeIdx;
              return (
                <button
                  key={`${hit.period}:${sig.id}`}
                  type="button"
                  role="option"
                  aria-selected={isActive ? 'true' : 'false'}
                  data-search-hit-id={sig.id}
                  data-search-hit-period={hit.period}
                  class={`modal-hit ${isActive ? 'is-active' : ''}`}
                  onMouseEnter={() => onChangeActiveIdx(idx)}
                  onClick={() => onSelectHit(hit)}
                >
                  <div class="modal-hit-main">
                    <div class="modal-hit-title">{sig.title_zh}</div>
                    <div class="modal-hit-en mono">{sig.title_en}</div>
                    <div class="vb-row-meta">
                      {showPeriodBadge && <span class="chip mono">{hit.period}</span>}
                      <span class="chip">{secMeta.name}</span>
                      <span class="chip mono">{sig.primary_metric.source}</span>
                    </div>
                  </div>
                  <div class="modal-hit-right">
                    <div class={metricValueClass(delta.tone)}>{delta.main}</div>
                    <div class="delta-sub">定位检视 ↵</div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
