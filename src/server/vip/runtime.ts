import fs from 'node:fs';
import path from 'node:path';
import { PRIVATE_ARCHIVES_DIR_NAME, resolveEditionsDir } from '@shared/editions-dir.mjs';
import { FileSystemArchiveRepository, type ArchiveRepository } from './archive-repo';
import {
  createDefaultEmailSender,
  type EmailMessage,
  type EmailSender,
} from './email';
import { InMemoryVipStore, NeonVipStore, type VipStore } from './store';

export type { EmailMessage, EmailSender };

export interface Clock {
  now(): Date;
}

export interface VipApiDeps {
  store: VipStore;
  archiveRepo: ArchiveRepository;
  sessionSecret: string;
  clock: Clock;
  isProduction?: boolean;
  emailSender?: EmailSender;
  env?: Record<string, string | undefined>;
  alertDispatchSecret?: string;
  siteUrl?: string;
  webhookFetch?: (url: string, init: RequestInit) => Promise<Response>;
  oauthFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  webhookTimeoutMs?: number;
  alertConcurrency?: number;
  dnsLookup?: (hostname: string) => Promise<string[]>;
}

const LOCAL_DEV_FALLBACK_SECRET = 'jomo-local-dev-session-secret-change-in-production';

let singletonInMemoryStore: InMemoryVipStore | null = null;
let cachedNeonUrl: string | null = null;
let singletonNeonStore: NeonVipStore | null = null;

function resolvePrivateArchiveDir(cwd: string, env: Record<string, string | undefined>): string {
  const explicit = env.JOMO_PRIVATE_ARCHIVE_DIR?.trim();
  if (explicit && fs.existsSync(path.join(explicit, 'index.json'))) {
    return path.resolve(explicit);
  }

  const candidates = [
    path.resolve(cwd, PRIVATE_ARCHIVES_DIR_NAME),
    path.resolve(cwd, '..', PRIVATE_ARCHIVES_DIR_NAME),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.json'))) {
      return dir;
    }
  }

  if (env.VERCEL === '1' || env.JOMO_DEPLOY_TARGET === 'vercel') {
    return path.resolve(cwd, PRIVATE_ARCHIVES_DIR_NAME);
  }

  return resolveEditionsDir(cwd, { allowFallbackWithoutIndex: true });
}

function getDefaultStore(databaseUrl: string | undefined): VipStore {
  const trimmed = databaseUrl?.trim();
  if (trimmed) {
    if (singletonNeonStore && cachedNeonUrl === trimmed) {
      return singletonNeonStore;
    }
    cachedNeonUrl = trimmed;
    singletonNeonStore = new NeonVipStore(trimmed);
    return singletonNeonStore;
  }

  if (!singletonInMemoryStore) {
    singletonInMemoryStore = new InMemoryVipStore();
  }
  return singletonInMemoryStore;
}

export function createDefaultVipApiDeps(options: {
  cwd?: string;
  env?: Record<string, string | undefined>;
} = {}): VipApiDeps {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const isProduction = env.VERCEL === '1' || env.NODE_ENV === 'production';
  const configuredSecret = env.VIP_SESSION_SECRET?.trim();
  if (isProduction && !configuredSecret) {
    throw new Error('VIP_SESSION_SECRET must be configured in production');
  }
  const sessionSecret = configuredSecret || LOCAL_DEV_FALLBACK_SECRET;
  const store = getDefaultStore(env.DATABASE_URL);
  const archiveDir = resolvePrivateArchiveDir(cwd, env);
  const emailSender = createDefaultEmailSender(env);

  return {
    store,
    archiveRepo: new FileSystemArchiveRepository(archiveDir),
    sessionSecret,
    clock: { now: () => new Date() },
    isProduction,
    emailSender,
    env,
    alertDispatchSecret: env.ALERT_DISPATCH_SECRET?.trim() || undefined,
    siteUrl: env.JOMO_SITE_URL?.trim() || undefined,
  };
}
