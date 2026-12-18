import { isPublicArchivePeriod } from '@shared/editions-dir.mjs';
import {
  ARCHIVE_PREVIEW_LIMIT,
  formatMonthLabel,
  type ArchiveFullResponse,
  type ArchiveLockedResponse,
} from '@shared/index';
import { groupSignalsByPrimarySource } from '@src/lib/signals-view';
import type { VipApiDeps } from '@src/server/vip/runtime';
import { resolveAuthenticatedAccount } from '@src/server/vip/session';
import { PERIOD_RE, errorResponse, jsonResponse, parseSectionParam } from './http';

export async function handleArchivePeriod(
  request: Request,
  period: string,
  deps: VipApiDeps,
): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const trimmedPeriod = period.trim();
  if (!PERIOD_RE.test(trimmedPeriod)) {
    return errorResponse(400, '无效的归档月份格式，需为 YYYY-MM', 'INVALID_PERIOD');
  }

  const url = new URL(request.url);
  const sectionCheck = parseSectionParam(url.searchParams.get('section'));
  if (!sectionCheck.ok) {
    return sectionCheck.response;
  }
  const requestedSection = sectionCheck.section;

  const [index, edition] = await Promise.all([
    deps.archiveRepo.getIndex(),
    deps.archiveRepo.getEdition(trimmedPeriod),
  ]);

  if (!edition) {
    return errorResponse(404, `未找到 ${trimmedPeriod} 月度归档`, 'ARCHIVE_NOT_FOUND');
  }

  const isPublic = isPublicArchivePeriod(trimmedPeriod, index.latest_month);
  const auth = isPublic ? null : await resolveAuthenticatedAccount(request, deps);
  const monthEntry = index.months.find((m) => m.period === trimmedPeriod);
  const label = monthEntry?.label ?? formatMonthLabel(trimmedPeriod);

  if (isPublic || auth?.isPro) {
    const payload: ArchiveFullResponse = {
      ...edition,
      locked: false,
      label,
    };
    return jsonResponse(payload, {
      status: 200,
      headers: {
        'Cache-Control': isPublic ? 'public, max-age=300' : 'private, no-store',
      },
    });
  }

  // Strictly truncate server-side so items #4+ never cross the network boundary
  const sectionSignals = requestedSection
    ? edition.signals.filter((sig) => sig.section === requestedSection)
    : edition.signals;
  const rankedSignals = groupSignalsByPrimarySource(sectionSignals, 'delta').flatMap(
    (group) => group.signals,
  );
  const previewSignals = rankedSignals.slice(0, ARCHIVE_PREVIEW_LIMIT);

  const lockedPayload: ArchiveLockedResponse = {
    locked: true,
    preview_limit: ARCHIVE_PREVIEW_LIMIT,
    total_in_section: rankedSignals.length,
    period: edition.period,
    label,
    frozen: edition.frozen,
    section: requestedSection,
    preview_signals: previewSignals,
  };

  return jsonResponse(lockedPayload, {
    status: 200,
    headers: {
      'Cache-Control': 'private, no-store',
    },
  });
}
