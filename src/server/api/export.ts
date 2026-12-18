import {
  SECTION_IDS,
  SECTION_MAP,
  formatMonthLabel,
  isSectionId,
  type Edition,
  type SectionId,
  type Signal,
} from '@shared/index';
import { formatSignalMetric, sortSignalsForSource } from '@src/lib/signals-view';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { requireProAccount } from './auth-guard';
import { errorResponse, jsonResponse } from './http';

const PERIOD_RE = /^\d{4}-\d{2}$/;

type ExportFormat = 'markdown' | 'json' | 'llms';

interface LoadedEditionSlice {
  period: string;
  label: string;
  frozen: boolean;
  signals: Signal[];
}

function parseExportFormat(raw: string | null): ExportFormat | null {
  if (raw === null || raw.trim() === '') return 'markdown';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'markdown' || normalized === 'md') return 'markdown';
  if (normalized === 'json') return 'json';
  if (normalized === 'llms' || normalized === 'llms.txt') return 'llms';
  return null;
}

function rankSignalsForSection(signals: readonly Signal[], section: SectionId | 'all'): Signal[] {
  const filtered =
    section === 'all' ? signals : signals.filter((sig) => sig.section === section);
  return sortSignalsForSource(filtered, 'delta', null);
}

async function loadExportSlices(
  deps: VipApiDeps,
  periodParam: string,
  section: SectionId | 'all',
): Promise<{ ok: true; resolvedPeriod: string; slices: LoadedEditionSlice[] } | { ok: false; response: Response }> {
  const index = await deps.archiveRepo.getIndex();

  if (periodParam === 'archive') {
    const orderedMonths = [...index.months].sort((a, b) => b.period.localeCompare(a.period));
    const editions = await Promise.all(
      orderedMonths.map(async (entry) => {
        const ed = await deps.archiveRepo.getEdition(entry.period);
        return { entry, edition: ed };
      }),
    );

    const slices: LoadedEditionSlice[] = [];
    for (const { entry, edition } of editions) {
      if (!edition) continue;
      slices.push({
        period: edition.period,
        label: entry.label || formatMonthLabel(edition.period),
        frozen: edition.frozen,
        signals: rankSignalsForSection(edition.signals, section),
      });
    }
    return { ok: true, resolvedPeriod: 'archive', slices };
  }

  const targetPeriod = periodParam === 'latest' || periodParam === '' ? index.latest_month : periodParam;
  if (!PERIOD_RE.test(targetPeriod)) {
    return {
      ok: false,
      response: errorResponse(400, '无效的 period 参数，应为 YYYY-MM 或 archive', 'INVALID_PERIOD'),
    };
  }

  const edition: Edition | null = await deps.archiveRepo.getEdition(targetPeriod);
  if (!edition) {
    return {
      ok: false,
      response: errorResponse(404, `未找到 ${targetPeriod} 月度归档`, 'ARCHIVE_NOT_FOUND'),
    };
  }

  const monthEntry = index.months.find((m) => m.period === targetPeriod);
  return {
    ok: true,
    resolvedPeriod: targetPeriod,
    slices: [
      {
        period: edition.period,
        label: monthEntry?.label ?? formatMonthLabel(edition.period),
        frozen: edition.frozen,
        signals: rankSignalsForSection(edition.signals, section),
      },
    ],
  };
}

function formatSectionHeading(section: SectionId | 'all'): string {
  if (section === 'all') return '全站 8 栏目';
  return `${SECTION_MAP[section].name} (${section})`;
}

function renderMarkdownExport(
  slices: LoadedEditionSlice[],
  section: SectionId | 'all',
  resolvedPeriod: string,
  exportedAt: string,
): string {
  const totalSignals = slices.reduce((sum, slice) => sum + slice.signals.length, 0);
  const lines: string[] = [
    `# JOMO AI 动态导出 — ${formatSectionHeading(section)}`,
    '',
    `- **周期**: ${resolvedPeriod === 'archive' ? `全部历史归档（${slices.length} 个月）` : resolvedPeriod}`,
    `- **条目数**: ${totalSignals}`,
    `- **导出时间**: ${exportedAt}`,
    `- **指标口径**: 各 Source 真实 Native Metric / Heat Delta（零合成评分）`,
    '',
  ];

  for (const slice of slices) {
    if (slice.signals.length === 0) continue;
    lines.push(`## ${slice.label}（${slice.period}${slice.frozen ? ' · 已冻结月刊' : ' · 本月实时'}）`, '');

    const sectionsToRender: SectionId[] =
      section === 'all'
        ? SECTION_IDS.filter((secId) => slice.signals.some((sig) => sig.section === secId))
        : [section];

    for (const secId of sectionsToRender) {
      const secSignals = slice.signals.filter((sig) => sig.section === secId);
      if (secSignals.length === 0) continue;
      if (section === 'all') {
        lines.push(`### ${SECTION_MAP[secId].name} (${secId})`, '');
      }
      for (const [idx, sig] of secSignals.entries()) {
        const metric = formatSignalMetric(sig);
        const title = sig.title_zh || sig.title_en;
        const tags = sig.tags.length > 0 ? sig.tags.join(' / ') : '未标注';
        lines.push(
          `${idx + 1}. **[${title}](${sig.url})** — \`${metric.main}\` (${metric.sourceLabel} · ${metric.sub})`,
        );
        if (sig.title_en && sig.title_en !== title) {
          lines.push(`   - 原题: ${sig.title_en}`);
        }
        if (sig.summary_zh) {
          lines.push(`   - 摘要: ${sig.summary_zh}`);
        }
        lines.push(`   - ID: \`${sig.id}\` | Tags: ${tags} | 发布: ${sig.published_at.slice(0, 10)}`);
      }
      lines.push('');
    }
  }

  return `${lines.join('\n').trim()}\n`;
}

