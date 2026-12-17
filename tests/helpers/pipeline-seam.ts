import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Clock, HttpClient, PipelineOptions } from '@pipeline/types';

export const noopSleep = async (_ms: number): Promise<void> => {};

export function createFixedClock(isoTimestamp: string): Clock {
  return {
    now: () => new Date(isoTimestamp),
  };
}

export function createTempDataDir(prefix = 'jomo-seam-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function createPipelineSeamOptions(
  overrides: Partial<PipelineOptions> & { httpClient: HttpClient; dataDir: string },
): PipelineOptions {
  return {
    clock: createFixedClock('2026-12-17T06:17:00+08:00'),
    env: {},
    sleep: noopSleep,
    ...overrides,
  };
}
