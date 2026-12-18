import type { Edition, MonthIndexEntry } from '@shared/index';
import type { SectionDateTab } from '@src/lib/archive-view';
import { formatNum } from '@src/lib/signals-view';
import { ArchiveAnchorBar, EmptyPreviousState, SectionDateTabs } from './ArchiveControls';

export interface PackageArchiveMonth {
  period: string;
  label: string;
  frozen: boolean;
  totalCount: number;
  packages: Edition['packages'];
}

export interface PackagePulseViewProps {
  dateTab: SectionDateTab;
  latestMonth: string;
  prevMonth: string;
  availableMonths: readonly MonthIndexEntry[];
  earliestMonth: string | null;
  isEmptyPreviousState: boolean;
  isArchiveMode: boolean;
  loadingEdition: boolean;
  currentPackages: Edition['packages'] | null;
  archiveMonths: readonly PackageArchiveMonth[];
  onSelectDateTab: (tab: SectionDateTab) => void;
}

function PackageDualTable({ packages }: { packages: Edition['packages'] | null }) {
  return (
    <div class="pkg-dual">
      <div class="pkg-col">
        <div class="pkg-col-head">
          <span>PYPI CORE PACKAGES</span>
          <span>日均下载 / 增速</span>
        </div>
        {!packages || packages.pypi.length === 0 ? (
          <div class="empty-state">暂无 PyPI 统计数据</div>
        ) : (
          packages.pypi.map((pkg) => (
            <a
              key={pkg.name}
              class="pkg-row"
              href={pkg.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>
                <span class="pkg-name">{pkg.name}</span>
                <span class="pkg-desc">{pkg.desc_zh}</span>
              </span>
              <span class="mono">{formatNum(pkg.daily_avg)}/d</span>
              <span class="pkg-growth">
                {pkg.growth_pct >= 0 ? '+' : ''}
                {pkg.growth_pct.toFixed(1)}%
              </span>
            </a>
          ))
        )}
      </div>
      <div class="pkg-col">
        <div class="pkg-col-head">
          <span>NPM CORE PACKAGES</span>
          <span>日均下载 / 增速</span>
        </div>
        {!packages || packages.npm.length === 0 ? (
          <div class="empty-state">暂无 npm 统计数据</div>
        ) : (
          packages.npm.map((pkg) => (
            <a
              key={pkg.name}
              class="pkg-row"
              href={pkg.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>
                <span class="pkg-name">{pkg.name}</span>
                <span class="pkg-desc">{pkg.desc_zh}</span>
              </span>
              <span class="mono">{formatNum(pkg.daily_avg)}/d</span>
              <span class="pkg-growth">
                {pkg.growth_pct >= 0 ? '+' : ''}
                {pkg.growth_pct.toFixed(1)}%
              </span>
            </a>
          ))
        )}
      </div>
    </div>
  );
}

export function PackagePulseView({
  dateTab,
  latestMonth,
  prevMonth,
  availableMonths,
  earliestMonth,
  isEmptyPreviousState,
  isArchiveMode,
  loadingEdition,
  currentPackages,
  archiveMonths,
  onSelectDateTab,
}: PackagePulseViewProps) {
  return (
    <div class="vb-table-card">
      <div class="vb-table-toolbar">
        <div>
          <strong class="vb-toolbar-title">风向标 · PyPI &amp; npm 核心包脉搏</strong>
          <span class="vb-toolbar-hint">日均下载量与周期环比增速</span>
        </div>
        <div class="vb-toolbar-controls">
          <SectionDateTabs
            dateTab={dateTab}
            latestMonth={latestMonth}
            prevMonth={prevMonth}
            availableMonthCount={availableMonths.length}
            onSelectDateTab={onSelectDateTab}
          />
        </div>
      </div>

      {isEmptyPreviousState ? (
        <EmptyPreviousState
          earliestMonth={earliestMonth}
          prevMonth={prevMonth}
          latestMonth={latestMonth}
          onReturnCurrent={() => onSelectDateTab('current')}
        />
      ) : isArchiveMode ? (
        <div class="archive-view">
          {availableMonths.length === 1 && earliestMonth && (
            <div class="archive-info-strip" role="status">
              {`本栏自 ${earliestMonth} 起开始收录，暂未积累更早历史月份；下方展示当前已收录的 1 个月记录。`}
            </div>
          )}

          <ArchiveAnchorBar months={archiveMonths} />

          {loadingEdition && archiveMonths.length === 0 ? (
            <div class="empty-state">正在并发加载风向标历史归档…</div>
          ) : availableMonths.length === 0 ? (
            <div class="empty-state">风向标栏目暂未收录历史包下载统计</div>
          ) : archiveMonths.length === 0 ? (
            <div class="empty-state">当前归档月份暂无包下载统计数据</div>
          ) : (
            <div class="archive-months-list">
              {archiveMonths.map((month) => (
                <section
                  key={month.period}
                  id={`archive-month-${month.period}`}
                  class="archive-month-group"
                  data-archive-month={month.period}
                  aria-label={`${month.period} 风向标归档`}
                >
                  <div class="archive-month-head">
                    <div class="archive-month-head-left">
                      <h3 class="archive-month-period mono">{month.period}</h3>
                      <span class="archive-month-label">{month.label}</span>
                      <span class="mono archive-month-count">{month.totalCount} 个核心包</span>
                    </div>
                    <span class={`chip ${month.frozen ? '' : 'chip--new'}`}>
                      {month.frozen ? '已冻结归档' : '当月实时'}
                    </span>
                  </div>
                  <PackageDualTable packages={month.packages} />
                </section>
              ))}
            </div>
          )}
        </div>
      ) : (
        <PackageDualTable packages={currentPackages} />
      )}
    </div>
  );
}
