#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASTRO_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'astro');

function hasEditionsIndex(baseDir) {
  return Boolean(baseDir) && fs.existsSync(path.join(baseDir, 'editions', 'index.json'));
}

function redactSecrets(rawText) {
  let text = String(rawText ?? '');
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    text = text.split(token).join('[REDACTED]');
    const basicVal = Buffer.from(`x-access-token:${token}`).toString('base64');
    text = text.split(basicVal).join('[REDACTED]');
  }
  return text
    .replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[REDACTED]@')
    .replace(/(AUTHORIZATION:\s*(?:basic|bearer)\s+)[^\s"']+/gi, '$1[REDACTED]');
}

function resolveDataRepoUrl() {
  const explicit = process.env.JOMO_DATA_REPO_URL?.trim();
  if (explicit) return explicit;

  const owner = process.env.VERCEL_GIT_REPO_OWNER?.trim();
  const slug = process.env.VERCEL_GIT_REPO_SLUG?.trim();
  if (owner && slug) {
    return `https://github.com/${owner}/${slug}.git`;
  }

  try {
    const origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return origin || null;
  } catch {
    return null;
  }
}

function maybeFetchDataBranch() {
  const explicitDataDir = process.env.JOMO_DATA_DIR?.trim();
  if (explicitDataDir && hasEditionsIndex(path.resolve(explicitDataDir))) {
    console.log(`[vercel-build] Using JOMO_DATA_DIR=${path.resolve(explicitDataDir)}`);
    return;
  }

  const localDataDir = path.join(ROOT_DIR, 'data');
  if (hasEditionsIndex(localDataDir)) {
    console.log('[vercel-build] Using existing local ./data/editions/');
    return;
  }

  if (process.env.JOMO_SKIP_DATA_FETCH === '1') {
    console.log('[vercel-build] JOMO_SKIP_DATA_FETCH=1; falling back to fixtures/editions/.');
    return;
  }

  const repoUrl = resolveDataRepoUrl();
  if (!repoUrl) {
    console.log('[vercel-build] No data branch remote URL detected; falling back to fixtures/editions/.');
    return;
  }

  console.log('[vercel-build] Fetching orphan data branch (shallow checkout) into ./data ...');
  try {
    fs.rmSync(localDataDir, { recursive: true, force: true });
    const gitArgs = [];
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token && repoUrl.startsWith('https://github.com/')) {
      const basicAuth = Buffer.from(`x-access-token:${token}`).toString('base64');
      gitArgs.push('-c', `http.extraheader=AUTHORIZATION: basic ${basicAuth}`);
    }
    gitArgs.push('clone', '--depth', '1', '--branch', 'data', '--single-branch', repoUrl, localDataDir);
    execFileSync('git', gitArgs, {
      cwd: ROOT_DIR,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    if (hasEditionsIndex(localDataDir)) {
      console.log('[vercel-build] Shallow checkout of orphan data branch succeeded.');
    } else {
      console.log('[vercel-build] Checked out data branch without editions/index.json; falling back to fixtures.');
    }
  } catch (err) {
    fs.rmSync(localDataDir, { recursive: true, force: true });
    const message = redactSecrets(err instanceof Error ? err.message : String(err));
    console.warn(
      `[vercel-build] Could not fetch orphan data branch (${message.split('\n')[0]}); falling back to fixtures/editions/.`,
    );
  }
}

function main() {
  maybeFetchDataBranch();

  const buildEnv = {
    ...process.env,
    JOMO_DEPLOY_TARGET: 'vercel',
    JOMO_SITE_BASE: process.env.JOMO_SITE_BASE?.trim() || '/',
  };

  console.log(
    `[vercel-build] Running Astro Vercel hybrid build (JOMO_DEPLOY_TARGET=vercel, JOMO_SITE_BASE=${buildEnv.JOMO_SITE_BASE})...`,
  );
  execFileSync(ASTRO_BIN, ['build'], {
    cwd: ROOT_DIR,
    env: buildEnv,
    stdio: 'inherit',
  });

  console.log('[vercel-build] Running Zero-External-Assets verification on .vercel/output/static...');
  execFileSync(
    process.execPath,
    [path.join(ROOT_DIR, 'scripts', 'verify-zero-external-assets.mjs'), '.vercel/output/static'],
    {
      cwd: ROOT_DIR,
      env: buildEnv,
      stdio: 'inherit',
    },
  );
}

main();
