import { buildPageUrl } from '@src/lib/legal';

export interface LegalConsentCheckboxProps {
  basePath: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  error?: string | null;
  compact?: boolean;
  id?: string;
}

export const LEGAL_CONSENT_REQUIRED_MESSAGE =
  '请先阅读并勾选同意服务条款、隐私政策、Pro 会员与退款说明及免责声明后再继续';

export function LegalConsentCheckbox({
  basePath,
  checked,
  onChange,
  error = null,
  compact = false,
  id,
}: LegalConsentCheckboxProps) {
  const termsUrl = buildPageUrl(basePath, '/legal/terms');
  const privacyUrl = buildPageUrl(basePath, '/legal/privacy');
  const vipUrl = buildPageUrl(basePath, '/legal/vip');
  const disclaimerUrl = buildPageUrl(basePath, '/legal/disclaimer');

  return (
    <div class={`vip-legal-consent ${compact ? 'vip-legal-consent--compact' : ''}`}>
      <label class="vip-legal-consent-label" for={id}>
        <input
          id={id}
          type="checkbox"
          checked={checked}
          aria-invalid={error ? 'true' : undefined}
          onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
        />
        <span>
          我已阅读并同意
          <a href={termsUrl} target="_blank" rel="noopener noreferrer">
            《服务条款》
          </a>
          、
          <a href={privacyUrl} target="_blank" rel="noopener noreferrer">
            《隐私政策》
          </a>
          、
          <a href={vipUrl} target="_blank" rel="noopener noreferrer">
            《Pro 会员与退款说明》
          </a>
          与
          <a href={disclaimerUrl} target="_blank" rel="noopener noreferrer">
            《数据来源与免责声明》
          </a>
          （已知晓暂不支持开票及一次性买断无自动续费）
        </span>
      </label>
      {error && (
        <div class="vip-legal-consent-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
