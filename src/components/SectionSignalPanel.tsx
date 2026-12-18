import {
  ARCHIVE_PREVIEW_LIMIT,
  CONTROLLED_TAGS,
  type ArchiveLockedResponse,
  type ControlledTag,
  type MonthIndexEntry,
  type RedeemResponse,
  type Signal,
} from '@shared/index';
import {
  makeSignalSelectionKey,
  type ArchiveMonthGroup,
  type SectionDateTab,
} from '@src/lib/archive-view';
import type { SortMode, SourceSignalGroup, WebsiteSourceOption } from '@src/lib/signals-view';
import { ArchiveAnchorBar, EmptyPreviousState, SectionDateTabs } from './ArchiveControls';
import { SignalRow, SourceGroupList } from './SignalRow';
import { VipArchiveGate } from './VipArchiveGate';
import type { VipModalTab } from './VipPricingModal';
import type { VipToolsTab } from './VipToolsDrawer';

export interface SectionSignalPanelProps {
  basePath: string;
  sectionName: string;
  dateTab: SectionDateTab;
  latestMonth: string;
  prevMonth: string;
  currentPeriod: string;
  availableMonths: readonly MonthIndexEntry[];
  earliestMonth: string | null;
  isEmptyPreviousState: boolean;
  isArchiveMode: boolean;
  loadingEdition: boolean;
  visibleCount: number;
  sectionAllCount: number;
  websiteSources: readonly WebsiteSourceOption[];
  effectiveActiveSourceId: string | null;
  activeSourceLabel: string | null;
  sortBy: SortMode;
  activeTag: ControlledTag | null;
  displayedTags: readonly ControlledTag[];
  showAllTags: boolean;
  sourceGroups: readonly SourceSignalGroup[];
  singleSourceSignals: readonly Signal[];
  archiveMonthGroups: readonly ArchiveMonthGroup[];
  selectedKey: string | undefined;
  isPro: boolean;
  apiAvailable: boolean;
  hasLockedArchive: boolean;
  lockedPreview: ArchiveLockedResponse | null;
  archiveIndexTotal: number;
  onSelectDateTab: (tab: SectionDateTab) => void;
  onSelectSort: (sort: SortMode) => void;
  onSelectSourcePill: (sourceId: string | null) => void;
  onSelectTag: (tag: ControlledTag | null) => void;
  onToggleTag: (tag: ControlledTag) => void;
  onToggleShowAllTags: () => void;
  onSelectRow: (rowKey: string, openDrawer: boolean) => void;
  onOpenVipModal: (tab: VipModalTab) => void;
  onOpenTools: (tab: VipToolsTab) => void;
  onRedeem: (
    email: string,
    code: string,
  ) => Promise<{ ok: true; data: RedeemResponse } | { ok: false; error: string }>;
}

