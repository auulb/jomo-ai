export type LegalPageSlug = 'terms' | 'privacy' | 'vip' | 'disclaimer';

export interface LegalPageLink {
  slug: LegalPageSlug;
  path: `/legal/${LegalPageSlug}`;
  label: string;
  shortLabel: string;
}

export const DEFAULT_CONTACT_EMAIL = 'hello@jomo-ai.dev';
export const LEGAL_OPERATOR_SIGNATURE = 'JOMO 站点维护者（独立开发者）';
export const LEGAL_EFFECTIVE_DATE = '2026 年 12 月 18 日';

export const LEGAL_PAGES: readonly LegalPageLink[] = [
  {
    slug: 'terms',
    path: '/legal/terms',
    label: '服务条款',
    shortLabel: '服务条款',
  },
  {
    slug: 'privacy',
    path: '/legal/privacy',
    label: '隐私政策',
    shortLabel: '隐私政策',
  },
  {
    slug: 'vip',
    path: '/legal/vip',
    label: 'Pro 会员与退款说明',
    shortLabel: 'Pro 会员与退款说明',
  },
  {
    slug: 'disclaimer',
    path: '/legal/disclaimer',
    label: '数据来源、AI 辅助译介与版权/纠错声明',
    shortLabel: '数据来源与免责声明',
  },
] as const;

export function getLegalContactEmail(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): string {
  const configured = env.JOMO_CONTACT_EMAIL?.trim();
  return configured && configured.length > 0 ? configured : DEFAULT_CONTACT_EMAIL;
}

export function resolveBuildBasePath(
  importMetaBase?: string,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): string {
  const explicit = env.JOMO_SITE_BASE?.trim();
  const isVercel = env.JOMO_DEPLOY_TARGET === 'vercel' || env.VERCEL === '1';
  const raw = explicit || (isVercel ? '/' : importMetaBase || '/jomo-ai');
  const prefixed = raw.startsWith('/') ? raw : `/${raw}`;
  return prefixed === '/' ? '' : prefixed.replace(/\/+$/, '');
}

export function buildPageUrl(basePath: string, relPath: string): string {
  const cleanBase = basePath === '/' ? '' : basePath.replace(/\/+$/, '');
  const trimmedRel = relPath.trim();
  if (!trimmedRel || trimmedRel === '/') {
    return cleanBase ? `${cleanBase}/` : '/';
  }
  const cleanRel = trimmedRel.replace(/^\/+/, '');
  return `${cleanBase}/${cleanRel}`;
}
