export const PRIVATE_ARCHIVES_DIR_NAME: string;

export interface ResolveEditionsDirOptions {
  allowFallbackWithoutIndex?: boolean;
}

export function getPreviousMonthPeriodRaw(period: string): string;
export function getPublicArchivePeriods(latestMonth: string | null | undefined): Set<string>;
export function isPublicArchivePeriod(
  period: string,
  latestMonth: string | null | undefined,
): boolean;
export function readLatestMonthFromEditionsDir(sourceDir: string): string | null;
export function copyPublicEditions(
  sourceDir: string,
  destDir: string,
): { copied: string[]; latestMonth?: string | null; publicPeriods?: string[] };
export function stagePrivateArchives(sourceDir: string, privateDir: string): string[];
export function listRelativeFiles(targetDir: string, rootDir: string): string[];

export function resolveEditionsDir(
  rootDir?: string,
  options?: ResolveEditionsDirOptions,
): string;
