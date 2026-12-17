// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTROLLED_TAGS, SECTIONS, type Edition, type EditionIndex } from '@shared/index';
import { Workbench } from '@src/components/Workbench';

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../fixtures/editions');
const SAMPLE_INDEX = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'index.json'), 'utf-8'),
) as EditionIndex;
const SAMPLE_MONTHLY = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'monthly/2026-12.json'), 'utf-8'),
) as Edition;
const SAMPLE_FROZEN_MONTHLY = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'monthly/2026-11.json'), 'utf-8'),
) as Edition;
const SAMPLE_DAILY_17 = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'daily/2026-12-17.json'), 'utf-8'),
) as Edition;
const SAMPLE_DAILY_16 = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'daily/2026-12-16.json'), 'utf-8'),
) as Edition;

describe('Seam 2b: Variant B Workbench DOM interactions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders 9 Section two-row cards with external site links, 4 corner-bracket KPIs, and permanent bilingual inspector', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // Left rail: 全部飙升总榜 + all 9 Sections
    const rail = screen.getByLabelText('栏目与来源站点导航');
    expect(within(rail).getByText('全部飙升总榜')).toBeTruthy();

    for (const sec of SECTIONS) {
      const secCard = rail.querySelector(`[data-section-id="${sec.id}"]`) as HTMLElement;
      expect(secCard).toBeTruthy();
      expect(within(secCard).getByText(sec.name)).toBeTruthy();
      for (const site of sec.sites) {
        const siteLink = within(secCard).getByRole('link', {
          name: new RegExp(`^${site.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}↗$`),
        }) as HTMLAnchorElement;
        expect(siteLink.href).toBe(site.url);
        expect(siteLink.target).toBe('_blank');
        expect(siteLink.rel).toContain('noopener');
      }
    }

    // Center: 4 corner-bracket KPI cards
    const kpiCards = document.querySelectorAll('.kpi-card');
    expect(kpiCards).toHaveLength(4);

    // Right permanent bilingual inspector shows top signal by default
    const inspector = screen.getByLabelText('双语详情检视台');
    expect(within(inspector).getByText('ORIGINAL ENGLISH TITLE')).toBeTruthy();
    expect(
      within(inspector).getByText(/Zero-config microVM sandbox for autonomous coding agents/),
    ).toBeTruthy();
    expect(within(inspector).getByText(/Base 72 \+ 共现 \+25/)).toBeTruthy();

    const directLink = within(inspector).getByRole('link', { name: /原文直达/ }) as HTMLAnchorElement;
    expect(directLink.href).toBe('https://github.com/anthropics/claude-agent-sandbox');
    expect(directLink.target).toBe('_blank');
  });

  it('supports dual-hotspot row selection and ArrowDown / ArrowUp keyboard switching in right inspector', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const inspector = screen.getByLabelText('双语详情检视台');
    const rows = document.querySelectorAll('.vb-list-row');
    expect(rows.length).toBeGreaterThanOrEqual(3);

    // Title link inside row opens in new tab
    const firstTitleLink = rows[0]?.querySelector('a.vb-row-title-link') as HTMLAnchorElement;
    expect(firstTitleLink).toBeTruthy();
    expect(firstTitleLink.target).toBe('_blank');
    expect(firstTitleLink.rel).toContain('noopener');

    // Clicking whitespace of second row switches right inspector
    fireEvent.click(rows[1]!);
    expect(within(inspector).getByText(/FlashMLA v3/)).toBeTruthy();
    expect(
      within(inspector).getByText(/Open-source FP8 sparse attention CUDA kernels/),
    ).toBeTruthy();

    // Keyboard ArrowDown moves selection to third row (paper:2612.04192)
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(
      within(inspector).getByText(/Native Sparse Decoding with FP8 Block-Quantized KV-Cache/),
    ).toBeTruthy();
    const papersCool = within(inspector).getByRole('link', {
      name: /Papers\.cool 精读/,
    }) as HTMLAnchorElement;
    expect(papersCool.href).toBe('https://papers.cool/arxiv/2612.04192');

    // Keyboard ArrowUp moves selection back to second row
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    expect(within(inspector).getByText(/FlashMLA v3/)).toBeTruthy();
  });

  it('filters by Section on card click without switching Section when clicking row-2 site links', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const rail = screen.getByLabelText('栏目与来源站点导航');
    const initialRowCount = document.querySelectorAll('.vb-list-row').length;
    expect(initialRowCount).toBe(SAMPLE_MONTHLY.signals.length);

    // Clicking external site link inside a Section card does NOT switch active section
    const hfPapersLink = within(rail).getByRole('link', { name: /HF Papers/ });
    fireEvent.click(hfPapersLink);
    expect(document.querySelectorAll('.vb-list-row').length).toBe(initialRowCount);

    // Clicking the 前沿论文 Section card filters center list to papers only
    const papersCard = rail.querySelector('[data-section-id="papers"]') as HTMLElement;
    expect(papersCard).toBeTruthy();
    fireEvent.click(papersCard);
    const filteredRows = document.querySelectorAll('.vb-list-row');
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]?.textContent).toContain('面向百万上下文推理');
  });

  it('toggles light/dark theme and persists selection to localStorage', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const themeBtn = screen.getByRole('button', { name: /切换白天\/黑夜模式/ });
    const initialTheme = document.documentElement.getAttribute('data-theme') || 'light';

    fireEvent.click(themeBtn);
    const toggledTheme = document.documentElement.getAttribute('data-theme');
    expect(toggledTheme).not.toBe(initialTheme);
    expect(window.localStorage.getItem('jomo-theme')).toBe(toggledTheme);
  });

  it('switches between Monthly and Daily editions via same-origin fetch, displays cooldown banner & 1.5x break badge, and navigates 7-day dailies', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/jomo-ai/editions/daily/2026-12-17.json')) {
        return new Response(JSON.stringify(SAMPLE_DAILY_17), { status: 200 });
      }
      if (url.endsWith('/jomo-ai/editions/daily/2026-12-16.json')) {
        return new Response(JSON.stringify(SAMPLE_DAILY_16), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // Click "今日新增" tab in topbar
    const dailyTab = screen.getByRole('button', { name: '今日新增' });
    fireEvent.click(dailyTab);

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('已折叠 3 条冷却期持续热门项');
    });
    expect(fetchMock).toHaveBeenCalledWith('/jomo-ai/editions/daily/2026-12-17.json');

    // Cooldown break badge shown on surging row
    expect(screen.getByText(/⚡ 1\.5x 破冷却爆发/)).toBeTruthy();

    // Switch to previous daily date (2026-12-16)
    const prevDayBtn = screen.getByRole('button', { name: /12-16/ });
    fireEvent.click(prevDayBtn);

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('已折叠 5 条冷却期持续热门项');
    });
    expect(fetchMock).toHaveBeenCalledWith('/jomo-ai/editions/daily/2026-12-16.json');

    // Switch back to Monthly Edition via tab
    fireEvent.click(screen.getByRole('button', { name: '本月增长榜' }));
    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('loads frozen historical Monthly archive with readonly banner and groups months by year when >12 months exist', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url.endsWith('/jomo-ai/editions/monthly/2025-11.json')) {
        return new Response(
          JSON.stringify({ ...SAMPLE_FROZEN_MONTHLY, period: '2025-11' }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Standard <=12 months: click historical month pill 2026-11
    const { unmount } = render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const novBtn = screen.getByRole('button', { name: /2026-11/ });
    fireEvent.click(novBtn);

    await waitFor(() => {
      expect(screen.getByText(/已冻结只读归档/)).toBeTruthy();
    });
    expect(screen.getAllByText(/MCP Registry v1/).length).toBeGreaterThan(0);

    unmount();

    // 2. >12 months spanning 2026 & 2025: renders year-grouped <optgroup> selector
    const fourteenMonths = Array.from({ length: 14 }, (_, idx) => {
      const totalMonths = 2026 * 12 + 11 - idx; // 2026-12 down to 2025-11
      const y = Math.floor(totalMonths / 12);
      const m = (totalMonths % 12) + 1;
      const period = `${y}-${String(m).padStart(2, '0')}`;
      return {
        period,
        label: `${y} 年 ${m} 月`,
        frozen: idx > 0,
        total_signals: 100 + idx,
        path: `editions/monthly/${period}.json`,
      };
    });

    render(
      <Workbench
        initialIndex={{ ...SAMPLE_INDEX, months: fourteenMonths }}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const select = screen.getByLabelText('选择历史自然月') as HTMLSelectElement;
    const groups = select.querySelectorAll('optgroup');
    expect(groups).toHaveLength(2);
    expect(groups[0]?.getAttribute('label')).toBe('2026 年');
    expect(groups[1]?.getAttribute('label')).toBe('2025 年');

    fireEvent.change(select, { target: { value: '2025-11' } });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/jomo-ai/editions/monthly/2025-11.json');
      expect(screen.getByText(/已冻结只读归档/)).toBeTruthy();
    });
  });

  it('jumps across sections when clicking related_ids in right bilingual inspector and renders score breakdown bar + baseline interval', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // Filter to papers section -> selects paper:2612.04192
    const rail = screen.getByLabelText('栏目与来源站点导航');
    fireEvent.click(rail.querySelector('[data-section-id="papers"]') as HTMLElement);

    const inspector = screen.getByLabelText('双语详情检视台');
    expect(within(inspector).getByText(/Base 72 \+ 共现 \+19/)).toBeTruthy();
    expect(within(inspector).getByText(/0 → 286▲/)).toBeTruthy();

    // Click related repo (repo:deepseek-ai/flash-mla-v3) inside inspector
    const relatedBtn = within(inspector).getByRole('button', {
      name: /FlashMLA v3/,
    });
    fireEvent.click(relatedBtn);

    // Inspector switches to FlashMLA v3 and reveals full list
    expect(
      within(inspector).getByText(/Open-source FP8 sparse attention CUDA kernels/),
    ).toBeTruthy();
    expect(within(inspector).getByText(/Base 71 \+ 共现 \+23/)).toBeTruthy();
  });

  it('auto-collapses right inspector and expands full-width PyPI + npm dual-column table when clicking 生态风向标, with every row opening package page in a new tab', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const mainShell = document.querySelector('main.vb-shell') as HTMLElement;
    expect(mainShell.classList.contains('vb-shell--wide')).toBe(false);
    expect(screen.getByLabelText('双语详情检视台')).toBeTruthy();

    // Click left-rail 生态风向标 (package-pulse)
    const rail = screen.getByLabelText('栏目与来源站点导航');
    const pkgCard = rail.querySelector('[data-section-id="package-pulse"]') as HTMLElement;
    expect(pkgCard).toBeTruthy();
    fireEvent.click(pkgCard);

    // Right inspector automatically hides & center shell switches to wide mode
    expect(mainShell.classList.contains('vb-shell--wide')).toBe(true);
    expect(screen.queryByLabelText('双语详情检视台')).toBeNull();

    // Dual-column PyPI (10) + npm (6) table rendered with growth percentages and new-tab links
    const pkgDual = document.querySelector('.pkg-dual') as HTMLElement;
    expect(pkgDual).toBeTruthy();
    const cols = pkgDual.querySelectorAll('.pkg-col');
    expect(cols).toHaveLength(2);

    const pypiRows = cols[0]!.querySelectorAll('a.pkg-row');
    const npmRows = cols[1]!.querySelectorAll('a.pkg-row');
    expect(pypiRows).toHaveLength(10);
    expect(npmRows).toHaveLength(6);

    const firstPyPiLink = pypiRows[0] as HTMLAnchorElement;
    expect(firstPyPiLink.href).toBe('https://pypi.org/project/openai/');
    expect(firstPyPiLink.target).toBe('_blank');
    expect(firstPyPiLink.rel).toContain('noopener');
    expect(firstPyPiLink.textContent).toContain('+12.4%');

    const npmMcpLink = Array.from(npmRows).find((el) =>
      el.textContent?.includes('@modelcontextprotocol/sdk'),
    ) as HTMLAnchorElement;
    expect(npmMcpLink).toBeTruthy();
    expect(npmMcpLink.href).toBe('https://www.npmjs.com/package/@modelcontextprotocol/sdk');
    expect(npmMcpLink.target).toBe('_blank');
    expect(npmMcpLink.rel).toContain('noopener');
    expect(npmMcpLink.textContent).toContain('+52.1%');

    // Switching back to 全部飙升总榜 restores the permanent right inspector
    fireEvent.click(rail.querySelector('[data-section-id="all"]') as HTMLElement);
    expect(mainShell.classList.contains('vb-shell--wide')).toBe(false);
    expect(screen.getByLabelText('双语详情检视台')).toBeTruthy();
  });

  it('renders Papers.cool 精读 ↗ new-tab link in both paper list row and right bilingual inspector', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const rail = screen.getByLabelText('栏目与来源站点导航');
    fireEvent.click(rail.querySelector('[data-section-id="papers"]') as HTMLElement);

    // 1. Paper list row must render `Papers.cool 精读 ↗` opening in new tab
    const paperRow = document.querySelector(
      '.vb-list-row[data-signal-id="paper:2612.04192"]',
    ) as HTMLElement;
    expect(paperRow).toBeTruthy();
    const rowPapersCool = within(paperRow).getByRole('link', {
      name: /Papers\.cool 精读 ↗/,
    }) as HTMLAnchorElement;
    expect(rowPapersCool.href).toBe('https://papers.cool/arxiv/2612.04192');
    expect(rowPapersCool.target).toBe('_blank');
    expect(rowPapersCool.rel).toContain('noopener');

    // 2. Right bilingual inspector must also render `Papers.cool 精读 ↗` opening in new tab
    const inspector = screen.getByLabelText('双语详情检视台');
    const inspPapersCool = within(inspector).getByRole('link', {
      name: /Papers\.cool 精读 ↗/,
    }) as HTMLAnchorElement;
    expect(inspPapersCool.href).toBe('https://papers.cool/arxiv/2612.04192');
    expect(inspPapersCool.target).toBe('_blank');
    expect(inspPapersCool.rel).toContain('noopener');
  });

  it('renders collapsible 20-Tag filter bar (default Top 8 + expand all 20) and supports cross-Section and Section-combined Tag filtering', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const tagBar = screen.getByLabelText('受控主题标签筛选');
    // Default collapsed: 全部 + Top 8 tag chips + expand toggle ("全部 20 个 Tag ▾")
    const collapsedTagChips = tagBar.querySelectorAll('button[data-tag-value]');
    expect(collapsedTagChips).toHaveLength(8);
    const expandBtn = within(tagBar).getByRole('button', { name: '全部 20 个 Tag ▾' });
    expect(expandBtn).toBeTruthy();

    // Expand to show all 20 controlled tags
    fireEvent.click(expandBtn);
    const expandedTagChips = tagBar.querySelectorAll('button[data-tag-value]');
    expect(expandedTagChips).toHaveLength(CONTROLLED_TAGS.length);
    expect(within(tagBar).getByRole('button', { name: '收起标签 ↑' })).toBeTruthy();
    for (const tag of CONTROLLED_TAGS) {
      expect(within(tagBar).getByRole('button', { name: tag })).toBeTruthy();
    }

    // Cross-Section Tag filtering: "推理优化" matches signals across open-source, papers, and releases
    fireEvent.click(within(tagBar).getByRole('button', { name: '推理优化' }));
    const crossSectionRows = [...document.querySelectorAll('.vb-list-row')];
    const expectedIds = SAMPLE_MONTHLY.signals
      .filter((s) => s.tags.includes('推理优化'))
      .map((s) => s.id);
    expect(crossSectionRows.map((r) => r.getAttribute('data-signal-id'))).toEqual(expectedIds);
    expect(crossSectionRows.length).toBeGreaterThanOrEqual(3);

    // Combine with a specific Section (papers) -> narrows to papers with "推理优化"
    const rail = screen.getByLabelText('栏目与来源站点导航');
    fireEvent.click(rail.querySelector('[data-section-id="papers"]') as HTMLElement);
    const combinedRows = [...document.querySelectorAll('.vb-list-row')];
    expect(combinedRows).toHaveLength(1);
    expect(combinedRows[0]?.getAttribute('data-signal-id')).toBe('paper:2612.04192');

    // Reset Tag filter via "全部"
    fireEvent.click(within(tagBar).getByRole('button', { name: '全部' }));
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(1);
    fireEvent.click(rail.querySelector('[data-section-id="all"]') as HTMLElement);
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(SAMPLE_MONTHLY.signals.length);
  });

  it('displays fallback badges only on mt_fallback (with truncated English snippet) and pending signals, with zero badge on llm_ok', () => {
    const longEnglishSummary =
      'An extremely detailed technical abstract describing sparse KV-cache compression kernels on Hopper GPUs with deterministic FP8 quantization and sub-millisecond dispatch overhead across distributed inference clusters for long-context reasoning workloads.';

    const mixedEdition: Edition = {
      ...SAMPLE_MONTHLY,
      signals: [
        {
          ...SAMPLE_MONTHLY.signals[0]!,
          id: 'repo:test/llm-ok',
          translation_status: 'llm_ok',
          title_zh: '正常精译标题',
          summary_zh: '高质量中文工程看点。',
        },
        {
          ...SAMPLE_MONTHLY.signals[1]!,
          id: 'repo:test/mt-fallback',
          translation_status: 'mt_fallback',
          title_en: 'Sparse KV-Cache Compression Kernel',
          title_zh: '稀疏 KV 缓存压缩内核',
          summary_zh: null,
          raw_summary_en: longEnglishSummary,
        },
        {
          ...SAMPLE_MONTHLY.signals[2]!,
          id: 'paper:2612.88888',
          translation_status: 'pending',
          title_en: 'Pending Paper on Deterministic Agent Verification',
          title_zh: 'Pending Paper on Deterministic Agent Verification',
          summary_zh: null,
          raw_summary_en: 'Deterministic verification framework for autonomous coding agents.',
        },
      ],
    };

    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={mixedEdition}
        basePath="/jomo-ai"
      />,
    );

    const llmOkRow = document.querySelector('[data-signal-id="repo:test/llm-ok"]') as HTMLElement;
    const mtRow = document.querySelector('[data-signal-id="repo:test/mt-fallback"]') as HTMLElement;
    const pendingRow = document.querySelector('[data-signal-id="paper:2612.88888"]') as HTMLElement;

    // 1. llm_ok has ZERO degradation badges
    expect(within(llmOkRow).queryByText('机翻标题')).toBeNull();
    expect(within(llmOkRow).queryByText('待译')).toBeNull();

    // 2. mt_fallback displays "机翻标题" badge and falls back to a truncated English snippet (never fabricating Chinese)
    expect(within(mtRow).getByText('机翻标题')).toBeTruthy();
    expect(within(mtRow).queryByText('待译')).toBeNull();
    const mtSummaryEl = mtRow.querySelector('.vb-row-summary') as HTMLElement;
    expect(mtSummaryEl.textContent).toContain('An extremely detailed technical abstract');
    expect(mtSummaryEl.textContent!.length).toBeLessThan(longEnglishSummary.length);
    expect(mtSummaryEl.textContent!.endsWith('…')).toBe(true);

    // 3. pending displays "待译" badge and English snippet
    expect(within(pendingRow).getByText('待译')).toBeTruthy();
    expect(within(pendingRow).queryByText('机翻标题')).toBeNull();
    expect(pendingRow.querySelector('.vb-row-summary')?.textContent).toContain(
      'Deterministic verification framework',
    );

    // 4. Selecting mt_fallback row also shows "机翻标题" badge in right bilingual inspector
    fireEvent.click(mtRow);
    const inspector = screen.getByLabelText('双语详情检视台');
    expect(within(inspector).getByText('机翻标题')).toBeTruthy();
    expect(within(inspector).getByText(/An extremely detailed technical abstract/)).toBeTruthy();
  });

  it('opens global command search via topbar trigger and Cmd/Ctrl+K, filters title_zh/title_en/summary_zh/sources/tags, and syncs right bilingual inspector via Arrow keys + Enter', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // Search modal is closed initially
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();

    // 1. Open via topbar search button
    const searchBtn = screen.getByRole('button', { name: /全局检索|检索/ });
    fireEvent.click(searchBtn);
    const dialog = screen.getByRole('dialog', { name: '全局检索' });
    expect(dialog).toBeTruthy();

    // Close via Escape
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();

    // 2. Toggle open via Meta+K (⌘K) and close via Ctrl+K
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    expect(screen.getByRole('dialog', { name: '全局检索' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();

    // 3. Re-open with Ctrl+K and test matching across all 5 fields
    // First narrow to papers section so we also verify search jumps across sections
    const rail = screen.getByLabelText('栏目与来源站点导航');
    fireEvent.click(rail.querySelector('[data-section-id="papers"]') as HTMLElement);

    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const searchDialog = screen.getByRole('dialog', { name: '全局检索' });
    const input = within(searchDialog).getByRole('searchbox') as HTMLInputElement;

    // Match by source name ("AlphaXiv")
    fireEvent.input(input, { target: { value: 'AlphaXiv' } });
    expect(within(searchDialog).getByText(/面向百万上下文推理/)).toBeTruthy();

    // Match by summary_zh ("宿主机越权风险")
    fireEvent.input(input, { target: { value: '宿主机越权风险' } });
    expect(within(searchDialog).getByText(/零配置轻量级 Coding Agent 微虚拟机沙盒/)).toBeTruthy();

    // Match by Tag ("推理优化") -> multiple hits (flash-mla-v3, paper:2612.04192, llama.cpp, vllm)
    fireEvent.input(input, { target: { value: '推理优化' } });
    const hits = searchDialog.querySelectorAll('[data-search-hit-id]');
    expect(hits.length).toBeGreaterThanOrEqual(4);

    // Match by title_en ("Disaggregated prefill-decode")
    fireEvent.input(input, { target: { value: 'Disaggregated prefill-decode' } });
    expect(within(searchDialog).getByText(/vLLM v0\.9\.2 正式版/)).toBeTruthy();

    // Match by title_zh ("多模态") -> multiple hits (DeepSeek-V4.1-Flash, llama.cpp), use ArrowDown + Enter to select second hit
    fireEvent.input(input, { target: { value: '多模态' } });
    const multiHits = [...searchDialog.querySelectorAll('[data-search-hit-id]')];
    expect(multiHits.length).toBeGreaterThanOrEqual(2);
    const secondHitId = multiHits[1]!.getAttribute('data-search-hit-id');

    // Navigate with ArrowDown -> ArrowDown -> ArrowUp back to index 1, then Enter
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(multiHits[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(multiHits[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    // Modal closes and right bilingual inspector syncs to the selected signal (even across sections)
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();
    const inspector = screen.getByLabelText('双语详情检视台');
    const selectedSig = SAMPLE_MONTHLY.signals.find((s) => s.id === secondHitId)!;
    expect(within(inspector).getByText(selectedSig.title_en)).toBeTruthy();
    expect(
      document.querySelector(`[data-signal-id="${secondHitId}"]`)?.classList.contains('is-selected'),
    ).toBe(true);

    // Empty match state + backdrop click close
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    const reopened = screen.getByRole('dialog', { name: '全局检索' });
    fireEvent.input(within(reopened).getByRole('searchbox'), {
      target: { value: 'nonexistent-xyz-token-999' },
    });
    expect(within(reopened).getByText(/未找到/)).toBeTruthy();
    fireEvent.click(reopened);
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();
  });

  it('reorders list in real time by JOMO 分 / 原生增量 / 最新发布 and renders flat clickable crawled-website capsules inside each specific Section', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/jomo-ai/editions/daily/2026-12-17.json')) {
        return new Response(JSON.stringify(SAMPLE_DAILY_17), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const getRowIds = () =>
      [...document.querySelectorAll('.vb-list-row')].map((el) =>
        el.getAttribute('data-signal-id'),
      );

    // 1. Default sort: JOMO 分
    const sortGroup = screen.getByRole('group', { name: '排序方式' });
    const scoreBtn = within(sortGroup).getByRole('button', { name: 'JOMO 分' });
    const deltaBtn = within(sortGroup).getByRole('button', { name: '原生增量' });
    const recentBtn = within(sortGroup).getByRole('button', { name: '最新发布' });

    expect(scoreBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getRowIds().slice(0, 5)).toEqual([
      'repo:anthropics/claude-agent-sandbox',
      'repo:deepseek-ai/flash-mla-v3',
      'paper:2612.04192',
      'model:ms:deepseek-ai/DeepSeek-V4.1-Flash-1214',
      'repo:ggml-org/llama.cpp',
    ]);

    // 2. Sort by 原生增量 (Monthly delta_month desc: 11420 > 8940 > 5740 > 3368 > 2840)
    fireEvent.click(deltaBtn);
    expect(deltaBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getRowIds().slice(0, 5)).toEqual([
      'repo:anthropics/claude-agent-sandbox',
      'repo:deepseek-ai/flash-mla-v3',
      'repo:ggml-org/llama.cpp',
      'model:ms:deepseek-ai/DeepSeek-V4.1-Flash-1214',
      'skill:skillssh:anthropics/tdd-vertical-slice',
    ]);

    // 3. Sort by 最新发布 (published_at desc)
    fireEvent.click(recentBtn);
    expect(recentBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getRowIds().slice(0, 3)).toEqual([
      'community:hn:492018',
      'release:vllm-project/vllm@v0.9.2',
      'release:anthropics/claude-code@v2.4.0',
    ]);

    // 4. Switch to Daily mode & sort by 原生增量 -> uses delta_24h desc
    fireEvent.click(deltaBtn);
    fireEvent.click(screen.getByRole('button', { name: '今日新增' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('今日新增');
    });
    const expectedDailyByDelta = [...SAMPLE_DAILY_17.signals]
      .sort(
        (a, b) =>
          b.primary_metric.delta_24h - a.primary_metric.delta_24h || b.jomo_score - a.jomo_score,
      )
      .map((s) => s.id);
    expect(getRowIds()).toEqual(expectedDailyByDelta);

    // Switch back to Monthly
    fireEvent.click(screen.getByRole('button', { name: '本月增长榜' }));
    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });

    // 5. Flat crawled-website capsules: hidden on 'all', visible on specific Section (incl. models-benchmarks & package-pulse)
    expect(document.querySelector('.vb-source-strip')).toBeNull();

    const rail = screen.getByLabelText('栏目与来源站点导航');
    fireEvent.click(rail.querySelector('[data-section-id="models-benchmarks"]') as HTMLElement);
    const modelsStrip = document.querySelector('.vb-source-strip') as HTMLElement;
    expect(modelsStrip).toBeTruthy();
    const modelsSites = SECTIONS.find((s) => s.id === 'models-benchmarks')!.sites;
    for (const site of modelsSites) {
      const capsule = within(modelsStrip).getByRole('link', {
        name: new RegExp(`^${site.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      }) as HTMLAnchorElement;
      expect(capsule.href).toBe(site.url);
      expect(capsule.target).toBe('_blank');
      expect(capsule.rel).toContain('noopener');
      expect(capsule.rel).toContain('noreferrer');
    }

    fireEvent.click(rail.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    const pkgStrip = document.querySelector('.vb-source-strip') as HTMLElement;
    expect(pkgStrip).toBeTruthy();
    expect(within(pkgStrip).getByRole('link', { name: /PyPI/ })).toBeTruthy();
    expect(within(pkgStrip).getByRole('link', { name: /npm/ })).toBeTruthy();
  });

  it('controls slide-over bilingual drawer open/close (row whitespace, backdrop, close button, Escape) and mobile horizontal-scroll Section pill strip + package-pulse wide mode', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const inspector = screen.getByLabelText('双语详情检视台');
    const backdrop = document.querySelector('.vb-drawer-backdrop') as HTMLElement;
    expect(backdrop).toBeTruthy();
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);
    expect(backdrop.classList.contains('is-open')).toBe(false);

    const rows = document.querySelectorAll('.vb-list-row');
    // Clicking title external link selects row without forcing drawer open
    const secondTitleLink = rows[1]!.querySelector('a.vb-row-title-link') as HTMLAnchorElement;
    fireEvent.click(secondTitleLink);
    expect(within(inspector).getByText(/FlashMLA v3/)).toBeTruthy();
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);

    // 1. Clicking row whitespace opens right slide-over bilingual drawer
    fireEvent.click(rows[2]!);
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    expect(backdrop.classList.contains('is-open')).toBe(true);
    expect(within(inspector).getByText(/Native Sparse Decoding/)).toBeTruthy();

    // 2. Clicking backdrop closes drawer
    fireEvent.click(backdrop);
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);
    expect(backdrop.classList.contains('is-open')).toBe(false);

    // 3. Re-open and close via drawer close button
    fireEvent.click(rows[1]!);
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    const closeBtn = within(inspector).getByRole('button', { name: /关闭/ });
    fireEvent.click(closeBtn);
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);

    // 4. Re-open, open search modal, Escape closes search modal first, second Escape closes drawer
    fireEvent.click(rows[0]!);
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    expect(screen.getByRole('dialog', { name: '全局检索' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);

    // 5. Mobile horizontal-scroll Section pill strip (< 960px) lists 全部飙升总榜 + all 9 Sections
    const mobileStrip = screen.getByRole('navigation', { name: '移动端栏目切换' });
    expect(within(mobileStrip).getByRole('button', { name: /全部飙升总榜/ })).toBeTruthy();
    for (const sec of SECTIONS) {
      expect(
        within(mobileStrip).getByRole('button', {
          name: new RegExp(sec.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        }),
      ).toBeTruthy();
    }

    // Re-open drawer then switch section via mobile pill -> filters list and closes drawer
    fireEvent.click(rows[0]!);
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    fireEvent.click(within(mobileStrip).getByRole('button', { name: /前沿论文/ }));
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(1);

    // Switch to 生态风向标 via mobile pill -> hides right bilingual inspector & expands PyPI/npm dual table
    fireEvent.click(within(mobileStrip).getByRole('button', { name: /生态风向标/ }));
    expect(screen.queryByLabelText('双语详情检视台')).toBeNull();
    expect(document.querySelector('.vb-shell--wide')).toBeTruthy();
    expect(screen.getByText('PYPI CORE PACKAGES')).toBeTruthy();
    expect(screen.getByText('NPM CORE PACKAGES')).toBeTruthy();
  });

  it('follows prefers-color-scheme on first visit (defaulting to light when unspecified), respects localStorage override, and renders restrained domestic footer + GitHub repo link', () => {
    const stubMatchMedia = (prefersDark: boolean) => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: query === '(prefers-color-scheme: dark)' ? prefersDark : false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      );
    };

    // 1. First visit with prefers-color-scheme: dark (even if SSR attribute started as light)
    document.documentElement.setAttribute('data-theme', 'light');
    stubMatchMedia(true);
    const first = render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem('jomo-theme')).toBeNull();

    // Footer contains domestic IPv6 direct-access hint and GitHub repository link
    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain(
      '高校校园网 IPv6 直连更佳；点击原文外链前往海外源站时按需使用网络工具',
    );
    const repoLink = within(footer).getByRole('link', { name: /GitHub/ }) as HTMLAnchorElement;
    expect(repoLink.href).toBe('https://github.com/auulb/jomo-ai');
    expect(repoLink.target).toBe('_blank');
    expect(repoLink.rel).toContain('noopener');
    expect(repoLink.rel).toContain('noreferrer');
    first.unmount();

    // 2. First visit when prefers-color-scheme is unspecified -> defaults to light
    document.documentElement.removeAttribute('data-theme');
    stubMatchMedia(false);
    const second = render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    second.unmount();

    // 3. Saved localStorage preference ('light') overrides prefers-color-scheme: dark
    window.localStorage.setItem('jomo-theme', 'light');
    stubMatchMedia(true);
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('renders transparent N/M 源正常 count, status dot, and last updated time in left-rail footer', () => {
    // 1. All healthy sources
    const healthyView = render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );
    const railHealthy = screen.getByLabelText('栏目与来源站点导航');
    const footerHealthy = railHealthy.querySelector('.vb-rail-health') as HTMLElement;
    expect(footerHealthy).toBeTruthy();
    expect(footerHealthy.textContent).toContain('4/4 源正常');
    expect(footerHealthy.textContent).toContain('2026-12-17 06:28');
    const okDot = footerHealthy.querySelector('.dot') as HTMLElement;
    expect(okDot).toBeTruthy();
    expect(okDot.classList.contains('dot--warn')).toBe(false);
    healthyView.unmount();

    // 2. Partial source failure reflected via health_summary -> warns with dot--warn
    const degradedIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      source_health: SAMPLE_INDEX.source_health.map((h, idx) =>
        idx === 0
          ? { ...h, ok: false, status: 'failed', consecutive_failures: 1, error: 'HTTP 503' }
          : { ...h, status: 'ok' },
      ),
      health_summary: {
        ok_count: 3,
        degraded_count: 0,
        failed_count: 1,
        total_count: 4,
        statuses: {
          github_trending: 'failed',
          huggingface_models: 'ok',
          modelscope_models: 'ok',
          hf_daily_papers: 'ok',
        },
      },
    };

    render(
      <Workbench
        initialIndex={degradedIndex}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );
    const railDegraded = screen.getByLabelText('栏目与来源站点导航');
    const footerDegraded = railDegraded.querySelector('.vb-rail-health') as HTMLElement;
    expect(footerDegraded.textContent).toContain('3/4 源正常');
    const warnDot = footerDegraded.querySelector('.dot') as HTMLElement;
    expect(warnDot.classList.contains('dot--warn')).toBe(true);
  });

  it('renders clickable co-occurrence badges (Dual Hot-Zone) opening target source URL in new tab without opening drawer, and clears incompatible activeTag on related_ids jump', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const inspector = screen.getByLabelText('双语详情检视台');
    // 1. Co-occurrence badge on paper:2612.04192 ("AlphaXiv +194") must be an <a> pointing to AlphaXiv URL
    const paperRow = document.querySelector(
      '.vb-list-row[data-signal-id="paper:2612.04192"]',
    ) as HTMLElement;
    const alphaxivBadge = within(paperRow).getByRole('link', {
      name: /AlphaXiv \+194/,
    }) as HTMLAnchorElement;
    expect(alphaxivBadge.href).toBe('https://www.alphaxiv.org/abs/2612.04192');
    expect(alphaxivBadge.target).toBe('_blank');
    expect(alphaxivBadge.rel).toContain('noopener');

    // Clicking the co-occurrence badge selects that row without opening the drawer
    fireEvent.click(alphaxivBadge);
    expect(within(inspector).getByText(/Native Sparse Decoding/)).toBeTruthy();
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);

    // Co-occurrence badge on Signal 0 ("HN +684") points to HN discussion URL; fallback badge ("Lobste.rs +52") falls back to sig.url
    const firstRow = document.querySelector(
      '.vb-list-row[data-signal-id="repo:anthropics/claude-agent-sandbox"]',
    ) as HTMLElement;
    const hnBadge = within(firstRow).getByRole('link', { name: /HN \+684/ }) as HTMLAnchorElement;
    expect(hnBadge.href).toBe('https://news.ycombinator.com/item?id=491021');
    const lobstersBadge = within(firstRow).getByRole('link', {
      name: /Lobste\.rs \+52/,
    }) as HTMLAnchorElement;
    expect(lobstersBadge.href).toBe('https://github.com/anthropics/claude-agent-sandbox');

    // 2. Activate a Tag ("架构与算法") that matches paper:2612.04192 but NOT its related repo FlashMLA v3
    const tagBar = screen.getByLabelText('受控主题标签筛选');
    const expandBtn = within(tagBar).queryByRole('button', { name: /全部 20 个 Tag/ });
    if (expandBtn) fireEvent.click(expandBtn);
    fireEvent.click(within(tagBar).getByRole('button', { name: '架构与算法' }));
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(1);

    // Click related_ids jump button to FlashMLA v3 -> must clear incompatible activeTag and display FlashMLA v3!
    const jumpBtn = within(inspector).getByRole('button', { name: /FlashMLA v3/ });
    fireEvent.click(jumpBtn);
    expect(
      within(inspector).getByText(/Open-source FP8 sparse attention CUDA kernels/),
    ).toBeTruthy();
    expect(document.querySelectorAll('.vb-list-row').length).toBeGreaterThan(1);
  });

  it('displays 0 (not 16) for empty package-pulse counts, uses edition stats for historical archive KPI #3, and handles root basePath="/" cleanly', async () => {
    const historicalArchive: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      meta: {
        stats: {
          ...SAMPLE_FROZEN_MONTHLY.meta.stats,
          healthy_sources: 2,
          total_sources: 3,
        },
      },
      packages: { pypi: [], npm: [] },
    };

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/editions/monthly/2026-11.json') {
        return new Response(JSON.stringify(historicalArchive), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={{ ...SAMPLE_MONTHLY, packages: { pypi: [], npm: [] } }}
        basePath="/"
      />,
    );

    // Empty packages must show 0 (not 16) in both left rail and mobile strip
    const rail = screen.getByLabelText('栏目与来源站点导航');
    const pkgRailCard = rail.querySelector('[data-section-id="package-pulse"]') as HTMLElement;
    expect(pkgRailCard.querySelector('.vb-nav-cnt')?.textContent).toBe('0');
    const mobileStrip = screen.getByRole('navigation', { name: '移动端栏目切换' });
    const pkgMobileBtn = within(mobileStrip).getByRole('button', { name: /生态风向标/ });
    expect(pkgMobileBtn.querySelector('.vb-mobile-pill-cnt')?.textContent).toBe('0');

    // Brand link & KPI #4 must have zero double slashes under basePath="/"
    const brandLink = document.querySelector('a.brand') as HTMLAnchorElement;
    expect(brandLink.getAttribute('href')).toBe('/');
    expect(document.body.textContent).not.toContain('//editions/');

    // Switch to frozen 2026-11 archive -> fetches /editions/monthly/2026-11.json & KPI #3 uses archive's 2 / 3 stats (not live 4 / 4)
    fireEvent.click(screen.getByRole('button', { name: /2026-11/ }));
    await waitFor(() => {
      expect(screen.getByText(/已冻结只读归档/)).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith('/editions/monthly/2026-11.json');

    const kpiCards = document.querySelectorAll('.kpi-card');
    expect(kpiCards[2]?.textContent).toContain('2 / 3');
    expect(kpiCards[2]?.textContent).toContain('历史归档');
  });
});
