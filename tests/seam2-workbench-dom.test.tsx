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
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/jomo-ai/editions/monthly/2026-11.json');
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

    const fetchedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url.endsWith('/jomo-ai/editions/monthly/2026-10.json')) {
        return new Response(JSON.stringify(octEdition), { status: 200 });
      }
      if (url.endsWith('/jomo-ai/editions/monthly/2026-08.json')) {
        return new Response(JSON.stringify(augEdition), { status: 200 });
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

    // 1. Enter 开源飙升 -> click 归档 -> fetches ONLY uncached non-empty months (2026-11, 2026-10, 2026-08), NEVER 2026-12, 2026-09, or 2026-07
    fireEvent.click(topNav.querySelector('[data-section-id="open-source"]') as HTMLElement);
    const archiveBtn = screen
      .getByLabelText('栏目日期切换')
      .querySelector('button[data-date-tab="archive"]') as HTMLButtonElement;
    fireEvent.click(archiveBtn);

    await waitFor(() => {
      const monthGroups = document.querySelectorAll('.archive-month-group');
      expect(monthGroups).toHaveLength(4);
    });

    expect(fetchedUrls.sort()).toEqual([
      '/jomo-ai/editions/monthly/2026-08.json',
      '/jomo-ai/editions/monthly/2026-10.json',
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
      if (url.endsWith('/jomo-ai/editions/monthly/2026-11.json')) {
        return new Response(JSON.stringify(SAMPLE_FROZEN_MONTHLY), { status: 200 });
      }
      if (url.endsWith('/jomo-ai/editions/monthly/2026-03.json')) {
        return new Response(JSON.stringify(marEdition), { status: 200 });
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

    // 上月 (2026-11) -> ZERO fetch calls & clear starting-month empty state
    const tabsA = screen.getByLabelText('栏目日期切换');
    fireEvent.click(tabsA.querySelector('button[data-date-tab="previous"]') as HTMLButtonElement);
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(screen.getByText(/本栏自 2026-12 起开始收录，2026-11 暂无历史记录/)).toBeTruthy();

    // 归档 -> ZERO fetch calls, clear starting-month notice & renders 2026-12 package-pulse block
    fireEvent.click(tabsA.querySelector('button[data-date-tab="archive"]') as HTMLButtonElement);
    expect(fetchMock).toHaveBeenCalledTimes(0);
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
});
