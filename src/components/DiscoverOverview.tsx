import { useMemo, useState } from 'preact/hooks';
import type { ControlledTag, SectionId, Signal } from '@shared/index';
import { formatSignalMetric, type DiscoverWebsiteCard } from '@src/lib/signals-view';
import { SearchIcon } from './Icons';
import { VipDiscoverPromo } from './VipDiscoverPromo';
import { metricValueClass, truncateEnglishSnippet } from './workbench-helpers';

const CURATED_SOURCE_PRIORITY: readonly string[] = [
  'github_trending',
  'github_archive',
  'hf_daily_papers',
  'alphaxiv',
  'huggingface_models',
  'skills_sh',
  'awesome_mcp',
  'creators_blogs',
  'hacker_news',
  'github_search',
  'bench_swebench',
  'hf_spaces',
];

const SOURCE_ENGLISH_SUBTITLE: Readonly<Record<string, string>> = {
  github_trending: 'OPEN SOURCE · TRENDING',
  github_search: 'OPEN SOURCE · AI SEARCH',
  github_archive: 'OPEN SOURCE · ARCHIVE',
  hf_daily_papers: 'FRONTIER · DAILY PAPERS',
  alphaxiv: 'FRONTIER · ALPHAXIV',
  arxiv_rss: 'FRONTIER · ARXIV',
  huggingface_models: 'MODELS · HUGGINGFACE',
  modelscope_models: 'MODELS · MODELSCOPE',
  bench_swebench: 'BENCHMARKS · SWE-BENCH',
  bench_aider: 'BENCHMARKS · AIDER',
  bench_lmarena: 'BENCHMARKS · LMARENA',
  skills_sh: 'AGENT · SKILLS.SH',
  awesome_mcp: 'AGENT · MCP ECOSYSTEM',
  hf_spaces: 'SPACES · HUGGINGFACE',
  hf_datasets: 'DATASETS · HUGGINGFACE',
  creators_blogs: 'ENGINEERING · BLOGS',
  creators_youtube: 'CREATORS · YOUTUBE',
  hacker_news: 'COMMUNITY · HACKER NEWS',
  lobsters: 'COMMUNITY · LOBSTE.RS',
};

const HERO_QUICK_TAGS: readonly ControlledTag[] = [
  'Agent',
  'Coding Agent',
  'MCP / Skill',
  '推理优化',
  '大语言模型',
  '多模态',
  '本地与端侧部署',
  '评测基准',
];

export interface DiscoverOverviewProps {
  latestMonth: string;
  frozen: boolean;
  cards: readonly DiscoverWebsiteCard[];
  selectedSignalId: string | null;
  drawerOpen: boolean;
  isPro: boolean;
  onDrillDown: (sectionId: SectionId, sourceId: string) => void;
  onInspectSignal: (sig: Signal, sourceId: string) => void;
  onSearchWithQuery: (query: string) => void;
  onJumpToTag: (tag: ControlledTag) => void;
  onOpenUpgrade: () => void;
}

function curateDiscoverCards(
  cards: readonly DiscoverWebsiteCard[],
  limit = 9,
): DiscoverWebsiteCard[] {
  if (cards.length <= limit) return [...cards];

  const bySource = new Map<string, DiscoverWebsiteCard>();
  for (const card of cards) {
    if (!bySource.has(card.sourceId)) {
      bySource.set(card.sourceId, card);
    }
  }

  const picked: DiscoverWebsiteCard[] = [];
  const used = new Set<string>();

  for (const sourceId of CURATED_SOURCE_PRIORITY) {
    const match = bySource.get(sourceId);
    if (match && !used.has(match.sourceId)) {
      picked.push(match);
      used.add(match.sourceId);
      if (picked.length >= limit) break;
    }
  }

  if (picked.length < limit) {
    for (const card of cards) {
      if (!used.has(card.sourceId)) {
        picked.push(card);
        used.add(card.sourceId);
        if (picked.length >= limit) break;
      }
    }
  }

  return picked;
}

