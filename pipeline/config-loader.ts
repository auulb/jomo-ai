import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isSectionId, type CreatorsConfig, type SourcesConfig } from '@shared/index';

export const BANNED_RETIRED_SOURCE_PATTERNS: readonly RegExp[] = [
  /\breddit\b/i,
  /\bsmithery\b/i,
  /\bpulsemcp\b/i,
  /\bglama\b/i,
  /\bcivitai\b/i,
  /\bproduct[_-]?hunt\b/i,
  /\bdev[_.-]?to\b/i,
  /\bopen[_-]?vsx\b/i,
  /\bsemantic[_-]?scholar\b/i,
  /\blex[_-]?fridman\b/i,
];

function assertNotBannedSource(label: string, value: string): void {
  for (const pattern of BANNED_RETIRED_SOURCE_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(
        `Banned/retired source detected in ${label}: "${value}" matches forbidden pattern ${pattern}`,
      );
    }
  }
}

export function validateLobstersTagsConfig(tags: readonly string[]): void {
  for (const rawTag of tags) {
    const normalized = rawTag
      .trim()
      .toLowerCase()
      .replace(/^t\//, '')
      .replace(/\.json$/, '');
    if (normalized === 'ml') {
      throw new Error(
        'Forbidden Lobste.rs tag "t/ml": t/ml is OCaml/MetaLanguage, not Machine Learning',
      );
    }
  }
}

export function loadSourcesConfig(configDir: string): SourcesConfig {
  const filePath = path.join(configDir, 'sources.yaml');
  const rawText = fs.readFileSync(filePath, 'utf-8');
  const parsed = parseYaml(rawText) as Partial<SourcesConfig>;

  if (!parsed || parsed.schema_version !== 1 || typeof parsed.sources !== 'object') {
    throw new Error(`Invalid sources.yaml at ${filePath}`);
  }

  for (const [sourceId, entry] of Object.entries(parsed.sources)) {
    assertNotBannedSource('sources.yaml sourceId', sourceId);
    if (!entry || !isSectionId(entry.section)) {
      throw new Error(`sources.yaml source "${sourceId}" has invalid section`);
    }
    assertNotBannedSource(`sources.yaml source "${sourceId}" name`, entry.name);
    if (sourceId === 'lobsters' && Array.isArray(entry.tags)) {
      validateLobstersTagsConfig(entry.tags);
    }
  }

  if (!Array.isArray(parsed.github_releases_repos)) {
    throw new Error('sources.yaml requires github_releases_repos array');
  }
  if (
    !parsed.package_pulse ||
    !Array.isArray(parsed.package_pulse.pypi) ||
    !Array.isArray(parsed.package_pulse.npm)
  ) {
    throw new Error('sources.yaml requires package_pulse.pypi and package_pulse.npm arrays');
  }

  return parsed as SourcesConfig;
}

export function loadCreatorsConfig(configDir: string): CreatorsConfig {
  const filePath = path.join(configDir, 'creators.yaml');
  const rawText = fs.readFileSync(filePath, 'utf-8');
  const parsed = parseYaml(rawText) as Partial<CreatorsConfig>;

  if (!parsed || parsed.schema_version !== 1 || !Array.isArray(parsed.creators)) {
    throw new Error(`Invalid creators.yaml at ${filePath}`);
  }

  for (const creator of parsed.creators) {
    if (!creator || typeof creator.id !== 'string' || typeof creator.name !== 'string') {
      throw new Error('creators.yaml entry must include string id and name');
    }
    if (creator.tier !== 'core' && creator.tier !== 'watch') {
      throw new Error(`creators.yaml entry "${creator.id}" has invalid tier`);
    }
    assertNotBannedSource('creators.yaml id', creator.id);
    assertNotBannedSource('creators.yaml name', creator.name);
    if (creator.podcast_rss) {
      assertNotBannedSource(`creators.yaml "${creator.id}" podcast_rss`, creator.podcast_rss);
    }
    if (Array.isArray(creator.blogs)) {
      for (const blog of creator.blogs) {
        const url = typeof blog === 'string' ? blog : blog?.url;
        if (typeof url !== 'string' || url.length === 0) {
          throw new Error(`creators.yaml "${creator.id}" has invalid blog entry`);
        }
        assertNotBannedSource(`creators.yaml "${creator.id}" blog`, url);
      }
    }
  }

  return parsed as CreatorsConfig;
}
