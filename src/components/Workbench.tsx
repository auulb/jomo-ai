import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  REPO_URL,
  SECTIONS,
  SECTION_MAP,
  type Edition,
  type EditionIndex,
  type SectionId,
  type Signal,
} from '@shared/index';
import { MoonIcon, SunIcon } from './Icons';

export interface WorkbenchProps {
  initialIndex: EditionIndex;
  initialEdition: Edition;
  basePath: string;
}

type ThemeMode = 'light' | 'dark';

function formatNum(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  return value.toLocaleString('en-US');
}

function formatPrimaryDelta(sig: Signal, mode: 'monthly' | 'daily') {
  const m = sig.primary_metric;
  if (m.kind === 'release' || m.kind === 'benchmark' || m.kind === 'post') {
    return {
      main: m.badge || m.source,
      sub: m.source,
      isEvent: true,
    };
  }
  const deltaVal = mode === 'daily' ? m.delta_24h : m.delta_month;
  const prefix = deltaVal > 0 ? '+' : '';
  const main = `${prefix}${formatNum(deltaVal)}${m.unit_label}`;
  const sub =
    mode === 'monthly'
      ? `${formatNum(m.baseline)} → ${formatNum(m.current)}${m.unit_label}`
      : `累计 ${formatNum(m.current)}${m.unit_label}`;
  return { main, sub, isEvent: false };
}

function detectInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('jomo-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Fallback to light mode when storage/matchMedia unavailable
  }
  return 'light';
}

