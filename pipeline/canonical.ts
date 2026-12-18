import {
  resolveWebsiteSourceId,
  type ControlledTag,
  type SectionId,
  type SourceMetricEntry,
  type TranslationStatus,
} from '@shared/index';
import type { EventPriorTier, PackagePulseObservation, RawSourceItem } from './types';

export interface MergedObservation {
  canonicalId: string;
  section: SectionId;
  primarySourceId: string;
  primarySourceLabel: string;
  titleEn: string;
  titleZh?: string;
  summaryZh?: string | null;
  rawSummaryEn: string;
  tags?: ControlledTag[];
  translationStatus?: TranslationStatus;
  url: string;
  papersCoolUrl?: string;
  publishedAt: string;
  publishedAtIsEstimated?: boolean;
  metricKind: string;
  metricValue: number;
  nativeDelta24h: number;
  unitLabel: string;
  badge?: string;
  language?: string;
  sources: Record<string, SourceMetricEntry>;
  coSources: string[];
  relatedIds: string[];
  aiFilterApplied?: boolean;
  isEventSource: boolean;
  eventPriorTier?: EventPriorTier;
  eventPriorScore?: number;
}

export interface CanonicalMergeResult {
  observations: MergedObservation[];
  packageObservations: PackagePulseObservation[];
}

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'ref_src',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
]);

/**
 * Strips arXiv prefix and version suffix (e.g. "arXiv:2612.04192v2" -> "2612.04192").
 */
export function normalizeArxivId(raw: string): string {
  return raw
    .trim()
    .replace(/^arxiv:/i, '')
    .replace(/\.pdf$/i, '')
    .replace(/v\d+$/i, '')
    .toLowerCase();
}

/**
 * Normalizes a GitHub "owner/repo" slug to lowercase without .git or trailing slashes.
 */
export function normalizeRepoSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`.toLowerCase();
  }
  return cleaned.toLowerCase();
}

/**
 * Normalizes an HTTP(S) URL for canonical post/article deduplication:
 * lowercases scheme & host, drops tracking query params and hash, strips trailing slash.
 */
export function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
      }
    }
    u.searchParams.sort();
    const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    const search = u.searchParams.toString();
    const pathPart = pathname === '/' && !search ? '' : pathname;
    return `${u.protocol}//${u.host}${pathPart}${search ? `?${search}` : ''}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

/**
 * Maps any canonical ID prefix to its unique primary Section (ADR 0001).
 */
export function sectionForCanonicalId(id: string): SectionId | null {
  if (id.startsWith('paper:')) return 'papers';
  if (id.startsWith('repo:')) return 'open-source';
  if (id.startsWith('release:') || id.startsWith('changelog:')) return 'releases';
  if (id.startsWith('model:') || id.startsWith('bench:')) return 'models-benchmarks';
  if (id.startsWith('skill:') || id.startsWith('mcp:')) return 'agent-ecosystem';
  if (id.startsWith('space:') || id.startsWith('dataset:')) return 'spaces-datasets';
  if (id.startsWith('pkg:')) return 'package-pulse';
  if (
    id.startsWith('video:') ||
    id.startsWith('post:') ||
    id.startsWith('podcast:') ||
    id.startsWith('bsky:')
  ) {
    return 'creators-labs';
  }
  if (id.startsWith('community:')) return 'community';
  return null;
}

/**
 * Normalizes a canonical ID across all 9 namespaces.
 */
