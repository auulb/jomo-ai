import type { SourceAdapter } from '../types';
import { alphaxivAdapter } from './alphaxiv';
import { arxivRssAdapter } from './arxiv-rss';
import { githubSearchAdapter } from './github-search';
import { githubTrendingAdapter } from './github-trending';
import { hfDailyPapersAdapter } from './hf-daily-papers';

/**
 * Anonymous & built-in GITHUB_TOKEN adapters for open-source and papers.
 * Order ensures hf_daily_papers and alphaxiv populate collectedItems before arxiv_rss converges.
 */
export const CODE_RELEASES_PAPERS_ADAPTERS: readonly SourceAdapter[] = [
  githubTrendingAdapter,
  githubSearchAdapter,
  hfDailyPapersAdapter,
  alphaxivAdapter,
  arxivRssAdapter,
];
