// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SECTIONS, type Edition, type EditionIndex } from '@shared/index';
import { Workbench } from '@src/components/Workbench';

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../fixtures/editions');
const SAMPLE_INDEX = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'index.json'), 'utf-8'),
) as EditionIndex;
const SAMPLE_MONTHLY = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'monthly/2026-12.json'), 'utf-8'),
) as Edition;

describe('Seam 2b: Variant B Workbench DOM interactions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    cleanup();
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
});
