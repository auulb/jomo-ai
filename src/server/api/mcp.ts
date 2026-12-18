import {
  CONTROLLED_TAGS,
  SECTIONS,
  SECTION_IDS,
  SECTION_MAP,
  isSectionId,
  type SectionId,
  type Signal,
} from '@shared/index';
import { formatSignalMetric, sortSignalsForSource } from '@src/lib/signals-view';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { requireProAccount } from './auth-guard';
import { PERIOD_RE, errorResponse, jsonResponse } from './http';

const MCP_PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_QUERY_LIMIT = 20;
const MAX_QUERY_LIMIT = 100;

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

function jsonRpcResult(id: string | number | null, result: unknown): Response {
  return jsonResponse(
    {
      jsonrpc: '2.0',
      id,
      result,
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  status = 200,
): Response {
  return jsonResponse(
    {
      jsonrpc: '2.0',
      id,
      error: { code, message },
    },
    {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
}

const MCP_TOOLS = [
  {
    name: 'query_signals',
    description:
      'Read-only search over JOMO AI signals with verified per-source Native Metrics. Supports filtering by section, period (YYYY-MM, latest, or archive), keyword query, and controlled tag.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['all', ...SECTION_IDS],
          description: 'Target section ID or "all" (default: "all").',
        },
        period: {
          type: 'string',
          description: 'Monthly edition period "YYYY-MM", "latest", or "archive" (default: "latest").',
        },
        query: {
          type: 'string',
          description: 'Optional case-insensitive keyword matching title, summary, canonical ID, or source.',
        },
        tag: {
          type: 'string',
          enum: [...CONTROLLED_TAGS],
          description: 'Optional controlled Tag filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_QUERY_LIMIT,
          description: `Max signals to return (1..${MAX_QUERY_LIMIT}, default: ${DEFAULT_QUERY_LIMIT}).`,
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: 'list_editions',
    description:
      'List all available JOMO monthly editions (period, label, frozen status, signal counts) and the 8 canonical sections.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
] as const;

function matchesQuery(sig: Signal, queryLower: string): boolean {
  if (!queryLower) return true;
  const fields = [
    sig.id,
    sig.title_en,
    sig.title_zh,
    sig.summary_zh ?? '',
    sig.raw_summary_en ?? '',
    sig.primary_metric.source,
    ...sig.tags,
  ];
  return fields.some((field) => field.toLowerCase().includes(queryLower));
}

async function runQuerySignalsTool(
  args: Record<string, unknown>,
  deps: VipApiDeps,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; message: string }> {
  const rawSection = typeof args.section === 'string' ? args.section.trim() : 'all';
  let section: SectionId | 'all';
  if (rawSection === '' || rawSection === 'all') {
    section = 'all';
  } else if (isSectionId(rawSection)) {
    section = rawSection;
  } else {
    return { ok: false, message: `Invalid section: ${rawSection}` };
  }

  const rawPeriod = typeof args.period === 'string' ? args.period.trim() : 'latest';
  const queryLower = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  const tagFilter = typeof args.tag === 'string' ? args.tag.trim() : '';

  let limit = DEFAULT_QUERY_LIMIT;
  if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
    limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, Math.floor(args.limit)));
  }

  const index = await deps.archiveRepo.getIndex();
  let targetPeriods: string[];
  if (rawPeriod === 'archive') {
    targetPeriods = [...index.months]
      .sort((a, b) => b.period.localeCompare(a.period))
      .map((m) => m.period);
  } else if (rawPeriod === '' || rawPeriod === 'latest') {
    targetPeriods = [index.latest_month];
  } else if (PERIOD_RE.test(rawPeriod)) {
    targetPeriods = [rawPeriod];
  } else {
    return {
      ok: false,
      message: `Invalid period: ${rawPeriod}. Expected YYYY-MM, "latest", or "archive".`,
    };
  }

  const matchedEntries: Array<{ period: string; signal: Signal }> = [];
  const searchedPeriods: string[] = [];

  for (const period of targetPeriods) {
    const edition = await deps.archiveRepo.getEdition(period);
    if (!edition) continue;
    searchedPeriods.push(edition.period);

    const filtered = edition.signals.filter((sig) => {
      if (section !== 'all' && sig.section !== section) return false;
      if (tagFilter && !sig.tags.includes(tagFilter as Signal['tags'][number])) return false;
      if (!matchesQuery(sig, queryLower)) return false;
      return true;
    });

    const ranked = sortSignalsForSource(filtered, 'delta', null);
    for (const signal of ranked) {
      matchedEntries.push({ period: edition.period, signal });
    }
  }

  const sliced = matchedEntries.slice(0, limit).map(({ period, signal }) => {
    const metric = formatSignalMetric(signal);
    return {
      id: signal.id,
      edition_period: period,
      section: signal.section,
      section_name: SECTION_MAP[signal.section].name,
      title_zh: signal.title_zh,
      title_en: signal.title_en,
      summary_zh: signal.summary_zh,
      url: signal.url,
      published_at: signal.published_at,
      tags: signal.tags,
      source: metric.sourceLabel,
      metric_main: metric.main,
      metric_sub: metric.sub,
      primary_metric: signal.primary_metric,
    };
  });

  return {
    ok: true,
    data: {
      section,
      period: rawPeriod || 'latest',
      periods_searched: searchedPeriods,
      total_matched: matchedEntries.length,
      returned: sliced.length,
      signals: sliced,
    },
  };
}

async function runListEditionsTool(deps: VipApiDeps): Promise<Record<string, unknown>> {
  const index = await deps.archiveRepo.getIndex();
  return {
    latest_month: index.latest_month,
    updated_at: index.updated_at,
    months: index.months.map((m) => ({
      period: m.period,
      label: m.label,
      frozen: m.frozen,
      total_signals: m.total_signals,
      section_counts: m.section_counts,
    })),
    sections: SECTIONS.map((s) => ({
      id: s.id,
      name: s.name,
      en: s.en,
      desc: s.desc,
    })),
  };
}

export async function handleMcp(request: Request, deps: VipApiDeps): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const guard = await requireProAccount(request, deps, {
    proRequiredMessage: '只读 MCP 端点仅限有效 Pro 会员使用',
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: JsonRpcRequest;
  try {
    const parsed = (await request.json()) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return jsonRpcError(null, -32600, 'Invalid JSON-RPC request object', 400);
    }
    body = parsed as JsonRpcRequest;
  } catch {
    return jsonRpcError(null, -32700, 'Parse error: invalid JSON', 400);
  }

  const reqId =
    typeof body.id === 'string' || typeof body.id === 'number' || body.id === null
      ? body.id
      : null;

  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string' || body.method.trim() === '') {
    return jsonRpcError(reqId, -32600, 'Invalid Request: jsonrpc "2.0" and method are required', 400);
  }

  const method = body.method.trim();
  const isNotification = body.id === undefined || method === 'notifications/initialized';

  if (isNotification) {
    return new Response(null, {
      status: 202,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  if (method === 'initialize') {
    return jsonRpcResult(reqId, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: 'jomo-ai-mcp',
        version: '1.0.0',
      },
    });
  }

  if (method === 'ping') {
    return jsonRpcResult(reqId, {});
  }

  if (method === 'tools/list') {
    return jsonRpcResult(reqId, { tools: MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const params = body.params && typeof body.params === 'object' ? body.params : {};
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (toolName === 'query_signals') {
      const result = await runQuerySignalsTool(args, deps);
      if (!result.ok) {
        return jsonRpcError(reqId, -32602, result.message);
      }
      return jsonRpcResult(reqId, {
        content: [{ type: 'text', text: JSON.stringify(result.data, null, 2) }],
        structuredContent: result.data,
        isError: false,
      });
    }

    if (toolName === 'list_editions') {
      const data = await runListEditionsTool(deps);
      return jsonRpcResult(reqId, {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        structuredContent: data,
        isError: false,
      });
    }

    return jsonRpcError(reqId, -32602, `Unknown tool: ${toolName || '(empty)'}`);
  }

  return jsonRpcError(reqId, -32601, `Method not found: ${method}`);
}
