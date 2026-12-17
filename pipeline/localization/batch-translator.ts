import {
  CONTROLLED_TAGS,
  sanitizeTags,
  type ControlledTag,
  type SectionId,
  type SourcesConfig,
  type TranslationStatus,
} from '@shared/index';
import { inferControlledTags } from '../scoring';
import type { HttpClient } from '../types';
import { matchesStrictLocalAiFilter } from './ai-filter';
import {
  cleanTextForLocalization,
  normalizeTitleForHash,
  prepareSummaryForLocalization,
} from './cache';
import {
  callLlmProviderBatch,
  defaultSleep,
  detectProviders,
  translateTitleWithMyMemory,
  type LlmProviderConfig,
  type MyMemoryConfig,
  type ProviderRuntimeState,
} from './providers';

export const CONTENT_TITLE_MAX_LEN = 40;
export const ENTITY_TITLE_MAX_LEN = 60;
export const SUMMARY_MAX_LEN = 110;
export const MIN_SPLIT_BATCH_SIZE = 5;

const CONTENT_SECTIONS: ReadonlySet<SectionId> = new Set([
  'papers',
  'creators-labs',
  'community',
]);

export interface LocalizationCandidate {
  id: string;
  section: SectionId;
  primarySourceId: string;
  primarySourceLabel: string;
  titleEn: string;
  rawSummaryEn: string;
  metricValue: number;
  unitLabel: string;
  badge?: string;
  jomoScore: number;
  requiresAiFilter: boolean;
  contentHash: string;
}

export interface LocalizedItemResult {
  id: string;
  title_zh: string;
  summary_zh: string | null;
  tags: ControlledTag[];
  translation_status: TranslationStatus;
  provider: string;
  droppedByAiFilter: boolean;
}

interface ParsedLlmItem {
  id: string;
  is_ai_related: boolean;
  title_zh: string;
  summary_zh: string;
  tags_zh: unknown[];
}

export function buildLocalizationSystemPrompt(): string {
  return [
    '你是「JOMO 错过AI不焦虑」的技术编辑，负责将英文 AI 技术动态批量加工为克制、专业、工程视角的中文译介。',
    '请严格返回单个 JSON 对象：{"items": [{"id": "...", "is_ai_related": true, "title_zh": "...", "summary_zh": "...", "tags_zh": ["..."]}]}。',
    '规则：',
    '1. 逐条原样透传输入中的 id，不得遗漏或篡改。',
    '2. 标题（title_zh）：开源仓/模型/发版/Skill/MCP 等实体类保留规范英文原名+极简中文定位；论文/视频/博客/社区等内容类自然中文意译（≤32字，硬上限40字），保留 MCP、RAG、LoRA、Agent Skill、MoE、RLVR、FP8、CUDA 等专业术语英文原词。若 preserve_title_zh 为 true，保留原中文标题。',
    '3. 核心看点（summary_zh）：1~2句、45~85字（硬上限110字），说明解决了什么问题、核心亮点或适用场景。严禁使用「重磅」「炸裂」「颠覆」「史诗级」「最强」「震惊」「遥遥领先」等震惊体与营销词汇。',
    `4. 标签（tags_zh）：必须严格从以下 20 个受控标签白名单中选择 1~3 个，严禁自造标签：[${CONTROLLED_TAGS.join('、')}]。`,
    '5. 相关性（is_ai_related）：判断条目是否属于 AI/ML 模型、论文、Agent/Skill/MCP、训练/推理/部署工具链或工程实践；非 AI 软件开发、纯融资估值/高管八卦或情绪口水帖标记 false。',
  ].join('\n');
}

export function computeChineseCharRatio(text: string): number {
  const nonWs = text.replace(/\s+/g, '');
  if (nonWs.length === 0) return 0;
  const cjkMatches = nonWs.match(/[\u4e00-\u9fff]/g);
  return (cjkMatches?.length ?? 0) / nonWs.length;
}

export function gracefulTruncate(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  if (maxLen <= 1) return cleaned.slice(0, maxLen);

  const slice = cleaned.slice(0, maxLen - 1);
  // Prefer clean Chinese punctuation or space boundary in the last 30% of the window
  const minBoundary = Math.floor((maxLen - 1) * 0.7);
  for (let i = slice.length - 1; i >= minBoundary; i -= 1) {
    const ch = slice[i]!;
    if ('。；，、！？,.; '.includes(ch)) {
      const cut = slice.slice(0, i).trimEnd();
      if (cut.length > 0) {
        return ch === '。' ? `${cut}。` : `${cut}…`;
      }
    }
  }
  return `${slice.trimEnd()}…`;
}