export function SectionSignalPanel({
  basePath,
  sectionName,
  dateTab,
  latestMonth,
  prevMonth,
  currentPeriod,
  availableMonths,
  earliestMonth,
  isEmptyPreviousState,
  isArchiveMode,
  loadingEdition,
  visibleCount,
  sectionAllCount,
  websiteSources,
  effectiveActiveSourceId,
  activeSourceLabel,
  sortBy,
  activeTag,
  displayedTags,
  showAllTags,
  sourceGroups,
  singleSourceSignals,
  archiveMonthGroups,
  selectedKey,
  isPro,
  apiAvailable,
  hasLockedArchive,
  lockedPreview,
  archiveIndexTotal,
  onSelectDateTab,
  onSelectSort,
  onSelectSourcePill,
  onSelectTag,
  onToggleTag,
  onToggleShowAllTags,
  onSelectRow,
  onOpenVipModal,
  onOpenTools,
  onRedeem,
}: SectionSignalPanelProps) {
  const showArchivePaywall = isArchiveMode && !isPro && hasLockedArchive;
  const fallbackPreviewGroup = archiveMonthGroups[0] ?? null;
  const fallbackPreviewSignals = fallbackPreviewGroup
    ? (effectiveActiveSourceId !== null
        ? fallbackPreviewGroup.singleSourceSignals
        : fallbackPreviewGroup.sourceGroups.flatMap((g) => g.signals)
      ).slice(0, ARCHIVE_PREVIEW_LIMIT)
    : [];
  const previewPeriod = lockedPreview?.period ?? fallbackPreviewGroup?.period ?? latestMonth;
  const previewLabel = lockedPreview?.label ?? fallbackPreviewGroup?.label ?? previewPeriod;
  const previewSignals =
    lockedPreview && lockedPreview.preview_signals.length > 0
      ? lockedPreview.preview_signals.slice(0, ARCHIVE_PREVIEW_LIMIT)
      : fallbackPreviewSignals;
  const previewTotalInMonth = lockedPreview?.total_in_section ?? archiveIndexTotal;
  const gateTotalItems = Math.max(archiveIndexTotal, visibleCount, previewTotalInMonth);
  return (
    <div class="vb-table-card">
      <div class="vb-table-toolbar">
        <div>
          <h1 class="vb-toolbar-title">{sectionName}</h1>
          <span class="vb-toolbar-hint">
            {isArchiveMode
              ? showArchivePaywall
                ? `已归档 ${availableMonths.length} 个月${earliestMonth ? ` · ${earliestMonth} — ${latestMonth}` : ''} · 共 ${gateTotalItems} 条（免费预览前 ${previewSignals.length} 条）`
                : `已归档 ${availableMonths.length} 个月${earliestMonth ? ` · ${earliestMonth} — ${latestMonth}` : ''} · 共 ${visibleCount} 条`
              : effectiveActiveSourceId
                ? `${activeSourceLabel} · 共 ${visibleCount} 条（含跨源共现召回）`
                : `共 ${visibleCount} 条 · 分 ${sourceGroups.length} 个来源网站`}
          </span>
        </div>
        <div class="vb-toolbar-controls">
          <div class="vip-tools-bar" role="group" aria-label="Pro 工作流工具">
            <button
              type="button"
              class="vip-tool-btn"
              onClick={() => (isPro ? onOpenTools('export') : onOpenVipModal('upgrade'))}
            >
              <span>导出 MD / llms.txt</span>
              {!isPro && <span class="vip-mini-tag-gold mono">PRO</span>}
            </button>
            <button
              type="button"
              class="vip-tool-btn"
              onClick={() => (isPro ? onOpenTools('alerts') : onOpenVipModal('upgrade'))}
            >
              <span>推送订阅</span>
              {!isPro && <span class="vip-mini-tag-gold mono">PRO</span>}
            </button>
          </div>
          <SectionDateTabs
            dateTab={dateTab}
            latestMonth={latestMonth}
            prevMonth={prevMonth}
            availableMonthCount={availableMonths.length}
            onSelectDateTab={onSelectDateTab}
          />
          <div class="vb-sort-group" role="group" aria-label="排序方式">
            <button
              type="button"
              class={`vb-sort-btn ${sortBy === 'delta' ? 'is-active' : ''}`}
              aria-pressed={sortBy === 'delta' ? 'true' : 'false'}
              onClick={() => onSelectSort('delta')}
            >
              原生增量
            </button>
            <button
              type="button"
              class={`vb-sort-btn ${sortBy === 'total' ? 'is-active' : ''}`}
              aria-pressed={sortBy === 'total' ? 'true' : 'false'}
              onClick={() => onSelectSort('total')}
            >
              当前总量
            </button>
            <button
              type="button"
              class={`vb-sort-btn ${sortBy === 'recent' ? 'is-active' : ''}`}
              aria-pressed={sortBy === 'recent' ? 'true' : 'false'}
              onClick={() => onSelectSort('recent')}
            >
              最新发布
            </button>
          </div>
        </div>
      </div>

      {!showArchivePaywall && websiteSources.length > 0 && (
        <div class="vb-source-pills" role="group" aria-label="来源网站筛选">
          <span class="mono vb-tag-label">SOURCE:</span>
          <button
            type="button"
            data-source-id="all"
            class={`source-pill ${effectiveActiveSourceId === null ? 'is-active' : ''}`}
            aria-pressed={effectiveActiveSourceId === null ? 'true' : 'false'}
            onClick={() => onSelectSourcePill(null)}
          >
            全部网站（分块）
            <span class="source-pill-count mono">{sectionAllCount}</span>
          </button>
          {websiteSources.map((src) => (
            <button
              key={src.sourceId}
              type="button"
              data-source-id={src.sourceId}
              class={`source-pill ${effectiveActiveSourceId === src.sourceId ? 'is-active' : ''}`}
              aria-pressed={effectiveActiveSourceId === src.sourceId ? 'true' : 'false'}
              onClick={() => onSelectSourcePill(src.sourceId)}
            >
              {src.label}
              <span class="source-pill-count mono">{src.count}</span>
            </button>
          ))}
        </div>
      )}

      {!showArchivePaywall && (
        <div class="vb-tag-strip" aria-label="受控主题标签筛选">
          <span class="mono vb-tag-label">TAG:</span>
          <button
            type="button"
            class={`tag-chip ${activeTag === null ? 'is-active' : ''}`}
            onClick={() => onSelectTag(null)}
          >
            全部
          </button>
          {displayedTags.map((tag) => (
            <button
              key={tag}
              type="button"
              data-tag-value={tag}
              class={`tag-chip ${activeTag === tag ? 'is-active' : ''}`}
              onClick={() => onToggleTag(tag)}
            >
              {tag}
            </button>
          ))}
          {CONTROLLED_TAGS.length > 8 && (
            <button type="button" class="tag-chip tag-chip--toggle" onClick={onToggleShowAllTags}>
              {showAllTags ? '收起标签 ↑' : `全部 ${CONTROLLED_TAGS.length} 个 Tag ▾`}
            </button>
          )}
        </div>
      )}

      <div>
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

            {!showArchivePaywall && <ArchiveAnchorBar months={archiveMonthGroups} />}

            {loadingEdition && archiveMonthGroups.length === 0 && previewSignals.length === 0 ? (
              <div class="empty-state">正在并发加载本栏历史归档…</div>
            ) : availableMonths.length === 0 ? (
              <div class="empty-state">本栏暂未收录历史月份数据</div>
            ) : showArchivePaywall ? (
              <div class="archive-months-list vip-archive-preview-wrap">
                {previewSignals.length > 0 && (
                  <section
                    key={previewPeriod}
                    id={`archive-month-${previewPeriod}`}
                    class="archive-month-group"
                    data-archive-month={previewPeriod}
                    data-archive-locked="true"
                    aria-label={`${previewPeriod} 归档预览`}
                  >
                    <div class="archive-month-head">
                      <div class="archive-month-head-left">
                        <h3 class="archive-month-period mono">{previewPeriod}</h3>
                        <span class="archive-month-label">{previewLabel}</span>
                        <span class="mono archive-month-count">
                          {lockedPreview !== null
                            ? `免费预览前 ${previewSignals.length} 条 / 当月共 ${previewTotalInMonth} 条`
                            : `公开月刊预览前 ${previewSignals.length} 条 / 本栏归档共 ${gateTotalItems} 条`}
                        </span>
                      </div>
                      <span class="chip">PRO 归档预览</span>
                    </div>
                    <div class="vb-single-source-list">
                      {previewSignals.map((sig, idx) => (
                        <SignalRow
                          key={makeSignalSelectionKey(previewPeriod, sig.id)}
                          sig={sig}
                          idx={idx}
                          sourceContext={effectiveActiveSourceId}
                          period={previewPeriod}
                          selectedKey={selectedKey}
                          onSelectRow={onSelectRow}
                        />
                      ))}
                    </div>
                  </section>
                )}

                <VipArchiveGate
                  basePath={basePath}
                  sectionName={sectionName}
                  totalMonths={availableMonths.length}
                  totalItems={gateTotalItems}
                  apiAvailable={apiAvailable}
                  onOpenModal={onOpenVipModal}
                  onRedeem={onRedeem}
                />
              </div>
            ) : archiveMonthGroups.length === 0 ? (
              <div class="empty-state">
                <span>当前筛选条件下归档中无匹配信号条目</span>
                <div class="empty-state-actions">
                  {activeTag && (
                    <button type="button" class="chip chip--link" onClick={() => onSelectTag(null)}>
                      清除 Tag 筛选
                    </button>
                  )}
                  {effectiveActiveSourceId && (
                    <button
                      type="button"
                      class="chip chip--link"
                      onClick={() => onSelectSourcePill(null)}
                    >
                      查看全部网站（分块）
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div class="archive-months-list">
                {archiveMonthGroups.map((monthGroup) => (
                  <section
                    key={monthGroup.period}
                    id={`archive-month-${monthGroup.period}`}
                    class="archive-month-group"
                    data-archive-month={monthGroup.period}
                    aria-label={`${monthGroup.period} 归档月份`}
                  >
                    <div class="archive-month-head">
                      <div class="archive-month-head-left">
                        <h3 class="archive-month-period mono">{monthGroup.period}</h3>
                        <span class="archive-month-label">{monthGroup.label}</span>
                        <span class="mono archive-month-count">{monthGroup.totalCount} 条</span>
                      </div>
                      <span class={`chip ${monthGroup.frozen ? '' : 'chip--new'}`}>
                        {monthGroup.frozen ? '已冻结归档' : '当月实时'}
                      </span>
                    </div>

                    {effectiveActiveSourceId !== null ? (
                      <div
                        class="vb-single-source-list"
                        data-active-source={effectiveActiveSourceId}
                      >
                        {monthGroup.singleSourceSignals.map((sig, idx) => (
                          <SignalRow
                            key={makeSignalSelectionKey(monthGroup.period, sig.id)}
                            sig={sig}
                            idx={idx}
                            sourceContext={effectiveActiveSourceId}
                            period={monthGroup.period}
                            selectedKey={selectedKey}
                            onSelectRow={onSelectRow}
                          />
                        ))}
                      </div>
                    ) : (
                      <SourceGroupList
                        groups={monthGroup.sourceGroups}
                        period={monthGroup.period}
                        keyPrefix={`${monthGroup.period}:`}
                        selectedKey={selectedKey}
                        onSelectSourcePill={onSelectSourcePill}
                        onSelectRow={onSelectRow}
                      />
                    )}
                  </section>
                ))}
              </div>
            )}
          </div>
        ) : visibleCount === 0 ? (
          <div class="empty-state">
            <span>{loadingEdition ? '正在加载该月榜单…' : '当前筛选条件下暂未收录信号条目'}</span>
            <div class="empty-state-actions">
              {activeTag && (
                <button type="button" class="chip chip--link" onClick={() => onSelectTag(null)}>
                  清除 Tag 筛选
                </button>
              )}
              {effectiveActiveSourceId && (
                <button
                  type="button"
                  class="chip chip--link"
                  onClick={() => onSelectSourcePill(null)}
                >
                  查看全部网站（分块）
                </button>
              )}
            </div>
          </div>
        ) : effectiveActiveSourceId !== null ? (
          <div class="vb-single-source-list" data-active-source={effectiveActiveSourceId}>
            {singleSourceSignals.map((sig, idx) => (
              <SignalRow
                key={makeSignalSelectionKey(currentPeriod, sig.id)}
                sig={sig}
                idx={idx}
                sourceContext={effectiveActiveSourceId}
                period={currentPeriod}
                selectedKey={selectedKey}
                onSelectRow={onSelectRow}
              />
            ))}
          </div>
        ) : (
          <SourceGroupList
            groups={sourceGroups}
            period={currentPeriod}
            selectedKey={selectedKey}
            onSelectSourcePill={onSelectSourcePill}
            onSelectRow={onSelectRow}
          />
        )}
      </div>
    </div>
  );
}
