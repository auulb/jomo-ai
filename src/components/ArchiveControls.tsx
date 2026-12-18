import type { SectionDateTab } from '@src/lib/archive-view';

export interface SectionDateTabsProps {
  dateTab: SectionDateTab;
  latestMonth: string;
  prevMonth: string;
  availableMonthCount: number;
  onSelectDateTab: (tab: SectionDateTab) => void;
}

export function SectionDateTabs({
  dateTab,
  latestMonth,
  prevMonth,
  availableMonthCount,
  onSelectDateTab,
}: SectionDateTabsProps) {
  return (
    <div class="date-tabs" role="group" aria-label="栏目日期切换">
      <button
        type="button"
        data-date-tab="current"
        class={`date-tab-btn ${dateTab === 'current' ? 'is-active' : ''}`}
        aria-pressed={dateTab === 'current' ? 'true' : 'false'}
        onClick={() => onSelectDateTab('current')}
      >
        本月 ({latestMonth})
      </button>
      <button
        type="button"
        data-date-tab="previous"
        class={`date-tab-btn ${dateTab === 'previous' ? 'is-active' : ''}`}
        aria-pressed={dateTab === 'previous' ? 'true' : 'false'}
        onClick={() => onSelectDateTab('previous')}
      >
        上月 ({prevMonth})
      </button>
      <button
        type="button"
        data-date-tab="archive"
        class={`date-tab-btn ${dateTab === 'archive' ? 'is-active' : ''}`}
        aria-pressed={dateTab === 'archive' ? 'true' : 'false'}
        onClick={() => onSelectDateTab('archive')}
        title={
          availableMonthCount > 0
            ? `查看本栏全部 ${availableMonthCount} 个已收录月份`
            : '查看本栏历史归档'
        }
      >
        归档
      </button>
    </div>
  );
}

export interface EmptyPreviousStateProps {
  earliestMonth: string | null;
  prevMonth: string;
  latestMonth: string;
  onReturnCurrent: () => void;
}

export function EmptyPreviousState({
  earliestMonth,
  prevMonth,
  latestMonth,
  onReturnCurrent,
}: EmptyPreviousStateProps) {
  return (
    <div class="empty-state">
      <div>
        {earliestMonth
          ? `本栏自 ${earliestMonth} 起开始收录，${prevMonth} 暂无历史记录`
          : `本栏在 ${prevMonth} 暂无历史记录`}
      </div>
      <div class="empty-state-actions">
        <button type="button" class="chip chip--link" onClick={onReturnCurrent}>
          返回本月 ({latestMonth})
        </button>
      </div>
    </div>
  );
}

export interface ArchiveAnchorItem {
  period: string;
  totalCount: number;
}

export interface ArchiveAnchorBarProps {
  months: readonly ArchiveAnchorItem[];
}

export function ArchiveAnchorBar({ months }: ArchiveAnchorBarProps) {
  if (months.length === 0) return null;
  return (
    <nav class="archive-anchor-bar" aria-label="归档月份快捷跳转">
      <span class="mono vb-tag-label">MONTH:</span>
      {months.map((month) => (
        <a
          key={month.period}
          href={`#archive-month-${month.period}`}
          data-archive-anchor={month.period}
          class="archive-anchor-pill mono"
          onClick={(e) => {
            e.preventDefault();
            const target = document.getElementById(`archive-month-${month.period}`);
            target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          }}
        >
          {month.period}
          <span class="archive-anchor-count">{month.totalCount}</span>
        </a>
      ))}
    </nav>
  );
}
