import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTROLLED_TAG_SET,
  validateEdition,
  validateEditionIndex,
  validateSnapshot,
  type Edition,
  type EditionIndex,
} from '@shared/index';
import {
  AIDER_POLYGLOT_YAML_URL,
  benchmarksAdapter,
  EPOCH_AI_CSV_URL,
  LMARENA_HISTORY_JSON_URL,
  parseAiderPolyglotYaml,
  parseEpochAiCsv,
  parseLmArenaHistoryJson,
  parseSweBenchJson,
  SWEBENCH_JSON_URL,
} from '@pipeline/adapters/benchmarks';
import {
  HF_MODELS_API_URL,
  parseHuggingFaceModelsJson,
} from '@pipeline/adapters/huggingface-models';
import {
  HF_DATASETS_API_URL,
  HF_SPACES_API_URL,
  parseHuggingFaceDatasetsJson,
  parseHuggingFaceSpacesJson,
} from '@pipeline/adapters/huggingface-spaces-datasets';
import { normalizeModelScopeUrl } from '@pipeline/adapters/modelscope-client';
import {
  modelScopeModelsAdapter,
  parseModelScopeModelsJson,
} from '@pipeline/adapters/modelscope-models';
import {
  modelScopeStudiosDatasetsAdapter,
  parseModelScopeDatasetsJson,
  parseModelScopeStudioRanksJson,
  parseModelScopeStudiosJson,
} from '@pipeline/adapters/modelscope-studios-datasets';
import {
  OLLAMA_LIBRARY_URL,
  parseOllamaLibraryHtml,
} from '@pipeline/adapters/ollama-library';
import {
  OPENROUTER_MODELS_API_URL,
  openRouterModelsAdapter,
  parseOpenRouterModelsJson,
} from '@pipeline/adapters/openrouter-models';
import { runPipeline } from '@pipeline/run-pipeline';
import type { Clock, HttpClient, HttpRequest, HttpResponse } from '@pipeline/types';

const RAW_DIR = path.resolve(import.meta.dirname, '../fixtures/raw');
const CONFIG_DIR = path.resolve(import.meta.dirname, '../config');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(RAW_DIR, name), 'utf-8');
}

function createFixedClock(isoString: string): Clock {
  return { now: () => new Date(isoString) };
}

function createStubHttpClient(handler: (req: HttpRequest) => HttpResponse | never): HttpClient {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      return handler(req);
    },
  };
}

