export const SECTION_IDS = [
  'open-source',
  'releases',
  'models-benchmarks',
  'papers',
  'agent-ecosystem',
  'spaces-datasets',
  'creators-labs',
  'community',
  'package-pulse',
] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export const CONTROLLED_TAGS = [
  // Agent 与编排
  'Agent',
  'Coding Agent',
  'MCP / Skill',
  '提示与上下文工程',
  // 模型与底层算法
  '大语言模型',
  '推理模型',
  '多模态',
  '语音与具身',
  '长上下文',
  '架构与算法',
  // 训练、数据与评测
  '训练与微调',
  '评测基准',
  '数据集与合成数据',
  '安全与对齐',
  // 推理、部署与工程
  '推理优化',
  '本地与端侧部署',
  'RAG / 检索',
  '工程实践',
  '算力与硬件',
  '生态与工具链',
] as const;

export type ControlledTag = (typeof CONTROLLED_TAGS)[number];

export const CONTROLLED_TAG_SET: ReadonlySet<string> = new Set(CONTROLLED_TAGS);

export interface SectionSiteLink {
  readonly name: string;
  readonly url: string;
}

export interface SectionMetadata {
  readonly id: SectionId;
  readonly name: string;
  readonly en: string;
  readonly desc: string;
  readonly defaultTag: ControlledTag;
  readonly sites: readonly SectionSiteLink[];
}

export const SECTIONS: readonly SectionMetadata[] = [
  {
    id: 'open-source',
    name: '开源飙升',
    en: 'OPEN SOURCE GAINERS',
    desc: 'GitHub Trending 与 AI Search 净增 Star 排行（剔除脉冲刷榜与非 AI 噪声）',
    defaultTag: '生态与工具链',
    sites: [
      { name: 'GitHub Trending', url: 'https://github.com/trending' },
      { name: 'GitHub Search', url: 'https://github.com/search?q=topic%3Aai&type=repositories' },
    ],
  },
  {
    id: 'releases',
    name: '工具链发版',
    en: 'TOOLCHAIN RELEASES',
    desc: '18 个核心 AI 工具仓正式版（跳过 alpha/beta/rc）与 Cursor Changelog',
    defaultTag: '生态与工具链',
    sites: [
      { name: 'GitHub Releases', url: 'https://github.com/anthropics/claude-code/releases' },
      { name: 'Cursor', url: 'https://cursor.com/changelog' },
    ],
  },
  {
    id: 'models-benchmarks',
    name: '大模型与评测榜',
    en: 'MODELS & BENCHMARKS',
    desc: 'HuggingFace / 魔搭 / Ollama / OpenRouter 新模型 Diff 与 4 大评测榜刷新',
    defaultTag: '大语言模型',
    sites: [
      { name: 'HuggingFace', url: 'https://huggingface.co/models?sort=trending' },
      { name: '魔搭', url: 'https://modelscope.cn/models' },
      { name: 'Ollama', url: 'https://ollama.com/library' },
      { name: 'OpenRouter', url: 'https://openrouter.ai/models' },
      { name: 'SWE-bench', url: 'https://www.swebench.com/' },
    ],
  },
  {
    id: 'papers',
    name: '前沿论文',
    en: 'FRONTIER PAPERS',
    desc: 'HF Daily Papers + AlphaXiv + arXiv 合并去重（支持 Papers.cool 精读）',
    defaultTag: '架构与算法',
    sites: [
      { name: 'HF Papers', url: 'https://huggingface.co/papers' },
      { name: 'AlphaXiv', url: 'https://www.alphaxiv.org/' },
      { name: 'arXiv', url: 'https://arxiv.org/list/cs.AI/recent' },
    ],
  },
  {
    id: 'agent-ecosystem',
    name: 'Agent / Skill / MCP',
    en: 'AGENT & SKILL ECOSYSTEM',
    desc: 'skills.sh / ClawHub 安装增量与 Official MCP Registry 最新收录',
    defaultTag: 'MCP / Skill',
    sites: [
      { name: 'skills.sh', url: 'https://skills.sh/' },
      { name: 'ClawHub', url: 'https://clawhub.ai/' },
      { name: 'MCP Registry', url: 'https://registry.modelcontextprotocol.io/' },
    ],
  },
  {
    id: 'spaces-datasets',
    name: '空间与数据集',
    en: 'SPACES & DATASETS',
    desc: 'HuggingFace Spaces & Datasets 与魔搭创空间 / 数据集净增热度',
    defaultTag: '数据集与合成数据',
    sites: [
      { name: 'HF Spaces', url: 'https://huggingface.co/spaces' },
      { name: 'HF Datasets', url: 'https://huggingface.co/datasets' },
      { name: '魔搭创空间', url: 'https://modelscope.cn/studios' },
    ],
  },
  {
    id: 'creators-labs',
    name: '博主与官方工程',
    en: 'CREATORS & LABS',
    desc: '核心技术博主与官方工程团队长视频元数据、博客、播客与 Bluesky',
    defaultTag: '工程实践',
    sites: [
      { name: 'YouTube', url: 'https://www.youtube.com/@mattpocockuk' },
      { name: 'Anthropic', url: 'https://www.anthropic.com/engineering' },
      { name: '博客 RSS', url: 'https://simonwillison.net/' },
      { name: 'Bluesky', url: 'https://bsky.app/' },
    ],
  },
  {
    id: 'community',
    name: '硬核社区热议',
    en: 'HARDCORE COMMUNITY',
    desc: 'Hacker News 与 Lobste.rs 独立深度讨论（指向已有条目的讨论已合并为共现徽章）',
    defaultTag: '工程实践',
    sites: [
      { name: 'Hacker News', url: 'https://news.ycombinator.com/' },
      { name: 'Lobste.rs', url: 'https://lobste.rs/t/ai' },
    ],
  },
  {
    id: 'package-pulse',
    name: '生态风向标',
    en: 'PYPI & NPM PULSE',
    desc: '16 个核心 AI SDK / CLI 包日均下载量与周期环比增速（不参与 JOMO Score 混排）',
    defaultTag: '生态与工具链',
    sites: [
      { name: 'PyPI', url: 'https://pypistats.org/' },
      { name: 'npm', url: 'https://www.npmjs.com/' },
    ],
  },
] as const;

export const SECTION_MAP: Readonly<Record<SectionId, SectionMetadata>> = Object.fromEntries(
  SECTIONS.map((s) => [s.id, s]),
) as Record<SectionId, SectionMetadata>;

export const FORBIDDEN_EXTERNAL_DOMAINS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'i.ytimg.com',
  'avatars.githubusercontent.com',
  'raw.githubusercontent.com',
  'googletagmanager.com',
  'google-analytics.com',
] as const;

export const SITE_BASE_PATH = '/jomo-ai';
export const SITE_ORIGIN = 'https://auulb.github.io';
export const REPO_URL = 'https://github.com/auulb/jomo-ai';