export function DiscoverOverview({
  latestMonth,
  frozen,
  cards,
  selectedSignalId,
  drawerOpen,
  isPro,
  onDrillDown,
  onInspectSignal,
  onSearchWithQuery,
  onJumpToTag,
  onOpenUpgrade,
}: DiscoverOverviewProps) {
  const [heroInput, setHeroInput] = useState('');
  const curatedCards = useMemo(() => curateDiscoverCards(cards, 9), [cards]);

  const handleSubmitSearch = (e: Event) => {
    e.preventDefault();
    onSearchWithQuery(heroInput.trim());
  };

  return (
    <div class="discover-section" aria-label="发现各来源网站榜单概览">
      <section class="dsh-hero" aria-label="发现页快速检索">
        <div class="dsh-hero-eyebrow mono">
          <span class="dsh-hero-dot" aria-hidden="true" />
          <span>
            {latestMonth} · {frozen ? '已冻结月刊' : '当月原生热度追踪'}
          </span>
        </div>

        <h1 class="dsh-hero-title">
          发现本月值得精读的 <span class="dsh-hero-gradient">AI 动态</span>
        </h1>

        <p class="dsh-hero-sub">
          按来源网站保留真实原生指标，去掉跨平台合成打分——一屏速览开源、论文、模型与 Agent 生态。
        </p>

        <form class="dsh-hero-search" onSubmit={handleSubmitSearch}>
          <span class="dsh-hero-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            type="text"
            class="dsh-hero-input"
            aria-label="在发现页搜索 AI 动态"
            value={heroInput}
            placeholder="搜索仓库名、论文、模型或工具（如 claude, mcp, vllm）…"
            onInput={(e) => setHeroInput((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="dsh-hero-submit">
            搜索
          </button>
        </form>

        <div class="dsh-hero-tags" aria-label="快捷主题方向">
          <span class="dsh-hero-tags-label">常用：</span>
          {HERO_QUICK_TAGS.map((tag) => (
            <button
              key={tag}
              type="button"
              class="dsh-hero-tag-pill"
              onClick={() => onJumpToTag(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      </section>

      {curatedCards.length === 0 ? (
        <div class="vb-table-card">
          <div class="empty-state">当期暂未收录可展示的信号条目</div>
        </div>
      ) : (
        <section class="dsh-section-wrap" aria-label="核心来源网站分域榜单">
          <div class="dsh-section-heading">
            <div>
              <h2 class="dsh-section-h2">核心生态本月在发生什么？</h2>
              <p class="dsh-section-desc">
                精选 {curatedCards.length} 个代表性来源网站，每块严格按该站真实原生指标排序
              </p>
            </div>
            <span class="dsh-section-meta mono">TOP 5 / SOURCE</span>
          </div>

          <div class="discover-grid">
            {curatedCards.map((card) => (
              <section
                key={`${card.section}:${card.sourceId}`}
                class="discover-col"
                data-discover-section={card.section}
                data-discover-source={card.sourceId}
              >
                <header class="dsh-domain-head">
                  <div class="dsh-domain-title-group">
                    <button
                      type="button"
                      class="discover-col-title"
                      onClick={() => onDrillDown(card.section, card.sourceId)}
                    >
                      {card.sourceLabel}
                    </button>
                    <span class="dsh-domain-en mono">
                      {SOURCE_ENGLISH_SUBTITLE[card.sourceId] ?? card.sectionName}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="discover-col-more mono"
                    onClick={() => onDrillDown(card.section, card.sourceId)}
                  >
                    全部 {card.totalCount} →
                  </button>
                </header>

                <ol class="dsh-domain-list">
                  {card.signals.slice(0, 5).map((sig, idx) => {
                    const metric = formatSignalMetric(sig, card.sourceId);
                    const isSelected = selectedSignalId === sig.id && drawerOpen;
                    const summary =
                      sig.summary_zh ||
                      truncateEnglishSnippet(sig.raw_summary_en, 90) ||
                      sig.title_en;
                    const showHonestSub =
                      metric.tone === 'total' && Boolean(metric.sub);

                    return (
                      <li key={sig.id} class="dsh-domain-row-wrap">
                        <div
                          class={`discover-item ${isSelected ? 'is-selected' : ''}`}
                          data-signal-id={sig.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onInspectSignal(sig, card.sourceId)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onInspectSignal(sig, card.sourceId);
                            }
                          }}
                        >
                          <div class="dsh-row-top">
                            <span class={`dsh-rank mono ${idx < 3 ? 'is-top' : ''}`}>
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span class="discover-item-title" title={sig.title_en}>
                              {sig.title_zh}
                            </span>
                            <span class="discover-item-metric">
                              <span
                                class={`dsh-row-metric mono ${metricValueClass(metric.tone)}`}
                              >
                                {metric.main}
                              </span>
                              {showHonestSub && (
                                <span class="dsh-row-metric-sub mono">{metric.sub}</span>
                              )}
                            </span>
                          </div>
                          <p class="discover-item-sub">{summary}</p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        </section>
      )}

      <VipDiscoverPromo isPro={isPro} onOpenUpgrade={onOpenUpgrade} />
    </div>
  );
}
