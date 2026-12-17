import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGitHubTrendingHtml } from '@pipeline/adapters/github-trending';

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  '../fixtures/raw/github-trending-daily.html',
);

describe('GitHub Trending raw HTML parser fixture', () => {
  it('parses recorded GitHub Trending Box-row entries into structured repository records', () => {
    const html = fs.readFileSync(FIXTURE_PATH, 'utf-8');
    const items = parseGitHubTrendingHtml(html, 'daily');

    expect(items).toHaveLength(6);
    expect(items[0]).toEqual({
      fullName: 'anthropics/claude-agent-sandbox',
      url: 'https://github.com/anthropics/claude-agent-sandbox',
      description:
        'Zero-config microVM sandbox for autonomous coding agents and MCP tool isolation',
      language: 'TypeScript',
      stars: 11420,
      forks: 912,
      starsInPeriod: 1180,
      period: 'daily',
    });

    expect(items[2]).toMatchObject({
      fullName: 'ggml-org/llama.cpp',
      stars: 94860,
      forks: 14210,
      starsInPeriod: 490,
      language: 'C++',
    });
  });

  it('parses weekly period star counts cleanly', () => {
    const weeklyHtml = `
      <article class="Box-row">
        <h2><a href="/vllm-project/vllm">vllm-project / vllm</a></h2>
        <p>High-throughput LLM serving engine</p>
        <div>
          <span itemprop="programmingLanguage">Python</span>
          <a href="/vllm-project/vllm/stargazers">48,120</a>
          <a href="/vllm-project/vllm/forks">7,300</a>
          <span class="float-sm-right">6,499 stars this week</span>
        </div>
      </article>
    `;

    const items = parseGitHubTrendingHtml(weeklyHtml, 'weekly');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      fullName: 'vllm-project/vllm',
      stars: 48120,
      forks: 7300,
      starsInPeriod: 6499,
      period: 'weekly',
    });
  });

  it('returns an empty list when HTML contains no Box-row articles', () => {
    expect(parseGitHubTrendingHtml('<html><body>No results</body></html>', 'daily')).toEqual([]);
  });
});
