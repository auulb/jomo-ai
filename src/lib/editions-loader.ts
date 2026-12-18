import fs from 'node:fs';
import path from 'node:path';
import {
  validateEdition,
  validateEditionIndex,
  type Edition,
  type EditionIndex,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';

export interface LoadedInitialEditions {
  sourceDir: string;
  index: EditionIndex;
  monthlyEdition: Edition;
}

export function resolveEditionsDir(rootDir = process.cwd()): string {
  const candidates: string[] = [];
  if (process.env.JOMO_DATA_DIR) {
    candidates.push(path.resolve(process.env.JOMO_DATA_DIR, 'editions'));
  } else {
    candidates.push(path.resolve(rootDir, 'data', 'editions'));
  }
  candidates.push(path.resolve(rootDir, 'fixtures', 'editions'));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.json'))) {
      return dir;
    }
  }

  throw new Error(`No valid editions/index.json found in: ${candidates.join(', ')}`);
}

export function loadInitialEditions(rootDir = process.cwd()): LoadedInitialEditions {
  const sourceDir = resolveEditionsDir(rootDir);
  const indexRaw = JSON.parse(fs.readFileSync(path.join(sourceDir, 'index.json'), 'utf-8'));
  const indexCheck = validateEditionIndex(indexRaw);
  if (!indexCheck.ok || !indexCheck.value) {
    throw new Error(`Invalid editions/index.json: ${indexCheck.errors.join('; ')}`);
  }

  const index = indexCheck.value;
  const monthlyFile = path.join(sourceDir, 'monthly', `${index.latest_month}.json`);
  const monthlyRaw = JSON.parse(fs.readFileSync(monthlyFile, 'utf-8'));
  const monthlyCheck = validateEdition(monthlyRaw);
  if (!monthlyCheck.ok || !monthlyCheck.value) {
    throw new Error(
      `Invalid monthly edition ${monthlyFile}: ${monthlyCheck.errors.join('; ')}`,
    );
  }

  const sanitizedMonthly: Edition = {
    ...monthlyCheck.value,
    signals: monthlyCheck.value.signals.map((sig) => ({
      ...sig,
      title_en: sanitizeSignalText(sig.title_en),
      title_zh: sanitizeSignalText(sig.title_zh),
      summary_zh: sig.summary_zh !== null ? sanitizeSignalText(sig.summary_zh) : null,
      ...(sig.raw_summary_en !== undefined
        ? { raw_summary_en: sanitizeSignalText(sig.raw_summary_en) }
        : {}),
    })),
  };

  return {
    sourceDir,
    index,
    monthlyEdition: sanitizedMonthly,
  };
}