export function Workbench({ initialIndex, initialEdition, basePath }: WorkbenchProps) {
  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const [edition] = useState<Edition>(initialEdition);
  const [activeSection, setActiveSection] = useState<'all' | SectionId>('all');
  const [selectedId, setSelectedId] = useState<string>(initialEdition.signals[0]?.id ?? '');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const isPackagePulse = activeSection === 'package-pulse';

  const visibleSignals = useMemo(() => {
    if (isPackagePulse) return [];
    const list =
      activeSection === 'all'
        ? edition.signals
        : edition.signals.filter((s) => s.section === activeSection);
    return [...list].sort((a, b) => b.jomo_score - a.jomo_score);
  }, [edition.signals, activeSection, isPackagePulse]);

  const selectedSignal = useMemo(() => {
    if (isPackagePulse) return null;
    return visibleSignals.find((s) => s.id === selectedId) ?? visibleSignals[0] ?? null;
  }, [visibleSignals, selectedId, isPackagePulse]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isPackagePulse || visibleSignals.length === 0) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

      event.preventDefault();
      const currentIdx = visibleSignals.findIndex((s) => s.id === selectedSignal?.id);
      const safeIdx = currentIdx < 0 ? 0 : currentIdx;
      const nextIdx =
        event.key === 'ArrowDown'
          ? Math.min(visibleSignals.length - 1, safeIdx + 1)
          : Math.max(0, safeIdx - 1);
      const nextSig = visibleSignals[nextIdx];
      if (nextSig) {
        setSelectedId(nextSig.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visibleSignals, selectedSignal, isPackagePulse]);

  const handleToggleTheme = () => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      window.localStorage.setItem('jomo-theme', next);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  };

  const healthyCount = initialIndex.source_health.filter((h) => h.ok).length;
  const totalSourceCount = initialIndex.source_health.length;
  const activeSecMeta = activeSection === 'all' ? null : SECTION_MAP[activeSection];
  const formattedUpdateTime = initialIndex.updated_at.slice(0, 16).replace('T', ' ');

  const kpis = [
    {
      label: '当期收录去重',
      value: `${edition.meta.stats.total_signals}`,
      sub: `本月增长榜 · ${edition.period}`,
      tone: 'accent',
    },
    {
      label: '当期最高飙升',
      value: `${edition.meta.stats.top_jomo_score} / 100`,
      sub: edition.meta.stats.top_signal_title || '等待数据',
      tone: 'teal',
    },
    {
      label: '覆盖正常数据源',
      value: `${healthyCount} / ${totalSourceCount}`,
      sub: healthyCount === totalSourceCount ? '全部启用源健康' : '部分源异常已隔离',
      tone: healthyCount === totalSourceCount ? 'accent' : 'amber',
    },
    {
      label: '最近更新时间',
      value: edition.generated_at.slice(5, 16).replace('T', ' '),
      sub: `北京时间 · 同源路径 ${basePath}/editions/`,
      tone: 'amber',
    },
  ];

  const relatedSignals = useMemo(() => {
    if (!selectedSignal) return [];
    return selectedSignal.related_ids
      .map((rid) => edition.signals.find((s) => s.id === rid))
      .filter((s): s is Signal => Boolean(s));
  }, [selectedSignal, edition.signals]);

  return (
    <div class="jomo-app">
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href={`${basePath}/`}>
            <span class="brand-mark">J</span>
            <span class="brand-name">JOMO</span>
            <span class="brand-sub">错过AI不焦虑 · $0/月静态追踪</span>
          </a>

          <nav class="edition-tabs" aria-label="榜单视图">
            <span class="edition-tab is-active">本月增长榜</span>
          </nav>

          <span class="period-pill" aria-label="当前周期">
            {edition.period}
          </span>

          <div class="topbar-spacer" />

          <div class="topbar-actions">
            <button
              type="button"
              class="icon-btn icon-btn--square"
              onClick={handleToggleTheme}
              aria-label="切换白天/黑夜模式"
              title="切换白天/黑夜模式"
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>

            <a
              class="cta-pill"
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>GitHub</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
        </div>
      </header>

      <main class={`vb-shell ${isPackagePulse ? 'vb-shell--wide' : ''}`}>
        {/* Left Navigation Rail: 全部飙升总榜 + 9 大 Section 双行卡片 */}
        <aside class="vb-rail" aria-label="栏目与来源站点导航">
          <div class="vb-rail-title">SECTIONS · 点击来源直达官网 ↗</div>

          <div
            class={`vb-nav-card ${activeSection === 'all' ? 'is-active' : ''}`}
            data-section-id="all"
            role="button"
            tabIndex={0}
            onClick={() => setActiveSection('all')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setActiveSection('all');
              }
            }}
          >
            <div class="vb-nav-top">
              <span>全部飙升总榜</span>
              <span class="vb-nav-cnt">{edition.signals.length}</span>
            </div>
            <div class="vb-nav-sites">9 大栏目去重归集 · JOMO Score 混排</div>
          </div>

          {SECTIONS.map((sec) => {
            const count =
              sec.id === 'package-pulse'
                ? edition.packages.pypi.length + edition.packages.npm.length || 16
                : edition.signals.filter((s) => s.section === sec.id).length;

            return (
              <div
                key={sec.id}
                class={`vb-nav-card ${activeSection === sec.id ? 'is-active' : ''}`}
                data-section-id={sec.id}
                role="button"
                tabIndex={0}
                onClick={() => setActiveSection(sec.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveSection(sec.id);
                  }
                }}
              >
                <div class="vb-nav-top">
                  <span>{sec.name}</span>
                  <span class="vb-nav-cnt">{count}</span>
                </div>
                <div class="vb-nav-sites">
                  {sec.sites.map((site, idx) => (
                    <span key={site.url}>
                      {idx > 0 && <span class="vb-site-sep"> · </span>}
                      <a
                        class="vb-site-link"
                        href={site.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={`新标签页打开 ${site.name}`}
                      >
                        {site.name}↗
                      </a>
                    </span>
                  ))}
                </div>
              </div>
            );
          })}

          <div class="vb-rail-health">
            <div class="vb-rail-health-row">
              <span class="health-dot-item">
                <span class={`dot ${healthyCount < totalSourceCount ? 'dot--warn' : ''}`} />
                源状态 {healthyCount}/{totalSourceCount}
              </span>
              <span class="mono">{theme === 'dark' ? '黑夜' : '白天'}</span>
            </div>
            <span class="mono">{formattedUpdateTime}</span>
          </div>
        </aside>

        {/* Center Column: 4-Col Corner-Bracket ┌ KPIs + Dense Signal Table */}
        <section class="vb-center" aria-label="当期指标与信号列表">
          <div class="kpi-grid">
            {kpis.map((kpi) => (
              <div key={kpi.label} class="kpi-card">
                <div class="kpi-label">{kpi.label}</div>
                <div class={`kpi-value kpi-value--${kpi.tone}`}>{kpi.value}</div>
                <div class="kpi-sub" title={kpi.sub}>
                  {kpi.sub}
                </div>
              </div>
            ))}
          </div>

          {isPackagePulse ? (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">生态风向标 · PyPI &amp; npm 核心包脉搏</strong>
                  <span class="vb-toolbar-hint">日均下载量与周期环比增速</span>
                </div>
              </div>
              <div class="pkg-dual">
                <div class="pkg-col">
                  <div class="pkg-col-head">
                    <span>PYPI CORE PACKAGES</span>
                    <span>日均下载 / 增速</span>
                  </div>
                  {edition.packages.pypi.length === 0 ? (
                    <div class="empty-state">暂无 PyPI 统计数据</div>
                  ) : (
                    edition.packages.pypi.map((pkg) => (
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
                        <span class="pkg-growth">+{pkg.growth_pct.toFixed(1)}%</span>
                      </a>
                    ))
                  )}
                </div>
                <div class="pkg-col">
                  <div class="pkg-col-head">
                    <span>NPM CORE PACKAGES</span>
                    <span>日均下载 / 增速</span>
                  </div>
                  {edition.packages.npm.length === 0 ? (
                    <div class="empty-state">暂无 npm 统计数据</div>
                  ) : (
                    edition.packages.npm.map((pkg) => (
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
                        <span class="pkg-growth">+{pkg.growth_pct.toFixed(1)}%</span>
                      </a>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div class="vb-table-card">
              <div class="vb-table-toolbar">
                <div>
                  <strong class="vb-toolbar-title">
                    {activeSection === 'all' ? '跨栏目全量飙升总榜' : activeSecMeta?.name}
                  </strong>
                  <span class="vb-toolbar-hint">
                    共 {visibleSignals.length} 条 · 点标题新开原文，点行空白或 ↑/↓ 切右侧检视
                  </span>
                </div>
              </div>

              {activeSecMeta && (
                <div class="vb-source-strip">
                  <span class="mono">本栏数据源直达:</span>
                  {activeSecMeta.sites.map((site) => (
                    <a
                      key={site.url}
                      class="chip chip--link"
                      href={site.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {site.name} ↗
                    </a>
                  ))}
                </div>
              )}

              <div>
                {visibleSignals.length === 0 ? (
                  <div class="empty-state">当前栏目暂未收录信号条目</div>
                ) : (
                  visibleSignals.map((sig, idx) => {
                    const delta = formatPrimaryDelta(sig, edition.type);
                    const isSelected = selectedSignal?.id === sig.id;
                    const secMeta = SECTION_MAP[sig.section];

                    return (
                      <div
                        key={sig.id}
                        class={`vb-list-row ${isSelected ? 'is-selected' : ''}`}
                        data-signal-id={sig.id}
                        onClick={() => setSelectedId(sig.id)}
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
                              setSelectedId(sig.id);
                            }}
                            title={`新标签页打开原文：${sig.title_en}`}
                          >
                            {sig.title_zh}
                          </a>
                          <div class="vb-row-summary">
                            {sig.summary_zh ?? sig.raw_summary_en ?? ''}
                          </div>
                          <div class="vb-row-meta">
                            <a
                              class="chip chip--link mono"
                              href={sig.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedId(sig.id);
                              }}
                            >
                              {sig.primary_metric.source} ↗
                            </a>
                            {activeSection === 'all' && <span class="chip">{secMeta.name}</span>}
                            {sig.is_newborn_month && (
                              <span class="chip chip--new">本月新发</span>
                            )}
                            {sig.translation_status === 'mt_fallback' && (
                              <span class="chip chip--warn">机翻标题</span>
                            )}
                            {sig.translation_status === 'pending' && (
                              <span class="chip chip--warn">待译 · 原文</span>
                            )}
                            {sig.papers_cool_url && (
                              <a
                                class="chip chip--link"
                                href={sig.papers_cool_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                              >
                                Papers.cool ↗
                              </a>
                            )}
                            {sig.co_sources.slice(0, 2).map((co) => (
                              <span key={co} class="chip chip--co">
                                {co}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div class="vb-row-metric">
                          <div
                            class={delta.isEvent ? 'delta-val delta-val--event' : 'delta-val'}
                          >
                            {delta.main}
                          </div>
                          <div class="delta-sub">{delta.sub}</div>
                        </div>

                        <div class="vb-list-score">
                          <span
                            class={`score-pill ${sig.jomo_score >= 90 ? 'score-pill--high' : ''}`}
                          >
                            JOMO {sig.jomo_score}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right Column: Permanent Bilingual Inspector */}
        {!isPackagePulse && selectedSignal && (
          <aside class="vb-inspector bracket-box" aria-label="双语详情检视台">
            <div class="vb-insp-head">
              <div class="vb-insp-badges">
                <span class="chip chip--co">{SECTION_MAP[selectedSignal.section].name}</span>
                <span class="chip mono">{selectedSignal.primary_metric.source}</span>
              </div>
              <span class="mono delta-sub">{selectedSignal.published_at.slice(0, 10)}</span>
            </div>

            <h2 class="vb-insp-title-zh">
              <a
                href={selectedSignal.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {selectedSignal.title_zh} ↗
              </a>
            </h2>

            <div class="vb-insp-title-en">
              <div class="vb-insp-en-label">ORIGINAL ENGLISH TITLE</div>
              <div>{selectedSignal.title_en}</div>
            </div>

            <div class="vb-insp-badges">
              {selectedSignal.tags.map((tag) => (
                <span key={tag} class="chip">
                  # {tag}
                </span>
              ))}
            </div>

            <div>
              <div class="vb-insp-section-label">核心看点 · WHY IT MATTERS</div>
              <p class="vb-insp-summary">
                {selectedSignal.summary_zh ?? selectedSignal.raw_summary_en ?? '暂无摘要'}
              </p>
            </div>

            <div class="vb-score-box">
              <div class="vb-score-head">
                <strong>
                  JOMO 飙升分 · <span class="mono">{selectedSignal.jomo_score} / 100</span>
                </strong>
                <span class="mono delta-sub">
                  Base {selectedSignal.score_breakdown.base} + 共现 +
                  {selectedSignal.score_breakdown.co_occurrence}
                </span>
              </div>
              <div class="vb-score-bar-track">
                <div
                  class="vb-score-bar-base"
                  style={{ width: `${selectedSignal.score_breakdown.base}%` }}
                />
                <div
                  class="vb-score-bar-co"
                  style={{ width: `${selectedSignal.score_breakdown.co_occurrence}%` }}
                />
              </div>
              <div class="vb-score-head">
                <span>
                  主增量：
                  <strong class="mono">
                    {formatPrimaryDelta(selectedSignal, edition.type).main}
                  </strong>
                </span>
                <span class="mono delta-sub">
                  {formatPrimaryDelta(selectedSignal, edition.type).sub}
                </span>
              </div>
            </div>

            <div>
              <div class="vb-insp-section-label">多源共现与原始遥测</div>
              <div class="vb-source-list">
                {Object.entries(selectedSignal.sources).map(([key, src]) => (
                  <div key={key} class="vb-source-item">
                    <strong>{src.label}</strong>
                    <span class="mono">{src.value}</span>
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
                      <span class="mono">{src.delta ?? ''}</span>
                    )}
                  </div>
                ))}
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
                      class="vb-source-item"
                      onClick={() => {
                        setActiveSection('all');
                        setSelectedId(rel.id);
                      }}
                    >
                      <span>{rel.title_zh}</span>
                      <span class="mono">切换 →</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div class="vb-insp-actions">
              <a
                class="cta-pill"
                href={selectedSignal.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                原文直达 ↗
              </a>
              {selectedSignal.papers_cool_url && (
                <a
                  class="icon-btn"
                  href={selectedSignal.papers_cool_url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Papers.cool 精读 ↗
                </a>
              )}
            </div>
          </aside>
        )}
      </main>

      <footer class="site-footer">
        <span>JOMO 错过AI不焦虑 · 纯静态零外链构建，国内免代理直连。</span>
        <span>高校校园网 IPv6 直连更佳；点击原文外链前往海外源站按需自备网络工具。</span>
      </footer>
    </div>
  );
}
