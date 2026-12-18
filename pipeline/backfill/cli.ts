import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLegacyBackfill } from './index';

const JWJ330_REPO_URL = 'https://github.com/jwj330/jwj330.github.io.git';
const TODAY_JOB_REPO_URL = 'https://github.com/auulb/todayJob.git';

interface ParsedCliArgs {
  jwj330Dir?: string;
  todayJobDir?: string;
  dataDir: string;
  metadataCachePath?: string;
  configDir: string;
  autoClone: boolean;
  skipMetadataFetch: boolean;
  skipTranslation: boolean;
}

function parseArgs(argv: string[]): ParsedCliArgs {
  let jwj330Dir: string | undefined;
  let todayJobDir: string | undefined;
  let dataDir = path.resolve(process.cwd(), 'data');
  let metadataCachePath: string | undefined;
  let configDir = path.resolve(process.cwd(), 'config');
  let autoClone = false;
  let skipMetadataFetch = false;
  let skipTranslation = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const takeValue = (prefix: string): string | null => {
      if (arg.startsWith(`${prefix}=`)) {
        return arg.slice(prefix.length + 1);
      }
      if (arg === prefix && argv[i + 1] && !argv[i + 1]!.startsWith('--')) {
        i += 1;
        return argv[i]!;
      }
      return null;
    };

    const jwjVal = takeValue('--jwj330');
    if (jwjVal !== null) {
      jwj330Dir = path.resolve(jwjVal);
      continue;
    }
    const tjVal = takeValue('--today-job');
    if (tjVal !== null) {
      todayJobDir = path.resolve(tjVal);
      continue;
    }
    const dataVal = takeValue('--data-dir');
    if (dataVal !== null) {
      dataDir = path.resolve(dataVal);
      continue;
    }
    const cacheVal = takeValue('--metadata-cache');
    if (cacheVal !== null) {
      metadataCachePath = path.resolve(cacheVal);
      continue;
    }
    const cfgVal = takeValue('--config-dir');
    if (cfgVal !== null) {
      configDir = path.resolve(cfgVal);
      continue;
    }
    if (arg === '--auto-clone') {
      autoClone = true;
    } else if (arg === '--skip-metadata-fetch') {
      skipMetadataFetch = true;
    } else if (arg === '--skip-translation') {
      skipTranslation = true;
    }
  }

  return {
    ...(jwj330Dir ? { jwj330Dir } : {}),
    ...(todayJobDir ? { todayJobDir } : {}),
    dataDir,
    ...(metadataCachePath ? { metadataCachePath } : {}),
    configDir,
    autoClone,
    skipMetadataFetch,
    skipTranslation,
  };
}

function resolveGitHubToken(env: NodeJS.ProcessEnv): string | undefined {
  const fromEnv = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim();
  if (fromEnv) return fromEnv;

  try {
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    }).trim();
    return token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}

function shallowCloneToTemp(repoUrl: string, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['clone', '--depth=1', repoUrl, dir], {
    stdio: 'inherit',
  });
  return dir;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const shouldAutoClone = args.autoClone || (!args.jwj330Dir && !args.todayJobDir);
  const tempClones: string[] = [];

  try {
    let jwj330Dir = args.jwj330Dir;
    let todayJobDir = args.todayJobDir;

    if (shouldAutoClone && !jwj330Dir) {
      jwj330Dir = shallowCloneToTemp(JWJ330_REPO_URL, 'jomo-clone-jwj330-');
      tempClones.push(jwj330Dir);
    }
    if (shouldAutoClone && !todayJobDir) {
      todayJobDir = shallowCloneToTemp(TODAY_JOB_REPO_URL, 'jomo-clone-todayjob-');
      tempClones.push(todayJobDir);
    }

    const githubToken = resolveGitHubToken(process.env);
    const result = await runLegacyBackfill({
      ...(jwj330Dir ? { jwj330Dir } : {}),
      ...(todayJobDir ? { todayJobDir } : {}),
      dataDir: args.dataDir,
      ...(args.metadataCachePath ? { metadataCachePath: args.metadataCachePath } : {}),
      configDir: args.configDir,
      ...(githubToken ? { githubToken } : {}),
      skipMetadataFetch: args.skipMetadataFetch,
      skipTranslation: args.skipTranslation,
    });

    console.log(JSON.stringify(result, null, 2));
  } finally {
    for (const dir of tempClones) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
