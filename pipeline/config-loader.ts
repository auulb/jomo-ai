import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isSectionId, type CreatorsConfig, type SourcesConfig } from '@shared/index';

export function loadSourcesConfig(configDir: string): SourcesConfig {
  const filePath = path.join(configDir, 'sources.yaml');
  const rawText = fs.readFileSync(filePath, 'utf-8');
  const parsed = parseYaml(rawText) as Partial<SourcesConfig>;

  if (!parsed || parsed.schema_version !== 1 || typeof parsed.sources !== 'object') {
    throw new Error(`Invalid sources.yaml at ${filePath}`);
  }

  for (const [sourceId, entry] of Object.entries(parsed.sources)) {
    if (!entry || !isSectionId(entry.section)) {
      throw new Error(`sources.yaml source "${sourceId}" has invalid section`);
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
  }

  return parsed as CreatorsConfig;
}
