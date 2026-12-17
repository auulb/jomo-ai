import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../storage';

export interface EtagCacheEntry {
  etag: string;
  lastTag?: string;
  updatedAt: string;
}

export interface EtagCacheStore {
  schema_version: 1;
  entries: Record<string, EtagCacheEntry>;
}

export function loadEtagCache(dataDir?: string): EtagCacheStore {
  if (!dataDir) {
    return { schema_version: 1, entries: {} };
  }
  const filePath = path.join(dataDir, 'state/http-etags.json');
  if (!fs.existsSync(filePath)) {
    return { schema_version: 1, entries: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<EtagCacheStore>;
    if (parsed && parsed.entries && typeof parsed.entries === 'object') {
      return { schema_version: 1, entries: parsed.entries };
    }
  } catch {
    // Ignore unreadable cache file
  }
  return { schema_version: 1, entries: {} };
}

export function saveEtagCache(dataDir: string | undefined, store: EtagCacheStore): void {
  if (!dataDir) return;
  const filePath = path.join(dataDir, 'state/http-etags.json');
  writeJsonAtomic(filePath, store);
}
