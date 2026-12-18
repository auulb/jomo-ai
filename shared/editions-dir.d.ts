export interface ResolveEditionsDirOptions {
  allowFallbackWithoutIndex?: boolean;
}

export function resolveEditionsDir(
  rootDir?: string,
  options?: ResolveEditionsDirOptions,
): string;
