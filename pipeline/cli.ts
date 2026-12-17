import path from 'node:path';
import type { PipelineMode } from '@shared/index';
import { runPipeline } from './run-pipeline';

function parseArgs(argv: string[]): { mode: PipelineMode; dataDir: string; configDir: string } {
  let mode: PipelineMode = 'full';
  let dataDir = path.resolve(process.cwd(), 'data');
  let configDir = path.resolve(process.cwd(), 'config');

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
    }
  }

  return { mode, dataDir, configDir };
}

async function main(): Promise<void> {
  const { mode, dataDir, configDir } = parseArgs(process.argv.slice(2));
  const result = await runPipeline({ mode, dataDir, configDir });

  console.log(
    JSON.stringify(
      {
        date: result.date,
        month: result.month,
        mode: result.mode,
        totalSignals: result.totalSignals,
        aborted: result.aborted,
        sourceHealth: result.sourceHealth.map((h) => ({
          source_id: h.source_id,
          ok: h.ok,
          item_count: h.item_count,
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