export function stripMarkdownCodeFences(raw: string): string {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    text = fenced[1].trim();
  }
  const firstBrace = text.indexOf('{');
  const firstBracket = text.indexOf('[');
  if (firstBrace === -1 && firstBracket === -1) {
    return text;
  }
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    const lastBrace = text.lastIndexOf('}');
    if (lastBrace > firstBrace) {
      return text.slice(firstBrace, lastBrace + 1);
    }
  }
  if (firstBracket !== -1) {
    const lastBracket = text.lastIndexOf(']');
    if (lastBracket > firstBracket) {
      return text.slice(firstBracket, lastBracket + 1);
    }
  }
  return text;
}

export function parseLlmBatchResponse(
  rawContent: string,
  expectedIds: ReadonlySet<string>,
): Map<string, ParsedLlmItem> {
  const result = new Map<string, ParsedLlmItem>();
  const cleaned = stripMarkdownCodeFences(rawContent);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return result;
  }

  let itemsArray: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    itemsArray = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)) {
    itemsArray = (parsed as { items: unknown[] }).items;
  }
  if (!itemsArray) return result;

  for (const entry of itemsArray) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id || !expectedIds.has(id)) continue;

    const titleZh = typeof obj.title_zh === 'string' ? obj.title_zh.trim() : '';
    const summaryZh = typeof obj.summary_zh === 'string' ? obj.summary_zh.trim() : '';
    const isAiRelated = typeof obj.is_ai_related === 'boolean' ? obj.is_ai_related : true;
    const tagsRaw = Array.isArray(obj.tags_zh)
      ? obj.tags_zh
      : Array.isArray(obj.tags)
        ? obj.tags
        : [];

    if (!titleZh && isAiRelated) continue;

    result.set(id, {
      id,
      is_ai_related: isAiRelated,
      title_zh: titleZh,
      summary_zh: summaryZh,
      tags_zh: tagsRaw,
    });
  }

  return result;
}

/**
 * Checks whether a candidate can bypass LLM completely:
 * 1. package-pulse static Chinese positioning (never calls LLM)
 * 2. Native Chinese (>= 35% CJK ratio) with already-complete concise Chinese summary
 * 3. Structured numeric changes (benchmark refresh / OpenRouter model diff) without rich editorial prose
 */
