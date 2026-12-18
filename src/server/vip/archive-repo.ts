import fs from 'node:fs/promises';
import path from 'node:path';
import {
  stripLegacySectionsFromEdition,
  stripLegacySectionsFromIndex,
  validateEdition,
  validateEditionIndex,
  type Edition,
  type EditionIndex,
} from '@shared/index';
import { sanitizeSignalText } from '@shared/text-sanitize';

const PERIOD_RE = /^\d{4}-\d{2}$/;

export interface ArchiveRepository {
  getIndex(): Promise<EditionIndex>;
  getEdition(period: string): Promise<Edition | null>;
}

function sanitizeEditionText(edition: Edition): Edition {
  return {
    ...edition,
    signals: edition.signals.map((sig) => ({
      ...sig,
      title_en: sanitizeSignalText(sig.title_en),
      title_zh: sanitizeSignalText(sig.title_zh),
      summary_zh: sig.summary_zh !== null ? sanitizeSignalText(sig.summary_zh) : null,
      ...(sig.raw_summary_en !== undefined
        ? { raw_summary_en: sanitizeSignalText(sig.raw_summary_en) }
        : {}),
    })),
  };
}

export class FileSystemArchiveRepository implements ArchiveRepository {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  async getIndex(): Promise<EditionIndex> {
    const indexPath = path.join(this.baseDir, 'index.json');
    const rawText = await fs.readFile(indexPath, 'utf-8');
    const cleaned = stripLegacySectionsFromIndex(JSON.parse(rawText));
    const check = validateEditionIndex(cleaned);
    if (!check.ok || !check.value) {
      throw new Error(`Invalid archive index at ${indexPath}: ${check.errors.join('; ')}`);
    }
    return check.value;
  }

  async getEdition(period: string): Promise<Edition | null> {
    if (!PERIOD_RE.test(period)) {
      return null;
    }
    const editionPath = path.resolve(this.baseDir, 'monthly', `${period}.json`);
    if (!editionPath.startsWith(path.join(this.baseDir, 'monthly') + path.sep)) {
      return null;
    }
    let rawText: string;
    try {
      rawText = await fs.readFile(editionPath, 'utf-8');
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
    const cleaned = stripLegacySectionsFromEdition(JSON.parse(rawText));
    const check = validateEdition(cleaned);
    if (!check.ok || !check.value) {
      throw new Error(`Invalid archive edition ${period}: ${check.errors.join('; ')}`);
    }
    return sanitizeEditionText(check.value);
  }
}

export class InMemoryArchiveRepository implements ArchiveRepository {
  private readonly index: EditionIndex;
  private readonly editions: ReadonlyMap<string, Edition>;

  constructor(index: EditionIndex, editions: Record<string, Edition>) {
    this.index = index;
    this.editions = new Map(Object.entries(editions));
  }

  async getIndex(): Promise<EditionIndex> {
    return this.index;
  }

  async getEdition(period: string): Promise<Edition | null> {
    return this.editions.get(period) ?? null;
  }
}
