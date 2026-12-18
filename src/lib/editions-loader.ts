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
import { sanitizeEditionText } from '@shared/text-sanitize';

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

  const sanitizedMonthly = sanitizeEditionText(monthlyCheck.value);

  return {
    sourceDir,
    index,
    monthlyEdition: sanitizedMonthly,
  };
}
