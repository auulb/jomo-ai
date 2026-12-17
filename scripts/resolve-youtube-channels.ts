import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import YAML, { isMap, isSeq, Scalar } from 'yaml';
import { resolveYouTubeChannelId } from '../pipeline/adapters/creators-labs';
import { createFetchHttpClient } from '../pipeline/http';
import type { HttpClient } from '../pipeline/types';

export interface BackfillYouTubeOptions {
  configPath?: string;
  httpClient?: HttpClient;
  dryRun?: boolean;
}

export interface BackfillYouTubeResult {
  updated: Array<{ id: string; handle: string; channelId: string }>;
  skipped: string[];
  failed: Array<{ id: string; handle: string; reason: string }>;
}

/**
 * Reads `config/creators.yaml`, resolves any missing `youtube_channel_id` from `youtube_handle`
 * via anonymous HTML lookup (`resolveYouTubeChannelId`), and writes backfilled IDs back into
 * the YAML file while preserving comments and structure.
 */
export async function backfillYouTubeChannelIds(
  options: BackfillYouTubeOptions = {},
): Promise<BackfillYouTubeResult> {
  const configPath = options.configPath ?? path.resolve(process.cwd(), 'config/creators.yaml');
  const httpClient = options.httpClient ?? createFetchHttpClient();

  const rawText = fs.readFileSync(configPath, 'utf-8');
  const doc = YAML.parseDocument(rawText);
  const creatorsNode = doc.get('creators', true);

  if (!isSeq(creatorsNode)) {
    throw new Error(`Invalid creators.yaml: missing "creators" sequence in ${configPath}`);
  }

  const updated: BackfillYouTubeResult['updated'] = [];
  const skipped: string[] = [];
  const failed: BackfillYouTubeResult['failed'] = [];

  for (const item of creatorsNode.items) {
    if (!isMap(item)) continue;

    const idVal = String(item.get('id') ?? '').trim();
    const handleRaw = item.get('youtube_handle');
    const handle = typeof handleRaw === 'string' ? handleRaw.trim() : '';
    if (!handle) continue;

    const existingChannelIdRaw = item.get('youtube_channel_id');
    const existingChannelId =
      typeof existingChannelIdRaw === 'string' ? existingChannelIdRaw.trim() : '';

    if (existingChannelId) {
      skipped.push(idVal || handle);
      continue;
    }

    try {
      const resolvedId = await resolveYouTubeChannelId(handle, httpClient);
      if (!resolvedId) {
        failed.push({ id: idVal || handle, handle, reason: 'Channel ID not found in YouTube HTML' });
        continue;
      }

      // Insert youtube_channel_id immediately after youtube_handle when possible for tidy diffs
      const handlePairIdx = item.items.findIndex(
        (pair) => String((pair.key as Scalar)?.value ?? pair.key) === 'youtube_handle',
      );
      const valueNode = new Scalar(resolvedId);
      valueNode.type = Scalar.QUOTE_DOUBLE;
      const newPair = doc.createPair('youtube_channel_id', valueNode);

      if (handlePairIdx >= 0) {
        item.items.splice(handlePairIdx + 1, 0, newPair);
      } else {
        item.set('youtube_channel_id', valueNode);
      }

      updated.push({ id: idVal || handle, handle, channelId: resolvedId });
    } catch (err) {
      failed.push({
        id: idVal || handle,
        handle,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (updated.length > 0 && !options.dryRun) {
    fs.writeFileSync(configPath, doc.toString({ lineWidth: 0 }), 'utf-8');
  }

  return { updated, skipped, failed };
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const customPathArg = process.argv.find((arg) => arg.startsWith('--config='));
  const configPath = customPathArg
    ? path.resolve(process.cwd(), customPathArg.slice('--config='.length))
    : undefined;

  const result = await backfillYouTubeChannelIds({ configPath, dryRun });

  console.log(
    `[resolve-youtube-channels] updated=${result.updated.length} skipped=${result.skipped.length} failed=${result.failed.length}${dryRun ? ' (dry-run)' : ''}`,
  );
  for (const item of result.updated) {
    console.log(`  + ${item.id} (${item.handle}) -> ${item.channelId}`);
  }
  for (const fail of result.failed) {
    console.error(`  ! ${fail.id} (${fail.handle}): ${fail.reason}`);
  }
  if (result.failed.length > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('[resolve-youtube-channels] fatal:', err);
    process.exit(1);
  });
}
