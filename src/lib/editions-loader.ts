import fs from 'node:fs';
import path from 'node:path';
import { resolveEditionsDir } from '@shared/editions-dir.mjs';
import {
  stripLegacySectionsFromEdition,
  stripLegacySectionsFromIndex,
  validateEdition,
  validateEditionIndex,
  type Edition,
  type EditionIndex,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';

export { resolveEditionsDir };

export interface LoadedInitialEditions {
  sourceDir: string;
  index: EditionIndex;
  monthlyEdition: Edition;
}

export function loadInitialEditions(rootDir = process.cwd()): LoadedInitialEditions {
  const sourceDir = resolveEditionsDir(rootDir);
  const indexRaw = stripLegacySectionsFromIndex(
    JSON.parse(fs.readFileSync(path.join(sourceDir, 'index.json'), 'utf-8')),
  );
  const indexCheck = validateEditionIndex(indexRaw);
  if (!indexCheck.ok || !indexCheck.value) {
    throw new Error(`Invalid editions/index.json: ${indexCheck.errors.join('; ')}`);
  }

  const index = indexCheck.value;
  const monthlyFile = path.join(sourceDir, 'monthly', `${index.latest_month}.json`);
  const monthlyRaw = stripLegacySectionsFromEdition(
    JSON.parse(fs.readFileSync(monthlyFile, 'utf-8')),
  );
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
