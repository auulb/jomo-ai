import * as cheerio from 'cheerio';
import type { AdapterContext, RawSourceItem, SourceAdapter } from '../types';

export type TrendingPeriod = 'daily' | 'weekly';

export interface GitHubTrendingRepo {
  fullName: string;
  url: string;
  description: string;
  language?: string;
  stars: number;
  forks: number;
  starsInPeriod: number;
  period: TrendingPeriod;
}

const TRENDING_URLS: Record<TrendingPeriod, string> = {
  daily: 'https://github.com/trending?since=daily',
  weekly: 'https://github.com/trending?since=weekly',
};

function parseInteger(raw: string): number {
  const cleaned = raw.replace(/,/g, '').match(/\d+/)?.[0];
  return cleaned ? Number.parseInt(cleaned, 10) : 0;
}

export function parseGitHubTrendingHtml(
  html: string,
  period: TrendingPeriod = 'daily',
): GitHubTrendingRepo[] {
  const $ = cheerio.load(html);
  const repos: GitHubTrendingRepo[] = [];

  $('article.Box-row').each((_, element) => {
    const row = $(element);
    const repoHref = row.find('h2 a[href]').first().attr('href')?.trim();
    if (!repoHref) return;

    const cleanPath = repoHref.replace(/^\/+/, '').replace(/\/+$/, '');
    const parts = cleanPath.split('/').filter(Boolean);
    if (parts.length < 2) return;

    const fullName = `${parts[0]}/${parts[1]}`;
    const url = `https://github.com/${fullName}`;
    const description = row.find('p').first().text().replace(/\s+/g, ' ').trim();
    const language =
      row.find('[itemprop="programmingLanguage"]').first().text().trim() || undefined;

    const starsText = row.find('a[href$="/stargazers"]').first().text().trim();
    const forksText = row.find('a[href$="/forks"]').first().text().trim();

    let periodStarsText = '';
    row.find('span').each((__, span) => {
      const text = $(span).text().replace(/\s+/g, ' ').trim();
      if (/stars\s+(today|this week|this month)/i.test(text)) {
        periodStarsText = text;
      }
    });

    repos.push({
      fullName,
      url,
      description,
      ...(language ? { language } : {}),
      stars: parseInteger(starsText),
      forks: parseInteger(forksText),
      starsInPeriod: parseInteger(periodStarsText),
      period,
    });
  });

  return repos;
}

const LOCAL_AI_RECALL_REGEX =
  /\b(ai|llm|llms|gpt|claude|gemini|deepseek|qwen|llama|mistral|glm|kimi|minimax|moonshot|gemma|grok|sonnet|opus|openai|anthropic|agent|agents|agentic|mcp|model context protocol|skill|skills|rag|embedding|embeddings|vector|cuda|triton|tensor|transformer|diffusion|multimodal|vlm|vla|vllm|sglang|ollama|gguf|mlx|lora|dpo|grpo|rlhf|rlvr|sft|fine-?tun\w*|inference|quantiz\w*|eval|evals|benchmark|prompt|copilot|codex|cursor|aider|cline|openhands|openclaw|clawhub|langchain|langgraph|pydantic-?ai|litellm|huggingface|modelscope|arxiv|neural|vision|speech|asr|tts|whisper|ocr|kv-?cache|fp8|moe|mla|mamba|sparse attention|flash-?attention|radixattention|speculative decoding|context engineering|safetensors|onnx|tensorrt|comfyui|alignment|guardrail)\b/i;

export function matchesLocalAiFilter(text: string): boolean {
  return LOCAL_AI_RECALL_REGEX.test(text);
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export const githubTrendingAdapter: SourceAdapter = {
  id: 'github_trending',
  name: 'GitHub Trending',
  section: 'open-source',

  async fetch(ctx: AdapterContext): Promise<RawSourceItem[]> {
    const sourceCfg = ctx.sourcesConfig.sources.github_trending;
    const minParsed = sourceCfg?.thresholds?.min_parsed_items ?? 5;
    const aiFilterEnabled = sourceCfg?.ai_filter ?? true;
    const nowIso = ctx.clock.now().toISOString();

    const dailyRes = await ctx.httpClient.request({
      url: TRENDING_URLS.daily,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
      timeoutMs: 15_000,
    });

    if (!dailyRes.ok) {
      throw new Error(`GitHub Trending daily HTTP ${dailyRes.status}`);
    }

    const dailyRepos = parseGitHubTrendingHtml(dailyRes.text, 'daily');
    if (dailyRepos.length < minParsed) {
      throw new Error(
        `GitHub Trending daily parsed only ${dailyRepos.length} repos (minimum ${minParsed})`,
      );
    }

    // Optionally also fetch weekly trending if available (non-fatal if absent)
    let weeklyRepos: GitHubTrendingRepo[] = [];
    try {
      const weeklyRes = await ctx.httpClient.request({
        url: TRENDING_URLS.weekly,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; JOMO-AI-Tracker/1.0)',
          Accept: 'text/html,application/xhtml+xml',
        },
        timeoutMs: 15_000,
      });
      if (weeklyRes.ok) {
        weeklyRepos = parseGitHubTrendingHtml(weeklyRes.text, 'weekly');
      }
    } catch {
      // Weekly trending is supplemental; daily trending is sufficient
    }

    const mergedByKey = new Map<string, GitHubTrendingRepo>();
    for (const repo of dailyRepos) {
      mergedByKey.set(repo.fullName.toLowerCase(), repo);
    }
    for (const repo of weeklyRepos) {
      const key = repo.fullName.toLowerCase();
      if (!mergedByKey.has(key)) {
        // Estimate daily delta from weekly count when not present in daily page
        mergedByKey.set(key, {
          ...repo,
          starsInPeriod: Math.max(1, Math.round(repo.starsInPeriod / 7)),
        });
      }
    }

    const items: RawSourceItem[] = [];
    for (const [key, repo] of mergedByKey) {
      const combinedText = `${repo.fullName} ${repo.description} ${repo.language ?? ''}`;
      if (aiFilterEnabled && !matchesLocalAiFilter(combinedText)) {
        continue;
      }

      const titleEn = repo.description
        ? `${repo.fullName} — ${repo.description}`
        : repo.fullName;

      items.push({
        canonicalId: `repo:${key}`,
        section: 'open-source',
        sourceId: 'github_trending',
        sourceLabel: 'GitHub Trending',
        titleEn,
        rawSummaryEn: repo.description || `Trending GitHub repository ${repo.fullName}`,
        url: repo.url,
        publishedAt: nowIso,
        publishedAtIsEstimated: true,
        metricKind: 'stars',
        metricValue: repo.stars,
        nativeDelta24h: repo.starsInPeriod,
        unitLabel: '★',
        ...(repo.language ? { language: repo.language } : {}),
        sourceEntry: {
          label: 'GitHub Trending',
          value: `${formatNumber(repo.stars)}★`,
          delta: `+${formatNumber(repo.starsInPeriod)}★/24h`,
          url: repo.url,
          raw_value: repo.stars,
          raw_delta: repo.starsInPeriod,
        },
        aiFilterRequired: aiFilterEnabled,
      });
    }

    const quota = sourceCfg?.daily_quota ?? 30;
    return items.slice(0, quota);
  },
};