function tryBypassLocalization(
  candidate: LocalizationCandidate,
  sourcesConfig: SourcesConfig,
): { bypassed: LocalizedItemResult | null; preserveTitleZh: boolean } {
  // 1. package-pulse always bypassed using static config positioning
  if (candidate.section === 'package-pulse' || candidate.id.startsWith('pkg:')) {
    const pkgName = candidate.id.replace(/^pkg:(?:pypi|npm):/, '');
    const pkgCfg =
      sourcesConfig.package_pulse.pypi.find((p) => p.name === pkgName) ??
      sourcesConfig.package_pulse.npm.find((p) => p.name === pkgName);
    return {
      bypassed: {
        id: candidate.id,
        title_zh: pkgCfg ? `${pkgCfg.name}：${pkgCfg.desc_zh}` : candidate.titleEn,
        summary_zh: pkgCfg?.desc_zh ?? null,
        tags: sanitizeTags(['生态与工具链'], candidate.section),
        translation_status: 'llm_ok',
        provider: 'static:package-pulse',
        droppedByAiFilter: false,
      },
      preserveTitleZh: false,
    };
  }

  const cleanTitle = normalizeTitleForHash(candidate.titleEn);
  const cleanSummary = prepareSummaryForLocalization(candidate.rawSummaryEn, candidate.section);
  const combinedRatio = computeChineseCharRatio(`${cleanTitle} ${cleanSummary}`);
  const titleRatio = computeChineseCharRatio(cleanTitle);

  // 2. Native Chinese >= 35%: preserve original Chinese title; skip LLM if summary is already concise Chinese
  if (combinedRatio >= 0.35 || titleRatio >= 0.35) {
    const summaryChineseRatio = computeChineseCharRatio(cleanSummary);
    const hasUsableChineseSummary = cleanSummary.length >= 15 && summaryChineseRatio >= 0.35;
    if (hasUsableChineseSummary) {
      const titleLimit = CONTENT_SECTIONS.has(candidate.section)
        ? CONTENT_TITLE_MAX_LEN
        : ENTITY_TITLE_MAX_LEN;
      return {
        bypassed: {
          id: candidate.id,
          title_zh: gracefulTruncate(cleanTitle, titleLimit),
          summary_zh: gracefulTruncate(cleanSummary, SUMMARY_MAX_LEN),
          tags: inferControlledTags(`${cleanTitle} ${cleanSummary}`, candidate.section),
          translation_status: 'llm_ok',
          provider: 'bypass:native-zh',
          droppedByAiFilter: false,
        },
        preserveTitleZh: true,
      };
    }
    return { bypassed: null, preserveTitleZh: true };
  }

  // 3. Templated structured numeric changes (bench:* / model:or:*) when no substantial editorial English text
  const isStructuredNumeric =
    candidate.id.startsWith('bench:') || candidate.id.startsWith('model:or:');
  const hasEditorialProse = cleanSummary.length >= 50 && /[a-zA-Z]{4,}\s+[a-zA-Z]{4,}\s+[a-zA-Z]{4,}/.test(cleanSummary);
  if (isStructuredNumeric && !hasEditorialProse) {
    const isBench = candidate.id.startsWith('bench:');
    const metricFragment =
      candidate.metricValue > 0
        ? `${candidate.metricValue}${candidate.unitLabel}`
        : candidate.badge || '最新记录';
    const titleZh = isBench
      ? `${gracefulTruncate(cleanTitle, 44)}（评测刷新）`
      : `${gracefulTruncate(cleanTitle, 42)}（新模型上线）`;
    const summaryZh = isBench
      ? `${candidate.primarySourceLabel} 评测榜指标更新：当前记录 ${metricFragment}，反映该模型在对应基准上的最新客观表现。`
      : `OpenRouter 新增模型接入：${cleanTitle}，支持通过统一 OpenAI 兼容接口调用与横向对比评测。`;
    const tags = inferControlledTags(
      `${cleanTitle} ${cleanSummary} ${isBench ? 'benchmark' : 'llm'}`,
      candidate.section,
    );
    return {
      bypassed: {
        id: candidate.id,
        title_zh: gracefulTruncate(titleZh, ENTITY_TITLE_MAX_LEN),
        summary_zh: gracefulTruncate(summaryZh, SUMMARY_MAX_LEN),
        tags,
        translation_status: 'llm_ok',
        provider: 'template:structured',
        droppedByAiFilter: false,
      },
      preserveTitleZh: false,
    };
  }

  return { bypassed: null, preserveTitleZh: false };
}

