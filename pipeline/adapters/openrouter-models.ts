import fs from 'node:fs';
import path from 'node:path';
import type { ControlledTag } from '@shared/index';
import { writeJsonAtomic } from '../storage';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export const OPENROUTER_MODELS_API_URL = 'https://openrouter.ai/api/v1/models';

export interface OpenRouterModelRecord {
  id: string;
  canonicalSlug?: string;
  name: string;
  created: number;
  description: string;
  contextLength: number;
  modality?: string;
  promptPricePerMillion: number | null;
  completionPricePerMillion: number | null;
}

export interface OpenRouterBaselineState {
  schema_version: 1;
  date: string;
  updated_at: string;
  prev_model_ids: string[];
  model_ids: string[];
}

const ROUTER_META_IDS = new Set(['openrouter/auto', 'openrouter/free', 'openrouter/bodybuilder']);
const VARIANT_SUFFIX_REGEX = /:(free|extended|beta|nitro|exacto|thinking)$/i;

function parsePricePerMillion(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 1_000_000 * 1000) / 1000;
}

export function parseOpenRouterModelsJson(jsonText: string): OpenRouterModelRecord[] {
  const parsed = JSON.parse(jsonText) as { data?: unknown };
  if (!Array.isArray(parsed?.data)) {
    throw new Error('OpenRouter Models payload missing data array');
  }

  const results: OpenRouterModelRecord[] = [];
  for (const raw of parsed.data as Array<Record<string, unknown>>) {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;

    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
    const canonicalSlug =
      typeof raw.canonical_slug === 'string' && raw.canonical_slug.trim()
        ? raw.canonical_slug.trim()
        : undefined;
    const created = typeof raw.created === 'number' && Number.isFinite(raw.created) ? raw.created : 0;
    const description =
      typeof raw.description === 'string' ? raw.description.replace(/\s+/g, ' ').trim() : '';
    const contextLength =
      typeof raw.context_length === 'number' && Number.isFinite(raw.context_length)
        ? Math.max(0, Math.round(raw.context_length))
        : 0;
    const arch = raw.architecture as Record<string, unknown> | undefined;
    const modality =
      typeof arch?.modality === 'string' && arch.modality.trim() ? arch.modality.trim() : undefined;
    const pricing = raw.pricing as Record<string, unknown> | undefined;

    results.push({
      id,
      ...(canonicalSlug ? { canonicalSlug } : {}),
      name,
      created,
      description,
      contextLength,
      ...(modality ? { modality } : {}),
      promptPricePerMillion: parsePricePerMillion(pricing?.prompt),
      completionPricePerMillion: parsePricePerMillion(pricing?.completion),
    });
  }

  return results;
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const rounded = Number((tokens / 1_000_000).toFixed(1));
    return `${rounded}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return tokens > 0 ? String(tokens) : '未知';
}

function formatUsd(price: number): string {
  if (price === 0) return '$0';
  if (price < 0.01) return `$${price.toFixed(4)}`;
  return `$${Number(price.toFixed(2))}`;
}

function inferModelTags(model: OpenRouterModelRecord): ControlledTag[] {
  const tags: ControlledTag[] = ['大语言模型'];
  const text = `${model.id} ${model.name} ${model.description} ${model.modality ?? ''}`.toLowerCase();
  if (/image|vision|audio|video|multimodal/.test(text)) {
    tags.push('多模态');
  }
  if (/reason|thinking|o1|o3|o4|r1/.test(text)) {
    tags.push('推理模型');
  } else if (model.contextLength >= 200_000) {
    tags.push('长上下文');
  }
  return tags.slice(0, 3);
}

function buildTemplatedChineseForModel(model: OpenRouterModelRecord): {
  titleZh: string;
  summaryZh: string;
} {
  const ctxLabel = formatContextWindow(model.contextLength);
  const titleZh =
    model.contextLength > 0
      ? `${model.name} 上线 OpenRouter（${ctxLabel} 上下文）`
      : `${model.name} 上线 OpenRouter`;

  const details: string[] = [];
  if (model.contextLength > 0) {
    details.push(`上下文窗口 ${ctxLabel} tokens`);
  }
  if (model.promptPricePerMillion !== null && model.completionPricePerMillion !== null) {
    if (model.promptPricePerMillion === 0 && model.completionPricePerMillion === 0) {
      details.push('提供免费调用额度');
    } else {
      details.push(
        `API 定价输入 ${formatUsd(model.promptPricePerMillion)} / 输出 ${formatUsd(model.completionPricePerMillion)} 每百万 tokens`,
      );
    }
  }
  if (model.modality && model.modality.includes('image')) {
    details.push('支持图文多模态输入');
  }

  const summaryZh =
    details.length > 0
      ? `OpenRouter 每日快照检测到新上线模型 ${model.name}（${model.id}），${details.join('，')}。`
      : `OpenRouter 每日快照检测到新上线模型 ${model.name}（${model.id}），现已开放 API 接入。`;

  return { titleZh, summaryZh };
}

function formatDateInShanghai(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function loadBaseline(statePath: string): OpenRouterBaselineState | null {
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8')) as OpenRouterBaselineState;
  } catch {
    return null;
  }
}

export function diffOpenRouterModels(
  currentModels: readonly OpenRouterModelRecord[],
  previousBaseline: OpenRouterBaselineState | null,
  now: Date,
  todayDate: string,
): {
  newModels: OpenRouterModelRecord[];
  nextBaseline: OpenRouterBaselineState;
} {
  const meaningfulModels = currentModels.filter((m) => !ROUTER_META_IDS.has(m.id.toLowerCase()));
  const allCurrentIds = new Set(meaningfulModels.map((m) => m.id));

  const filterVariantDuplicates = (
    candidates: readonly OpenRouterModelRecord[],
    knownIds: ReadonlySet<string>,
  ): OpenRouterModelRecord[] =>
    candidates.filter((m) => {
      if (!VARIANT_SUFFIX_REGEX.test(m.id)) return true;
      const baseId = m.id.replace(VARIANT_SUFFIX_REGEX, '');
      return !knownIds.has(baseId) && !allCurrentIds.has(baseId);
    });

  if (!previousBaseline) {
    // Cold start Day 1: emit models created within the last 14 days (if any) to avoid flooding legacy catalog
    const cutoffSec = Math.floor(now.getTime() / 1000) - 14 * 86_400;
    const recent = meaningfulModels
      .filter((m) => m.created >= cutoffSec)
      .sort((a, b) => b.created - a.created);
    const newModels = filterVariantDuplicates(recent, new Set());
    return {
      newModels,
      nextBaseline: {
        schema_version: 1,
        date: todayDate,
        updated_at: now.toISOString(),
        prev_model_ids: [],
        model_ids: [...allCurrentIds].sort(),
      },
    };
  }

  // Same-day idempotent rerun compares against prev_model_ids
  const compareBaseList =
    previousBaseline.date === todayDate
      ? previousBaseline.prev_model_ids
      : previousBaseline.model_ids;
  const knownSet = new Set(compareBaseList);

  const unseen = meaningfulModels
    .filter((m) => !knownSet.has(m.id))
    .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  const newModels = filterVariantDuplicates(unseen, knownSet);

  const unionIds = new Set([...compareBaseList, ...allCurrentIds]);
  return {
    newModels,
    nextBaseline: {
      schema_version: 1,
      date: todayDate,
      updated_at: now.toISOString(),
      prev_model_ids: compareBaseList,
      model_ids: [...unionIds].sort(),
    },
  };
}

export const openRouterModelsAdapter: SourceAdapter = {
  id: 'openrouter_models',
  name: 'OpenRouter Models Diff',
  section: 'models-benchmarks',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.openrouter_models;
    const quota = sourceCfg?.daily_quota ?? 15;
    const now = ctx.clock.now();
    const todayDate = formatDateInShanghai(now);

    const res = await ctx.httpClient.request({
      url: OPENROUTER_MODELS_API_URL,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
        Accept: 'application/json',
      },
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      throw new Error(`OpenRouter Models HTTP ${res.status}`);
    }

    const parsedModels = parseOpenRouterModelsJson(res.text);
    const statePath = ctx.dataDir
      ? path.join(ctx.dataDir, 'state/openrouter-models-baseline.json')
      : null;
    const previousBaseline = statePath ? loadBaseline(statePath) : null;

    const { newModels, nextBaseline } = diffOpenRouterModels(
      parsedModels,
      previousBaseline,
      now,
      todayDate,
    );

    if (statePath) {
      writeJsonAtomic(statePath, nextBaseline);
    }

    return newModels.slice(0, quota).map((model) => {
      const url = `https://openrouter.ai/models/${model.id}`;
      const publishedAt =
        model.created > 0 ? new Date(model.created * 1000).toISOString() : now.toISOString();
      const { titleZh, summaryZh } = buildTemplatedChineseForModel(model);
      const ctxLabel = formatContextWindow(model.contextLength);

      return {
        canonicalId: `model:or:${model.id}`,
        section: 'models-benchmarks',
        sourceId: 'openrouter_models',
        sourceLabel: 'OpenRouter',
        titleEn: `${model.name} (${model.id}) debuts on OpenRouter`,
        titleZh,
        summaryZh,
        rawSummaryEn:
          model.description ||
          `New model ${model.name} (${model.id}) listed on OpenRouter with ${ctxLabel} context.`,
        tags: inferModelTags(model),
        translationStatus: 'llm_ok',
        url,
        publishedAt,
        metricKind: 'event',
        metricValue: 1,
        nativeDelta24h: 1,
        unitLabel: '新模型',
        badge: '新上线',
        isEventSource: true,
        eventPriorTier: 'tier1',
        eventPriorScore: 70,
        sourceEntry: {
          label: 'OpenRouter',
          value: model.contextLength > 0 ? `${ctxLabel} ctx` : '新上线',
          delta: '每日 Diff 新增',
          url,
        },
      };
    });
  },
};