export function normalizeCanonicalId(rawId: string): string {
  const trimmed = rawId.trim();
  if (trimmed.startsWith('paper:')) {
    return `paper:${normalizeArxivId(trimmed.slice('paper:'.length))}`;
  }
  if (trimmed.startsWith('repo:')) {
    return `repo:${normalizeRepoSlug(trimmed.slice('repo:'.length))}`;
  }
  if (trimmed.startsWith('release:')) {
    const rest = trimmed.slice('release:'.length);
    const atIdx = rest.lastIndexOf('@');
    if (atIdx > 0) {
      const slug = normalizeRepoSlug(rest.slice(0, atIdx));
      const tag = rest.slice(atIdx + 1).trim();
      return `release:${slug}@${tag}`;
    }
    return `release:${rest.toLowerCase()}`;
  }
  if (trimmed.startsWith('changelog:')) {
    return `changelog:${trimmed.slice('changelog:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('model:')) {
    return `model:${trimmed.slice('model:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('space:')) {
    return `space:${trimmed.slice('space:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('dataset:')) {
    return `dataset:${trimmed.slice('dataset:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('bsky:')) {
    return `bsky:${trimmed.slice('bsky:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('post:')) {
    return `post:${normalizeUrl(trimmed.slice('post:'.length))}`;
  }
  if (trimmed.startsWith('pkg:')) {
    return `pkg:${trimmed.slice('pkg:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('mcp:')) {
    return `mcp:${trimmed.slice('mcp:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('skill:')) {
    return `skill:${trimmed.slice('skill:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('bench:')) {
    return `bench:${trimmed.slice('bench:'.length).trim().toLowerCase()}`;
  }
  if (trimmed.startsWith('community:')) {
    return `community:${trimmed.slice('community:'.length).trim().toLowerCase()}`;
  }
  return trimmed;
}

/**
 * Resolves a known external artifact URL to its canonical carrier ID and primary Section.
 * Returns null for generic web URLs that do not correspond to a structured carrier.
 */
export function resolveCarrierFromUrl(
  rawUrl: string,
): { id: string; section: SectionId } | null {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = u.pathname.replace(/\/+$/, '');

  // 1. Papers (arXiv, HF Daily Papers, AlphaXiv, Papers.cool)
  if (host === 'arxiv.org') {
    const m = pathname.match(/^\/(?:abs|pdf|html)\/(.+)$/i);
    if (m?.[1]) {
      return { id: `paper:${normalizeArxivId(m[1])}`, section: 'papers' };
    }
  }
  if (host === 'huggingface.co' && /^\/papers\/(\d{4}\.\d{4,5}(?:v\d+)?)$/i.test(pathname)) {
    const m = pathname.match(/^\/papers\/(.+)$/i);
    if (m?.[1]) {
      return { id: `paper:${normalizeArxivId(m[1])}`, section: 'papers' };
    }
  }
  if (
    (host === 'alphaxiv.org' && /^\/(?:abs|overview)\/(.+)$/i.test(pathname)) ||
    (host === 'papers.cool' && /^\/arxiv\/(.+)$/i.test(pathname))
  ) {
    const m = pathname.match(/^\/(?:abs|overview|arxiv)\/(.+)$/i);
    if (m?.[1]) {
      return { id: `paper:${normalizeArxivId(m[1])}`, section: 'papers' };
    }
  }

  // 2. GitHub Releases & Repositories + Cursor Changelog
  if (host === 'cursor.com' && (pathname === '/changelog' || pathname.startsWith('/changelog/'))) {
    const pathSuffix = pathname.slice('/changelog'.length).replace(/^\/+|\/+$/g, '');
    const hashSuffix = u.hash.replace(/^#/, '').trim();
    const suffix = (pathSuffix || hashSuffix || 'latest').toLowerCase();
    return { id: `changelog:cursor@${suffix}`, section: 'releases' };
  }
  if (host === 'github.com') {
    const relMatch = pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/tag\/([^/]+)$/i);
    if (relMatch) {
      const slug = normalizeRepoSlug(`${relMatch[1]}/${relMatch[2]}`);
      return { id: `release:${slug}@${decodeURIComponent(relMatch[3]!)}`, section: 'releases' };
    }
    const repoMatch = pathname.match(/^\/([^/]+)\/([^/]+)(?:\/(?:tree|blob)\/.*)?$/i);
    const reservedOwners = new Set([
      'trending',
      'search',
      'topics',
      'explore',
      'marketplace',
      'features',
      'sponsors',
      'orgs',
      'settings',
    ]);
    if (repoMatch && !reservedOwners.has(repoMatch[1]!.toLowerCase())) {
      const slug = normalizeRepoSlug(`${repoMatch[1]}/${repoMatch[2]}`);
      return { id: `repo:${slug}`, section: 'open-source' };
    }
  }

  // 3. HuggingFace Spaces / Datasets / Models
  if (host === 'huggingface.co') {
    const spaceMatch = pathname.match(/^\/spaces\/([^/]+\/[^/]+)$/i);
    if (spaceMatch?.[1]) {
      return { id: `space:hf:${spaceMatch[1].toLowerCase()}`, section: 'spaces-datasets' };
    }
    const dsMatch = pathname.match(/^\/datasets\/([^/]+\/[^/]+)$/i);
    if (dsMatch?.[1]) {
      return { id: `dataset:hf:${dsMatch[1].toLowerCase()}`, section: 'spaces-datasets' };
    }
    const modelMatch = pathname.match(/^\/([^/]+\/[^/]+)$/);
    if (
      modelMatch?.[1] &&
      !['papers', 'spaces', 'datasets', 'blog', 'docs', 'models'].includes(
        modelMatch[1].split('/')[0]!.toLowerCase(),
      )
    ) {
      return { id: `model:hf:${modelMatch[1].toLowerCase()}`, section: 'models-benchmarks' };
    }
  }

  // 4. ModelScope Models / Studios / Datasets (both .cn and .ai normalized)
  if (host === 'modelscope.cn' || host === 'modelscope.ai') {
    const msModel = pathname.match(/^\/models\/([^/]+\/[^/]+)$/i);
    if (msModel?.[1]) {
      return { id: `model:ms:${msModel[1].toLowerCase()}`, section: 'models-benchmarks' };
    }
    const msStudio = pathname.match(/^\/studios\/([^/]+\/[^/]+)$/i);
    if (msStudio?.[1]) {
      return { id: `space:ms:${msStudio[1].toLowerCase()}`, section: 'spaces-datasets' };
    }
    const msDs = pathname.match(/^\/datasets\/([^/]+\/[^/]+)$/i);
    if (msDs?.[1]) {
      return { id: `dataset:ms:${msDs[1].toLowerCase()}`, section: 'spaces-datasets' };
    }
  }

  // 5. Ollama / OpenRouter
  if (host === 'ollama.com') {
    const m = pathname.match(/^\/library\/([^/]+)$/i);
    if (m?.[1]) {
      return { id: `model:ollama:${m[1].toLowerCase()}`, section: 'models-benchmarks' };
    }
  }
  if (host === 'openrouter.ai') {
    const m = pathname.match(/^\/models\/([^/]+\/[^/]+)$/i);
    if (m?.[1]) {
      return { id: `model:or:${m[1].toLowerCase()}`, section: 'models-benchmarks' };
    }
  }

  // 6. skills.sh / ClawHub
  if (host === 'skills.sh' && pathname.length > 1) {
    return {
      id: `skill:skillssh:${pathname.replace(/^\/+/, '').toLowerCase()}`,
      section: 'agent-ecosystem',
    };
  }
  if (host === 'clawhub.ai' && pathname.length > 1) {
    return {
      id: `skill:clawhub:${pathname.replace(/^\/+/, '').toLowerCase()}`,
      section: 'agent-ecosystem',
    };
  }

  // 7. PyPI / npm
  if (host === 'pypi.org') {
    const m = pathname.match(/^\/project\/([^/]+)$/i);
    if (m?.[1]) {
      return { id: `pkg:pypi:${m[1].toLowerCase()}`, section: 'package-pulse' };
    }
  }
  if (host === 'npmjs.com') {
    const m = pathname.match(/^\/package\/(.+)$/i);
    if (m?.[1]) {
      return { id: `pkg:npm:${m[1].toLowerCase()}`, section: 'package-pulse' };
    }
  }

  // 8. YouTube / Bluesky
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const vid = u.searchParams.get('v');
    if (vid && !pathname.startsWith('/shorts/')) {
      return { id: `video:yt:${vid}`, section: 'creators-labs' };
    }
  }
  if (host === 'youtu.be' && pathname.length > 1) {
    const vid = pathname.slice(1).split('/')[0];
    if (vid) {
      return { id: `video:yt:${vid}`, section: 'creators-labs' };
    }
  }
  if (host === 'bsky.app') {
    const m = pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)$/i);
    if (m?.[1] && m?.[2]) {
      return { id: `bsky:${m[1].toLowerCase()}/${m[2].toLowerCase()}`, section: 'creators-labs' };
    }
  }

  return null;
}

/**
 * Normalizes a source ID to its independent platform group for co-occurrence counting.
 * For example, github_trending and github_search belong to the same "github" platform.
 */
export function getSourcePlatformGroup(sourceId: string): string {
  const lower = sourceId.toLowerCase();
  if (lower === 'github_trending' || lower === 'github_search' || lower === 'github' || lower === 'github_archive') {
    return 'github';
  }
  if (lower === 'hacker_news' || lower === 'hn') return 'hacker_news';
  if (lower === 'lobsters') return 'lobsters';
  if (lower === 'hf_daily_papers' || lower === 'huggingface_papers') return 'hf_daily_papers';
  if (lower === 'alphaxiv') return 'alphaxiv';
  if (lower === 'arxiv_rss' || lower === 'arxiv') return 'arxiv';
  if (
    lower === 'huggingface_models' ||
    lower === 'huggingface_spaces_datasets' ||
    lower === 'hf_spaces' ||
    lower === 'hf_datasets'
  ) {
    return 'huggingface';
  }
  if (
    lower === 'modelscope_models' ||
    lower === 'modelscope_studios_datasets' ||
    lower === 'modelscope_studios' ||
    lower === 'modelscope_datasets'
  ) {
    return 'modelscope';
  }
  if (lower === 'benchmarks' || lower.startsWith('bench_')) return 'benchmarks';
  if (lower === 'creators_labs' || lower.startsWith('creators_')) return 'creators_labs';
  return lower;
}

/**
 * Returns source priority weight when selecting the primary observation among merged sources.
 * Higher number wins as the primary carrier source.
 */
export function getSourcePriority(sourceId: string, section: SectionId): number {
  const lower = sourceId.toLowerCase();
  const isCommunitySource = lower === 'hacker_news' || lower === 'hn' || lower === 'lobsters';
  if (isCommunitySource && section !== 'community') {
    return 10;
  }

  if (section === 'papers') {
    if (lower === 'hf_daily_papers') return 100;
    if (lower === 'alphaxiv') return 80;
    if (lower === 'arxiv_rss' || lower === 'arxiv') return 60;
  }
  if (section === 'open-source') {
    if (lower === 'github_trending') return 100;
    if (lower === 'github_search') return 90;
    if (lower === 'github_archive') return 80;
  }
  if (section === 'releases') {
    if (lower === 'github_releases' || lower === 'cursor_changelog') return 100;
  }
  if (section === 'models-benchmarks') {
    if (lower === 'huggingface_models') return 100;
    if (lower === 'modelscope_models') return 95;
    if (lower === 'benchmarks' || lower.startsWith('bench_')) return 90;
    if (lower === 'openrouter_models' || lower === 'ollama_library') return 85;
  }
  if (section === 'agent-ecosystem') {
    if (lower === 'skills_sh') return 100;
    if (lower === 'clawhub') return 90;
    if (lower === 'mcp_registry') return 80;
    if (lower === 'awesome_mcp') return 70;
  }
  if (section === 'spaces-datasets') {
    if (lower === 'huggingface_spaces_datasets' || lower === 'hf_spaces' || lower === 'hf_datasets') {
      return 100;
    }
    if (
      lower === 'modelscope_studios_datasets' ||
      lower === 'modelscope_studios' ||
      lower === 'modelscope_datasets'
    ) {
      return 90;
    }
  }
  if (section === 'creators-labs') {
    if (lower === 'creators_labs' || lower.startsWith('creators_')) return 100;
  }
  return 50;
}

/**
 * Formats a concise co-occurrence chip label for a secondary source entry.
 */
export function formatCoSourceBadge(sourceId: string, entry: SourceMetricEntry): string {
  const group = getSourcePlatformGroup(sourceId);
  const val = entry.raw_value;
  if (group === 'hacker_news') {
    return val !== undefined && val > 0 ? `HN +${val.toLocaleString('en-US')}` : 'HN';
  }
  if (group === 'lobsters') {
    return val !== undefined && val > 0 ? `Lobste.rs +${val.toLocaleString('en-US')}` : 'Lobste.rs';
  }
  if (group === 'alphaxiv') {
    return val !== undefined && val > 0 ? `AlphaXiv +${val.toLocaleString('en-US')}` : 'AlphaXiv';
  }
  if (group === 'hf_daily_papers') {
    return val !== undefined && val > 0 ? `HF Papers +${val.toLocaleString('en-US')}` : 'HF Papers';
  }
  if (group === 'arxiv') {
    return 'arXiv';
  }
  if (val !== undefined && val > 0) {
    return `${entry.label} +${val.toLocaleString('en-US')}`;
  }
  return entry.label;
}

function pickEarliestIso(a: string, b: string): string {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return ta <= tb ? a : b;
}

function isCommunitySourceId(sourceId: string): boolean {
  const lower = sourceId.toLowerCase();
  return lower === 'hacker_news' || lower === 'hn' || lower === 'lobsters';
}

/**
 * Normalizes and merges RawSourceItems across all 9 canonical namespaces according to ADR 0001:
 * - Same canonical entity merges into a single observation with primary carrier precedence.
 * - Community posts pointing to tracked papers/repos/releases/models/skills/posts merge as co-sources.
 * - Distinct artifacts (paper vs repo, repo vs release) remain separate and link bidirectionally via related_ids.
 * - package-pulse items are isolated into packageObservations and excluded from Signal ranking.
 */
export function mergeCanonicalObservations(
  rawItems: readonly RawSourceItem[],
  knownPostIds: ReadonlySet<string> = new Set(),
): CanonicalMergeResult {
  const packageObservations: PackagePulseObservation[] = [];
  const nonPackageItems: RawSourceItem[] = [];

  for (const item of rawItems) {
    const normalizedId = normalizeCanonicalId(item.canonicalId);
    if (item.section === 'package-pulse' || normalizedId.startsWith('pkg:')) {
      if (item.packagePulse) {
        packageObservations.push(item.packagePulse);
      } else {
        const pkgMatch = normalizedId.match(/^pkg:(pypi|npm):(.+)$/);
        if (pkgMatch) {
          packageObservations.push({
            registry: pkgMatch[1] as 'pypi' | 'npm',
            name: pkgMatch[2]!,
            dailyDownloads: item.metricValue,
          });
        }
      }
      continue;
    }
    nonPackageItems.push(item);
  }

  // Pass 1: Collect all known tracked post:<normalized_url> IDs & changelog URLs from this batch + rollup
  const trackedPosts = new Set<string>(knownPostIds);
  const trackedChangelogsByUrl = new Map<string, string>();
  const normalizeUrlWithHash = (rawUrl: string): string => {
    try {
      const parsed = new URL(rawUrl.trim());
      const base = normalizeUrl(rawUrl);
      const hash = parsed.hash ? parsed.hash.toLowerCase() : '';
      return `${base}${hash}`;
    } catch {
      return normalizeUrl(rawUrl);
    }
  };
  for (const item of nonPackageItems) {
    const normId = normalizeCanonicalId(item.canonicalId);
    if (normId.startsWith('post:')) {
      trackedPosts.add(normId);
    } else if (normId.startsWith('changelog:') && item.url) {
      trackedChangelogsByUrl.set(normalizeUrlWithHash(item.url), normId);
    }
  }

  // Pass 2: Resolve canonical ID & primary Section for each observation
  const grouped = new Map<string, Array<{ item: RawSourceItem; id: string; section: SectionId }>>();

  for (const item of nonPackageItems) {
    let resolvedId = normalizeCanonicalId(item.canonicalId);
    let resolvedSection: SectionId = sectionForCanonicalId(resolvedId) ?? item.section;

    const isCommunityItem =
      resolvedSection === 'community' ||
      resolvedId.startsWith('community:') ||
      isCommunitySourceId(item.sourceId);

    if (isCommunityItem) {
      const candidateUrl = item.targetUrl || item.url;
      const matchedChangelogId = candidateUrl
        ? trackedChangelogsByUrl.get(normalizeUrlWithHash(candidateUrl))
        : undefined;
      if (matchedChangelogId) {
        resolvedId = matchedChangelogId;
        resolvedSection = 'releases';
      } else {
        const carrier = candidateUrl ? resolveCarrierFromUrl(candidateUrl) : null;
        if (carrier && carrier.section !== 'package-pulse') {
          resolvedId = normalizeCanonicalId(carrier.id);
          resolvedSection = carrier.section;
        } else if (candidateUrl) {
          const postKey = `post:${normalizeUrl(candidateUrl)}`;
          if (trackedPosts.has(postKey)) {
            resolvedId = postKey;
            resolvedSection = 'creators-labs';
          }
        }
      }
    }

    const bucket = grouped.get(resolvedId);
    if (bucket) {
      bucket.push({ item, id: resolvedId, section: resolvedSection });
    } else {
      grouped.set(resolvedId, [{ item, id: resolvedId, section: resolvedSection }]);
    }
  }

  // Pass 3: Merge observations sharing the same canonical ID
  const mergedMap = new Map<string, MergedObservation>();

  for (const [canonicalId, entries] of grouped) {
    const section = entries[0]!.section;

    // Sort entries by carrier/source priority descending so primary carrier is index 0
    const sortedEntries = [...entries].sort((a, b) => {
      const pa = getSourcePriority(a.item.sourceId, section);
      const pb = getSourcePriority(b.item.sourceId, section);
      if (pb !== pa) return pb - pa;
      return b.item.metricValue - a.item.metricValue;
    });

    const primary = sortedEntries[0]!.item;
    const primaryGroup = getSourcePlatformGroup(primary.sourceId);

    const sources: Record<string, SourceMetricEntry> = {};
    const coSources: string[] = [];
    const seenCoGroups = new Set<string>([primaryGroup]);
    const relatedSet = new Set<string>();

    let earliestPublished = primary.publishedAt;
    let publishedAtIsEstimated = primary.publishedAtIsEstimated ?? false;
    let bestSummary = primary.rawSummaryEn;
    let bestTitleZh = primary.titleZh;
    let bestSummaryZh = primary.summaryZh;
    let bestTags = primary.tags;
    let bestTranslationStatus = primary.translationStatus;
    let papersCoolUrl = primary.papersCoolUrl;
    let aiFilterApplied = primary.aiFilterRequired;

    for (const { item } of sortedEntries) {
      // Preserve highest-value source entry keyed by canonical website source_id
      const websiteSourceKey = resolveWebsiteSourceId(item.sourceId, canonicalId);
      const itemIsEvent =
        item.isEventSource ??
        (item.metricKind === 'release' ||
          item.metricKind === 'benchmark' ||
          item.metricKind === 'post' ||
          item.metricKind === 'event');
      const normalizedSourceEntry: SourceMetricEntry = {
        ...item.sourceEntry,
        ...(item.sourceEntry.url
          ? {
              url: item.sourceEntry.url.replace(
                /^https?:\/\/(?:www\.)?modelscope\.ai\//i,
                'https://modelscope.cn/',
              ),
            }
          : {}),
        ...(item.sourceEntry.raw_value === undefined && !itemIsEvent && item.metricValue > 0
          ? { raw_value: item.metricValue }
          : {}),
        ...(item.sourceEntry.raw_delta === undefined && !itemIsEvent && item.nativeDelta24h > 0
          ? { raw_delta: item.nativeDelta24h }
          : {}),
      };
      const existingEntry = sources[websiteSourceKey];
      if (
        !existingEntry ||
        (normalizedSourceEntry.raw_value ?? 0) >= (existingEntry.raw_value ?? 0)
      ) {
        sources[websiteSourceKey] = normalizedSourceEntry;
      }

      const group = getSourcePlatformGroup(websiteSourceKey);
      if (!seenCoGroups.has(group)) {
        seenCoGroups.add(group);
        coSources.push(formatCoSourceBadge(websiteSourceKey, normalizedSourceEntry));
      }

      if (item.relatedIds) {
        for (const rel of item.relatedIds) {
          const normRel = normalizeCanonicalId(rel);
          if (normRel && normRel !== canonicalId) {
            relatedSet.add(normRel);
          }
        }
      }

      if (item.publishedAt) {
        const itemEstimated = item.publishedAtIsEstimated ?? false;
        if (publishedAtIsEstimated && !itemEstimated) {
          earliestPublished = item.publishedAt;
          publishedAtIsEstimated = false;
        } else if (publishedAtIsEstimated === itemEstimated) {
          earliestPublished = pickEarliestIso(earliestPublished, item.publishedAt);
        }
      }
      if (!bestSummary && item.rawSummaryEn) {
        bestSummary = item.rawSummaryEn;
      }
      if (!bestTitleZh && item.titleZh) {
        bestTitleZh = item.titleZh;
      }
      if ((bestSummaryZh === undefined || bestSummaryZh === null) && item.summaryZh) {
        bestSummaryZh = item.summaryZh;
      }
      if ((!bestTags || bestTags.length === 0) && item.tags && item.tags.length > 0) {
        bestTags = item.tags;
      }
      if (!bestTranslationStatus && item.translationStatus) {
        bestTranslationStatus = item.translationStatus;
      }
      if (!papersCoolUrl && item.papersCoolUrl) {
        papersCoolUrl = item.papersCoolUrl;
      }
      if (item.aiFilterRequired === false) {
        aiFilterApplied = false;
      }
    }

    // Auto-derive Papers.cool URL for all paper:<bare_arxiv_id> signals
    if (canonicalId.startsWith('paper:') && !papersCoolUrl) {
      const bareId = canonicalId.slice('paper:'.length);
      papersCoolUrl = `https://papers.cool/arxiv/${bareId}`;
    }

    // Normalize primary URL: promoted community posts link to carrier targetUrl; ModelScope uses modelscope.cn
    let primaryUrl = primary.url;
    if (isCommunitySourceId(primary.sourceId) && section !== 'community' && primary.targetUrl) {
      primaryUrl = primary.targetUrl;
    } else if (canonicalId.startsWith('paper:') && primaryUrl.includes('news.ycombinator.com')) {
      primaryUrl = `https://arxiv.org/abs/${canonicalId.slice('paper:'.length)}`;
    }
    if (/^https?:\/\/(?:www\.)?modelscope\.ai\//i.test(primaryUrl)) {
      primaryUrl = primaryUrl.replace(
        /^https?:\/\/(?:www\.)?modelscope\.ai\//i,
        'https://modelscope.cn/',
      );
    }

    const isEventSource =
      primary.isEventSource ??
      (primary.metricKind === 'release' ||
        primary.metricKind === 'benchmark' ||
        primary.metricKind === 'post' ||
        primary.metricKind === 'event');

    mergedMap.set(canonicalId, {
      canonicalId,
      section,
      primarySourceId: primary.sourceId,
      primarySourceLabel: primary.sourceLabel,
      titleEn: primary.titleEn,
      ...(bestTitleZh ? { titleZh: bestTitleZh } : {}),
      ...(bestSummaryZh !== undefined ? { summaryZh: bestSummaryZh } : {}),
      rawSummaryEn: bestSummary,
      ...(bestTags && bestTags.length > 0 ? { tags: bestTags } : {}),
      ...(bestTranslationStatus ? { translationStatus: bestTranslationStatus } : {}),
      url: primaryUrl,
      ...(papersCoolUrl ? { papersCoolUrl } : {}),
      publishedAt: earliestPublished,
      ...(publishedAtIsEstimated ? { publishedAtIsEstimated: true } : {}),
      metricKind: primary.metricKind,
      metricValue: primary.metricValue,
      nativeDelta24h: primary.nativeDelta24h,
      unitLabel: primary.unitLabel,
      ...(primary.badge ? { badge: primary.badge } : {}),
      ...(primary.language ? { language: primary.language } : {}),
      sources,
      coSources,
      relatedIds: [...relatedSet],
      ...(aiFilterApplied !== undefined ? { aiFilterApplied } : {}),
      isEventSource,
      ...(primary.eventPriorTier ? { eventPriorTier: primary.eventPriorTier } : {}),
      ...(primary.eventPriorScore !== undefined
        ? { eventPriorScore: primary.eventPriorScore }
        : {}),
    });
  }

  // Pass 4: Enforce bidirectional related_ids linking (paper <-> repo, repo <-> release)
  linkBidirectionalRelations(mergedMap);

  return {
    observations: [...mergedMap.values()],
    packageObservations,
  };
}

/**
 * Ensures bidirectional related_ids across distinct artifacts without merging them:
 * 1. Any explicit A -> B relation creates B -> A when B is present.
 * 2. Any release:<owner/repo>@<tag> and repo:<owner/repo> link bidirectionally when both exist.
 */
export function linkBidirectionalRelations<T extends { relatedIds: string[] }>(
  itemsById: Map<string, T>,
): void {
  const addLink = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const item = itemsById.get(fromId);
    if (!item) return;
    if (!item.relatedIds.includes(toId)) {
      item.relatedIds.push(toId);
    }
  };

  for (const [id, item] of itemsById) {
    // Explicit back-links
    for (const relId of [...item.relatedIds]) {
      const normRel = normalizeCanonicalId(relId);
      if (itemsById.has(normRel)) {
        addLink(normRel, id);
      }
    }

    // Automatic release:<owner/repo>@<tag> <-> repo:<owner/repo> linking
    if (id.startsWith('release:')) {
      const atIdx = id.lastIndexOf('@');
      if (atIdx > 'release:'.length) {
        const repoId = `repo:${normalizeRepoSlug(id.slice('release:'.length, atIdx))}`;
        if (itemsById.has(repoId)) {
          addLink(id, repoId);
          addLink(repoId, id);
        }
      }
    }
  }
}