describe('Ticket 04: Offline raw payload parser fixtures', () => {
  it('parses recorded HuggingFace Models API JSON payload', () => {
    const raw = fs.readFileSync(path.join(RAW_DIR, 'hf-models.json'), 'utf-8');
    const models = parseHuggingFaceModelsJson(raw);

    expect(models).toHaveLength(3);
    expect(models[0]).toMatchObject({
      id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
      likes: 3368,
      trendingScore: 2831,
      downloads: 44508,
      pipelineTag: 'image-text-to-text',
      libraryName: 'transformers',
      createdAt: '2026-12-12T15:40:56.000Z',
    });
  });

  it('parses recorded HuggingFace Spaces and Datasets API JSON payloads', () => {
    const spacesRaw = fs.readFileSync(path.join(RAW_DIR, 'hf-spaces.json'), 'utf-8');
    const datasetsRaw = fs.readFileSync(path.join(RAW_DIR, 'hf-datasets.json'), 'utf-8');

    const spaces = parseHuggingFaceSpacesJson(spacesRaw);
    const datasets = parseHuggingFaceDatasetsJson(datasetsRaw);

    expect(spaces).toHaveLength(2);
    expect(spaces[0]).toMatchObject({
      id: 'harness-hub/harness-leaderboard',
      likes: 870,
      trendingScore: 102,
      sdk: 'docker',
      createdAt: '2026-10-15T06:00:13.000Z',
    });

    expect(datasets).toHaveLength(2);
    expect(datasets[0]).toMatchObject({
      id: 'open-r1/verifiable-code-tasks',
      likes: 490,
      trendingScore: 88,
      downloads: 36200,
      createdAt: '2026-12-10T09:30:00.000Z',
    });
    expect(datasets[0]?.description).toContain('deterministic unit test verifiers');
  });

  it('parses recorded ModelScope Models, Studio Ranks, Studios List, and Datasets JSON payloads and normalizes URLs to modelscope.cn', () => {
    const models = parseModelScopeModelsJson(
      fs.readFileSync(path.join(RAW_DIR, 'modelscope-models.json'), 'utf-8'),
    );
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      path: 'deepseek-ai',
      name: 'DeepSeek-V4.1-Flash-1214',
      chineseName: 'DeepSeek V4.1 Flash 多模态推理模型',
      stars: 412,
      downloads: 17453,
      url: 'https://modelscope.cn/models/deepseek-ai/DeepSeek-V4.1-Flash-1214',
    });

    const ranks = parseModelScopeStudioRanksJson(
      fs.readFileSync(path.join(RAW_DIR, 'modelscope-studios-ranks.json'), 'utf-8'),
    );
    expect(ranks).toHaveLength(2);
    expect(ranks[0]).toMatchObject({
      rankNo: 1,
      subject: 'baidu/Unlimited-SVG',
      score: 0.82,
      stars: 82,
      visits: 7949,
      url: 'https://modelscope.cn/studios/baidu/Unlimited-SVG',
    });

    const studios = parseModelScopeStudiosJson(
      fs.readFileSync(path.join(RAW_DIR, 'modelscope-studios.json'), 'utf-8'),
    );
    expect(studios).toHaveLength(2);
    expect(studios[1]).toMatchObject({
      path: 'deepseek-ai',
      name: 'DeepSeek-OCR-Studio',
      stars: 236,
      visits: 18420,
      url: 'https://modelscope.cn/studios/deepseek-ai/DeepSeek-OCR-Studio',
    });

    const datasets = parseModelScopeDatasetsJson(
      fs.readFileSync(path.join(RAW_DIR, 'modelscope-datasets.json'), 'utf-8'),
    );
    expect(datasets).toHaveLength(2);
    expect(datasets[0]).toMatchObject({
      namespace: 'open-r1',
      name: 'Chinese-Math-RLVR-50K',
      likes: 198,
      downloads: 45200,
      url: 'https://modelscope.cn/datasets/open-r1/Chinese-Math-RLVR-50K',
    });

    expect(normalizeModelScopeUrl('https://modelscope.ai/models/Qwen/Qwen3.5-Coder')).toBe(
      'https://modelscope.cn/models/Qwen/Qwen3.5-Coder',
    );
    expect(normalizeModelScopeUrl('http://www.modelscope.ai/studios/baidu/Unlimited-SVG')).toBe(
      'https://modelscope.cn/studios/baidu/Unlimited-SVG',
    );
  });

  it('parses recorded Ollama Library HTML and OpenRouter Models JSON payloads', () => {
    const ollamaModels = parseOllamaLibraryHtml(
      fs.readFileSync(path.join(RAW_DIR, 'ollama-library.html'), 'utf-8'),
    );
    expect(ollamaModels).toHaveLength(2);
    expect(ollamaModels[0]).toMatchObject({
      slug: 'phi-4-mini-reasoning',
      url: 'https://ollama.com/library/phi-4-mini-reasoning',
      sizes: ['3.8b'],
      capabilities: ['thinking'],
      pullCount: 184500,
      tagCount: 8,
      updatedText: '2 days ago',
    });
    expect(ollamaModels[1]).toMatchObject({
      slug: 'qwen3.5-coder',
      pullCount: 1200000,
      sizes: ['7b', '32b'],
      capabilities: ['tools'],
    });

    const orModels = parseOpenRouterModelsJson(
      fs.readFileSync(path.join(RAW_DIR, 'openrouter-models-day2.json'), 'utf-8'),
    );
    expect(orModels).toHaveLength(5);
    const gemini = orModels.find((m) => m.id === 'google/gemini-3.5-flash-lite');
    expect(gemini).toMatchObject({
      id: 'google/gemini-3.5-flash-lite',
      name: 'Google: Gemini 3.5 Flash Lite',
      contextLength: 1048576,
      promptPricePerMillion: 0.1,
      completionPricePerMillion: 0.4,
    });
  });

  it('parses recorded SWE-bench JSON, Aider Polyglot YAML, LMArena History JSON, and Epoch AI Frontier CSV payloads', () => {
    const swe = parseSweBenchJson(
      fs.readFileSync(path.join(RAW_DIR, 'swebench-leaderboards-day2.json'), 'utf-8'),
    );
    expect(swe).toHaveLength(6);
    expect(swe[0]).toMatchObject({
      name: 'DeepSeek-V4.1-Flash (OpenHands)',
      score: 74.2,
      oss: true,
      date: '2026-12-18',
    });

    const aider = parseAiderPolyglotYaml(
      fs.readFileSync(path.join(RAW_DIR, 'aider-polyglot-day2.yml'), 'utf-8'),
    );
    expect(aider).toHaveLength(6);
    expect(aider[0]).toMatchObject({
      name: 'claude-4.5-sonnet (high)',
      score: 84.9,
      totalCost: 18.4,
    });
    expect(aider[1]).toMatchObject({
      name: 'qwen3.5-coder-32b-instruct',
      score: 84.4,
      totalCost: 2.35,
    });

    const lmarenaDay1 = parseLmArenaHistoryJson(
      fs.readFileSync(path.join(RAW_DIR, 'lmarena-scores-day1.json'), 'utf-8'),
    );
    expect(lmarenaDay1.latestDate).toBe('2026-12-17');
    expect(lmarenaDay1.entries[0]).toMatchObject({
      name: 'gemini-3.0-pro',
      score: 1420,
    });

    const lmarenaDay2 = parseLmArenaHistoryJson(
      fs.readFileSync(path.join(RAW_DIR, 'lmarena-scores-day2.json'), 'utf-8'),
    );
    expect(lmarenaDay2.latestDate).toBe('2026-12-18');
    expect(lmarenaDay2.entries[0]).toMatchObject({
      name: 'gemini-3.5-flash-lite',
      score: 1434,
    });

    const epoch = parseEpochAiCsv(
      fs.readFileSync(path.join(RAW_DIR, 'epoch-ai-models-day2.csv'), 'utf-8'),
    );
    // Excludes non-frontier small baseline
    expect(epoch).toHaveLength(3);
    expect(epoch[0]).toMatchObject({
      name: 'DeepSeek-V4.1-Flash',
      organization: 'DeepSeek',
      domain: 'Language,Multimodal',
      publicationDate: '2026-12-18',
      trainingComputeFlop: '6.2e25',
      frontier: true,
    });
  });
});

