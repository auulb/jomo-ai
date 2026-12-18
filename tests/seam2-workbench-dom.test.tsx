// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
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

describe('Seam 2b: Variant B Workbench DOM interactions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Not Found', { status: 404 })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders inline SVG JomoLogo, pure JOMO brand, single-row dsh.so horizontal nav (发现 + 8 concise Sections), 4 KPIs, two-column bilingual inspector, and zero deprecated noise', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // Topbar: inline SVG JomoLogo + pure JOMO brand, zero slogan / GitHub CTA
    const header = document.querySelector('header.topbar') as HTMLElement;
    expect(header).toBeTruthy();
    const logoSvg = header.querySelector('svg[data-brand-logo="jomo"]');
    expect(logoSvg).toBeTruthy();
    expect(within(header).getByText('JOMO')).toBeTruthy();
    expect(header.querySelector('.brand-sub')).toBeNull();
    expect(within(header).queryByRole('link', { name: /GitHub/i })).toBeNull();

    // Complete denoising: zero footer, left rail, mobile section strip, or section jump strips
    expect(screen.queryByRole('contentinfo')).toBeNull();
    expect(document.querySelector('footer')).toBeNull();
    expect(document.querySelector('.vb-rail')).toBeNull();
    expect(screen.queryByLabelText('栏目与来源站点导航')).toBeNull();
    expect(document.querySelector('.vb-mobile-sections')).toBeNull();
    expect(screen.queryByLabelText('移动端栏目切换')).toBeNull();
    expect(document.querySelector('.vb-source-strip')).toBeNull();
    for (const forbidden of [
      '错过AI不焦虑',
      '$0/月静态追踪',
      '高校校园网 IPv6 直连更佳',
      'GitHub 仓库',
      '本栏数据源直达',
      '全部飙升总榜',
      'JOMO Score',
      'JOMO 飙升分',
    ]) {
      expect(document.body.textContent).not.toContain(forbidden);
    }

    // Single-row horizontal nav: 发现 + 8 exact shortened Section labels, pure buttons with zero external links
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    const navButtons = within(topNav).getAllByRole('button');
    expect(navButtons.map((b) => b.textContent?.trim())).toEqual([
      '发现',
      '开源飙升',
      '大模型评测',
      '前沿论文',
      'Agent/Skill',
      '空间与数据集',
      'YouTube / 博客',
      '社区',
      '风向标',
    ]);
    expect(within(topNav).queryAllByRole('link')).toHaveLength(0);
    expect(SECTIONS.map((s) => s.name)).toEqual([
      '开源飙升',
      '大模型评测',
      '前沿论文',
      'Agent/Skill',
      '空间与数据集',
      'YouTube / 博客',
      '社区',
      '风向标',
    ]);

    // Default active tab is 发现 with is-active underline class & aria-current="page"
    const discoverBtn = topNav.querySelector('[data-section-id="discover"]') as HTMLButtonElement;
    expect(discoverBtn.classList.contains('is-active')).toBe(true);
    expect(discoverBtn.getAttribute('aria-current')).toBe('page');

    // KPI bar is strictly reserved for the last tab (风向标); 发现 has 0 KPI cards
    expect(document.querySelectorAll('.kpi-card')).toHaveLength(0);
    expect(document.querySelector('.dsh-hero')).toBeTruthy();

    // Right sticky bilingual inspector shows top signal with native metric & multi-source telemetry (zero score bar)
    const inspector = screen.getByLabelText('双语详情检视台');
    expect(within(inspector).getByText('ORIGINAL ENGLISH TITLE')).toBeTruthy();
    expect(
      within(inspector).getByText(/Zero-config microVM sandbox for autonomous coding agents/),
    ).toBeTruthy();
    expect(within(inspector).getByText(/原生热度/)).toBeTruthy();
    expect(within(inspector).getByText(/多源共现与原始遥测/)).toBeTruthy();
    expect(inspector.querySelector('.vb-score-bar-track')).toBeNull();
    expect(within(inspector).queryByText(/JOMO 飙升分/)).toBeNull();

    const directLink = within(inspector).getByRole('link', { name: /原文直达/ }) as HTMLAnchorElement;
    expect(directLink.href).toBe('https://github.com/anthropics/claude-agent-sandbox');
    expect(directLink.target).toBe('_blank');
  });

  it('supports dual-hotspot row selection and ArrowDown / ArrowUp keyboard switching across grouped website blocks in right inspector', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);

    const inspector = screen.getByLabelText('双语详情检视台');
    const rows = document.querySelectorAll('.vb-list-row');
    expect(rows.length).toBe(5);

    // Title link inside row opens in new tab; zero synthetic score pill column
    const firstTitleLink = rows[0]?.querySelector('a.vb-row-title-link') as HTMLAnchorElement;
    expect(firstTitleLink).toBeTruthy();
    expect(firstTitleLink.target).toBe('_blank');
    expect(firstTitleLink.rel).toContain('noopener');
    expect(rows[0]?.querySelector('.vb-list-score')).toBeNull();
    expect(rows[0]?.querySelector('.score-pill')).toBeNull();

    // Clicking whitespace of second row switches right inspector
    fireEvent.click(rows[1]!);
    expect(within(inspector).getByText(/FlashMLA v3/)).toBeTruthy();
    expect(
      within(inspector).getByText(/Open-source FP8 sparse attention CUDA kernels/),
    ).toBeTruthy();

    // Keyboard ArrowDown moves selection to third row (repo:ggml-org/llama.cpp by native delta_month)
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(
      within(inspector).getByText(/LLM inference in C\/C\+\+ with native multimodal/),
    ).toBeTruthy();

    // Another ArrowDown crosses seamlessly into the next website block (GitHub AI Search -> open-webui-agent)
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(within(inspector).getByText(/Local-first multimodal agent workspace/)).toBeTruthy();

    // Keyboard ArrowUp moves selection back to llama.cpp, then FlashMLA v3
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    expect(
      within(inspector).getByText(/LLM inference in C\/C\+\+ with native multimodal/),
    ).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    expect(within(inspector).getByText(/FlashMLA v3/)).toBeTruthy();
  });

  it('switches Sections purely in-page via horizontal top nav with active indicator and zero section-level external jump links', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    const discoverBtn = topNav.querySelector('[data-section-id="discover"]') as HTMLButtonElement;
    const papersBtn = topNav.querySelector('[data-section-id="papers"]') as HTMLButtonElement;
    const modelsBtn = topNav.querySelector('[data-section-id="models-benchmarks"]') as HTMLButtonElement;

    // Default 发现 view renders per-website multi-column cards (zero mixed flat rows)
    expect(document.querySelector('.discover-grid')).toBeTruthy();
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(0);

    // Clicking 前沿论文 tab switches in-page, updates active indicator, and renders zero section jump strip
    fireEvent.click(papersBtn);
    expect(papersBtn.classList.contains('is-active')).toBe(true);
    expect(papersBtn.getAttribute('aria-current')).toBe('page');
    expect(discoverBtn.classList.contains('is-active')).toBe(false);
    expect(document.querySelector('.vb-source-strip')).toBeNull();

    const filteredRows = document.querySelectorAll('.vb-list-row');
    expect(filteredRows).toHaveLength(3);
    expect(filteredRows[0]?.textContent).toContain('面向百万上下文推理');

    // Switching to 大模型评测 keeps external links strictly inside Signal items & inspector
    fireEvent.click(modelsBtn);
    expect(modelsBtn.classList.contains('is-active')).toBe(true);
    expect(document.querySelector('.vb-source-strip')).toBeNull();
    const externalLinks = [...document.querySelectorAll('a[target="_blank"]')];
    expect(externalLinks.length).toBeGreaterThan(0);
    for (const link of externalLinks) {
      expect(
        link.closest('.vb-list-row, .vb-inspector, .pkg-row'),
        `Unexpected external link outside Signal/Inspector/Package: ${link.getAttribute('href')}`,
      ).toBeTruthy();
    }

    // Clicking brand JOMO returns to 发现 overview grid in-page
    const brandLink = document.querySelector('a.brand') as HTMLAnchorElement;
    fireEvent.click(brandLink);
    expect(discoverBtn.classList.contains('is-active')).toBe(true);
    expect(document.querySelector('.discover-grid')).toBeTruthy();
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(0);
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

  it('renders monthly-only navigation with zero Daily Edition tab, 本月增长榜 tab, or cooldown banner', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    expect(within(topNav).getByRole('button', { name: '发现' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '本月增长榜' })).toBeNull();
    expect(screen.queryByRole('button', { name: '今日新增' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('moves date tabs (本月 / 上月 / 归档) inside all 8 Sections with zero global/dropdown period switcher, resets to 本月 on Section switch, and skips fetching empty 上月 with earliest-month hint', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Index where open-source has 2026-12 & 2026-11, while papers only started in 2026-12
    const partialHistoryIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!,
        {
          ...SAMPLE_INDEX.months[1]!,
          section_counts: {
            'open-source': 1,
            'agent-ecosystem': 1,
            papers: 0,
            'package-pulse': 0,
          },
        },
      ],
    };

    render(
      <Workbench
        initialIndex={partialHistoryIndex}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // 1. Zero global period switcher in topbar or 发现 overview, and zero legacy <select> dropdown
    const header = document.querySelector('header.topbar') as HTMLElement;
    expect(within(header).queryByLabelText('周期切换')).toBeNull();
    expect(within(header).queryByLabelText('栏目日期切换')).toBeNull();
    expect(screen.queryByLabelText('选择历史自然月')).toBeNull();
    expect(document.querySelector('select.period-select')).toBeNull();
    expect(screen.queryByLabelText('栏目日期切换')).toBeNull();

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });

    // 2. Enter 开源飙升 -> renders 3 concise per-Section date tabs: 本月 (2026-12), 上月 (2026-11), 归档
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    const dateTabs = screen.getByLabelText('栏目日期切换');
    const tabBtns = [...dateTabs.querySelectorAll<HTMLButtonElement>('button[data-date-tab]')];
    expect(tabBtns.map((b) => b.getAttribute('data-date-tab'))).toEqual([
      'current',
      'previous',
      'archive',
    ]);
    expect(tabBtns.map((b) => b.textContent?.trim())).toEqual([
      '本月 (2026-12)',
      '上月 (2026-11)',
      '归档',
    ]);
    expect(tabBtns[0]?.getAttribute('aria-pressed')).toBe('true');

    // 3. Click 上月 (2026-11) on open-source -> fetches 2026-11.json once and renders frozen banner + 2026-11 open-source signal
    fireEvent.click(tabBtns[1]!);
    await waitFor(() => {
      expect(screen.getByText(/已冻结只读归档/)).toBeTruthy();
    });
    const editionFetches = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => !url.includes('/api/vip/me'));
    expect(editionFetches).toEqual(['/jomo-ai/editions/monthly/2026-11.json']);
    expect(screen.getAllByText(/MCP TypeScript SDK/).length).toBeGreaterThan(0);

    // 4. Switch from 开源飙升 (on 上月) to 前沿论文 -> date tab MUST reset back to 本月 (2026-12)
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);
    const papersDateTabs = screen.getByLabelText('栏目日期切换');
    const papersCurrentBtn = papersDateTabs.querySelector(
      'button[data-date-tab="current"]',
    ) as HTMLButtonElement;
    const papersPrevBtn = papersDateTabs.querySelector(
      'button[data-date-tab="previous"]',
    ) as HTMLButtonElement;
    expect(papersCurrentBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/已冻结只读归档/)).toBeNull();
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(3);

    // 5. Click 上月 (2026-11) on 前沿论文 (section_counts.papers === 0) -> ZERO extra fetch calls & clear earliest-month empty state
    const fetchCountBefore = fetchMock.mock.calls.length;
    fireEvent.click(papersPrevBtn);
    expect(papersPrevBtn.getAttribute('aria-pressed')).toBe('true');
    expect(fetchMock.mock.calls.length).toBe(fetchCountBefore);
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(0);
    expect(screen.getByText(/本栏自 2026-12 起开始收录，2026-11 暂无历史记录/)).toBeTruthy();

    // 6. Verify all 9 Sections (including 风向标) expose the 3 per-Section date tabs
    for (const sec of SECTIONS) {
      fireEvent.click(topNav.querySelector(`[data-section-id="${sec.id}"]`) as HTMLElement);
      const secTabs = screen.getByLabelText('栏目日期切换');
      const secBtns = [...secTabs.querySelectorAll<HTMLButtonElement>('button[data-date-tab]')];
      expect(secBtns.map((b) => b.getAttribute('data-date-tab'))).toEqual([
        'current',
        'previous',
        'archive',
      ]);
      expect(secBtns[0]?.getAttribute('aria-pressed')).toBe('true');
    }
  });

  it('jumps across sections when clicking related_ids in right bilingual inspector and renders native telemetry baseline interval & appearances', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    // Filter to papers section -> selects paper:2612.04192
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);

    const inspector = screen.getByLabelText('双语详情检视台');
    expect(within(inspector).getByText(/原生热度/)).toBeTruthy();
    expect(within(inspector).getByText(/0 → 286▲/)).toBeTruthy();

    // Click related repo (repo:deepseek-ai/flash-mla-v3) inside inspector
    const relatedBtn = within(inspector).getByRole('button', {
      name: /FlashMLA v3/,
    });
    fireEvent.click(relatedBtn);

    // Inspector switches to FlashMLA v3 and activates its section (开源飙升)
    expect(
      within(inspector).getByText(/Open-source FP8 sparse attention CUDA kernels/),
    ).toBeTruthy();
    expect(within(inspector).getByText(/0 → 8,940★/)).toBeTruthy();
    expect(
      topNav.querySelector('[data-section-id="open-source"]')?.classList.contains('is-active'),
    ).toBe(true);
  });

  it('auto-collapses right inspector and expands full-width PyPI + npm dual-column table when clicking 风向标, with every row opening package page in a new tab', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    const mainShell = document.querySelector('main.vb-shell') as HTMLElement;

    // Entering a signal Section uses the two-column shell with permanent right bilingual inspector
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    expect(mainShell.classList.contains('vb-shell--wide')).toBe(false);
    expect(screen.getByLabelText('双语详情检视台')).toBeTruthy();

    // Click horizontal nav 风向标 (package-pulse)
    const pkgTab = topNav.querySelector('[data-section-id="package-pulse"]') as HTMLElement;
    expect(pkgTab).toBeTruthy();
    expect(pkgTab.textContent?.trim()).toBe('风向标');
    fireEvent.click(pkgTab);

    // Right inspector automatically hides & shell switches to wide mode (zero source strip)
    expect(mainShell.classList.contains('vb-shell--wide')).toBe(true);
    expect(screen.queryByLabelText('双语详情检视台')).toBeNull();
    expect(document.querySelector('.vb-source-strip')).toBeNull();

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

    // Switching back to 开源飙升 restores the two-column sticky right bilingual inspector
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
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

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);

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

  it('renders collapsible 20-Tag filter bar (default Top 8 + expand all 20) and combines seamlessly with website blocks and Section switches', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);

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

    // Tag filtering in open-source: "推理优化" matches flash-mla-v3 and llama.cpp
    fireEvent.click(within(tagBar).getByRole('button', { name: '推理优化' }));
    const osTagRows = [...document.querySelectorAll('.vb-list-row')];
    expect(osTagRows.map((r) => r.getAttribute('data-signal-id'))).toEqual([
      'repo:deepseek-ai/flash-mla-v3',
      'repo:ggml-org/llama.cpp',
    ]);

    // Combine with papers Section -> narrows to paper:2612.04192 with "推理优化"
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);
    const combinedRows = [...document.querySelectorAll('.vb-list-row')];
    expect(combinedRows).toHaveLength(1);
    expect(combinedRows[0]?.getAttribute('data-signal-id')).toBe('paper:2612.04192');

    // Reset Tag filter via "全部" -> shows all 3 papers in 前沿论文
    fireEvent.click(within(screen.getByLabelText('受控主题标签筛选')).getByRole('button', { name: '全部' }));
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(3);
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

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);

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
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);

    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const searchDialog = screen.getByRole('dialog', { name: '全局检索' });
    const input = within(searchDialog).getByRole('searchbox') as HTMLInputElement;

    // Match by source name ("AlphaXiv")
    fireEvent.input(input, { target: { value: 'AlphaXiv' } });
    expect(within(searchDialog).getByText(/面向百万上下文推理/)).toBeTruthy();

    // Match by summary_zh ("宿主机越权风险")
    fireEvent.input(input, { target: { value: '宿主机越权风险' } });
    expect(within(searchDialog).getByText(/零配置轻量级 Coding Agent 微虚拟机沙盒/)).toBeTruthy();

    // Match by Tag ("推理优化") -> multiple hits (flash-mla-v3, paper:2612.04192, llama.cpp)
    fireEvent.input(input, { target: { value: '推理优化' } });
    const hits = searchDialog.querySelectorAll('[data-search-hit-id]');
    expect(hits.length).toBeGreaterThanOrEqual(3);

    // Match by title_en ("Effective Context Engineering")
    fireEvent.input(input, { target: { value: 'Effective Context Engineering' } });
    expect(within(searchDialog).getByText(/Anthropic 工程实践/)).toBeTruthy();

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

  it('reorders signals within website blocks and single-source views by 原生增量 / 当前总量 / 最新发布, defaults event sources to 最新发布, and keeps zero section-level external jump strips', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);

    const getGhTrendingIds = () => {
      const ghBlock = document.querySelector(
        '.vb-source-group[data-source-group="github_trending"]',
      ) as HTMLElement;
      return [...ghBlock.querySelectorAll('.vb-list-row')].map((el) =>
        el.getAttribute('data-signal-id'),
      );
    };

    // 1. Default sort in metric Section: 原生增量 (delta_month desc: 11420 > 8940 > 5740)
    const sortGroup = screen.getByRole('group', { name: '排序方式' });
    const deltaBtn = within(sortGroup).getByRole('button', { name: '原生增量' });
    const totalBtn = within(sortGroup).getByRole('button', { name: '当前总量' });
    const recentBtn = within(sortGroup).getByRole('button', { name: '最新发布' });
    expect(within(sortGroup).queryByRole('button', { name: 'JOMO 分' })).toBeNull();

    expect(deltaBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getGhTrendingIds()).toEqual([
      'repo:anthropics/claude-agent-sandbox',
      'repo:deepseek-ai/flash-mla-v3',
      'repo:ggml-org/llama.cpp',
    ]);

    // 2. Sort by 当前总量 within GitHub Trending block (current desc: llama.cpp 94860 > claude-agent-sandbox 11420 > flash-mla-v3 8940)
    fireEvent.click(totalBtn);
    expect(totalBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getGhTrendingIds()).toEqual([
      'repo:ggml-org/llama.cpp',
      'repo:anthropics/claude-agent-sandbox',
      'repo:deepseek-ai/flash-mla-v3',
    ]);

    // 3. Sort by 最新发布 within GitHub Trending block (published_at desc: flash-mla-v3 12-06 > claude-agent-sandbox 12-03 > llama.cpp 2023)
    fireEvent.click(recentBtn);
    expect(recentBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getGhTrendingIds()).toEqual([
      'repo:deepseek-ai/flash-mla-v3',
      'repo:anthropics/claude-agent-sandbox',
      'repo:ggml-org/llama.cpp',
    ]);

    // 4. Event-type Section (YouTube / 博客) automatically defaults to 最新发布
    fireEvent.click(topNav.querySelector('[data-section-id="creators-labs"]') as HTMLElement);
    const creatorsSortGroup = screen.getByRole('group', { name: '排序方式' });
    expect(
      within(creatorsSortGroup).getByRole('button', { name: '最新发布' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      [...document.querySelectorAll('.vb-list-row')].map((el) =>
        el.getAttribute('data-signal-id'),
      ),
    ).toEqual(['post:https://www.anthropic.com/engineering/effective-context-engineering']);

    // 5. Event-type Source pill (SWE-bench inside 大模型评测) also defaults to 最新发布; zero section-level jump strips
    fireEvent.click(topNav.querySelector('[data-section-id="models-benchmarks"]') as HTMLElement);
    expect(document.querySelector('.vb-source-strip')).toBeNull();
    expect(document.body.textContent).not.toContain('本栏数据源直达');
    const mbSources = screen.getByLabelText('来源网站筛选');
    fireEvent.click(mbSources.querySelector('[data-source-id="bench_swebench"]') as HTMLElement);
    expect(
      within(screen.getByRole('group', { name: '排序方式' }))
        .getByRole('button', { name: '最新发布' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(topNav.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    expect(document.querySelector('.vb-source-strip')).toBeNull();
    expect(document.body.textContent).not.toContain('本栏数据源直达');
  });

  it('controls slide-over bilingual drawer open/close (row whitespace, backdrop, close button, Escape) and closes drawer when switching horizontal top nav tabs', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);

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
    expect(within(inspector).getByText(/LLM inference in C\/C\+\+ with native multimodal/)).toBeTruthy();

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

    // 5. Redundant mobile strip is gone; single horizontal top nav handles Section switching and closes drawer
    expect(screen.queryByRole('navigation', { name: '移动端栏目切换' })).toBeNull();

    fireEvent.click(rows[0]!);
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    fireEvent.click(within(topNav).getByRole('button', { name: '前沿论文' }));
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(3);

    // Switch to 风向标 -> hides right bilingual inspector & expands PyPI/npm dual table
    fireEvent.click(within(topNav).getByRole('button', { name: '风向标' }));
    expect(screen.queryByLabelText('双语详情检视台')).toBeNull();
    expect(document.querySelector('.vb-shell--wide')).toBeTruthy();
    expect(screen.getByText('PYPI CORE PACKAGES')).toBeTruthy();
    expect(screen.getByText('NPM CORE PACKAGES')).toBeTruthy();
  });

  it('follows prefers-color-scheme on first visit (defaulting to light when unspecified), respects localStorage override, and renders zero footer', () => {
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
    expect(screen.queryByRole('contentinfo')).toBeNull();
    expect(document.querySelector('footer')).toBeNull();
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

  it('renders transparent source health KPI (#3) and status dot exclusively on the last tab (风向标) for healthy vs degraded sources', () => {
    // 1. All healthy sources — absent on 发现 & 开源飙升, present only on 风向标 (last tab)
    const healthyView = render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );
    expect(document.querySelectorAll('.kpi-card')).toHaveLength(0);
    const healthyNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(healthyNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    expect(document.querySelectorAll('.kpi-card')).toHaveLength(0);

    fireEvent.click(healthyNav.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    const healthyKpis = document.querySelectorAll('.kpi-card');
    expect(healthyKpis).toHaveLength(4);
    expect(healthyKpis[2]?.textContent).toContain('4 / 4');
    expect(healthyKpis[2]?.textContent).toContain('全部启用源健康');
    const okDot = healthyKpis[2]?.querySelector('.dot') as HTMLElement;
    expect(okDot).toBeTruthy();
    expect(okDot.classList.contains('dot--warn')).toBe(false);
    healthyView.unmount();

    // 2. Partial source failure reflected via health_summary -> warns with dot--warn on 风向标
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
    const degradedNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(degradedNav.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    const degradedKpis = document.querySelectorAll('.kpi-card');
    expect(degradedKpis).toHaveLength(4);
    expect(degradedKpis[2]?.textContent).toContain('3 / 4');
    expect(degradedKpis[2]?.textContent).toContain('部分源异常已隔离');
    const warnDot = degradedKpis[2]?.querySelector('.dot') as HTMLElement;
    expect(warnDot).toBeTruthy();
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

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });

    // 1. Co-occurrence badges in open-source: "HN +684" points to HN URL; fallback "Lobste.rs +52" falls back to sig.url
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    const firstRow = document.querySelector(
      '.vb-list-row[data-signal-id="repo:anthropics/claude-agent-sandbox"]',
    ) as HTMLElement;
    const hnBadge = within(firstRow).getByRole('link', { name: /HN \+684/ }) as HTMLAnchorElement;
    expect(hnBadge.href).toBe('https://news.ycombinator.com/item?id=491021');
    const lobstersBadge = within(firstRow).getByRole('link', {
      name: /Lobste\.rs \+52/,
    }) as HTMLAnchorElement;
    expect(lobstersBadge.href).toBe('https://github.com/anthropics/claude-agent-sandbox');

    // 2. In papers: co-occurrence badge on paper:2612.04192 ("AlphaXiv +194") opens AlphaXiv URL without opening drawer
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);
    const inspector = screen.getByLabelText('双语详情检视台');
    const paperRow = document.querySelector(
      '.vb-list-row[data-signal-id="paper:2612.04192"]',
    ) as HTMLElement;
    const alphaxivBadge = within(paperRow).getByRole('link', {
      name: /AlphaXiv \+194/,
    }) as HTMLAnchorElement;
    expect(alphaxivBadge.href).toBe('https://www.alphaxiv.org/abs/2612.04192');
    expect(alphaxivBadge.target).toBe('_blank');
    expect(alphaxivBadge.rel).toContain('noopener');

    fireEvent.click(alphaxivBadge);
    expect(within(inspector).getByText(/Native Sparse Decoding/)).toBeTruthy();
    expect(inspector.classList.contains('is-drawer-open')).toBe(false);

    // 3. Activate a Tag ("架构与算法") that matches paper:2612.04192 but NOT its related repo FlashMLA v3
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

  it('shows empty states for empty package-pulse, uses edition stats for historical archive KPI #3, and handles root basePath="/" cleanly', async () => {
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

    // Brand link & KPI #4 must have zero double slashes under basePath="/"
    const brandLink = document.querySelector('a.brand') as HTMLAnchorElement;
    expect(brandLink.getAttribute('href')).toBe('/');
    expect(document.body.textContent).not.toContain('//editions/');

    // Empty packages renders clean empty states when switching to 风向标
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(within(topNav).getByRole('button', { name: '风向标' }));
    expect(screen.getByText('暂无 PyPI 统计数据')).toBeTruthy();
    expect(screen.getByText('暂无 npm 统计数据')).toBeTruthy();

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

  it('renders 发现 overview as multi-column per-website Top 5 cards (zero cross-platform mixed list), drills down to target Section & Source pill on card title / 查看全部 click, and opens bilingual inspector on item click', () => {
    const extraGithubSignals = Array.from({ length: 4 }, (_, i) => ({
      ...SAMPLE_MONTHLY.signals[0]!,
      id: `repo:extra/proj-${i + 1}`,
      title_en: `extra/proj-${i + 1} — Extra trending AI repo #${i + 1}`,
      title_zh: `额外开源项目 #${i + 1}`,
      primary_metric: {
        ...SAMPLE_MONTHLY.signals[0]!.primary_metric,
        current: 4000 - i * 500,
        delta_month: 4000 - i * 500,
      },
      sources: {
        github_trending: {
          label: 'GitHub Trending',
          value: `${4000 - i * 500}★`,
          delta: `+${4000 - i * 500}★`,
          url: `https://github.com/extra/proj-${i + 1}`,
          raw_value: 4000 - i * 500,
          raw_delta: 4000 - i * 500,
        },
      },
      co_sources: [],
      related_ids: [],
    }));

    const richEdition: Edition = {
      ...SAMPLE_MONTHLY,
      signals: [...SAMPLE_MONTHLY.signals, ...extraGithubSignals],
    };

    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={richEdition}
        basePath="/jomo-ai"
      />,
    );

    // 1. Default landing view is minimalist dsh.so 发现: centered search Hero + frameless 3-col per-website grid (zero KPI cards, zero mixed flat list)
    const discoverGrid = document.querySelector('.discover-grid') as HTMLElement;
    expect(discoverGrid).toBeTruthy();
    expect(document.querySelector('.dsh-hero')).toBeTruthy();
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(0);
    expect(document.querySelectorAll('.kpi-card')).toHaveLength(0);

    // 2. GitHub Trending column caps at strictly Top 5 ranked by real Native Metric
    const ghCol = discoverGrid.querySelector(
      '.discover-col[data-discover-section="open-source"][data-discover-source="github_trending"]',
    ) as HTMLElement;
    expect(ghCol).toBeTruthy();
    const ghItems = [...ghCol.querySelectorAll('.discover-item')];
    expect(ghItems).toHaveLength(5);
    expect(ghItems.map((el) => el.getAttribute('data-signal-id'))).toEqual([
      'repo:anthropics/claude-agent-sandbox',
      'repo:deepseek-ai/flash-mla-v3',
      'repo:ggml-org/llama.cpp',
      'repo:extra/proj-1',
      'repo:extra/proj-2',
    ]);

    // AlphaXiv column ranks all AlphaXiv signals by their AlphaXiv metric (260 > 194 > 140)
    const alphaxivCol = discoverGrid.querySelector(
      '.discover-col[data-discover-section="papers"][data-discover-source="alphaxiv"]',
    ) as HTMLElement;
    expect(alphaxivCol).toBeTruthy();
    const alphaxivItems = [...alphaxivCol.querySelectorAll('.discover-item')];
    expect(alphaxivItems.map((el) => el.getAttribute('data-signal-id'))).toEqual([
      'paper:2612.05510',
      'paper:2612.04192',
      'paper:2612.06104',
    ]);
    expect(alphaxivItems[1]?.textContent).toContain('194 votes');

    // 3. Clicking any item in a Discover column opens bilingual detail inspection drawer
    fireEvent.click(alphaxivItems[1]!);
    const inspector = screen.getByLabelText('双语详情检视台');
    expect(inspector.classList.contains('is-drawer-open')).toBe(true);
    expect(within(inspector).getByText(/Native Sparse Decoding/)).toBeTruthy();

    // 4. Clicking column title jumps directly into target Section & selects that website's Source pill
    const alphaxivTitleBtn = alphaxivCol.querySelector('.discover-col-title') as HTMLButtonElement;
    fireEvent.click(alphaxivTitleBtn);

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    expect(
      topNav.querySelector('[data-section-id="papers"]')?.classList.contains('is-active'),
    ).toBe(true);
    const sourceBar = screen.getByLabelText('来源网站筛选');
    const alphaxivPill = sourceBar.querySelector('[data-source-id="alphaxiv"]') as HTMLButtonElement;
    expect(alphaxivPill.classList.contains('is-active')).toBe(true);

    // 5. Return to 发现 and click "全部 N →" on GitHub Trending column -> enters open-source + github_trending pill (and curated grid caps cleanly at 9 columns)
    fireEvent.click(topNav.querySelector('[data-section-id="discover"]') as HTMLElement);
    expect(document.querySelectorAll('.discover-col').length).toBeLessThanOrEqual(9);
    const ghTrendingCol = document.querySelector(
      '.discover-col[data-discover-section="open-source"][data-discover-source="github_trending"]',
    ) as HTMLElement;
    expect(ghTrendingCol).toBeTruthy();
    fireEvent.click(ghTrendingCol.querySelector('.discover-col-more') as HTMLButtonElement);

    expect(
      topNav.querySelector('[data-section-id="open-source"]')?.classList.contains('is-active'),
    ).toBe(true);
    const osSourceBar = screen.getByLabelText('来源网站筛选');
    expect(
      osSourceBar.querySelector('[data-source-id="github_trending"]')?.classList.contains('is-active'),
    ).toBe(true);

    // 6. Return to 发现: Hero search submits into global SearchModal, and quick Tag pill jumps with active Tag
    fireEvent.click(topNav.querySelector('[data-section-id="discover"]') as HTMLElement);
    const heroInput = screen.getByLabelText('在发现页搜索 AI 动态') as HTMLInputElement;
    fireEvent.input(heroInput, { target: { value: 'flash-mla' } });
    fireEvent.submit(heroInput.closest('form')!);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    const quickTags = screen.getByLabelText('快捷主题方向');
    fireEvent.click(within(quickTags).getByRole('button', { name: 'Agent' }));
    expect(
      topNav.querySelector('[data-section-id="open-source"]')?.classList.contains('is-active'),
    ).toBe(true);
    const tagBar = screen.getByLabelText('受控主题标签筛选');
    expect(
      tagBar.querySelector('button[data-tag-value="Agent"]')?.classList.contains('is-active'),
    ).toBe(true);
  });

  it('renders per-Section website Source pills starting with 全部网站（分块）, groups signals into zero-duplicate website blocks by primary Source, and excludes cross-Section community badges from pills', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);

    // 1. Source filter pills: starts with 全部网站（分块） + only open-source websites with data (no Hacker News!)
    const sourceBar = screen.getByLabelText('来源网站筛选');
    const pills = [...sourceBar.querySelectorAll<HTMLButtonElement>('button[data-source-id]')];
    expect(pills.map((p) => p.getAttribute('data-source-id'))).toEqual([
      'all',
      'github_trending',
      'github_search',
      'github_archive',
    ]);
    expect(pills[0]?.textContent).toContain('全部网站（分块）');
    expect(pills[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(sourceBar.querySelector('[data-source-id="hacker_news"]')).toBeNull();

    // 2. Default grouped view renders 3 separate website blocks with headers + counts and ZERO on-screen duplicates
    const groups = [...document.querySelectorAll<HTMLElement>('.vb-source-group')];
    expect(groups.map((g) => g.getAttribute('data-source-group'))).toEqual([
      'github_trending',
      'github_search',
      'github_archive',
    ]);
    expect(groups[0]?.querySelector('.vb-source-group-head')?.textContent).toContain(
      'GitHub Trending',
    );
    expect(groups[0]?.querySelector('.vb-source-group-head')?.textContent).toContain('3 条');
    expect(groups[1]?.querySelector('.vb-source-group-head')?.textContent).toContain(
      'GitHub AI Search',
    );
    expect(groups[1]?.querySelector('.vb-source-group-head')?.textContent).toContain('1 条');
    expect(groups[2]?.querySelector('.vb-source-group-head')?.textContent).toContain(
      'GitHub 历史归档',
    );

    const allRowIds = [...document.querySelectorAll('.vb-list-row')].map((el) =>
      el.getAttribute('data-signal-id'),
    );
    expect(new Set(allRowIds).size).toBe(allRowIds.length);
    expect(allRowIds).toHaveLength(5);

    // 3. Clicking "仅看此站 →" inside a website block switches cleanly to that single website view
    fireEvent.click(within(groups[0]!).getByRole('button', { name: /仅看此站/ }));
    expect(document.querySelectorAll('.vb-source-group')).toHaveLength(0);
    expect(
      document.querySelector('.vb-single-source-list')?.getAttribute('data-active-source'),
    ).toBe('github_trending');
    expect(document.querySelectorAll('.vb-list-row')).toHaveLength(3);
  });

  it('recalls cross-source co-occurring signals when selecting a single website pill and switches both displayed metric and sort key to that website Native Metric', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);

    // 1. Default grouped view in 前沿论文: 2 blocks (HF Daily Papers: 1, AlphaXiv: 2), zero duplicates
    const paperGroups = [...document.querySelectorAll<HTMLElement>('.vb-source-group')];
    expect(paperGroups.map((g) => g.getAttribute('data-source-group'))).toEqual([
      'hf_daily_papers',
      'alphaxiv',
    ]);
    expect(paperGroups[0]?.querySelectorAll('.vb-list-row')).toHaveLength(1);
    expect(paperGroups[1]?.querySelectorAll('.vb-list-row')).toHaveLength(2);

    // 2. Select AlphaXiv pill -> recalls paper:2612.04192 (primary HF Daily Papers) alongside the 2 primary AlphaXiv papers
    const sourceBar = screen.getByLabelText('来源网站筛选');
    fireEvent.click(sourceBar.querySelector('[data-source-id="alphaxiv"]') as HTMLElement);

    const alphaxivRows = [...document.querySelectorAll<HTMLElement>('.vb-list-row')];
    // Strict AlphaXiv metric sort: 260 votes > 194 votes > 140 votes (NOT HF's 286▲!)
    expect(alphaxivRows.map((r) => r.getAttribute('data-signal-id'))).toEqual([
      'paper:2612.05510',
      'paper:2612.04192',
      'paper:2612.06104',
    ]);

    // Recalled row displays AlphaXiv metric (+194 votes), NOT HF's +286▲, and links back to AlphaXiv + co-occurrence badge
    const recalledPaperRow = alphaxivRows[1]!;
    expect(recalledPaperRow.querySelector('.vb-row-metric')?.textContent).toContain('+194 votes');
    expect(recalledPaperRow.querySelector('.vb-row-metric')?.textContent).not.toContain('286▲');
    expect(recalledPaperRow.textContent).toContain('共现 · HF Daily Papers');

    // Selecting the recalled paper shows its AlphaXiv metric in right bilingual inspector while keeping full multi-source telemetry
    fireEvent.click(recalledPaperRow);
    const inspector = screen.getByLabelText('双语详情检视台');
    const metricBox = inspector.querySelector('.vb-metric-box') as HTMLElement;
    expect(metricBox.textContent).toContain('AlphaXiv');
    expect(metricBox.textContent).toContain('+194 votes');
    expect(within(inspector).getByText('HF Daily Papers')).toBeTruthy();
    expect(within(inspector).getByText(/\+?286▲/)).toBeTruthy();

    // 3. Select HF Daily Papers pill -> recalls paper:2612.05510 (primary AlphaXiv) with its HF metric (+120▲)
    fireEvent.click(sourceBar.querySelector('[data-source-id="hf_daily_papers"]') as HTMLElement);
    const hfRows = [...document.querySelectorAll<HTMLElement>('.vb-list-row')];
    expect(hfRows.map((r) => r.getAttribute('data-signal-id'))).toEqual([
      'paper:2612.04192',
      'paper:2612.05510',
    ]);
    expect(hfRows[1]?.querySelector('.vb-row-metric')?.textContent).toContain('+120▲');

    // 4. Cross-source recall in 大模型评测: HuggingFace Models pill recalls model:ms:deepseek-ai/DeepSeek-V4.1-Flash-1214
    fireEvent.click(topNav.querySelector('[data-section-id="models-benchmarks"]') as HTMLElement);
    const mbSourceBar = screen.getByLabelText('来源网站筛选');
    // Switching Section resets activeSourceId back to 全部网站（分块）
    expect(
      mbSourceBar.querySelector('[data-source-id="all"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(mbSourceBar.querySelector('[data-source-id="huggingface_models"]') as HTMLElement);
    const hfModelRows = [...document.querySelectorAll<HTMLElement>('.vb-list-row')];
    expect(hfModelRows).toHaveLength(1);
    expect(hfModelRows[0]?.getAttribute('data-signal-id')).toBe(
      'model:ms:deepseek-ai/DeepSeek-V4.1-Flash-1214',
    );
    expect(hfModelRows[0]?.querySelector('.vb-row-metric')?.textContent).toContain('+3,368♥');
  });

  it('honestly presents all four delta_kind formats (monthly, observed_diff, total_only with appearances, event) without fabricating deltas', () => {
    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    const inspector = screen.getByLabelText('双语详情检视台');

    // 1. monthly: +11,420★ and 0 → 11,420★
    const monthlyRow = document.querySelector(
      '.vb-list-row[data-signal-id="repo:anthropics/claude-agent-sandbox"]',
    ) as HTMLElement;
    expect(monthlyRow.querySelector('.vb-row-metric')?.textContent).toContain('+11,420★');
    expect(monthlyRow.querySelector('.vb-row-metric')?.textContent).toContain('0 → 11,420★');

    // 2. observed_diff: +1,450★ and 区间差分 · 上榜 4 天
    const observedRow = document.querySelector(
      '.vb-list-row[data-signal-id="repo:open-webui/open-webui-agent"]',
    ) as HTMLElement;
    expect(observedRow.querySelector('.vb-row-metric')?.textContent).toContain('+1,450★');
    expect(observedRow.querySelector('.vb-row-metric')?.textContent).toContain('区间差分 · 上榜 4 天');
    fireEvent.click(observedRow);
    expect(within(inspector).getByText(/观测区间差分/)).toBeTruthy();
    expect(within(inspector).getByText(/12,100 → 13,550★/)).toBeTruthy();

    // 3. total_only: 72,100★ and 上榜 1 天 (NEVER +0★ or fake delta!)
    const totalOnlyRow = document.querySelector(
      '.vb-list-row[data-signal-id="repo:langchain-ai/deep-agents-legacy"]',
    ) as HTMLElement;
    const totalOnlyMetric = totalOnlyRow.querySelector('.vb-row-metric') as HTMLElement;
    expect(totalOnlyMetric.textContent).toContain('72,100★');
    expect(totalOnlyMetric.textContent).toContain('上榜 1 天');
    expect(totalOnlyMetric.textContent).not.toContain('+0');
    expect(totalOnlyMetric.textContent).not.toContain('+72,100');
    fireEvent.click(totalOnlyRow);
    expect(within(inspector).getByText(/观测总量（未编造增量）/)).toBeTruthy();
    expect(within(inspector).getByText(/历史观测记录 · 上榜 1 天/)).toBeTruthy();

    // 4. event: editorial badge + publish date (官方工程 + 2026-12-11)
    fireEvent.click(topNav.querySelector('[data-section-id="creators-labs"]') as HTMLElement);
    const postRow = document.querySelector(
      '.vb-list-row[data-signal-id="post:https://www.anthropic.com/engineering/effective-context-engineering"]',
    ) as HTMLElement;
    expect(postRow.querySelector('.vb-row-metric')?.textContent).toContain('官方工程');
    expect(postRow.querySelector('.vb-row-metric')?.textContent).toContain('2026-12-11');
  });

  it('fetches only uncached non-empty months in parallel for 归档, renders a continuous descending vertical list with top anchor bar while skipping missing months, reuses in-memory cache with zero duplicate fetches, and shows starting-month notice without fetches when no earlier history exists', async () => {
    const octEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-10',
      generated_at: '2026-11-01T06:20:00+08:00',
      signals: [
        {
          ...SAMPLE_FROZEN_MONTHLY.signals[1]!,
          id: 'repo:oct-lab/agent-router',
          title_en: 'oct-lab/agent-router — Deterministic LLM router',
          title_zh: 'Agent Router：确定性多模型路由引擎',
          summary_zh: '2026-10 开源飙升代表项目。',
          tags: ['Agent', '推理优化'],
          published_at: '2026-10-12T00:00:00Z',
          primary_metric: {
            ...SAMPLE_FROZEN_MONTHLY.signals[1]!.primary_metric,
            source: 'GitHub 历史归档',
            source_id: 'github_archive',
            baseline: 1000,
            current: 4600,
            delta_month: 3600,
            delta_kind: 'observed_diff',
            appearances: 5,
          },
          sources: {
            github_archive: {
              label: 'GitHub 历史归档',
              value: '4,600★',
              delta: '+3,600★',
              url: 'https://github.com/oct-lab/agent-router',
              raw_value: 4600,
              raw_delta: 3600,
            },
          },
        },
      ],
    };

    const augEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-08',
      generated_at: '2026-09-01T06:20:00+08:00',
      signals: [
        {
          ...SAMPLE_FROZEN_MONTHLY.signals[1]!,
          id: 'repo:aug-lab/sparse-kv',
          title_en: 'aug-lab/sparse-kv — Sparse KV cache engine',
          title_zh: 'Sparse KV：超长上下文稀疏 KV 缓存引擎',
          summary_zh: '2026-08 开源飙升代表项目。',
          tags: ['长上下文', '推理优化'],
          published_at: '2026-08-19T00:00:00Z',
          primary_metric: {
            ...SAMPLE_FROZEN_MONTHLY.signals[1]!.primary_metric,
            source: 'GitHub 历史归档',
            source_id: 'github_archive',
            baseline: 0,
            current: 2800,
            delta_month: 2800,
            delta_kind: 'monthly',
          },
          sources: {
            github_archive: {
              label: 'GitHub 历史归档',
              value: '2,800★',
              delta: '+2,800★',
              url: 'https://github.com/aug-lab/sparse-kv',
              raw_value: 2800,
              raw_delta: 2800,
            },
          },
        },
      ],
    };

    // Multi-month index: 2026-12, 2026-11, 2026-10, 2026-08 (2026-09 missing!)
    // Also includes 2026-07 where open-source count is 0 (must NOT be fetched!)
    // papers only has data in 2026-12 (0 in all older months)
    const multiMonthIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!,
        {
          ...SAMPLE_INDEX.months[1]!,
          section_counts: { 'open-source': 1, 'agent-ecosystem': 1, papers: 0 },
        },
        {
          period: '2026-10',
          label: '2026 年 10 月',
          frozen: true,
          total_signals: 1,
          path: 'editions/monthly/2026-10.json',
          section_counts: { 'open-source': 1, papers: 0 },
        },
        {
          period: '2026-08',
          label: '2026 年 8 月',
          frozen: true,
          total_signals: 1,
          path: 'editions/monthly/2026-08.json',
          section_counts: { 'open-source': 1, papers: 0 },
        },
        {
          period: '2026-07',
          label: '2026 年 7 月',
          frozen: true,
          total_signals: 5,
          path: 'editions/monthly/2026-07.json',
          section_counts: { 'open-source': 0, papers: 0, community: 5 },
        },
      ],
    };

    const fetchedArchiveUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/jomo-ai/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: true,
            tier: 'pro_annual',
            isPro: true,
            email: 'pro@jomo.ai',
            maskedEmail: 'pr***@jomo.ai',
            founderNo: null,
            activatedAt: '2026-12-01T00:00:00Z',
            expiresAt: '2027-12-01T00:00:00Z',
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      fetchedArchiveUrls.push(url);
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url === '/jomo-ai/api/archive/2026-10?section=open-source') {
        return new Response(JSON.stringify({ ...octEdition, locked: false }), { status: 200 });
      }
      if (url === '/jomo-ai/api/archive/2026-08?section=open-source') {
        return new Response(JSON.stringify({ ...augEdition, locked: false }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={multiMonthIndex}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });

    // 1. Enter 开源飙升 -> click 归档 -> fetches ONLY uncached non-empty months (2026-11 public + 2026-10 & 2026-08 via /api/archive), NEVER 2026-12, 2026-09, or 2026-07
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    const archiveBtn = screen
      .getByLabelText('栏目日期切换')
      .querySelector('button[data-date-tab="archive"]') as HTMLButtonElement;
    fireEvent.click(archiveBtn);

    await waitFor(() => {
      const monthGroups = document.querySelectorAll('.archive-month-group');
      expect(monthGroups).toHaveLength(4);
    });

    expect(fetchedArchiveUrls.sort()).toEqual([
      '/jomo-ai/api/archive/2026-08?section=open-source',
      '/jomo-ai/api/archive/2026-10?section=open-source',
      '/jomo-ai/editions/monthly/2026-11.json',
    ]);

    // 2. Continuous vertical list renders all 4 collected months strictly descending with YYYY-MM headers & counts
    const monthGroups = [...document.querySelectorAll<HTMLElement>('.archive-month-group')];
    expect(monthGroups.map((g) => g.getAttribute('data-archive-month'))).toEqual([
      '2026-12',
      '2026-11',
      '2026-10',
      '2026-08',
    ]);
    expect(monthGroups[0]?.id).toBe('archive-month-2026-12');
    expect(monthGroups[0]?.querySelector('.archive-month-head')?.textContent).toContain('2026-12');
    expect(monthGroups[0]?.querySelector('.archive-month-head')?.textContent).toContain('5 条');
    expect(monthGroups[1]?.querySelector('.archive-month-head')?.textContent).toContain('2026-11');
    expect(monthGroups[1]?.querySelector('.archive-month-head')?.textContent).toContain('1 条');
    expect(monthGroups[2]?.textContent).toContain('Agent Router');
    expect(monthGroups[3]?.textContent).toContain('Sparse KV');

    // 3. Top quick-jump anchor bar contains descending YYYY-MM anchor links pointing to each month group id
    const anchorBar = screen.getByRole('navigation', { name: '归档月份快捷跳转' });
    const anchors = [...anchorBar.querySelectorAll<HTMLAnchorElement>('a[data-archive-anchor]')];
    expect(anchors.map((a) => a.getAttribute('data-archive-anchor'))).toEqual([
      '2026-12',
      '2026-11',
      '2026-10',
      '2026-08',
    ]);
    expect(anchors[3]?.getAttribute('href')).toBe('#archive-month-2026-08');

    // 4. Switch to 本月, switch to 前沿论文, switch back to 开源飙升 -> 归档: ZERO duplicate network fetches!
    const callCountAfterInitialArchive = fetchMock.mock.calls.length;
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="current"]')!,
    );
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);

    // 5. On 前沿论文 (only collected starting 2026-12), clicking 归档 makes ZERO fetches and shows starting-month notice + 2026-12 entries
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );
    expect(fetchMock.mock.calls.length).toBe(callCountAfterInitialArchive);
    expect(screen.getByText(/本栏自 2026-12 起开始收录，暂未积累更早历史月份/)).toBeTruthy();
    const paperArchiveGroups = [...document.querySelectorAll<HTMLElement>('.archive-month-group')];
    expect(paperArchiveGroups.map((g) => g.getAttribute('data-archive-month'))).toEqual(['2026-12']);

    // 6. Return to 开源飙升 and reopen 归档 -> all 4 months load instantly from cache with ZERO duplicate fetches
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );
    expect(fetchMock.mock.calls.length).toBe(callCountAfterInitialArchive);
    expect(document.querySelectorAll('.archive-month-group')).toHaveLength(4);
  });

  it('supports composite (month, id) selection across duplicate cross-month repos, ArrowUp/ArrowDown across months, Tag/Source filtering with auto-hidden empty months, real sorting, and archive KPI statistics', async () => {
    // 2026-03 contains the SAME canonical repo id `repo:deepseek-ai/flash-mla-v3` as 2026-12, with distinct 2026-03 metrics!
    const marEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-03',
      generated_at: '2026-04-01T06:20:00+08:00',
      signals: [
        {
          ...SAMPLE_MONTHLY.signals[1]!, // repo:deepseek-ai/flash-mla-v3
          title_zh: 'FlashMLA v3（2026-03 历史快照）',
          summary_zh: '2026 年 3 月历史增量快照：初版稀疏注意力内核发布。',
          tags: ['推理优化', '算力与硬件'],
          primary_metric: {
            ...SAMPLE_MONTHLY.signals[1]!.primary_metric,
            source: 'GitHub 历史归档',
            source_id: 'github_archive',
            baseline: 2000,
            current: 3234,
            delta_month: 1234,
            delta_kind: 'monthly',
          },
          sources: {
            github_archive: {
              label: 'GitHub 历史归档',
              value: '3,234★',
              delta: '+1,234★',
              url: 'https://github.com/deepseek-ai/flash-mla-v3',
              raw_value: 3234,
              raw_delta: 1234,
            },
          },
        },
        {
          ...SAMPLE_MONTHLY.signals[2]!, // repo:ggml-org/llama.cpp
          id: 'repo:mar-only/tiny-rag',
          title_en: 'mar-only/tiny-rag — Compact RAG toolkit',
          title_zh: 'Tiny RAG：轻量检索增强工具包',
          summary_zh: '2026-03 独有条目。',
          tags: ['RAG / 检索'],
          primary_metric: {
            ...SAMPLE_MONTHLY.signals[2]!.primary_metric,
            source: 'GitHub 历史归档',
            source_id: 'github_archive',
            baseline: 100,
            current: 95000,
            delta_month: 500,
            delta_kind: 'monthly',
          },
          sources: {
            github_archive: {
              label: 'GitHub 历史归档',
              value: '95,000★',
              delta: '+500★',
              url: 'https://github.com/mar-only/tiny-rag',
              raw_value: 95000,
              raw_delta: 500,
            },
          },
        },
      ],
    };

    const archiveIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!,
        {
          ...SAMPLE_INDEX.months[1]!,
          section_counts: { 'open-source': 1, 'agent-ecosystem': 1 },
        },
        {
          period: '2026-03',
          label: '2026 年 3 月',
          frozen: true,
          total_signals: 2,
          path: 'editions/monthly/2026-03.json',
          section_counts: { 'open-source': 2 },
        },
      ],
    };

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/jomo-ai/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: true,
            tier: 'pro_annual',
            isPro: true,
            email: 'pro@jomo.ai',
            maskedEmail: 'pr***@jomo.ai',
            founderNo: null,
            activatedAt: '2026-12-01T00:00:00Z',
            expiresAt: '2027-12-01T00:00:00Z',
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url === '/jomo-ai/api/archive/2026-03?section=open-source') {
        return new Response(JSON.stringify({ ...marEdition, locked: false }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={archiveIndex}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );

    await waitFor(() => {
      expect(document.querySelectorAll('.archive-month-group')).toHaveLength(3);
    });

    // 1. Archive mode in non-last Sections omits KPI cards and shows compact single-line archive summary in toolbar
    expect(document.querySelectorAll('.kpi-card')).toHaveLength(0);
    const toolbarHint = document.querySelector('.vb-toolbar-hint')?.textContent ?? '';
    expect(toolbarHint).toContain('已归档 3 个月');
    expect(toolbarHint).toContain('2026-03 — 2026-12');
    expect(toolbarHint).toContain('共 8 条');

    // 2. Duplicate canonical ID (`repo:deepseek-ai/flash-mla-v3`) in 2026-12 AND 2026-03:
    // Clicking the 2026-03 row MUST select ONLY the 2026-03 row and display 2026-03 metrics (+1,234★) in right inspector!
    const decFlashRow = document.querySelector(
      '.vb-list-row[data-signal-period="2026-12"][data-signal-id="repo:deepseek-ai/flash-mla-v3"]',
    ) as HTMLElement;
    const marFlashRow = document.querySelector(
      '.vb-list-row[data-signal-period="2026-03"][data-signal-id="repo:deepseek-ai/flash-mla-v3"]',
    ) as HTMLElement;
    expect(decFlashRow).toBeTruthy();
    expect(marFlashRow).toBeTruthy();

    fireEvent.click(marFlashRow);
    expect(marFlashRow.classList.contains('is-selected')).toBe(true);
    expect(decFlashRow.classList.contains('is-selected')).toBe(false);

    const inspector = screen.getByLabelText('双语详情检视台');
    expect(inspector.querySelector('[data-inspector-period="2026-03"]')).toBeTruthy();
    expect(within(inspector).getByText('+1,234★')).toBeTruthy();
    expect(within(inspector).getByText(/2026 年 3 月历史增量快照/)).toBeTruthy();

    // 3. Keyboard ArrowUp steps cleanly from 2026-03 back across month boundary into 2026-11 (MCP TypeScript SDK)
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    expect(inspector.querySelector('[data-inspector-period="2026-11"]')).toBeTruthy();
    expect(within(inspector).getByText(/MCP TypeScript SDK/)).toBeTruthy();
    // ArrowDown returns to 2026-03 FlashMLA, another ArrowDown moves to Tiny RAG in 2026-03
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(inspector.querySelector('[data-inspector-period="2026-03"]')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(within(inspector).getByText(/Tiny RAG/)).toBeTruthy();

    // 4. Real sorting inside archive months: sort by 当前总量 puts Tiny RAG (95,000★) above FlashMLA (3,234★) inside 2026-03
    const sortGroup = screen.getByRole('group', { name: '排序方式' });
    fireEvent.click(within(sortGroup).getByRole('button', { name: '当前总量' }));
    const marGroup = document.querySelector('.archive-month-group[data-archive-month="2026-03"]') as HTMLElement;
    const marRowIds = [...marGroup.querySelectorAll('.vb-list-row')].map((r) =>
      r.getAttribute('data-signal-id'),
    );
    expect(marRowIds).toEqual(['repo:mar-only/tiny-rag', 'repo:deepseek-ai/flash-mla-v3']);

    // 5. Tag filter in archive mode: selecting "推理优化" auto-hides 2026-11 (0 matching items) from BOTH month groups AND top anchor bar!
    const tagBar = screen.getByLabelText('受控主题标签筛选');
    fireEvent.click(within(tagBar).getByRole('button', { name: '推理优化' }));
    const visibleMonthsAfterTag = [...document.querySelectorAll('.archive-month-group')].map((g) =>
      g.getAttribute('data-archive-month'),
    );
    expect(visibleMonthsAfterTag).toEqual(['2026-12', '2026-03']);
    const anchorsAfterTag = [
      ...screen
        .getByRole('navigation', { name: '归档月份快捷跳转' })
        .querySelectorAll('a[data-archive-anchor]'),
    ].map((a) => a.getAttribute('data-archive-anchor'));
    expect(anchorsAfterTag).toEqual(['2026-12', '2026-03']);

    // 6. Reset Tag & filter by Website Source pill ("github_archive") -> auto-hides 2026-11 (which only has github_trending)
    fireEvent.click(within(tagBar).getByRole('button', { name: '全部' }));
    const sourceBar = screen.getByLabelText('来源网站筛选');
    fireEvent.click(sourceBar.querySelector('[data-source-id="github_archive"]') as HTMLElement);
    const visibleMonthsAfterSource = [...document.querySelectorAll('.archive-month-group')].map((g) =>
      g.getAttribute('data-archive-month'),
    );
    expect(visibleMonthsAfterSource).toEqual(['2026-12', '2026-03']);
  });

  it('supports per-Section date tabs (本月 / 上月 / 归档) inside 风向标 with honest zero-fetch empty states when no historical package data exists, multi-month package archive tables when available, and Jan->Dec year rollover', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Part A: 风向标 with NO historical data (only 2026-12)
    const noPkgHistoryIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!,
        {
          ...SAMPLE_INDEX.months[1]!,
          section_counts: { 'open-source': 1, 'package-pulse': 0 },
        },
      ],
    };

    const first = render(
      <Workbench
        initialIndex={noPkgHistoryIndex}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNavA = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNavA.querySelector('[data-section-id="package-pulse"]') as HTMLElement);

    // 本月 shows PyPI & npm dual-column tables
    expect(document.querySelectorAll('.pkg-dual .pkg-row')).toHaveLength(16);

    const editionFetchesA = () =>
      fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => !u.includes('/api/vip/me'));

    // 上月 (2026-11) -> ZERO edition fetch calls & clear starting-month empty state
    const tabsA = screen.getByLabelText('栏目日期切换');
    fireEvent.click(tabsA.querySelector('button[data-date-tab="previous"]') as HTMLButtonElement);
    expect(editionFetchesA()).toHaveLength(0);
    expect(screen.getByText(/本栏自 2026-12 起开始收录，2026-11 暂无历史记录/)).toBeTruthy();

    // 归档 -> ZERO edition fetch calls, clear starting-month notice & renders 2026-12 package-pulse block
    fireEvent.click(tabsA.querySelector('button[data-date-tab="archive"]') as HTMLButtonElement);
    expect(editionFetchesA()).toHaveLength(0);
    expect(screen.getByText(/本栏自 2026-12 起开始收录，暂未积累更早历史月份/)).toBeTruthy();
    const singlePkgGroups = [...document.querySelectorAll('.archive-month-group')];
    expect(singlePkgGroups.map((g) => g.getAttribute('data-archive-month'))).toEqual(['2026-12']);
    expect(singlePkgGroups[0]?.querySelectorAll('a.pkg-row')).toHaveLength(16);

    first.unmount();

    // Part B: 风向标 WITH multi-month data (2026-12 & 2026-11) -> 归档 renders continuous 2-month PyPI & npm archive tables
    const second = render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNavB = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNavB.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );

    await waitFor(() => {
      expect(document.querySelectorAll('.archive-month-group')).toHaveLength(2);
    });
    expect(editionFetchesA()).toEqual(['/jomo-ai/editions/monthly/2026-11.json']);
    const pkgArchiveGroups = [...document.querySelectorAll<HTMLElement>('.archive-month-group')];
    expect(pkgArchiveGroups.map((g) => g.getAttribute('data-archive-month'))).toEqual([
      '2026-12',
      '2026-11',
    ]);
    expect(pkgArchiveGroups[0]?.querySelectorAll('a.pkg-row')).toHaveLength(16);
    expect(pkgArchiveGroups[1]?.querySelectorAll('a.pkg-row')).toHaveLength(2);
    expect(pkgArchiveGroups[1]?.textContent).toContain('+39.2%');
    expect(pkgArchiveGroups[1]?.textContent).toContain('+44.5%');

    second.unmount();

    // Part C: January rollover -> latest_month 2026-01 yields 上月 (2025-12)
    const janEdition: Edition = { ...SAMPLE_MONTHLY, period: '2026-01' };
    const janIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      latest_month: '2026-01',
      months: [{ ...SAMPLE_INDEX.months[0]!, period: '2026-01', label: '2026 年 1 月' }],
    };
    render(
      <Workbench initialIndex={janIndex} initialEdition={janEdition} basePath="/jomo-ai" />,
    );
    fireEvent.click(
      screen
        .getByRole('navigation', { name: '主栏目导航' })
        .querySelector('[data-section-id="open-source"]') as HTMLElement,
    );
    const janTabs = screen.getByLabelText('栏目日期切换');
    expect(
      janTabs.querySelector('button[data-date-tab="current"]')?.textContent?.trim(),
    ).toBe('本月 (2026-01)');
    expect(
      janTabs.querySelector('button[data-date-tab="previous"]')?.textContent?.trim(),
    ).toBe('上月 (2025-12)');
  });

  it('ranks a recalled 3-vote AlphaXiv cross-source paper (primary hf_daily_papers, raw_delta omitted) ABOVE a 1-vote primary AlphaXiv paper on both 发现 AlphaXiv card and 前沿论文 AlphaXiv pill', () => {
    const recalled3Votes: Edition['signals'][number] = {
      id: 'paper:2612.88003',
      section: 'papers',
      title_en: 'Recalled 3-Vote Paper on AlphaXiv',
      title_zh: '高票跨源召回论文（AlphaXiv 3 votes）',
      summary_zh: '主源为 HF Daily Papers，但在 AlphaXiv 获 3 票。',
      raw_summary_en: 'Primary HF paper with 3 AlphaXiv votes.',
      tags: ['架构与算法'],
      translation_status: 'llm_ok',
      url: 'https://arxiv.org/abs/2612.88003',
      papers_cool_url: 'https://papers.cool/arxiv/2612.88003',
      published_at: '2026-12-10T00:00:00Z',
      first_seen_at: '2026-12-10',
      last_seen_at: '2026-12-15',
      primary_metric: {
        source: 'HF Daily Papers',
        source_id: 'hf_daily_papers',
        kind: 'upvotes',
        baseline: 0,
        current: 95,
        delta_24h: 20,
        delta_month: 95,
        delta_kind: 'monthly',
        unit_label: '▲',
      },
      sources: {
        hf_daily_papers: {
          label: 'HF Daily Papers',
          value: '95▲',
          delta: '+95▲',
          url: 'https://huggingface.co/papers/2612.88003',
          raw_value: 95,
          raw_delta: 95,
        },
        alphaxiv: {
          label: 'AlphaXiv',
          value: '3 votes',
          url: 'https://www.alphaxiv.org/abs/2612.88003',
          raw_value: 3,
          // Deliberately omit raw_delta to reproduce legacy/recalled cross-source payload
        },
      },
      co_sources: ['AlphaXiv +3'],
      related_ids: [],
      is_newborn_month: true,
    };

    const primary1Vote: Edition['signals'][number] = {
      id: 'paper:2612.88001',
      section: 'papers',
      title_en: 'Primary 1-Vote AlphaXiv Paper',
      title_zh: '主源 AlphaXiv 单票论文（1 votes）',
      summary_zh: '主源 AlphaXiv 仅 1 票。',
      raw_summary_en: 'Primary AlphaXiv paper with 1 vote.',
      tags: ['架构与算法'],
      translation_status: 'llm_ok',
      url: 'https://arxiv.org/abs/2612.88001',
      papers_cool_url: 'https://papers.cool/arxiv/2612.88001',
      published_at: '2026-12-12T00:00:00Z',
      first_seen_at: '2026-12-12',
      last_seen_at: '2026-12-15',
      primary_metric: {
        source: 'AlphaXiv',
        source_id: 'alphaxiv',
        kind: 'votes',
        baseline: 0,
        current: 1,
        delta_24h: 1,
        delta_month: 1,
        delta_kind: 'monthly',
        unit_label: '▲',
      },
      sources: {
        alphaxiv: {
          label: 'AlphaXiv',
          value: '1 votes',
          delta: '+1▲',
          url: 'https://www.alphaxiv.org/abs/2612.88001',
          raw_value: 1,
          raw_delta: 1,
        },
      },
      co_sources: [],
      related_ids: [],
      is_newborn_month: true,
    };

    const customEdition: Edition = {
      ...SAMPLE_MONTHLY,
      signals: [primary1Vote, recalled3Votes],
      meta: {
        stats: {
          ...SAMPLE_MONTHLY.meta.stats,
          total_signals: 2,
          published_signals: 2,
          section_counts: { papers: 2 },
        },
      },
    };
    const customIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        {
          ...SAMPLE_INDEX.months[0]!,
          total_signals: 2,
          section_counts: { papers: 2 },
        },
      ],
    };

    render(
      <Workbench
        initialIndex={customIndex}
        initialEdition={customEdition}
        basePath="/jomo-ai"
      />,
    );

    // 1. On 发现 AlphaXiv column: 3-vote recalled paper MUST rank #1 above 1-vote primary paper
    const alphaCol = document.querySelector(
      '.discover-col[data-discover-section="papers"][data-discover-source="alphaxiv"]',
    ) as HTMLElement;
    expect(alphaCol).toBeTruthy();
    const discoverOrder = [...alphaCol.querySelectorAll('.discover-item')].map((el) =>
      el.getAttribute('data-signal-id'),
    );
    expect(discoverOrder).toEqual(['paper:2612.88003', 'paper:2612.88001']);

    // 2. On 前沿论文 -> AlphaXiv pill: 3-vote recalled paper MUST rank #1 above 1-vote primary paper
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="papers"]') as HTMLElement);
    const alphaPill = document.querySelector(
      '.vb-source-pills button[data-source-id="alphaxiv"]',
    ) as HTMLButtonElement;
    expect(alphaPill).toBeTruthy();
    fireEvent.click(alphaPill);

    const rowOrder = [...document.querySelectorAll('.vb-list-row')].map((el) =>
      el.getAttribute('data-signal-id'),
    );
    expect(rowOrder).toEqual(['paper:2612.88003', 'paper:2612.88001']);
  });

  it('preserves 2026-11 period on related_ids jump from 上月, switches off empty 上月 on ⌘K hit in same Section, falls back Discover subtitle to title_en when raw_summary_en is empty, and avoids duplicate src.delta when src.url is absent', async () => {
    const novPaperOnly: Edition['signals'][number] = {
      id: 'paper:2611.99001',
      section: 'papers',
      title_en: 'November Only Sparse Paper',
      title_zh: '仅 11 月存在的稀疏注意力论文',
      summary_zh: '该论文仅收录于 2026-11 冻结月刊，不出现在 2026-12。',
      raw_summary_en: 'Exists only in 2026-11.',
      tags: ['架构与算法'],
      translation_status: 'llm_ok',
      url: 'https://arxiv.org/abs/2611.99001',
      papers_cool_url: 'https://papers.cool/arxiv/2611.99001',
      published_at: '2026-11-18T00:00:00Z',
      first_seen_at: '2026-11-18',
      last_seen_at: '2026-11-28',
      primary_metric: {
        source: 'HF Daily Papers',
        source_id: 'hf_daily_papers',
        kind: 'upvotes',
        baseline: 0,
        current: 140,
        delta_24h: 15,
        delta_month: 140,
        delta_kind: 'monthly',
        unit_label: '▲',
      },
      sources: {
        hf_daily_papers: {
          label: 'HF Daily Papers',
          value: '140▲',
          delta: '+140▲',
          // Deliberately omit url to test no duplicate src.delta in inspector
          raw_value: 140,
          raw_delta: 140,
        },
      },
      co_sources: [],
      related_ids: ['repo:org/nov-linked-repo'],
      is_newborn_month: true,
    };

    const novRepo: Edition['signals'][number] = {
      id: 'repo:org/nov-linked-repo',
      section: 'open-source',
      title_en: 'org/nov-linked-repo — Linked November repo',
      title_zh: 'org/nov-linked-repo：11 月关联仓库',
      summary_zh: '与 11 月论文双向关联。',
      raw_summary_en: 'Linked with November paper.',
      tags: ['推理优化'],
      translation_status: 'llm_ok',
      url: 'https://github.com/org/nov-linked-repo',
      published_at: '2026-11-18T00:00:00Z',
      first_seen_at: '2026-11-18',
      last_seen_at: '2026-11-28',
      primary_metric: {
        source: 'GitHub Trending',
        source_id: 'github_trending',
        kind: 'stars',
        baseline: 1000,
        current: 4500,
        delta_24h: 200,
        delta_month: 3500,
        delta_kind: 'monthly',
        unit_label: '★',
      },
      sources: {
        github_trending: {
          label: 'GitHub Trending',
          value: '4,500★',
          delta: '+3,500★',
          url: 'https://github.com/org/nov-linked-repo',
          raw_value: 4500,
          raw_delta: 3500,
        },
      },
      co_sources: [],
      related_ids: ['paper:2611.99001'],
      is_newborn_month: false,
    };

    const novEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-11',
      frozen: true,
      signals: [novRepo, novPaperOnly],
      meta: {
        stats: {
          ...SAMPLE_FROZEN_MONTHLY.meta.stats,
          total_signals: 2,
          published_signals: 2,
          section_counts: { 'open-source': 1, papers: 1, community: 0 },
        },
      },
    };

    const decEmptyRawSummarySignal: Edition['signals'][number] = {
      id: 'community:hn:77001',
      section: 'community',
      title_en: 'Fallback English Title For Discover Card',
      title_zh: '缺少英文摘要时的发现页标题',
      summary_zh: null,
      raw_summary_en: '',
      tags: ['工程实践'],
      translation_status: 'pending',
      url: 'https://news.ycombinator.com/item?id=77001',
      published_at: '2026-12-14T00:00:00Z',
      first_seen_at: '2026-12-14',
      last_seen_at: '2026-12-15',
      primary_metric: {
        source: 'Hacker News',
        source_id: 'hacker_news',
        kind: 'points',
        baseline: 0,
        current: 520,
        delta_24h: 520,
        delta_month: 520,
        delta_kind: 'monthly',
        unit_label: 'pts',
      },
      sources: {
        hacker_news: {
          label: 'Hacker News',
          value: '520 pts',
          delta: '+520 pts',
          // Omit url to verify inspector doesn't duplicate src.delta
          raw_value: 520,
          raw_delta: 520,
        },
      },
      co_sources: [],
      related_ids: [],
      is_newborn_month: true,
    };

    const decEdition: Edition = {
      ...SAMPLE_MONTHLY,
      signals: [...SAMPLE_MONTHLY.signals, decEmptyRawSummarySignal],
    };

    const customIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        {
          ...SAMPLE_INDEX.months[0]!,
          section_counts: {
            ...SAMPLE_INDEX.months[0]!.section_counts,
            community: (SAMPLE_INDEX.months[0]!.section_counts?.community ?? 0) + 1,
          },
        },
        {
          ...SAMPLE_INDEX.months[1]!,
          period: '2026-11',
          section_counts: {
            'open-source': 1,
            papers: 1,
            community: 0,
          },
        },
      ],
    };

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(novEdition), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={customIndex}
        initialEdition={decEdition}
        basePath="/jomo-ai"
      />,
    );

    // 1. Discover card subtitle fallback: empty raw_summary_en MUST fall back to title_en
    const hnDiscoverItem = document.querySelector(
      '.discover-item[data-signal-id="community:hn:77001"]',
    ) as HTMLElement;
    expect(hnDiscoverItem).toBeTruthy();
    expect(hnDiscoverItem.querySelector('.discover-item-sub')?.textContent?.trim()).toBe(
      'Fallback English Title For Discover Card',
    );

    // 2. Navigate to 开源飙升 -> 上月 (2026-11), apply tag filter, then click related_ids paper:2611.99001
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="previous"]')!,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-signal-id="repo:org/nov-linked-repo"]')).toBeTruthy();
    });

    // Apply incompatible Tag filter ('推理优化') before jumping
    const tagBtn = document.querySelector('button[data-tag-value="推理优化"]') as HTMLButtonElement;
    if (tagBtn) fireEvent.click(tagBtn);

    const inspector = screen.getByLabelText('双语详情检视台');
    const relBtn = within(inspector).getByRole('button', { name: /仅 11 月存在的稀疏注意力论文/ });
    fireEvent.click(relBtn);

    // MUST stay on 2026-11 (上月), switch to 前沿论文, show paper:2611.99001, and NOT duplicate src.delta
    expect(
      screen
        .getByLabelText('栏目日期切换')
        .querySelector('button[data-date-tab="previous"]')
        ?.classList.contains('is-active'),
    ).toBe(true);
    expect(
      document.querySelector('.vb-list-row[data-signal-id="paper:2611.99001"]'),
    ).toBeTruthy();
    expect(within(inspector).getByText('November Only Sparse Paper')).toBeTruthy();
    const sourceItem = inspector.querySelector('.vb-source-item') as HTMLElement;
    expect(sourceItem).toBeTruthy();
    const deltaMatches = sourceItem.textContent?.match(/\+140▲/g) ?? [];
    expect(deltaMatches).toHaveLength(1);

    // 3. Switch to 社区 -> empty 上月 (2026-11, section_counts.community === 0),
    // then open ⌘K and select a 2026-12 社区 hit -> MUST switch off empty 上月 to 本月 (2026-12)!
    fireEvent.click(topNav.querySelector('[data-section-id="community"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="previous"]')!,
    );
    expect(screen.getByText(/2026-11 暂无历史记录/)).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    const searchInput = screen.getByLabelText('搜索当前榜单信号条目') as HTMLInputElement;
    fireEvent.input(searchInput, { target: { value: 'Fallback English Title' } });
    const hitBtn = document.querySelector(
      'button[data-search-hit-id="community:hn:77001"]',
    ) as HTMLButtonElement;
    expect(hitBtn).toBeTruthy();
    fireEvent.click(hitBtn);

    // MUST now be on 本月 (2026-12) showing community:hn:77001 instead of empty 上月!
    expect(
      screen
        .getByLabelText('栏目日期切换')
        .querySelector('button[data-date-tab="current"]')
        ?.classList.contains('is-active'),
    ).toBe(true);
    expect(
      document.querySelector('.vb-list-row[data-signal-id="community:hn:77001"]'),
    ).toBeTruthy();
    expect(within(inspector).getByText('Fallback English Title For Discover Card')).toBeTruthy();
  });

  it('tolerantly strips legacy releases signals and section_counts when fetching an older monthly JSON snapshot', async () => {
    const legacyFrozenPayload = {
      ...SAMPLE_FROZEN_MONTHLY,
      meta: {
        stats: {
          ...SAMPLE_FROZEN_MONTHLY.meta.stats,
          section_counts: {
            ...SAMPLE_FROZEN_MONTHLY.meta.stats.section_counts,
            releases: 1,
          },
        },
      },
      signals: [
        ...SAMPLE_FROZEN_MONTHLY.signals,
        {
          id: 'release:vllm-project/vllm@v0.8.0',
          section: 'releases',
          title_en: 'vllm v0.8.0 legacy release',
          title_zh: 'vLLM v0.8.0 旧版发版条目',
          summary_zh: '旧快照中的发版记录。',
          tags: ['推理优化'],
          translation_status: 'llm_ok',
          url: 'https://github.com/vllm-project/vllm/releases/tag/v0.8.0',
          published_at: '2026-11-15T12:00:00Z',
          first_seen_at: '2026-11-15',
          last_seen_at: '2026-11-30',
          primary_metric: {
            source: 'GitHub Releases',
            source_id: 'github_releases',
            kind: 'release',
            baseline: 0,
            current: 1,
            delta_24h: 1,
            delta_month: 1,
            delta_kind: 'event',
            unit_label: '版本',
            badge: 'v0.8.0',
          },
          sources: {
            github_releases: {
              label: 'GitHub Releases',
              value: 'v0.8.0',
            },
          },
          co_sources: [],
          related_ids: [],
          is_newborn_month: true,
        },
      ],
    };

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => legacyFrozenPayload,
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench
        initialIndex={SAMPLE_INDEX}
        initialEdition={SAMPLE_MONTHLY}
        basePath="/jomo-ai"
      />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="agent-ecosystem"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="previous"]')!,
    );

    await waitFor(() => {
      expect(
        document.querySelector(
          '.vb-list-row[data-signal-id="mcp:modelcontextprotocol/registry-v1"]',
        ),
      ).toBeTruthy();
    });
    expect(document.body.textContent).not.toContain('加载 2026-11 榜单失败');
    expect(document.body.textContent).not.toContain('vLLM v0.8.0 旧版发版条目');
  });

  it('renders G2 Liquid Gold 获取 Pro CTA (1s mount sweep, 10-min interval sweep, hover sweep, zero infinite noise), 登录 entry, Discover JOMO Pro promo strip, and degrades cleanly on 404 static mirrors', async () => {
    vi.useFakeTimers();
    try {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/api/vip/me')) {
          // Simulate GitHub Pages pure-static mirror with no backend API
          return new Response('Not Found', { status: 404 });
        }
        if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
          return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);

      const view = render(
        <Workbench
          initialIndex={SAMPLE_INDEX}
          initialEdition={SAMPLE_MONTHLY}
          basePath="/jomo-ai"
        />,
      );

      // Zero prototype switcher or countdown promo banners anywhere
      expect(document.querySelector('.proto-switcher')).toBeNull();
      expect(document.body.textContent).not.toContain('倒计时');
      expect(document.body.textContent).not.toContain('限时特惠倒计时');

      // Topbar right actions: 登录 + G2 Liquid Gold 获取 Pro with dark-ink 3-peak crown SVG
      const header = document.querySelector('header.topbar') as HTMLElement;
      const loginBtn = within(header).getByRole('button', { name: '登录' });
      expect(loginBtn).toBeTruthy();

      const proBtn = header.querySelector('button.vip-cta-gold.vip-cta-gold--g2') as HTMLButtonElement;
      expect(proBtn).toBeTruthy();
      expect(proBtn.textContent?.trim()).toBe('获取 Pro');
      expect(proBtn.querySelector('svg.vip-emblem')).toBeTruthy();
      expect(proBtn.classList.contains('is-unlocked')).toBe(false);

      // Resting state immediately after mount: NOT sweeping
      expect(proBtn.classList.contains('is-sweeping')).toBe(false);

      // 1s after mount -> triggers ~3s sweep once, then returns to resting still gold
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(proBtn.classList.contains('is-sweeping')).toBe(true);
      act(() => {
        vi.advanceTimersByTime(3100);
      });
      expect(proBtn.classList.contains('is-sweeping')).toBe(false);

      // Stays completely still until right before 10 minutes (t = 599,100ms)
      act(() => {
        vi.advanceTimersByTime(595_000);
      });
      expect(proBtn.classList.contains('is-sweeping')).toBe(false);

      // At 10 minutes (600,000ms) after mount -> triggers scheduled sweep again
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(proBtn.classList.contains('is-sweeping')).toBe(true);
      act(() => {
        vi.advanceTimersByTime(3100);
      });
      expect(proBtn.classList.contains('is-sweeping')).toBe(false);

      // Mouse enter triggers immediate liquid-gold sweep
      fireEvent.mouseEnter(proBtn);
      expect(proBtn.classList.contains('is-sweeping')).toBe(true);
      act(() => {
        vi.advanceTimersByTime(3100);
      });
      expect(proBtn.classList.contains('is-sweeping')).toBe(false);

      // Discover bottom renders restrained JOMO Pro promo strip for Free users (and still 0 KPIs on Discover)
      const promo = document.querySelector('section.vip-discover-promo') as HTMLElement;
      expect(promo).toBeTruthy();
      expect(promo.textContent).toContain('JOMO PRO');
      expect(promo.textContent).toContain('¥49');
      expect(promo.textContent).toContain('¥129');
      expect(document.querySelectorAll('.kpi-card')).toHaveLength(0);

      // Static mirror 404 on /api/vip/me produced ZERO console errors and ZERO alert banners
      await vi.advanceTimersByTimeAsync(10);
      expect(fetchMock).toHaveBeenCalledWith(
        '/jomo-ai/api/vip/me',
        expect.objectContaining({ credentials: 'same-origin' }),
      );
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(consoleErrorSpy).not.toHaveBeenCalled();

      // Unmount cleans up all timers without throwing
      view.unmount();
      vi.advanceTimersByTime(650_000);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens in-page 3-tab Pricing / Redeem / Email OTP modal wired to /api/vip/redeem, /api/vip/auth/request-otp, /api/vip/auth/verify-otp, and /api/vip/logout', async () => {
    const redeemedAccount = {
      authenticated: true,
      tier: 'pro_lifetime' as const,
      isPro: true,
      email: 'founder@qq.com',
      maskedEmail: 'fo***@qq.com',
      founderNo: 18,
      activatedAt: '2026-12-17T08:00:00Z',
      expiresAt: null,
      hasApiToken: false,
      alert: null,
    };

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: false,
            tier: 'free',
            isPro: false,
            email: null,
            maskedEmail: null,
            founderNo: null,
            activatedAt: null,
            expiresAt: null,
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      if (url === '/api/vip/redeem' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { email: string; code: string };
        if (body.code === 'BAD-CODE') {
          return new Response(JSON.stringify({ error: '兑换码无效，请检查拼写后重试' }), {
            status: 400,
          });
        }
        if (body.code === 'JOMO-L-9999-ABCD') {
          return new Response(
            JSON.stringify({
              ok: true,
              account: redeemedAccount,
              plan: 'lifetime',
              founderNo: 18,
              upgradeCreditCny: 0,
            }),
            { status: 200 },
          );
        }
      }
      if (url === '/api/vip/logout' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === '/api/vip/auth/request-otp' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, message: '验证码已发送至 founder@qq.com' }),
          { status: 200 },
        );
      }
      if (url === '/api/vip/auth/verify-otp' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { email: string; code: string };
        if (body.code === '654321') {
          return new Response(JSON.stringify({ ok: true, account: redeemedAccount }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ error: '验证码错误或已过期' }), { status: 400 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Workbench initialIndex={SAMPLE_INDEX} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );

    // 1. Click topbar 获取 Pro -> opens 3-column Pricing Modal
    const header = document.querySelector('header.topbar') as HTMLElement;
    fireEvent.click(within(header).getByRole('button', { name: '获取 Pro' }));

    const dialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });
    expect(dialog.textContent).toContain('免费版');
    expect(dialog.textContent).toContain('¥0');
    expect(dialog.textContent).toContain('Pro 年付');
    expect(dialog.textContent).toContain('¥49');
    expect(dialog.querySelector('s')?.textContent).toBe('¥69');
    expect(dialog.textContent).toContain('终身早鸟版');
    expect(dialog.textContent).toContain('¥129');
    expect(dialog.textContent).toContain('¥199');
    expect(dialog.textContent).toContain('前 500 名');
    expect(dialog.textContent).toContain('30 天内年付升级全额抵扣 ¥49');
    expect(dialog.textContent).toContain('7 天未导出无理由退款');

    // 2. Switch to 兑换码激活 tab -> invalid code shows server error, valid code activates Pro
    fireEvent.click(within(dialog).getByRole('tab', { name: '兑换码激活' }));
    const emailInput = within(dialog).getByLabelText('绑定邮箱') as HTMLInputElement;
    const codeInput = within(dialog).getByLabelText('Pro 兑换码') as HTMLInputElement;
    const redeemConsentBox = dialog.querySelector(
      '.vip-legal-consent input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(redeemConsentBox.checked).toBe(false);
    fireEvent.click(redeemConsentBox);
    fireEvent.input(emailInput, { target: { value: 'founder@qq.com' } });
    fireEvent.input(codeInput, { target: { value: 'BAD-CODE' } });
    fireEvent.submit(emailInput.closest('form')!);

    await waitFor(() => {
      expect(within(dialog).getByText('兑换码无效，请检查拼写后重试')).toBeTruthy();
    });

    fireEvent.input(codeInput, { target: { value: 'JOMO-L-9999-ABCD' } });
    fireEvent.submit(emailInput.closest('form')!);

    // Modal closes, topbar upgrades to 会员 + Pro 会员 (emerald unlocked), Discover promo hides
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'JOMO Pro 会员与登录' })).toBeNull();
    });
    expect(within(header).getByRole('button', { name: '会员' })).toBeTruthy();
    const unlockedBtn = header.querySelector('button.vip-cta-gold.is-unlocked') as HTMLButtonElement;
    expect(unlockedBtn).toBeTruthy();
    expect(unlockedBtn.textContent?.trim()).toBe('Pro 会员');
    expect(document.querySelector('section.vip-discover-promo')).toBeNull();

    // 3. Click 会员 -> shows founder badge #018 and logout -> reverts to Free
    fireEvent.click(within(header).getByRole('button', { name: '会员' }));
    const memberDialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });
    expect(memberDialog.textContent).toContain('#018');
    fireEvent.click(within(memberDialog).getByRole('button', { name: /退出登录/ }));

    await waitFor(() => {
      expect(within(header).getByRole('button', { name: '登录' })).toBeTruthy();
      expect(within(header).getByRole('button', { name: '获取 Pro' })).toBeTruthy();
      expect(document.querySelector('section.vip-discover-promo')).toBeTruthy();
    });

    // 4. Click 登录 -> opens directly on 邮箱登录 tab -> 2-step OTP restores Pro session
    fireEvent.click(within(header).getByRole('button', { name: '登录' }));
    const loginDialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });
    const loginConsentBox = loginDialog.querySelector(
      '.vip-legal-consent input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(loginConsentBox.checked).toBe(false);
    fireEvent.click(loginConsentBox);
    const loginEmailInput = within(loginDialog).getByLabelText('会员邮箱') as HTMLInputElement;
    fireEvent.input(loginEmailInput, { target: { value: 'founder@qq.com' } });
    fireEvent.submit(loginEmailInput.closest('form')!);

    await waitFor(() => {
      expect(within(loginDialog).getByLabelText('6 位一次性验证码')).toBeTruthy();
    });
    const otpInput = within(loginDialog).getByLabelText('6 位一次性验证码') as HTMLInputElement;
    fireEvent.input(otpInput, { target: { value: '654321' } });
    fireEvent.submit(otpInput.closest('form')!);

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'JOMO Pro 会员与登录' })).toBeNull();
      expect(header.querySelector('button.vip-cta-gold.is-unlocked')).toBeTruthy();
    });
  });

  it('integrates 归档 mode with /api/archive/[period]: renders 3 server-truncated historical preview rows + golden fade PRO 归档 gate with inline quick-redeem, then auto-expands full archive upon Pro unlock (and degrades cleanly on static 404)', async () => {
    const makeHistoricalSignal = (n: number, period: string) => ({
      ...SAMPLE_FROZEN_MONTHLY.signals[1]!,
      id: `repo:hist-${period}/proj-${n}`,
      title_en: `hist-${period}/proj-${n} — Historical AI Project #${n}`,
      title_zh: `历史归档项目 ${period} #${n}`,
      summary_zh: `这是 ${period} 的第 ${n} 条历史开源项目。`,
      primary_metric: {
        ...SAMPLE_FROZEN_MONTHLY.signals[1]!.primary_metric,
        source: 'GitHub 历史归档',
        source_id: 'github_archive',
        current: 5000 - n * 300,
        delta_month: 2000 - n * 200,
        delta_kind: 'monthly' as const,
      },
      sources: {
        github_archive: {
          label: 'GitHub 历史归档',
          value: `${5000 - n * 300}★`,
          delta: `+${2000 - n * 200}★`,
          url: `https://github.com/hist-${period}/proj-${n}`,
          raw_value: 5000 - n * 300,
          raw_delta: 2000 - n * 200,
        },
      },
    });

    const octSignals = [1, 2, 3, 4, 5].map((n) => makeHistoricalSignal(n, '2026-10'));
    const augSignals = [1].map((n) => makeHistoricalSignal(n, '2026-08'));

    const octEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-10',
      signals: octSignals,
    };
    const augEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-08',
      signals: augSignals,
    };

    const tieredIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!,
        {
          ...SAMPLE_INDEX.months[1]!,
          section_counts: { 'open-source': 1, papers: 0 },
        },
        {
          period: '2026-10',
          label: '2026 年 10 月',
          frozen: true,
          total_signals: 5,
          path: 'editions/monthly/2026-10.json',
          section_counts: { 'open-source': 5, papers: 0 },
        },
        {
          period: '2026-08',
          label: '2026 年 8 月',
          frozen: true,
          total_signals: 1,
          path: 'editions/monthly/2026-08.json',
          section_counts: { 'open-source': 1, papers: 0 },
        },
      ],
    };

    let unlocked = false;
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: unlocked,
            tier: unlocked ? 'pro_annual' : 'free',
            isPro: unlocked,
            email: unlocked ? 'student@edu.cn' : null,
            maskedEmail: unlocked ? 'st***@edu.cn' : null,
            founderNo: null,
            activatedAt: unlocked ? '2026-12-17T09:00:00Z' : null,
            expiresAt: unlocked ? '2027-12-17T09:00:00Z' : null,
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      if (url === '/editions/monthly/2026-11.json') {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url === '/api/archive/2026-10?section=open-source') {
        if (!unlocked) {
          return new Response(
            JSON.stringify({
              locked: true,
              preview_limit: 3,
              total_in_section: 5,
              period: '2026-10',
              label: '2026 年 10 月',
              frozen: true,
              section: 'open-source',
              preview_signals: octSignals.slice(0, 3),
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ...octEdition, locked: false }), { status: 200 });
      }
      if (url === '/api/archive/2026-08?section=open-source') {
        if (!unlocked) {
          return new Response(
            JSON.stringify({
              locked: true,
              preview_limit: 3,
              total_in_section: 1,
              period: '2026-08',
              label: '2026 年 8 月',
              frozen: true,
              section: 'open-source',
              preview_signals: augSignals.slice(0, 3),
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ...augEdition, locked: false }), { status: 200 });
      }
      if (url === '/api/vip/redeem' && init?.method === 'POST') {
        unlocked = true;
        return new Response(
          JSON.stringify({
            ok: true,
            plan: 'annual',
            founderNo: null,
            upgradeCreditCny: 0,
            account: {
              authenticated: true,
              tier: 'pro_annual',
              isPro: true,
              email: 'student@edu.cn',
              maskedEmail: 'st***@edu.cn',
              founderNo: null,
              activatedAt: '2026-12-17T09:00:00Z',
              expiresAt: '2027-12-17T09:00:00Z',
              hasApiToken: false,
              alert: null,
            },
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = render(
      <Workbench initialIndex={tieredIndex} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );

    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );

    // 1. Free user sees ONLY the 3 server-truncated preview items + golden fade PRO 归档 card
    await waitFor(() => {
      expect(document.querySelector('[data-vip-gate="A"]')).toBeTruthy();
      expect(document.querySelectorAll('.vip-archive-preview-wrap .vb-list-row')).toHaveLength(3);
    });
    expect(document.body.textContent).toContain('历史归档项目 2026-10 #1');
    expect(document.body.textContent).toContain('历史归档项目 2026-10 #3');
    expect(document.body.textContent).not.toContain('历史归档项目 2026-10 #4');
    // Older private months must NEVER be requested from static /editions/monthly/
    expect(requestedUrls).not.toContain('/editions/monthly/2026-10.json');
    expect(requestedUrls).not.toContain('/editions/monthly/2026-08.json');

    const gate = document.querySelector('[data-vip-gate="A"]') as HTMLElement;
    expect(gate.querySelector('.vip-gate-a-fade')).toBeTruthy();
    expect(gate.textContent).toContain('PRO 归档');
    expect(gate.textContent).toContain('本月与上月榜单永久免费');
    expect(gate.textContent).toContain('4 个月');

    // Clicking a historical preview row opens its details in the right bilingual inspector
    const secondPreviewRow = document.querySelector(
      '.vip-archive-preview-wrap .vb-list-row[data-signal-id="repo:hist-2026-10/proj-2"]',
    ) as HTMLElement;
    expect(secondPreviewRow).toBeTruthy();
    fireEvent.click(secondPreviewRow);
    const inspector = screen.getByLabelText('双语详情检视台');
    expect(inspector.textContent).toContain('Historical AI Project #2');

    // 2. Redeem inline on the PRO 归档 quick-redeem form -> auto-reloads all 4 months!
    const quickForm = gate.querySelector('form.vip-quick-redeem') as HTMLFormElement;
    const quickEmail = quickForm.querySelector('input[type="email"]') as HTMLInputElement;
    const quickCode = quickForm.querySelector('input[type="text"]') as HTMLInputElement;
    const quickConsentBox = quickForm.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(quickConsentBox.checked).toBe(false);
    fireEvent.click(quickConsentBox);
    fireEvent.input(quickEmail, { target: { value: 'student@edu.cn' } });
    fireEvent.input(quickCode, { target: { value: 'JOMO-A-1111-2222' } });
    fireEvent.submit(quickForm);

    await waitFor(() => {
      expect(document.querySelector('[data-vip-gate="A"]')).toBeNull();
      const monthGroups = document.querySelectorAll('.archive-month-group');
      expect(monthGroups).toHaveLength(4);
    });
    expect(document.body.textContent).toContain('历史归档项目 2026-10 #4');
    expect(document.body.textContent).toContain('历史归档项目 2026-10 #5');
    expect(document.body.textContent).toContain('历史归档项目 2026-08 #1');

    view.unmount();

    // 3. Static-mirror fallback: 404 on /api/vip/me and /api/archive/* shows ZERO red error alert
    const staticFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', staticFetch);

    render(
      <Workbench initialIndex={tieredIndex} initialEdition={SAMPLE_MONTHLY} basePath="/jomo-ai" />,
    );
    const topNavStatic = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNavStatic.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-vip-gate="A"]')).toBeTruthy();
    });
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('renders 导出 MD / llms.txt and 推送订阅 in non-package-pulse Section toolbars: Free opens Pricing Modal, Pro opens VipToolsDrawer wired to /api/export, /api/vip/token/rotate, /api/vip/alerts, and /api/vip/alerts/test', async () => {
    // Part A: Free user sees PRO micro-badges -> clicking opens Pricing Modal; 风向标 omits Pro tools
    const freeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: false,
            tier: 'free',
            isPro: false,
            email: null,
            maskedEmail: null,
            founderNo: null,
            activatedAt: null,
            expiresAt: null,
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', freeFetch);

    const freeView = render(
      <Workbench initialIndex={SAMPLE_INDEX} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );
    const navFree = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(navFree.querySelector('[data-section-id="open-source"]') as HTMLElement);

    const toolsGroup = screen.getByRole('group', { name: 'Pro 工作流工具' });
    const exportBtnFree = within(toolsGroup).getByRole('button', { name: /导出 MD \/ llms\.txt/ });
    const alertsBtnFree = within(toolsGroup).getByRole('button', { name: /推送订阅/ });
    expect(exportBtnFree.querySelector('.vip-mini-tag-gold')?.textContent).toBe('PRO');
    expect(alertsBtnFree.querySelector('.vip-mini-tag-gold')?.textContent).toBe('PRO');

    fireEvent.click(exportBtnFree);
    expect(screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' })).toBeTruthy();

    // 风向标 (package-pulse) must NOT render Pro tools bar
    fireEvent.click(navFree.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    expect(screen.queryByRole('group', { name: 'Pro 工作流工具' })).toBeNull();
    freeView.unmount();

    // Part B: Pro user opens VipToolsDrawer with real /api/export, token rotate, and alerts config + test
    let savedAlertBody: Record<string, unknown> | null = null;
    const writeTextMock = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const proFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: true,
            tier: 'pro_lifetime',
            isPro: true,
            email: 'pro@jomo.ai',
            maskedEmail: 'pr***@jomo.ai',
            founderNo: 7,
            activatedAt: '2026-12-01T00:00:00Z',
            expiresAt: null,
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/export?')) {
        const parsed = new URL(url, 'http://localhost');
        const fmt = parsed.searchParams.get('format');
        const sec = parsed.searchParams.get('section');
        if (fmt === 'llms') {
          return new Response(`# JOMO llms.txt (${sec})\n- claude-agent-sandbox`, { status: 200 });
        }
        if (fmt === 'json') {
          return new Response(JSON.stringify({ section: sec, count: 5 }), { status: 200 });
        }
        return new Response(`## Markdown Digest (${sec})\n1. claude-agent-sandbox`, { status: 200 });
      }
      if (url === '/api/vip/token/rotate' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, token: 'jomo_pat_secret_123456' }), {
          status: 200,
        });
      }
      if (url === '/api/vip/alerts' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            alert: {
              enabled: false,
              channel: 'feishu',
              target: '',
              sections: [],
              lastDispatchedAt: null,
            },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/vip/alerts' && init?.method === 'PUT') {
        savedAlertBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ok: true,
            alert: { ...savedAlertBody, lastDispatchedAt: null },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/vip/alerts/test' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, message: '飞书测试推送已送达（200 OK）' }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', proFetch);

    render(
      <Workbench initialIndex={SAMPLE_INDEX} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );

    const navPro = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(navPro.querySelector('[data-section-id="open-source"]') as HTMLElement);

    await waitFor(() => {
      const grp = screen.getByRole('group', { name: 'Pro 工作流工具' });
      expect(grp.querySelector('.vip-mini-tag-gold')).toBeNull();
    });

    const toolsPro = screen.getByRole('group', { name: 'Pro 工作流工具' });
    fireEvent.click(within(toolsPro).getByRole('button', { name: '导出 MD / llms.txt' }));

    const drawer = screen.getByRole('dialog', { name: 'Pro 工作流控制台' });
    await waitFor(() => {
      expect(drawer.querySelector('.vip-code-preview')?.textContent).toContain('Markdown Digest');
    });

    // Switch format to llms.txt -> fetches real /api/export?format=llms
    fireEvent.click(within(drawer).getByRole('button', { name: 'llms.txt' }));
    await waitFor(() => {
      expect(drawer.querySelector('.vip-code-preview')?.textContent).toContain('# JOMO llms.txt');
    });

    // Copy content uses navigator.clipboard.writeText
    fireEvent.click(within(drawer).getByRole('button', { name: '复制内容' }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(expect.stringContaining('# JOMO llms.txt'));
    });

    // Rotate personal read-only API Token -> displays plaintext token once + RSS & MCP snippets
    fireEvent.click(within(drawer).getByRole('button', { name: /生成 \/ 重置 Token/ }));
    await waitFor(() => {
      expect(drawer.textContent).toContain('jomo_pat_secret_123456');
      expect(drawer.textContent).toContain('/api/rss?token=jomo_pat_secret_123456');
      expect(drawer.textContent).toContain('/api/mcp');
    });

    // Switch to 推送订阅 tab -> configure Feishu webhook, save, and send test alert
    fireEvent.click(within(drawer).getByRole('tab', { name: '推送订阅' }));
    await waitFor(() => {
      expect(within(drawer).getByLabelText('推送目标地址')).toBeTruthy();
    });
    const enabledToggle = within(drawer).getByLabelText('启用每日爆款异动推送') as HTMLInputElement;
    if (!enabledToggle.checked) {
      fireEvent.click(enabledToggle);
    }
    const targetInput = within(drawer).getByLabelText('推送目标地址') as HTMLInputElement;
    fireEvent.input(targetInput, {
      target: { value: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: '保存推送配置' }));

    await waitFor(() => {
      expect(drawer.textContent).toContain('推送订阅配置已保存');
      expect(savedAlertBody).toEqual(
        expect.objectContaining({
          enabled: true,
          channel: 'feishu',
          target: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123',
        }),
      );
    });

    fireEvent.click(within(drawer).getByRole('button', { name: '发送测试推送' }));
    await waitFor(() => {
      expect(drawer.textContent).toContain('飞书测试推送已送达（200 OK）');
    });
  });

  it('review fixes: honest locked archive/static-mirror copy & hidden filters, cross-month ⌘K archive search, modal keyboard coordination, logout drawer cleanup, alert fetch error surfacing, and no package-pulse alert checkbox', async () => {
    const augEdition: Edition = {
      ...SAMPLE_FROZEN_MONTHLY,
      period: '2026-08',
      generated_at: '2026-09-01T06:20:00+08:00',
      signals: [
        {
          ...SAMPLE_FROZEN_MONTHLY.signals[1]!,
          id: 'repo:aug-lab/sparse-kv-unique',
          title_en: 'aug-lab/sparse-kv-unique — Historical Sparse KV',
          title_zh: '历史八月专属稀疏引擎',
          summary_zh: '仅存在于 2026-08 归档中的跨月搜索目标。',
          tags: ['推理优化'],
          published_at: '2026-08-19T00:00:00Z',
        },
      ],
    };

    const octSignals = [1, 2, 3, 4, 5].map((n) => ({
      ...SAMPLE_FROZEN_MONTHLY.signals[1]!,
      id: `repo:oct-rev/proj-${n}`,
      title_en: `oct-rev/proj-${n}`,
      title_zh: `十月项目 #${n}`,
      summary_zh: `十月项目摘要 #${n}`,
    }));

    const multiIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!, // 2026-12: open-source=5
        { ...SAMPLE_INDEX.months[1]!, section_counts: { 'open-source': 1 } }, // 2026-11: open-source=1
        {
          period: '2026-10',
          label: '2026 年 10 月',
          frozen: true,
          total_signals: 5,
          path: 'editions/monthly/2026-10.json',
          section_counts: { 'open-source': 5 },
        },
        {
          period: '2026-08',
          label: '2026 年 8 月',
          frozen: true,
          total_signals: 1,
          path: 'editions/monthly/2026-08.json',
          section_counts: { 'open-source': 1 },
        },
      ],
    };

    // Part A: Locked archive (API mode) shows total 12 items in toolbar hint and hides SOURCE/TAG strips
    const lockedFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: false,
            tier: 'free',
            isPro: false,
            email: null,
            maskedEmail: null,
            founderNo: null,
            activatedAt: null,
            expiresAt: null,
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      if (url === '/editions/monthly/2026-11.json') {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url === '/api/archive/2026-10?section=open-source') {
        return new Response(
          JSON.stringify({
            locked: true,
            preview_limit: 3,
            total_in_section: 5,
            period: '2026-10',
            label: '2026 年 10 月',
            frozen: true,
            section: 'open-source',
            preview_signals: octSignals.slice(0, 3),
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', lockedFetch);

    const viewA = render(
      <Workbench initialIndex={multiIndex} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );
    const navA = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(navA.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-vip-gate="A"]')).toBeTruthy();
    });

    const toolbarHintA = document.querySelector('.vb-toolbar-hint')?.textContent ?? '';
    expect(toolbarHintA).toContain('共 12 条（免费预览前 3 条）');
    expect(toolbarHintA).not.toContain('共 3 条');
    // Non-functional filter strips must be hidden while paywall is active
    expect(document.querySelector('.vb-source-pills')).toBeNull();
    expect(document.querySelector('.vb-tag-strip')).toBeNull();

    // Opening VipPricingModal suppresses ⌘K global search and ArrowDown row navigation
    fireEvent.click(within(document.querySelector('header.topbar') as HTMLElement).getByRole('button', { name: '获取 Pro' }));
    expect(screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();
    viewA.unmount();

    // Part B: Pure-static mirror fallback (lockedPreview === null) uses honest preview label
    const staticMirrorFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', staticMirrorFetch);

    const viewB = render(
      <Workbench initialIndex={multiIndex} initialEdition={SAMPLE_MONTHLY} basePath="/jomo-ai" />,
    );
    const navB = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(navB.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-vip-gate="A"]')).toBeTruthy();
    });
    const monthCountStatic = document.querySelector('.archive-month-count')?.textContent ?? '';
    expect(monthCountStatic).toContain('公开月刊预览前 3 条 / 本栏归档共 12 条');
    expect(monthCountStatic).not.toContain('当月共 12 条');
    expect(document.querySelector('.vb-source-pills')).toBeNull();
    expect(document.querySelector('.vb-tag-strip')).toBeNull();
    viewB.unmount();

    // Part C: Pro archive cross-month ⌘K search, VipToolsDrawer alert error & no package-pulse checkbox, logout clears toolsDrawerTab
    let loggedOut = false;
    const proFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: !loggedOut,
            tier: loggedOut ? 'free' : 'pro_lifetime',
            isPro: !loggedOut,
            email: loggedOut ? null : 'pro@jomo.ai',
            maskedEmail: loggedOut ? null : 'pr***@jomo.ai',
            founderNo: loggedOut ? null : 5,
            activatedAt: loggedOut ? null : '2026-12-01T00:00:00Z',
            expiresAt: null,
            hasApiToken: false,
            alert: null,
          }),
          { status: 200 },
        );
      }
      if (url === '/api/vip/logout' && init?.method === 'POST') {
        loggedOut = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === '/editions/monthly/2026-11.json') {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url === '/api/archive/2026-10?section=open-source') {
        return new Response(
          JSON.stringify({ ...SAMPLE_FROZEN_MONTHLY, period: '2026-10', signals: octSignals, locked: false }),
          { status: 200 },
        );
      }
      if (url === '/api/archive/2026-08?section=open-source') {
        return new Response(JSON.stringify({ ...augEdition, locked: false }), { status: 200 });
      }
      if (url.startsWith('/api/export?')) {
        return new Response('# export ok', { status: 200 });
      }
      if (url === '/api/vip/alerts') {
        return new Response(JSON.stringify({ error: '读取推送配置服务暂不可用' }), { status: 500 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', proFetch);

    render(<Workbench initialIndex={multiIndex} initialEdition={SAMPLE_MONTHLY} basePath="/" />);
    const navC = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(navC.querySelector('[data-section-id="open-source"]') as HTMLElement);
    await waitFor(() => {
      expect(
        screen.getByRole('group', { name: 'Pro 工作流工具' }).querySelector('.vip-mini-tag-gold'),
      ).toBeNull();
    });

    // Enter Archive mode so all 4 months load into editionsByPeriod
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );
    await waitFor(() => {
      expect(document.querySelectorAll('.archive-month-group')).toHaveLength(4);
    });

    // Open ⌘K search and search for a 2026-08 signal -> must find it with period chip 2026-08 and navigate to it!
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    const searchDialog = screen.getByRole('dialog', { name: '全局检索' });
    const searchInput = within(searchDialog).getByRole('searchbox') as HTMLInputElement;
    fireEvent.input(searchInput, { target: { value: '历史八月专属稀疏引擎' } });

    const hitBtn = within(searchDialog).getByRole('option');
    expect(hitBtn.textContent).toContain('历史八月专属稀疏引擎');
    expect(hitBtn.textContent).toContain('2026-08');
    fireEvent.click(hitBtn);

    const inspector = screen.getByLabelText('双语详情检视台');
    expect(inspector.textContent).toContain('Historical Sparse KV');

    // Open VipToolsDrawer -> Alerts tab -> surfaces fetchProAlerts error & omits 风向标 checkbox
    fireEvent.click(within(screen.getByRole('group', { name: 'Pro 工作流工具' })).getByRole('button', { name: '推送订阅' }));
    const toolsDrawer = screen.getByRole('dialog', { name: 'Pro 工作流控制台' });
    await waitFor(() => {
      expect(toolsDrawer.textContent).toContain('读取推送配置服务暂不可用');
    });
    const sectionsGroup = within(toolsDrawer).getByRole('group', { name: '关注栏目选择' });
    expect(sectionsGroup.textContent).not.toContain('风向标');
    expect(sectionsGroup.querySelectorAll('input[type="checkbox"]')).toHaveLength(7);

    // While toolsDrawer is open, ⌘K does NOT open SearchModal
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog', { name: '全局检索' })).toBeNull();

    // Close toolsDrawer, open member modal, logout -> toolsDrawer stays closed and pro status reverts
    fireEvent.click(within(toolsDrawer).getByRole('button', { name: '关闭工作流控制台' }));
    expect(screen.queryByRole('dialog', { name: 'Pro 工作流控制台' })).toBeNull();
    fireEvent.click(within(document.querySelector('header.topbar') as HTMLElement).getByRole('button', { name: '会员' }));
    const memberDialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });
    fireEvent.click(within(memberDialog).getByRole('button', { name: /退出登录/ }));
    await waitFor(() => {
      expect(within(document.querySelector('header.topbar') as HTMLElement).getByRole('button', { name: '获取 Pro' })).toBeTruthy();
    });
    expect(screen.queryByRole('dialog', { name: 'Pro 工作流控制台' })).toBeNull();
  });

  it('conditionally renders GitHub OAuth one-click login button with inline SVG only when github_oauth_enabled is true, and surfaces + cleans ?vip_auth_error URL parameter on mount', async () => {
    // 1. github_oauth_enabled: false -> button MUST be hidden
    const disabledFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: false,
            tier: 'free',
            isPro: false,
            email: null,
            maskedEmail: null,
            founderNo: null,
            activatedAt: null,
            expiresAt: null,
            hasApiToken: false,
            alert: null,
            github_oauth_enabled: false,
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', disabledFetch);

    const viewDisabled = render(
      <Workbench initialIndex={SAMPLE_INDEX} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );
    await waitFor(() => {
      expect(disabledFetch).toHaveBeenCalledWith(
        '/api/vip/me',
        expect.objectContaining({ method: 'GET' }),
      );
    });
    fireEvent.click(
      within(document.querySelector('header.topbar') as HTMLElement).getByRole('button', {
        name: '登录',
      }),
    );
    const disabledDialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });
    expect(within(disabledDialog).queryByRole('link', { name: /使用 GitHub 一键登录/ })).toBeNull();
    viewDisabled.unmount();

    // 2. github_oauth_enabled: true -> button rendered with inline SVG and same-origin start href + returnTo
    const enabledFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/vip/me') {
        return new Response(
          JSON.stringify({
            authenticated: false,
            tier: 'free',
            isPro: false,
            email: null,
            maskedEmail: null,
            founderNo: null,
            activatedAt: null,
            expiresAt: null,
            hasApiToken: false,
            alert: null,
            github_oauth_enabled: true,
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', enabledFetch);

    window.history.replaceState({}, '', '/?foo=bar&vip_auth_error=github_unverified_email#sec');
    const viewEnabled = render(
      <Workbench initialIndex={SAMPLE_INDEX} initialEdition={SAMPLE_MONTHLY} basePath="/" />,
    );

    // Automatically opens login modal on mount with friendly Chinese message AND strips vip_auth_error from URL
    const oauthDialog = await waitFor(() =>
      screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' }),
    );
    expect(within(oauthDialog).getByRole('tab', { name: '邮箱登录' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(oauthDialog.textContent).toContain('GitHub 账号缺少已验证的主邮箱');
    expect(window.location.search).toBe('?foo=bar');
    expect(window.location.hash).toBe('#sec');

    const ghLink = (await waitFor(() =>
      within(oauthDialog).getByRole('link', { name: /使用 GitHub 一键登录/ }),
    )) as HTMLAnchorElement;
    // Before consent is checked, href MUST be omitted so middle-click / "Open in new tab" cannot bypass consent
    expect(ghLink.hasAttribute('href')).toBe(false);
    expect(ghLink.getAttribute('href')).toBeNull();
    expect(ghLink.querySelector('svg')).toBeTruthy();
    expect(ghLink.querySelector('img')).toBeNull();

    // Once legal consent is checked, href is populated with same-origin start URL + returnTo
    const oauthConsent = oauthDialog.querySelector(
      '.vip-legal-consent input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(oauthConsent.checked).toBe(false);
    fireEvent.click(oauthConsent);
    expect(ghLink.getAttribute('href')).toBe(
      '/api/vip/auth/github/start?returnTo=%2F%3Ffoo%3Dbar%23sec',
    );

    viewEnabled.unmount();
    window.history.replaceState({}, '', '/');
  });

  it('enforces unchecked-by-default legal consent across Pricing/Redeem/OTP/GitHub OAuth/Archive quick-redeem, renders inspector disclaimer, supports self-service account deletion with secondary confirmation, and keeps semantic h1 on all tabs', async () => {
    let isDeleted = false;
    let isLoggedIn = false;
    const calledEndpoints: string[] = [];
    let deleteRequestInit: RequestInit | undefined;

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calledEndpoints.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/vip/me')) {
        return new Response(
          JSON.stringify(
            isLoggedIn && !isDeleted
              ? {
                  authenticated: true,
                  tier: 'pro_annual',
                  isPro: true,
                  email: 'member@edu.cn',
                  maskedEmail: 'me***@edu.cn',
                  founderNo: null,
                  activatedAt: '2026-12-18T00:00:00Z',
                  expiresAt: '2027-12-18T00:00:00Z',
                  hasApiToken: false,
                  alert: null,
                  github_oauth_enabled: true,
                }
              : {
                  authenticated: false,
                  tier: 'free',
                  isPro: false,
                  email: null,
                  maskedEmail: null,
                  founderNo: null,
                  activatedAt: null,
                  expiresAt: null,
                  hasApiToken: false,
                  alert: null,
                  github_oauth_enabled: true,
                },
          ),
          { status: 200 },
        );
      }
      if (url.endsWith('/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url.includes('/api/archive/2026-10')) {
        return new Response(
          JSON.stringify({
            locked: true,
            preview_limit: 3,
            total_in_section: 5,
            period: '2026-10',
            label: '2026 年 10 月',
            frozen: true,
            section: 'open-source',
            preview_signals: SAMPLE_FROZEN_MONTHLY.signals.slice(0, 2),
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/vip/redeem') && init?.method === 'POST') {
        isLoggedIn = true;
        return new Response(
          JSON.stringify({
            ok: true,
            plan: 'annual',
            founderNo: null,
            upgradeCreditCny: 0,
            account: {
              authenticated: true,
              tier: 'pro_annual',
              isPro: true,
              email: 'member@edu.cn',
              maskedEmail: 'me***@edu.cn',
              founderNo: null,
              activatedAt: '2026-12-18T00:00:00Z',
              expiresAt: '2027-12-18T00:00:00Z',
              hasApiToken: false,
              alert: null,
              github_oauth_enabled: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/vip/auth/request-otp') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, message: '验证码已发送' }), { status: 200 });
      }
      if (url.endsWith('/api/vip/account/delete') && init?.method === 'POST') {
        deleteRequestInit = init;
        isDeleted = true;
        isLoggedIn = false;
        return new Response(JSON.stringify({ ok: true, deleted: true }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const multiIndex: EditionIndex = {
      ...SAMPLE_INDEX,
      months: [
        SAMPLE_INDEX.months[0]!,
        SAMPLE_INDEX.months[1]!,
        {
          period: '2026-10',
          label: '2026 年 10 月',
          frozen: true,
          total_signals: 5,
          path: 'editions/monthly/2026-10.json',
          section_counts: { 'open-source': 5 },
        },
      ],
    };

    render(
      <Workbench initialIndex={multiIndex} initialEdition={SAMPLE_MONTHLY} basePath="/jomo-ai" />,
    );

    // 1. Inspector renders lightweight disclaimer note + basePath-safe /legal/disclaimer link
    const topNav = screen.getByRole('navigation', { name: '主栏目导航' });
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    expect(document.querySelector('h1.vb-toolbar-title')?.textContent).toBe('开源飙升');

    const inspector = screen.getByLabelText('双语详情检视台');
    expect(inspector.textContent).toContain('元数据源自公开平台');
    expect(inspector.textContent).toContain('AI 辅助译介仅供参考');
    const disclaimerLink = within(inspector).getByRole('link', {
      name: '版权/纠错联系',
    }) as HTMLAnchorElement;
    expect(disclaimerLink.getAttribute('href')).toBe('/jomo-ai/legal/disclaimer');
    expect(disclaimerLink.getAttribute('target')).toBe('_blank');

    // 风向标 also renders semantic h1
    fireEvent.click(topNav.querySelector('[data-section-id="package-pulse"]') as HTMLElement);
    expect(document.querySelector('h1.vb-toolbar-title')?.textContent).toContain('风向标');

    // 2. Archive quick-redeem gate has unchecked consent box -> blocks submit with ZERO fetch
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    fireEvent.click(
      screen.getByLabelText('栏目日期切换').querySelector('button[data-date-tab="archive"]')!,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-vip-gate="A"]')).toBeTruthy();
    });
    const gate = document.querySelector('[data-vip-gate="A"]') as HTMLElement;
    const quickForm = gate.querySelector('form.vip-quick-redeem') as HTMLFormElement;
    const quickConsent = quickForm.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const quickSubmitBtn = within(quickForm).getByRole('button', { name: '激活' });
    expect(quickConsent).toBeTruthy();
    expect(quickConsent.checked).toBe(false);
    // Consent checkbox MUST precede 激活 submit button in DOM order
    expect(
      Boolean(quickConsent.compareDocumentPosition(quickSubmitBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    fireEvent.input(quickForm.querySelector('input[type="email"]')!, {
      target: { value: 'member@edu.cn' },
    });
    fireEvent.input(quickForm.querySelector('input[type="text"]')!, {
      target: { value: 'JOMO-A-TEST-0001' },
    });
    fireEvent.submit(quickForm);
    expect(calledEndpoints.some((e) => e.includes('/api/vip/redeem'))).toBe(false);
    expect(quickForm.textContent).toContain('请先阅读并勾选同意');

    // 3. Pricing modal: unchecked consent blocks upgrade CTA, redeem submit, OTP submit, AND GitHub OAuth click
    const header = document.querySelector('header.topbar') as HTMLElement;
    fireEvent.click(within(header).getByRole('button', { name: '获取 Pro' }));
    const dialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });

    // Upgrade tab
    const upgradeConsent = dialog.querySelector(
      '.vip-legal-consent input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(upgradeConsent).toBeTruthy();
    expect(upgradeConsent.checked).toBe(false);
    expect(dialog.querySelector('a[href="/jomo-ai/legal/terms"]')).toBeTruthy();
    expect(dialog.querySelector('a[href="/jomo-ai/legal/privacy"]')).toBeTruthy();
    expect(dialog.querySelector('a[href="/jomo-ai/legal/vip"]')).toBeTruthy();
    expect(dialog.querySelector('a[href="/jomo-ai/legal/disclaimer"]')).toBeTruthy();

    const annualLink = within(dialog).getByRole('link', {
      name: /前往爱发电获取年付码/,
    }) as HTMLAnchorElement;
    const lifetimeLink = within(dialog).getByRole('link', {
      name: /前往爱发电获取终身早鸟/,
    }) as HTMLAnchorElement;
    // Consent checkbox MUST precede BOTH Pro Annual and Lifetime checkout CTAs in DOM order
    expect(
      Boolean(
        upgradeConsent.compareDocumentPosition(annualLink) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        upgradeConsent.compareDocumentPosition(lifetimeLink) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    // While unchecked, NO href attribute on checkout links (immune to middle-click / open-in-new-tab bypass)
    expect(annualLink.hasAttribute('href')).toBe(false);
    expect(lifetimeLink.hasAttribute('href')).toBe(false);

    const blockedAnnualClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(annualLink, blockedAnnualClick);
    expect(blockedAnnualClick.defaultPrevented).toBe(true);
    expect(within(dialog).getByRole('tab', { name: /开通 Pro/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(dialog.textContent).toContain('请先阅读并勾选同意');

    // Once checked, both Afdian checkout links expose their real ifdian.net item URLs with safe new-tab attrs
    fireEvent.click(upgradeConsent);
    expect(upgradeConsent.checked).toBe(true);
    expect(annualLink.getAttribute('href')).toBe(
      'https://ifdian.net/item/cc69a38cfad811f1b7d1525400c8052f',
    );
    expect(annualLink.getAttribute('target')).toBe('_blank');
    expect(annualLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(lifetimeLink.getAttribute('href')).toBe(
      'https://ifdian.net/item/d8e681a2fad811f18a1352540083324c',
    );
    expect(lifetimeLink.getAttribute('target')).toBe('_blank');
    expect(lifetimeLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(dialog.querySelector('a[href="https://ifdian.net/a/joy101"]')).toBeTruthy();

    // Login tab -> consent checkbox precedes GitHub OAuth & OTP submit; GitHub OAuth has NO href while unchecked
    fireEvent.click(within(dialog).getByRole('tab', { name: '邮箱登录' }));
    const loginConsent = dialog.querySelector(
      '.vip-legal-consent input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(loginConsent.checked).toBe(false);

    const ghLink = (await waitFor(() =>
      within(dialog).getByRole('link', { name: /使用 GitHub 一键登录/ }),
    )) as HTMLAnchorElement;
    const otpSubmitBtn = within(dialog).getByRole('button', { name: '发送邮箱登录验证码' });
    expect(
      Boolean(loginConsent.compareDocumentPosition(ghLink) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(loginConsent.compareDocumentPosition(otpSubmitBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    // While unchecked, NO href attribute on GitHub OAuth trigger (immune to middle-click / Open in new tab bypass)
    expect(ghLink.hasAttribute('href')).toBe(false);
    expect(ghLink.getAttribute('href')).toBeNull();
    const blockedGhEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(ghLink, blockedGhEvent);
    expect(blockedGhEvent.defaultPrevented).toBe(true);
    expect(dialog.textContent).toContain('请先阅读并勾选同意');

    const loginEmailInput = within(dialog).getByLabelText('会员邮箱') as HTMLInputElement;
    fireEvent.input(loginEmailInput, { target: { value: 'member@edu.cn' } });
    fireEvent.submit(loginEmailInput.closest('form')!);
    expect(calledEndpoints.some((e) => e.includes('/api/vip/auth/request-otp'))).toBe(false);

    // Once checked, GitHub OAuth href is populated and click is NOT blocked
    fireEvent.click(loginConsent);
    expect(loginConsent.checked).toBe(true);
    expect(ghLink.getAttribute('href')).toContain('/jomo-ai/api/vip/auth/github/start?returnTo=');
    const allowedGhEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(ghLink, allowedGhEvent);
    expect(allowedGhEvent.defaultPrevented).toBe(false);

    // Switch to Redeem tab -> consent checkbox precedes submit button; unchecked blocks fetch; checking enables submit & logs in!
    fireEvent.click(within(dialog).getByRole('tab', { name: '兑换码激活' }));
    const redeemConsent = dialog.querySelector(
      '.vip-legal-consent input[type="checkbox"]',
    ) as HTMLInputElement;
    const redeemSubmitBtn = within(dialog).getByRole('button', { name: '立即验证并激活 Pro' });
    expect(redeemConsent.checked).toBe(false);
    expect(
      Boolean(
        redeemConsent.compareDocumentPosition(redeemSubmitBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    fireEvent.input(within(dialog).getByLabelText('绑定邮箱'), {
      target: { value: 'member@edu.cn' },
    });
    fireEvent.input(within(dialog).getByLabelText('Pro 兑换码'), {
      target: { value: 'JOMO-A-TEST-0001' },
    });
    fireEvent.submit(within(dialog).getByLabelText('绑定邮箱').closest('form')!);
    expect(calledEndpoints.some((e) => e.includes('/api/vip/redeem'))).toBe(false);

    // Check consent and submit -> succeeds!
    fireEvent.click(redeemConsent);
    expect(redeemConsent.checked).toBe(true);
    fireEvent.submit(within(dialog).getByLabelText('绑定邮箱').closest('form')!);

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'JOMO Pro 会员与登录' })).toBeNull();
      expect(within(header).getByRole('button', { name: '会员' })).toBeTruthy();
    });

    // 4. Member panel -> 注销账号 secondary confirmation -> calls POST /api/vip/account/delete and resets to Free
    fireEvent.click(within(header).getByRole('button', { name: '会员' }));
    const memberDialog = screen.getByRole('dialog', { name: 'JOMO Pro 会员与登录' });
    fireEvent.click(within(memberDialog).getByRole('button', { name: '注销账号' }));

    const confirmRegion = within(memberDialog).getByRole('region', { name: '注销账号二次确认' });
    expect(confirmRegion.textContent).toContain('不可逆');
    expect(confirmRegion.textContent).toContain('作废');
    expect(confirmRegion.textContent).toContain('7 天');
    expect(confirmRegion.querySelector('a[href="/jomo-ai/legal/vip"]')).toBeTruthy();

    const confirmDeleteBtn = within(confirmRegion).getByRole('button', {
      name: '确认永久注销',
    }) as HTMLButtonElement;
    expect(confirmDeleteBtn.disabled).toBe(true);

    const ackCheckbox = within(confirmRegion).getByRole('checkbox') as HTMLInputElement;
    expect(ackCheckbox.checked).toBe(false);
    fireEvent.click(ackCheckbox);
    expect(confirmDeleteBtn.disabled).toBe(false);

    fireEvent.click(confirmDeleteBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'JOMO Pro 会员与登录' })).toBeNull();
      expect(within(header).getByRole('button', { name: '登录' })).toBeTruthy();
      expect(within(header).getByRole('button', { name: '获取 Pro' })).toBeTruthy();
    });
    expect(calledEndpoints).toContain('POST /jomo-ai/api/vip/account/delete');
    expect(new Headers(deleteRequestInit?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(deleteRequestInit?.body ?? '{}'))).toEqual({ confirm: true });
    expect(document.body.textContent).toContain('账号已注销');
  });
});
