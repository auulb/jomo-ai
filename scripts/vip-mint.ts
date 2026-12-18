import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RedeemCodeRecord, RedeemCodeStatus, VipPlan } from '@shared/index';
import { InMemoryVipStore, NeonVipStore, type VipStore } from '@src/server/vip/store';

// Unambiguous uppercase alphabet (32 chars; excludes 0/O/1/I to avoid visual typos)
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_MINT_COUNT = 1000;

export interface VipMintCliDeps {
  store: VipStore;
  clock?: { now(): Date };
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export interface VipMintSummary {
  total: number;
  unused: number;
  redeemed: number;
  revoked: number;
}

export interface VipMintCliResult {
  exitCode: number;
  output: string;
  error?: string;
  mintedCodes?: string[];
  records?: RedeemCodeRecord[];
  summary?: VipMintSummary;
  revokedRecord?: RedeemCodeRecord | null;
}

interface ParsedArgs {
  help: boolean;
  list: boolean;
  revoke?: string;
  plan?: string;
  count?: string;
  batch?: string;
  status?: string;
}

const USAGE_TEXT = [
  'Usage:',
  '  npm run vip:mint -- --plan=annual|lifetime --count=<N> --batch=<label>',
  '  npm run vip:mint -- --list [--batch=<label>] [--status=unused|redeemed|revoked]',
  '  npm run vip:mint -- --revoke=<code>',
  '',
  'Examples:',
  '  npm run vip:mint -- --plan=annual --count=20 --batch=afdian-2026-12',
  '  npm run vip:mint -- --plan=lifetime --count=10 --batch=founder-wave-1',
  '  npm run vip:mint -- --list --batch=founder-wave-1',
  '  npm run vip:mint -- --revoke=JOMO-A-XXXX-XXXX',
].join('\n');

export function generateRedeemCode(plan: VipPlan): string {
  const prefix = plan === 'lifetime' ? 'JOMO-L' : 'JOMO-A';
  const bytes = randomBytes(8);
  let chars = '';
  for (let i = 0; i < 8; i += 1) {
    const idx = bytes[i]! & 31; // 0..31 exact modulo for 32-char alphabet (zero bias)
    chars += CODE_ALPHABET[idx]!;
  }
  return `${prefix}-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

function parseCliArgs(argv: string[]): { ok: true; args: ParsedArgs } | { ok: false; error: string } {
  const args: ParsedArgs = { help: false, list: false };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') continue;
    if (token === '-h' || token === '--help') {
      args.help = true;
      continue;
    }
    if (token === '--list') {
      args.list = true;
      continue;
    }

    const eqIdx = token.indexOf('=');
    const key = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
    let value = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

    if (value === undefined && ['--plan', '--count', '--batch', '--status', '--revoke'].includes(key)) {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        return { ok: false, error: `Missing value for ${key}` };
      }
      value = next;
      i += 1;
    }

    if (key === '--plan') {
      args.plan = value;
    } else if (key === '--count') {
      args.count = value;
    } else if (key === '--batch') {
      args.batch = value;
    } else if (key === '--status') {
      args.status = value;
    } else if (key === '--revoke') {
      args.revoke = value;
    } else {
      return { ok: false, error: `Unknown argument: ${token}` };
    }
  }

  return { ok: true, args };
}

export async function runVipMintCli(
  argv: string[],
  deps: VipMintCliDeps,
): Promise<VipMintCliResult> {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const writeOut = (line: string): void => {
    stdoutLines.push(line);
    deps.stdout?.(line);
  };
  const writeErr = (line: string): void => {
    stderrLines.push(line);
    deps.stderr?.(line);
  };

  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    writeErr(`Error: ${parsed.error}`);
    writeErr(USAGE_TEXT);
    return { exitCode: 1, output: '', error: parsed.error };
  }

  const { args } = parsed;
  if (args.help || argv.length === 0) {
    writeOut(USAGE_TEXT);
    return { exitCode: 0, output: stdoutLines.join('\n') };
  }

  const nowDate = deps.clock?.now() ?? new Date();
  const nowIso = nowDate.toISOString();

  // Mode 1: --revoke=<code>
  if (args.revoke !== undefined) {
    const code = args.revoke.trim().toUpperCase();
    if (!code) {
      const msg = 'Revoke code must not be empty.';
      writeErr(`Error: ${msg}`);
      return { exitCode: 1, output: '', error: msg };
    }

    const revoked = await deps.store.revokeRedeemCode(code, nowIso);
    if (!revoked) {
      const msg = `Redeem code not found: ${code}`;
      writeErr(`Error: ${msg}`);
      return { exitCode: 1, output: '', error: msg, revokedRecord: null };
    }
    if (revoked.status === 'redeemed') {
      const msg = `Cannot revoke already redeemed code ${revoked.code} (redeemed by ${revoked.redeemedBy ?? 'unknown'}).`;
      writeErr(`Error: ${msg}`);
      return { exitCode: 1, output: '', error: msg, revokedRecord: revoked };
    }

    const line = `Revoked ${revoked.code} (plan=${revoked.plan}, batch=${revoked.batch}, status=${revoked.status})`;
    writeOut(line);
    return {
      exitCode: 0,
      output: stdoutLines.join('\n'),
      revokedRecord: revoked,
    };
  }

  // Mode 2: --list [--batch=<label>] [--status=unused|redeemed|revoked]
  if (args.list) {
    let statusFilter: RedeemCodeStatus | undefined;
    if (args.status !== undefined) {
      if (args.status !== 'unused' && args.status !== 'redeemed' && args.status !== 'revoked') {
        const msg = `Invalid --status "${args.status}". Expected unused|redeemed|revoked.`;
        writeErr(`Error: ${msg}`);
        return { exitCode: 1, output: '', error: msg };
      }
      statusFilter = args.status;
    }

    const batchFilter = args.batch?.trim() || undefined;
    const records = await deps.store.listRedeemCodes({
      batch: batchFilter,
      status: statusFilter,
    });

    const summary: VipMintSummary = {
      total: records.length,
      unused: records.filter((r) => r.status === 'unused').length,
      redeemed: records.filter((r) => r.status === 'redeemed').length,
      revoked: records.filter((r) => r.status === 'revoked').length,
    };

    const scopeLabel = batchFilter ? `batch="${batchFilter}"` : 'all batches';
    writeOut(
      `Summary (${scopeLabel}): total=${summary.total} unused=${summary.unused} redeemed=${summary.redeemed} revoked=${summary.revoked}`,
    );
    for (const rec of records) {
      const detail =
        rec.status === 'redeemed'
          ? `redeemedBy=${rec.redeemedBy ?? '-'} redeemedAt=${rec.redeemedAt ?? '-'}`
          : rec.status === 'revoked'
            ? `revokedAt=${rec.revokedAt ?? '-'}`
            : `createdAt=${rec.createdAt}`;
      writeOut(`${rec.code}\t${rec.plan}\t${rec.batch}\t${rec.status}\t${detail}`);
    }

    return {
      exitCode: 0,
      output: stdoutLines.join('\n'),
      records,
      summary,
    };
  }

  // Mode 3: Mint codes (--plan=annual|lifetime --count=<N> [--batch=<label>])
  if (args.plan !== 'annual' && args.plan !== 'lifetime') {
    const msg = `Invalid or missing --plan "${args.plan ?? ''}". Expected annual or lifetime.`;
    writeErr(`Error: ${msg}`);
    writeErr(USAGE_TEXT);
    return { exitCode: 1, output: '', error: msg };
  }
  const plan: VipPlan = args.plan;

  const parsedCount = Number(args.count);
  if (
    !args.count ||
    !Number.isInteger(parsedCount) ||
    parsedCount < 1 ||
    parsedCount > MAX_MINT_COUNT
  ) {
    const msg = `Invalid --count "${args.count ?? ''}". Expected an integer between 1 and ${MAX_MINT_COUNT}.`;
    writeErr(`Error: ${msg}`);
    return { exitCode: 1, output: '', error: msg };
  }

  const batch = args.batch?.trim() || `${plan}-${nowIso.slice(0, 10)}`;
  const mintedRecords: RedeemCodeRecord[] = [];
  let safetyRounds = 0;

  while (mintedRecords.length < parsedCount && safetyRounds < 10) {
    safetyRounds += 1;
    const needed = parsedCount - mintedRecords.length;
    const candidateSet = new Set<string>();
    while (candidateSet.size < needed) {
      candidateSet.add(generateRedeemCode(plan));
    }
    const inserted = await deps.store.mintRedeemCodes({
      plan,
      batch,
      codes: [...candidateSet],
      nowIso,
    });
    mintedRecords.push(...inserted);
  }

  const mintedCodes = mintedRecords.map((r) => r.code);
  writeErr(
    `[vip:mint] Minted ${mintedCodes.length} ${plan} code(s) in batch "${batch}" (paste-ready list on stdout):`,
  );
  for (const code of mintedCodes) {
    writeOut(code);
  }

  return {
    exitCode: 0,
    output: stdoutLines.join('\n'),
    mintedCodes,
    records: mintedRecords,
  };
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const store: VipStore = databaseUrl ? new NeonVipStore(databaseUrl) : new InMemoryVipStore();

  if (!databaseUrl) {
    console.error(
      '[vip:mint] Warning: DATABASE_URL is not set; using ephemeral in-memory store (changes will not persist).',
    );
  }

  const result = await runVipMintCli(process.argv.slice(2), {
    store,
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  });
  process.exitCode = result.exitCode;
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err) => {
    console.error('[vip:mint] Fatal error:', err);
    process.exitCode = 1;
  });
}