describe('Seam 1 (Ticket 04): Models, Benchmarks, and Spaces/Datasets End-to-End', () => {
  const tempDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jomo-ticket04-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createFullTicket04HttpStub(options: {
    day: 'day1' | 'day2';
    failModelScopeAi?: boolean;
    failLmArena?: boolean;
    requestedUrls?: string[];
  }): HttpClient {
    const okJson = (file: string): HttpResponse => ({
      status: 200,
      ok: true,
      headers: { 'content-type': 'application/json' },
      text: readFixture(file),
    });
    const okText = (file: string, contentType = 'text/plain'): HttpResponse => ({
      status: 200,
      ok: true,
      headers: { 'content-type': contentType },
      text: readFixture(file),
    });

    return createStubHttpClient((req) => {
      options.requestedUrls?.push(req.url);

      if (req.url.startsWith('https://github.com/trending')) {
        return okText('github-trending-daily.html', 'text/html');
      }
      if (req.url === HF_MODELS_API_URL) {
        return okJson('hf-models.json');
      }
      if (req.url === HF_SPACES_API_URL) {
        return okJson('hf-spaces.json');
      }
      if (req.url === HF_DATASETS_API_URL) {
        return okJson('hf-datasets.json');
      }
      if (req.url.startsWith('https://modelscope.ai/')) {
        if (options.failModelScopeAi) {
          return { status: 503, ok: false, headers: {}, text: 'WAF / Overseas Timeout' };
        }
        if (req.url.includes('/api/v1/dolphin/models') && req.method === 'PUT') {
          return okJson('modelscope-models.json');
        }
        if (req.url.includes('/api/v1/studios/ranks/monthly')) {
          return okJson('modelscope-studios-ranks.json');
        }
        if (req.url.includes('/api/v1/dolphin/studios') && req.method === 'PUT') {
          return okJson('modelscope-studios.json');
        }
        if (req.url.includes('/api/v1/dolphin/datasets')) {
          return okJson('modelscope-datasets.json');
        }
      }
      if (req.url.startsWith('https://modelscope.cn/')) {
        if (req.url.includes('/api/v1/dolphin/models') && req.method === 'PUT') {
          return okJson('modelscope-models.json');
        }
        if (req.url.includes('/api/v1/studios/ranks/monthly')) {
          return okJson('modelscope-studios-ranks.json');
        }
        if (req.url.includes('/api/v1/dolphin/studios') && req.method === 'PUT') {
          return okJson('modelscope-studios.json');
        }
        if (req.url.includes('/api/v1/dolphin/datasets')) {
          return okJson('modelscope-datasets.json');
        }
      }
      if (req.url === OLLAMA_LIBRARY_URL) {
        return okText('ollama-library.html', 'text/html');
      }
      if (req.url === OPENROUTER_MODELS_API_URL) {
        return okJson(
          options.day === 'day1' ? 'openrouter-models-day1.json' : 'openrouter-models-day2.json',
        );
      }
      if (req.url === SWEBENCH_JSON_URL) {
        return okJson(
          options.day === 'day1'
            ? 'swebench-leaderboards-day1.json'
            : 'swebench-leaderboards-day2.json',
        );
      }
      if (req.url === AIDER_POLYGLOT_YAML_URL) {
        return okText(
          options.day === 'day1' ? 'aider-polyglot-day1.yml' : 'aider-polyglot-day2.yml',
        );
      }
      if (req.url === LMARENA_HISTORY_JSON_URL) {
        if (options.failLmArena) {
          return { status: 500, ok: false, headers: {}, text: 'Internal Server Error' };
        }
        return okJson(
          options.day === 'day1' ? 'lmarena-scores-day1.json' : 'lmarena-scores-day2.json',
        );
      }
      if (req.url === EPOCH_AI_CSV_URL) {
        return okText(
          options.day === 'day1' ? 'epoch-ai-models-day1.csv' : 'epoch-ai-models-day2.csv',
          'text/csv',
        );
      }

      return { status: 404, ok: false, headers: {}, text: `Unmocked URL: ${req.url}` };
    });
  }

  it('wires all 7 Ticket 04 sources via config/sources.yaml into models-benchmarks and spaces-datasets with 100% modelscope.cn output URLs', async () => {
    const dataDir = makeTempDataDir();
    const requestedUrls: string[] = [];

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createFullTicket04HttpStub({ day: 'day1', requestedUrls }),
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      sleep: async () => {},
      env: {},
    });

    expect(result.aborted).toBe(false);

    // Verify modelscope.ai was attempted first (and succeeded without needing .cn fallback)
    expect(requestedUrls.some((u) => u.startsWith('https://modelscope.ai/api/v1/dolphin/models'))).toBe(
      true,
    );
    expect(requestedUrls.some((u) => u.startsWith('https://modelscope.cn/'))).toBe(false);

    const index = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/index.json'), 'utf-8'),
    ) as EditionIndex;
    expect(validateEditionIndex(index).ok).toBe(true);

    const healthById = new Map(index.source_health.map((h) => [h.source_id, h]));
    for (const sourceId of [
      'huggingface_models',
      'modelscope_models',
      'ollama_library',
      'openrouter_models',
      'benchmarks',
      'huggingface_spaces_datasets',
      'modelscope_studios_datasets',
    ]) {
      expect(healthById.get(sourceId), `Expected ${sourceId} to be enabled and healthy`).toMatchObject({
        source_id: sourceId,
        ok: true,
      });
    }

    const monthlyRawText = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    const snapshotRaw = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-17.json'), 'utf-8'),
    );
    expect(validateSnapshot(snapshotRaw).ok).toBe(true);

    // ZERO modelscope.ai and ZERO raw.githubusercontent.com leaks in published editions!
    expect(monthlyRawText).not.toContain('modelscope.ai');
    expect(monthlyRawText).not.toContain('raw.githubusercontent.com');
    expect(fs.existsSync(path.join(dataDir, 'editions/daily'))).toBe(false);

    const monthly = JSON.parse(monthlyRawText) as Edition;
    expect(validateEdition(monthly).ok).toBe(true);

    const byId = new Map(monthly.signals.map((s) => [s.id, s]));

    // Verify models-benchmarks ownership
    expect(byId.get('model:hf:deepseek-ai/deepseek-v4.1-flash-1214')?.section).toBe('models-benchmarks');
    expect(byId.get('model:ms:deepseek-ai/deepseek-v4.1-flash-1214')).toMatchObject({
      section: 'models-benchmarks',
      url: 'https://modelscope.cn/models/deepseek-ai/DeepSeek-V4.1-Flash-1214',
    });
    expect(byId.get('model:ollama:phi-4-mini-reasoning')?.section).toBe('models-benchmarks');
    expect(byId.get('model:or:openai/gpt-5.2-mini')?.section).toBe('models-benchmarks');
    expect(monthly.signals.some((s) => s.id.startsWith('bench:swebench:') && s.section === 'models-benchmarks')).toBe(
      true,
    );

    // Verify spaces-datasets ownership
    expect(byId.get('space:hf:harness-hub/harness-leaderboard')?.section).toBe('spaces-datasets');
    expect(byId.get('dataset:hf:open-r1/verifiable-code-tasks')?.section).toBe('spaces-datasets');
    expect(byId.get('space:ms:baidu/unlimited-svg')).toMatchObject({
      section: 'spaces-datasets',
      url: 'https://modelscope.cn/studios/baidu/Unlimited-SVG',
    });
    expect(byId.get('space:ms:deepseek-ai/deepseek-ocr-studio')).toMatchObject({
      section: 'spaces-datasets',
      url: 'https://modelscope.cn/studios/deepseek-ai/DeepSeek-OCR-Studio',
    });
    expect(byId.get('dataset:ms:open-r1/chinese-math-rlvr-50k')).toMatchObject({
      section: 'spaces-datasets',
      url: 'https://modelscope.cn/datasets/open-r1/Chinese-Math-RLVR-50K',
    });

    // Controlled tag whitelist compliance
    for (const sig of monthly.signals) {
      expect(sig.tags.length).toBeGreaterThanOrEqual(1);
      expect(sig.tags.length).toBeLessThanOrEqual(3);
      for (const tag of sig.tags) {
        expect(CONTROLLED_TAG_SET.has(tag)).toBe(true);
      }
    }
  });

  it('automatically falls back from modelscope.ai to modelscope.cn on error while keeping 100% modelscope.cn reader URLs', async () => {
    const dataDir = makeTempDataDir();
    const requestedUrls: string[] = [];

    const result = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createFullTicket04HttpStub({
        day: 'day1',
        failModelScopeAi: true,
        requestedUrls,
      }),
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [modelScopeModelsAdapter, modelScopeStudiosDatasetsAdapter],
    });

    expect(result.aborted).toBe(false);
    expect(result.sourceHealth.every((h) => h.ok)).toBe(true);

    // Must try modelscope.ai FIRST, then fall back to modelscope.cn for each endpoint
    const firstModelsAiIdx = requestedUrls.findIndex((u) =>
      u.startsWith('https://modelscope.ai/api/v1/dolphin/models'),
    );
    const firstModelsCnIdx = requestedUrls.findIndex((u) =>
      u.startsWith('https://modelscope.cn/api/v1/dolphin/models'),
    );
    expect(firstModelsAiIdx).toBeGreaterThanOrEqual(0);
    expect(firstModelsCnIdx).toBeGreaterThan(firstModelsAiIdx);

    expect(
      requestedUrls.some((u) => u.startsWith('https://modelscope.cn/api/v1/studios/ranks/monthly')),
    ).toBe(true);
    expect(
      requestedUrls.some((u) => u.startsWith('https://modelscope.cn/api/v1/dolphin/studios')),
    ).toBe(true);
    expect(
      requestedUrls.some((u) => u.startsWith('https://modelscope.cn/api/v1/dolphin/datasets')),
    ).toBe(true);

    const monthlyText = fs.readFileSync(
      path.join(dataDir, 'editions/monthly/2026-12.json'),
      'utf-8',
    );
    expect(monthlyText).not.toContain('modelscope.ai');

    const monthly = JSON.parse(monthlyText) as Edition;
    expect(monthly.signals.length).toBeGreaterThanOrEqual(6);
    for (const sig of monthly.signals) {
      expect(sig.url.startsWith('https://modelscope.cn/')).toBe(true);
    }
  });

  it('tracks multi-day snapshot diffs for OpenRouter new models and all 4 Benchmarks with objective templated Chinese summaries and zero Day-3 duplicate noise', async () => {
    const dataDir = makeTempDataDir();
    const diffAdapters = [openRouterModelsAdapter, benchmarksAdapter];

    // Day 1: seed baselines
    const day1 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createFullTicket04HttpStub({ day: 'day1' }),
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: diffAdapters,
    });
    expect(day1.aborted).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'state/openrouter-models-baseline.json'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'state/benchmarks-baseline.json'))).toBe(true);

    // Day 2: new OpenRouter model + SWE-bench / Aider / LMArena Top-5 refreshes + Epoch AI frontier model
    const day2 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createFullTicket04HttpStub({ day: 'day2' }),
      clock: createFixedClock('2026-12-18T06:17:00+08:00'),
      adapters: diffAdapters,
    });
    expect(day2.aborted).toBe(false);

    const day2Monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(validateEdition(day2Monthly).ok).toBe(true);
    const day2Snap = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-18.json'), 'utf-8'),
    );
    const day2SnapIds = new Set(day2Snap.signals.map((s: { id: string }) => s.id));
    const day2ById = new Map(day2Monthly.signals.map((s) => [s.id, s]));

    // 1. OpenRouter new model diff (and :free duplicate suppressed)
    const orNew = day2ById.get('model:or:google/gemini-3.5-flash-lite');
    expect(orNew).toBeDefined();
    expect(orNew).toMatchObject({
      section: 'models-benchmarks',
      translation_status: 'llm_ok',
      url: 'https://openrouter.ai/models/google/gemini-3.5-flash-lite',
    });
    expect(orNew?.title_zh).toContain('Gemini 3.5 Flash Lite');
    expect(orNew?.summary_zh).toContain('1M');
    expect(day2SnapIds.has('model:or:google/gemini-3.5-flash-lite')).toBe(true);
    expect(day2ById.has('model:or:google/gemini-3.5-flash-lite:free')).toBe(false);
    expect(day2SnapIds.has('model:or:anthropic/claude-4.5-sonnet')).toBe(false);

    // 2. SWE-bench Verified #1 Top-5 refresh
    const sweRefresh = day2Monthly.signals.find(
      (s) => s.id.startsWith('bench:swebench:') && day2SnapIds.has(s.id),
    );
    expect(sweRefresh).toBeDefined();
    expect(sweRefresh?.section).toBe('models-benchmarks');
    expect(sweRefresh?.translation_status).toBe('llm_ok');
    expect(sweRefresh?.title_zh).toContain('SWE-bench Verified');
    expect(sweRefresh?.title_zh).toContain('74.2%');
    expect(sweRefresh?.summary_zh).toContain('2.4');
    expect(sweRefresh?.url).toBe('https://www.swebench.com/');

    // 3. Aider Polyglot Top-5 new entrant (#2)
    const aiderRefresh = day2Monthly.signals.find(
      (s) => s.id.startsWith('bench:aider:') && day2SnapIds.has(s.id),
    );
    expect(aiderRefresh).toBeDefined();
    expect(aiderRefresh?.translation_status).toBe('llm_ok');
    expect(aiderRefresh?.title_zh).toContain('Aider Polyglot');
    expect(aiderRefresh?.title_zh).toContain('84.4%');
    expect(aiderRefresh?.summary_zh).toContain('$2.35');

    // 4. LMArena Top-5 #1 refresh
    const lmarenaRefresh = day2Monthly.signals.find(
      (s) => s.id.startsWith('bench:lmarena:') && day2SnapIds.has(s.id),
    );
    expect(lmarenaRefresh).toBeDefined();
    expect(lmarenaRefresh?.translation_status).toBe('llm_ok');
    expect(lmarenaRefresh?.title_zh).toContain('LMArena');
    expect(lmarenaRefresh?.title_zh).toContain('1434 Elo');

    // 5. Epoch AI new frontier model
    const epochNew = day2ById.get('bench:epoch:deepseek-v4-1-flash');
    expect(epochNew).toBeDefined();
    expect(epochNew?.translation_status).toBe('llm_ok');
    expect(epochNew?.title_zh).toContain('Epoch AI');
    expect(epochNew?.summary_zh).toContain('6.2e25 FLOP');

    // Day 3: unchanged payloads -> 0 new diff events emitted in Day 3 Snapshot!
    const day3 = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createFullTicket04HttpStub({ day: 'day2' }),
      clock: createFixedClock('2026-12-19T06:17:00+08:00'),
      adapters: diffAdapters,
    });
    expect(day3.aborted).toBe(false);

    const day3Snap = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'state/snapshots/2026-12-19.json'), 'utf-8'),
    );
    expect(day3Snap.signals).toHaveLength(0);

    // Monthly Edition still preserves all Day 2 diff events
    const monthEd = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(monthEd.signals.some((s) => s.id === 'model:or:google/gemini-3.5-flash-lite')).toBe(true);
    expect(monthEd.signals.some((s) => s.id === 'bench:epoch:deepseek-v4-1-flash')).toBe(true);
  });

  it('isolates single-benchmark failure so the remaining 3 benchmarks still produce valid signals', async () => {
    const dataDir = makeTempDataDir();

    const res = await runPipeline({
      dataDir,
      configDir: CONFIG_DIR,
      httpClient: createFullTicket04HttpStub({ day: 'day1', failLmArena: true }),
      clock: createFixedClock('2026-12-17T06:17:00+08:00'),
      adapters: [benchmarksAdapter],
    });

    expect(res.aborted).toBe(false);
    expect(res.sourceHealth[0]).toMatchObject({ source_id: 'benchmarks', ok: true });

    const monthly = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'editions/monthly/2026-12.json'), 'utf-8'),
    ) as Edition;
    expect(monthly.signals.some((s) => s.id.startsWith('bench:swebench:'))).toBe(true);
    expect(monthly.signals.some((s) => s.id.startsWith('bench:aider:'))).toBe(true);
    expect(monthly.signals.some((s) => s.id.startsWith('bench:epoch:'))).toBe(true);
    expect(monthly.signals.some((s) => s.id.startsWith('bench:lmarena:'))).toBe(false);
  });
});