function renderLlmsTxtExport(
  slices: LoadedEditionSlice[],
  section: SectionId | 'all',
  resolvedPeriod: string,
  exportedAt: string,
): string {
  const totalSignals = slices.reduce((sum, slice) => sum + slice.signals.length, 0);
  const lines: string[] = [
    '# JOMO AI Signal Digest (llms.txt)',
    '',
    `> Structured AI engineering & research signals with verified per-source Native Metrics (no synthetic scores).`,
    `> Scope: section=${section}, period=${resolvedPeriod}, total_signals=${totalSignals}, exported_at=${exportedAt}`,
    '',
  ];

  for (const slice of slices) {
    if (slice.signals.length === 0) continue;
    lines.push(`## Edition ${slice.period} (${slice.frozen ? 'frozen' : 'live'})`);

    const sectionsToRender: SectionId[] =
      section === 'all'
        ? SECTION_IDS.filter((secId) => slice.signals.some((sig) => sig.section === secId))
        : [section];

    for (const secId of sectionsToRender) {
      const secSignals = slice.signals.filter((sig) => sig.section === secId);
      if (secSignals.length === 0) continue;
      lines.push(`### ${SECTION_MAP[secId].name} [${secId}]`);
      for (const sig of secSignals) {
        const metric = formatSignalMetric(sig);
        const summary = (sig.summary_zh ?? sig.raw_summary_en ?? '').replace(/\s+/g, ' ').trim();
        const tags = sig.tags.join(', ');
        lines.push(
          `- [${sig.title_zh || sig.title_en}](${sig.url}) | id=${sig.id} | metric=${metric.main} (${metric.sourceLabel}: ${metric.interval}) | tags=[${tags}] | date=${sig.published_at.slice(0, 10)}${summary ? ` | summary=${summary}` : ''}`,
        );
      }
      lines.push('');
    }
  }

  return `${lines.join('\n').trim()}\n`;
}

export async function handleExport(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const guard = await requireProAccount(request, deps, {
    proRequiredMessage: '结构化导出（Markdown / JSON / llms.txt）仅限有效 Pro 会员使用',
  });
  if (!guard.ok) {
    return guard.response;
  }

  const url = new URL(request.url);
  const format = parseExportFormat(url.searchParams.get('format'));
  if (!format) {
    return errorResponse(
      400,
      '无效的 format 参数，支持 markdown、json 或 llms',
      'INVALID_FORMAT',
    );
  }

  const rawSection = (url.searchParams.get('section') ?? 'all').trim();
  let section: SectionId | 'all';
  if (rawSection === '' || rawSection === 'all') {
    section = 'all';
  } else if (isSectionId(rawSection)) {
    section = rawSection;
  } else {
    return errorResponse(400, `无效的栏目 ID: ${rawSection}`, 'INVALID_SECTION');
  }

  const rawPeriod = (url.searchParams.get('period') ?? '').trim();
  const loaded = await loadExportSlices(deps, rawPeriod, section);
  if (!loaded.ok) {
    return loaded.response;
  }

  const exportedAt = deps.clock.now().toISOString();
  const { resolvedPeriod, slices } = loaded;
  const filenameBase = `jomo-${section}-${resolvedPeriod}`;

  if (format === 'json') {
    const signals = slices.flatMap((slice) =>
      slice.signals.map((sig) => {
        const metric = formatSignalMetric(sig);
        return {
          ...sig,
          edition_period: slice.period,
          formatted_metric: {
            main: metric.main,
            sub: metric.sub,
            interval: metric.interval,
            kind_label: metric.kindLabel,
            source_label: metric.sourceLabel,
          },
        };
      }),
    );

    return jsonResponse(
      {
        exported_at: exportedAt,
        period: resolvedPeriod,
        section,
        total_signals: signals.length,
        months: slices.map((slice) => ({
          period: slice.period,
          label: slice.label,
          frozen: slice.frozen,
          count: slice.signals.length,
        })),
        signals,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'private, no-store',
          'Content-Disposition': `attachment; filename="${filenameBase}.json"`,
        },
      },
    );
  }

  if (format === 'llms') {
    const body = renderLlmsTxtExport(slices, section, resolvedPeriod, exportedAt);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="${filenameBase}-llms.txt"`,
      },
    });
  }

  const markdown = renderMarkdownExport(slices, section, resolvedPeriod, exportedAt);
  return new Response(markdown, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${filenameBase}.md"`,
    },
  });
}