function finalizeLlmItem(
  candidate: LocalizationCandidate,
  parsed: ParsedLlmItem,
  providerId: string,
  preserveTitleZh: boolean,
): LocalizedItemResult {
  // One-way ai_filter protection: ONLY drop if candidate.requiresAiFilter === true
  const droppedByAiFilter = candidate.requiresAiFilter && parsed.is_ai_related === false;

  const isContentSection = CONTENT_SECTIONS.has(candidate.section);
  const titleMaxLen = isContentSection ? CONTENT_TITLE_MAX_LEN : ENTITY_TITLE_MAX_LEN;
  const rawTitle = preserveTitleZh
    ? normalizeTitleForHash(candidate.titleEn)
    : parsed.title_zh || normalizeTitleForHash(candidate.titleEn);
  const titleZh = gracefulTruncate(rawTitle, titleMaxLen);

  const summaryZh = parsed.summary_zh
    ? gracefulTruncate(parsed.summary_zh, SUMMARY_MAX_LEN)
    : null;

  const tags = sanitizeTags(parsed.tags_zh, candidate.section);

  return {
    id: candidate.id,
    title_zh: titleZh,
    summary_zh: summaryZh,
    tags,
    translation_status: 'llm_ok',
    provider: providerId,
    droppedByAiFilter,
  };
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const safeSize = Math.max(1, size);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

function buildUserBatchPayload(
  batch: readonly LocalizationCandidate[],
  preserveTitleSet: ReadonlySet<string>,
): string {
  return JSON.stringify({
    items: batch.map((item) => ({
      id: item.id,
      section: item.section,
      source: item.primarySourceLabel,
      title_en: normalizeTitleForHash(item.titleEn),
      summary_en: prepareSummaryForLocalization(item.rawSummaryEn, item.section),
      ai_filter: item.requiresAiFilter,
      ...(preserveTitleSet.has(item.id) ? { preserve_title_zh: true } : {}),
    })),
  });
}

/**
 * Sends a single chunk to `provider`, matches valid items by `id`, and if items are missing
 * (while the provider has NOT tripped its circuit breaker), performs ONE halving retry
 * (minimum chunk size 5) for the missing subset before returning any remaining missing items.
 */
async function processBatchOnProvider(
  provider: LlmProviderConfig,
  state: ProviderRuntimeState,
  batch: LocalizationCandidate[],
  preserveTitleSet: ReadonlySet<string>,
  systemPrompt: string,
  httpClient: HttpClient,
  sleep: (ms: number) => Promise<void>,
  resolved: Map<string, LocalizedItemResult>,
): Promise<LocalizationCandidate[]> {
  if (state.tripped || batch.length === 0) {
    return batch;
  }

  const runChunk = async (
    chunk: LocalizationCandidate[],
  ): Promise<{ missing: LocalizationCandidate[]; transportFailed: boolean }> => {
    const userPayload = buildUserBatchPayload(chunk, preserveTitleSet);
    const callRes = await callLlmProviderBatch(
      provider,
      state,
      systemPrompt,
      userPayload,
      httpClient,
      sleep,
    );

    if (!callRes.ok || !callRes.content) {
      return { missing: chunk, transportFailed: Boolean(callRes.retryableFailure) };
    }

    const expectedIds = new Set(chunk.map((c) => c.id));
    const parsedMap = parseLlmBatchResponse(callRes.content, expectedIds);
    const missing: LocalizationCandidate[] = [];

    for (const candidate of chunk) {
      const parsed = parsedMap.get(candidate.id);
      if (parsed) {
        resolved.set(
          candidate.id,
          finalizeLlmItem(
            candidate,
            parsed,
            `${provider.id}:${callRes.modelUsed ?? provider.models[0]}`,
            preserveTitleSet.has(candidate.id),
          ),
        );
      } else {
        missing.push(candidate);
      }
    }

    return { missing, transportFailed: false };
  };

  const firstPass = await runChunk(batch);
  if (firstPass.missing.length === 0 || firstPass.transportFailed || state.tripped) {
    return firstPass.missing;
  }

  // Halving retry (min 5) ONCE on the same provider for missing/corrupt items
  const missingSubset = firstPass.missing;
  const retryChunkSize = Math.max(MIN_SPLIT_BATCH_SIZE, Math.ceil(missingSubset.length / 2));
  const retryChunks = chunkArray(missingSubset, retryChunkSize);
  const stillMissing: LocalizationCandidate[] = [];

  for (const subChunk of retryChunks) {
    if (state.tripped) {
      stillMissing.push(...subChunk);
      continue;
    }
    const retryRes = await runChunk(subChunk);
    stillMissing.push(...retryRes.missing);
  }

  return stillMissing;
}

async function applyFallbackTiers(
  remaining: readonly LocalizationCandidate[],
  myMemory: MyMemoryConfig | null,
  preserveTitleSet: ReadonlySet<string>,
  httpClient: HttpClient,
  resolved: Map<string, LocalizedItemResult>,
): Promise<void> {
  for (const candidate of remaining) {
    // When LLM is degraded, fall back to strict local AI filter on `ai_filter: true` sources
    const combinedText = `${candidate.titleEn} ${candidate.rawSummaryEn}`;
    const droppedByAiFilter =
      candidate.requiresAiFilter && !matchesStrictLocalAiFilter(combinedText);

    const cleanTitle = normalizeTitleForHash(candidate.titleEn);
    const tags = inferControlledTags(combinedText, candidate.section);

    if (droppedByAiFilter) {
      resolved.set(candidate.id, {
        id: candidate.id,
        title_zh: cleanTitle,
        summary_zh: null,
        tags,
        translation_status: 'pending',
        provider: 'local-ai-filter',
        droppedByAiFilter: true,
      });
      continue;
    }

    // Native Chinese title never needs MyMemory machine translation
    if (preserveTitleSet.has(candidate.id)) {
      const titleLimit = CONTENT_SECTIONS.has(candidate.section)
        ? CONTENT_TITLE_MAX_LEN
        : ENTITY_TITLE_MAX_LEN;
      resolved.set(candidate.id, {
        id: candidate.id,
        title_zh: gracefulTruncate(cleanTitle, titleLimit),
        summary_zh: null,
        tags,
        translation_status: 'pending',
        provider: 'L4:pending',
        droppedByAiFilter: false,
      });
      continue;
    }

    // L3: MyMemory title-only MT fallback (NEVER fabricates summary_zh)
    if (myMemory) {
      const mtTitle = await translateTitleWithMyMemory(cleanTitle, myMemory, httpClient);
      if (mtTitle) {
        resolved.set(candidate.id, {
          id: candidate.id,
          title_zh: gracefulTruncate(mtTitle, ENTITY_TITLE_MAX_LEN),
          summary_zh: null,
          tags,
          translation_status: 'mt_fallback',
          provider: 'L3:mymemory',
          droppedByAiFilter: false,
        });
        continue;
      }
    }

    // L4: Never-fail pending English fallback
    resolved.set(candidate.id, {
      id: candidate.id,
      title_zh: cleanTitle,
      summary_zh: null,
      tags,
      translation_status: 'pending',
      provider: 'L4:pending',
      droppedByAiFilter: false,
    });
  }
}

export interface TranslateBatchOptions {
  candidates: readonly LocalizationCandidate[];
  sourcesConfig: SourcesConfig;
  env: Record<string, string | undefined>;
  httpClient: HttpClient;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Runs the 4-tier zero-cost localization waterfall over an ordered list of candidates.
 * Caller is responsible for ordering candidates (e.g. fresh high-JOMO items first,
 * followed by capped backfill items).
 */
export async function translateCandidatesWaterfall(
  options: TranslateBatchOptions,
): Promise<Map<string, LocalizedItemResult>> {
  const { candidates, sourcesConfig, env, httpClient } = options;
  const sleep = options.sleep ?? defaultSleep;

  const resolved = new Map<string, LocalizedItemResult>();
  const toTranslate: LocalizationCandidate[] = [];
  const preserveTitleSet = new Set<string>();

  // Step 1: Bypass routing (package-pulse, native Chinese >=35%, templated structured numeric)
  for (const candidate of candidates) {
    const { bypassed, preserveTitleZh } = tryBypassLocalization(candidate, sourcesConfig);
    if (preserveTitleZh) {
      preserveTitleSet.add(candidate.id);
    }
    if (bypassed) {
      resolved.set(candidate.id, bypassed);
    } else {
      toTranslate.push(candidate);
    }
  }

  if (toTranslate.length === 0) {
    return resolved;
  }

  const { llmProviders, myMemory } = detectProviders(env);
  const systemPrompt = buildLocalizationSystemPrompt();

  // Step 2: Cascade through auto-detected L1 -> L2 LLM providers
  // We iterate batch-by-batch in priority order so high-score batches ALWAYS try L1 first,
  // and if L1 fails 2 consecutive batches it trips and remaining batches skip L1 immediately.
  const providerStates = new Map<string, ProviderRuntimeState>();
  for (const p of llmProviders) {
    providerStates.set(p.id, { consecutiveFailures: 0, tripped: false, requestCount: 0 });
  }

  let pendingQueue: LocalizationCandidate[] = [...toTranslate];

  if (llmProviders.length > 0) {
    // Primary chunk size follows the first active provider (15 normally, 8 if only Groq is active)
    const primaryBatchSize = llmProviders[0]!.batchSize;
    const primaryBatches = chunkArray(pendingQueue, primaryBatchSize);
    const unresolvedAfterLlm: LocalizationCandidate[] = [];

    for (const batch of primaryBatches) {
      let currentMissing: LocalizationCandidate[] = batch;

      for (const provider of llmProviders) {
        if (currentMissing.length === 0) break;
        const state = providerStates.get(provider.id)!;
        if (state.tripped) continue;

        // Re-chunk if this provider requires a smaller batch size (e.g. Groq 8/batch)
        const subBatches =
          currentMissing.length > provider.batchSize
            ? chunkArray(currentMissing, provider.batchSize)
            : [currentMissing];

        const nextMissing: LocalizationCandidate[] = [];
        for (const sub of subBatches) {
          if (state.tripped) {
            nextMissing.push(...sub);
            continue;
          }
          const subMissing = await processBatchOnProvider(
            provider,
            state,
            sub,
            preserveTitleSet,
            systemPrompt,
            httpClient,
            sleep,
            resolved,
          );
          nextMissing.push(...subMissing);
        }
        currentMissing = nextMissing;
      }

      unresolvedAfterLlm.push(...currentMissing);
    }

    pendingQueue = unresolvedAfterLlm;
  }

  // Step 3: L3 MyMemory title-only fallback -> L4 pending fallback
  if (pendingQueue.length > 0) {
    await applyFallbackTiers(pendingQueue, myMemory, preserveTitleSet, httpClient, resolved);
  }

  return resolved;
}

export function cleanEnglishSnippetForFallback(rawSummaryEn: string | undefined, maxLen = 160): string {
  if (!rawSummaryEn) return '';
  return gracefulTruncate(cleanTextForLocalization(rawSummaryEn), maxLen);
}
