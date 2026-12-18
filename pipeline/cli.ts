import fs from 'node:fs';
import path from 'node:path';
import type { PipelineMode } from '@shared/index';
import { runPipeline, runSingleSourceDryRun } from './run-pipeline';

function parseArgs(argv: string[]): {
  mode: PipelineMode;
  dataDir: string;
  configDir: string;
  sourceId?: string;
  dryRun: boolean;
} {
  let mode: PipelineMode = 'full';
  let dataDir = path.resolve(process.cwd(), 'data');
  let configDir = path.resolve(process.cwd(), 'config');
  let sourceId: string | undefined;
  let dryRun = false;

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length);
      if (val === 'full' || val === 'backfill-only' || val === 'rebuild-editions') {
        mode = val;
      }
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = path.resolve(arg.slice('--data-dir='.length));
    } else if (arg.startsWith('--config-dir=')) {
      configDir = path.resolve(arg.slice('--config-dir='.length));
    } else if (arg.startsWith('--source=')) {
      sourceId = arg.slice('--source='.length).trim() || undefined;
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }

  return { mode, dataDir, configDir, sourceId, dryRun };
}

function appendGitHubOutputs(outputs: Record<string, string>): void {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = Object.entries(outputs)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  fs.appendFileSync(outputPath, `${lines}\n`, 'utf-8');
}

async function main(): Promise<void> {
  const { mode, dataDir, configDir, sourceId, dryRun } = parseArgs(process.argv.slice(2));

  if (sourceId || dryRun) {
    if (!sourceId) {
      throw new Error('--dry-run requires --source=<source_id> (e.g. --source=github_trending --dry-run)');
    }
    const diag = await runSingleSourceDryRun({ sourceId, configDir });
    console.log(JSON.stringify(diag, null, 2));
    if (!diag.ok) {
      process.exitCode = 1;
    }
    return;
  }

  const result = await runPipeline({ mode, dataDir, configDir });

  appendGitHubOutputs({
    date: result.date,
    month: result.month,
    aborted: String(result.aborted),
    circuit_breaker_triggered: String(result.circuitBreakerTriggered),
    squash_triggered: String(result.squashTriggered),
    alert_action: result.alertResult?.action ?? 'none',
    alert_dispatch_ok: String(result.alertDispatchResult?.ok ?? true),
  });

  console.log(
    JSON.stringify(
      {
        date: result.date,
        month: result.month,
        mode: result.mode,
        totalSignals: result.totalSignals,
        aborted: result.aborted,
        circuitBreakerTriggered: result.circuitBreakerTriggered,
        squashTriggered: result.squashTriggered,
        healthSummary: result.healthSummary,
        alertResult: result.alertResult,
        alertDispatchResult: result.alertDispatchResult,
        sourceHealth: result.sourceHealth.map((h) => ({
          source_id: h.source_id,
          ok: h.ok,
          status: h.status ?? (h.ok ? 'ok' : 'failed'),
          item_count: h.item_count,
          duration_ms: h.duration_ms ?? h.latency_ms,
          consecutive_failures: h.consecutive_failures,
          error: h.error,
        })),
      },
      null,
      2,
    ),
  );

  if (result.aborted) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
