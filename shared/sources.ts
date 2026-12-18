import type { SectionId } from './constants';

/**
 * Canonical website-level Source identifiers and display labels.
 * Splits multi-label adapters (HF Spaces/Datasets, ModelScope Studios/Datasets,
 * Benchmarks, Creators & Labs) into stable per-website grouping keys so both
 * pipeline capping and frontend website filters operate on a single contract.
 */
export const WEBSITE_SOURCE_LABELS: Readonly<Record<string, string>> = {
  github_trending: 'GitHub Trending',
  github_search: 'GitHub AI Search',
  github_archive: 'GitHub 历史归档',
  github_releases: 'GitHub Releases',
  cursor_changelog: 'Cursor Changelog',
  huggingface_models: 'HuggingFace Models',
  modelscope_models: '魔搭 ModelScope',
  ollama_library: 'Ollama Library',
  openrouter_models: 'OpenRouter',
  bench_swebench: 'SWE-bench',
  bench_aider: 'Aider Polyglot',
  bench_lmarena: 'LMArena',
  bench_epoch: 'Epoch AI',
  benchmarks: '权威评测榜',
  hf_daily_papers: 'HF Daily Papers',
  alphaxiv: 'AlphaXiv',
  arxiv_rss: 'arXiv',
  skills_sh: 'skills.sh',
  clawhub: 'ClawHub',
  mcp_registry: 'Official MCP Registry',
  awesome_mcp: 'Awesome MCP',
  hf_spaces: 'HF Spaces',
  hf_datasets: 'HF Datasets',
  modelscope_studios: '魔搭创空间',
  modelscope_datasets: '魔搭数据集',
  creators_youtube: 'YouTube',
  creators_blogs: '官方工程与博客',
  creators_podcasts: '深度播客',
  creators_bluesky: 'Bluesky',
  creators_labs: '博主与官方工程',
  hacker_news: 'Hacker News',
  lobsters: 'Lobste.rs',
};

/**
 * Canonical owning Section for each website-level Source ID.
 * Used to keep per-Section website filter pills focused on websites belonging
 * to that Section (while excluding cross-Section community badges like HN
 * from polluting non-community Section pills).
 */
export const WEBSITE_SOURCE_SECTION: Readonly<Record<string, SectionId>> = {
  github_trending: 'open-source',
  github_search: 'open-source',
  github_archive: 'open-source',
  github_releases: 'releases',
  cursor_changelog: 'releases',
  huggingface_models: 'models-benchmarks',
  modelscope_models: 'models-benchmarks',
  ollama_library: 'models-benchmarks',
  openrouter_models: 'models-benchmarks',
  bench_swebench: 'models-benchmarks',
  bench_aider: 'models-benchmarks',
  bench_lmarena: 'models-benchmarks',
  bench_epoch: 'models-benchmarks',
  benchmarks: 'models-benchmarks',
  hf_daily_papers: 'papers',
  alphaxiv: 'papers',
  arxiv_rss: 'papers',
  skills_sh: 'agent-ecosystem',
  clawhub: 'agent-ecosystem',
  mcp_registry: 'agent-ecosystem',
  awesome_mcp: 'agent-ecosystem',
  hf_spaces: 'spaces-datasets',
  hf_datasets: 'spaces-datasets',
  modelscope_studios: 'spaces-datasets',
  modelscope_datasets: 'spaces-datasets',
  creators_youtube: 'creators-labs',
  creators_blogs: 'creators-labs',
  creators_podcasts: 'creators-labs',
  creators_bluesky: 'creators-labs',
  creators_labs: 'creators-labs',
  hacker_news: 'community',
  lobsters: 'community',
};

export const WEBSITE_SOURCE_ORDER: readonly string[] = Object.keys(WEBSITE_SOURCE_LABELS);

const WEBSITE_SOURCE_ORDER_INDEX: ReadonlyMap<string, number> = new Map(
  WEBSITE_SOURCE_ORDER.map((id, idx) => [id, idx]),
);

export function getWebsiteSourceOrder(sourceId: string): number {
  return WEBSITE_SOURCE_ORDER_INDEX.get(sourceId.trim().toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
}

/**
 * Resolves a raw adapter/source identifier and optional canonical Signal ID
 * into a canonical website-level `source_id` used in `primary_metric.source_id`
 * and as keys of `signal.sources`.
 */
export function resolveWebsiteSourceId(rawSourceId: string, canonicalId?: string): string {
  const lower = rawSourceId.trim().toLowerCase();
  const idLower = canonicalId?.trim().toLowerCase() ?? '';

  if (lower === 'hn' || lower === 'hacker_news') return 'hacker_news';
  if (lower === 'huggingface_papers' || lower === 'hf_daily_papers') return 'hf_daily_papers';
  if (lower === 'arxiv' || lower === 'arxiv_rss') return 'arxiv_rss';

  if (lower === 'huggingface_spaces_datasets') {
    if (idLower.startsWith('space:')) return 'hf_spaces';
    if (idLower.startsWith('dataset:')) return 'hf_datasets';
    return lower;
  }

  if (lower === 'modelscope_studios_datasets') {
    if (idLower.startsWith('space:')) return 'modelscope_studios';
    if (idLower.startsWith('dataset:')) return 'modelscope_datasets';
    return lower;
  }

  if (lower === 'benchmarks') {
    if (idLower.startsWith('bench:swebench:')) return 'bench_swebench';
    if (idLower.startsWith('bench:aider:')) return 'bench_aider';
    if (idLower.startsWith('bench:lmarena:')) return 'bench_lmarena';
    if (idLower.startsWith('bench:epoch:')) return 'bench_epoch';
    return lower;
  }

  if (lower === 'creators_labs') {
    if (idLower.startsWith('video:')) return 'creators_youtube';
    if (idLower.startsWith('post:')) return 'creators_blogs';
    if (idLower.startsWith('podcast:')) return 'creators_podcasts';
    if (idLower.startsWith('bsky:')) return 'creators_bluesky';
    return lower;
  }

  return lower;
}

export function getWebsiteSourceLabel(sourceId: string, fallback?: string): string {
  const normalized = sourceId.trim().toLowerCase();
  return WEBSITE_SOURCE_LABELS[normalized] ?? fallback ?? sourceId;
}
