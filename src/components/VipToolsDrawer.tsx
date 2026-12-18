import { useEffect, useState } from 'preact/hooks';
import {
  SECTIONS,
  type SectionId,
  type VipAlertSummary,
  type VipMeResponse,
  type WebhookChannel,
} from '@shared/index';
import {
  buildApiUrl,
  fetchProAlerts,
  fetchProExport,
  rotateProApiToken,
  saveProAlerts,
  testProAlert,
  type ExportFormat,
} from './vip-api-client';
import { CrownIcon } from './VipProButton';

export type VipToolsTab = 'export' | 'alerts';

export interface VipToolsDrawerProps {
  basePath: string;
  initialTab: VipToolsTab;
  vipSession: VipMeResponse;
  sectionId: SectionId;
  sectionName: string;
  currentPeriod: string;
  isArchiveMode: boolean;
  onClose: () => void;
  onTokenRotated: () => void;
  onAlertUpdated: (alert: VipAlertSummary | null) => void;
}

const ALERT_ELIGIBLE_SECTIONS = SECTIONS.filter((sec) => sec.id !== 'package-pulse');

const CHANNEL_OPTIONS: readonly { id: WebhookChannel; label: string; placeholder: string }[] = [
  {
    id: 'feishu',
    label: '飞书',
    placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
  },
  {
    id: 'wecom',
    label: '企微',
    placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
  },
  {
    id: 'dingtalk',
    label: '钉钉',
    placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...',
  },
  {
    id: 'email',
    label: '邮件',
    placeholder: 'you@example.com',
  },
];

export function VipToolsDrawer({
  basePath,
  initialTab,
  vipSession,
  sectionId,
  sectionName,
  currentPeriod,
  isArchiveMode,
  onClose,
  onTokenRotated,
  onAlertUpdated,
}: VipToolsDrawerProps) {
  const [tab, setTab] = useState<VipToolsTab>(initialTab);

  // Export state
  const [exportFormat, setExportFormat] = useState<ExportFormat>('markdown');
  const [exportScope, setExportScope] = useState<'current' | 'archive'>(
    isArchiveMode ? 'archive' : 'current',
  );
  const [exportText, setExportText] = useState<string>('');
  const [exportFilename, setExportFilename] = useState<string>('');
  const [exportLoading, setExportLoading] = useState<boolean>(false);
  const [exportMsg, setExportMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // API Token state
  const [rotatedToken, setRotatedToken] = useState<string | null>(null);
  const [rotatingToken, setRotatingToken] = useState<boolean>(false);
  const [tokenMsg, setTokenMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // Alerts state
  const [alertEnabled, setAlertEnabled] = useState<boolean>(vipSession.alert?.enabled ?? false);
  const [alertChannel, setAlertChannel] = useState<WebhookChannel>(
    vipSession.alert?.channel ?? 'feishu',
  );
  const [alertTarget, setAlertTarget] = useState<string>(vipSession.alert?.target ?? '');
  const [alertSections, setAlertSections] = useState<SectionId[]>(
    vipSession.alert?.sections ? [...vipSession.alert.sections] : [],
  );
  const [alertBusy, setAlertBusy] = useState<boolean>(false);
  const [alertMsg, setAlertMsg] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const effectivePeriod = exportScope === 'archive' ? 'archive' : currentPeriod;

  // Load real export preview whenever export tab or format/scope/section changes
  useEffect(() => {
    if (tab !== 'export') return undefined;
    let cancelled = false;
    setExportLoading(true);
    setExportMsg(null);
    void fetchProExport(basePath, {
      format: exportFormat,
      section: sectionId,
      period: effectivePeriod,
    }).then((res) => {
      if (cancelled) return;
      setExportLoading(false);
      if (!res.ok) {
        setExportText('');
        setExportMsg({ text: res.error, isError: true });
        return;
      }
      setExportText(res.text);
      setExportFilename(res.filename);
    });
    return () => {
      cancelled = true;
    };
  }, [tab, basePath, exportFormat, sectionId, effectivePeriod]);

  // Hydrate latest alerts config when alerts tab is opened
  useEffect(() => {
    if (tab !== 'alerts') return undefined;
    let cancelled = false;
    void fetchProAlerts(basePath).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setAlertMsg({ text: res.error, isError: true });
        return;
      }
      if (!res.alert) return;
      setAlertEnabled(res.alert.enabled);
      setAlertChannel(res.alert.channel);
      setAlertTarget(res.alert.target);
      setAlertSections(res.alert.sections.filter((id) => id !== 'package-pulse'));
      onAlertUpdated(res.alert);
    });
    return () => {
      cancelled = true;
    };
  }, [tab, basePath, onAlertUpdated]);

  const handleCopyText = async (text: string, label: string, setter: typeof setExportMsg) => {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setter({ text: `已复制${label}到剪贴板`, isError: false });
        return;
      }
    } catch {
      // Fallback below
    }
    setter({ text: '当前环境不支持自动复制，请手动选择文本复制', isError: true });
  };

  const handleDownloadExport = () => {
    if (!exportText) return;
    try {
      const mime =
        exportFormat === 'json'
          ? 'application/json;charset=utf-8'
          : exportFormat === 'markdown'
            ? 'text/markdown;charset=utf-8'
            : 'text/plain;charset=utf-8';
      const blob = new Blob([exportText], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = exportFilename || `jomo-${sectionId}-${effectivePeriod}.txt`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(blobUrl);
      setExportMsg({ text: `已开始下载 ${anchor.download}`, isError: false });
    } catch {
      setExportMsg({ text: '浏览器下载触发失败，可使用“复制内容”按钮', isError: true });
    }
  };

  const handleRotateToken = async () => {
    if (rotatingToken) return;
    setRotatingToken(true);
    setTokenMsg(null);
    const res = await rotateProApiToken(basePath);
    setRotatingToken(false);
    if (!res.ok) {
      setTokenMsg({ text: res.error, isError: true });
      return;
    }
    setRotatedToken(res.token);
    onTokenRotated();
    setTokenMsg({
      text: '新个人只读 Token 已生成（仅展示这一次，旧 Token 已立即失效）。',
      isError: false,
    });
  };

  const toggleAlertSection = (secId: SectionId) => {
    setAlertSections((prev) =>
      prev.includes(secId) ? prev.filter((id) => id !== secId) : [...prev, secId],
    );
  };

  const handleSaveAlerts = async (e: Event) => {
    e.preventDefault();
    if (alertBusy) return;
    setAlertBusy(true);
    setAlertMsg(null);
    const res = await saveProAlerts(basePath, {
      enabled: alertEnabled,
      channel: alertChannel,
      target: alertTarget.trim(),
      sections: alertSections,
    });
    setAlertBusy(false);
    if (!res.ok) {
      setAlertMsg({ text: res.error, isError: true });
      return;
    }
    onAlertUpdated(res.alert);
    setAlertMsg({ text: '推送订阅配置已保存。', isError: false });
  };

  const handleTestAlert = async () => {
    if (alertBusy) return;
    setAlertBusy(true);
    setAlertMsg(null);
    const res = await testProAlert(basePath, {
      enabled: alertEnabled,
      channel: alertChannel,
      target: alertTarget.trim(),
      sections: alertSections,
    });
    setAlertBusy(false);
    if (!res.ok) {
      setAlertMsg({ text: res.error, isError: true });
      return;
    }
    setAlertMsg({ text: res.message, isError: false });
  };

  const originPrefix =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : '';
  const rssPath = buildApiUrl(basePath, '/api/rss');
  const mcpPath = buildApiUrl(basePath, '/api/mcp');
  const rssSnippet = rotatedToken
    ? `${originPrefix}${rssPath}?token=${rotatedToken}`
    : `${originPrefix}${rssPath}?token=<YOUR_TOKEN>`;
  const mcpSnippet = `${originPrefix}${mcpPath}`;
  const currentChannelMeta =
    CHANNEL_OPTIONS.find((c) => c.id === alertChannel) ?? CHANNEL_OPTIONS[0]!;

  return (
    <div
      class="vip-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside class="vip-drawer-b" role="dialog" aria-modal="true" aria-label="Pro 工作流控制台">
        <div class="vip-drawer-b-head">
          <div>
            <span class="vip-badge-gold mono">
              <CrownIcon /> PRO WORKFLOW
            </span>
            <h3>
              {sectionName} · {effectivePeriod === 'archive' ? '完整归档' : effectivePeriod}
            </h3>
          </div>
          <button type="button" class="icon-btn" onClick={onClose} aria-label="关闭工作流控制台">
            ✕
          </button>
        </div>

        <div class="vip-modal-head">
          <div class="vip-modal-tabs" role="tablist" aria-label="Pro 工具切换">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'export'}
              class={`vip-modal-tab ${tab === 'export' ? 'is-active' : ''}`}
              onClick={() => setTab('export')}
            >
              导出 / RSS / MCP
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'alerts'}
              class={`vip-modal-tab ${tab === 'alerts' ? 'is-active' : ''}`}
              onClick={() => setTab('alerts')}
            >
              推送订阅
            </button>
          </div>
        </div>

        <div class="vip-drawer-b-body">
          {tab === 'export' && (
            <>
              <div class="vip-drawer-block">
                <div class="vip-drawer-block-head">
                  <strong>结构化导出（Markdown / llms.txt / JSON）</strong>
                  <div class="vip-mini-seg" role="group" aria-label="导出格式">
                    {(['markdown', 'llms', 'json'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        class={exportFormat === fmt ? 'is-active' : ''}
                        onClick={() => setExportFormat(fmt)}
                      >
                        {fmt === 'markdown' ? 'Markdown' : fmt === 'llms' ? 'llms.txt' : 'JSON'}
                      </button>
                    ))}
                  </div>
                </div>

                <div class="vip-drawer-actions-row">
                  <span class="vip-drawer-sublabel">范围：</span>
                  <div class="vip-mini-seg" role="group" aria-label="导出范围">
                    <button
                      type="button"
                      class={exportScope === 'current' ? 'is-active' : ''}
                      onClick={() => setExportScope('current')}
                    >
                      当前月 ({currentPeriod})
                    </button>
                    <button
                      type="button"
                      class={exportScope === 'archive' ? 'is-active' : ''}
                      onClick={() => setExportScope('archive')}
                    >
                      全部归档
                    </button>
                  </div>
                </div>

                <pre class="vip-code-preview mono">
                  {exportLoading ? '正在从服务端生成导出内容…' : exportText || '暂无可导出内容'}
                </pre>

                <div class="vip-drawer-actions-row">
                  <button
                    type="button"
                    class="vip-btn-gold"
                    disabled={exportLoading || !exportText}
                    onClick={() => void handleCopyText(exportText, '导出内容', setExportMsg)}
                  >
                    复制内容
                  </button>
                  <button
                    type="button"
                    class="vip-btn-ghost"
                    disabled={exportLoading || !exportText}
                    onClick={handleDownloadExport}
                  >
                    下载文件
                  </button>
                </div>

                {exportMsg && (
                  <div class={`vip-form-msg ${exportMsg.isError ? 'is-error' : ''}`} role="status">
                    {exportMsg.text}
                  </div>
                )}
              </div>

              <div class="vip-drawer-block">
                <div class="vip-drawer-block-head">
                  <strong>个人只读 API Token · RSS & MCP</strong>
                  <button
                    type="button"
                    class="vip-btn-emerald"
                    disabled={rotatingToken}
                    onClick={() => void handleRotateToken()}
                  >
                    {rotatingToken ? '生成中…' : '生成 / 重置 Token'}
                  </button>
                </div>

                <span class="vip-drawer-sublabel">
                  {vipSession.hasApiToken
                    ? '已配置个人只读 Token（服务端仅保存哈希；点击重置将立即吊销旧 Token）。'
                    : '尚未生成个人只读 Token，生成后可直接用于个人 RSS 订阅源与只读 MCP 查询。'}
                </span>

                {rotatedToken && (
                  <div class="vip-drawer-actions-row">
                    <code class="vip-code-preview mono" style={{ flex: 1 }}>
                      {rotatedToken}
                    </code>
                    <button
                      type="button"
                      class="vip-btn-ghost"
                      onClick={() => void handleCopyText(rotatedToken, 'Token', setTokenMsg)}
                    >
                      复制 Token
                    </button>
                  </div>
                )}

                {tokenMsg && (
                  <div class={`vip-form-msg ${tokenMsg.isError ? 'is-error' : ''}`} role="status">
                    {tokenMsg.text}
                  </div>
                )}

                <div class="vip-drawer-sublabel">个人 RSS 订阅地址：</div>
                <pre class="vip-code-preview mono">{rssSnippet}</pre>

                <div class="vip-drawer-sublabel">只读 MCP JSON-RPC 端点（Bearer Token 鉴权）：</div>
                <pre class="vip-code-preview mono">{mcpSnippet}</pre>
              </div>
            </>
          )}

          {tab === 'alerts' && (
            <form class="vip-drawer-block" onSubmit={(e) => void handleSaveAlerts(e)}>
              <label class="vip-alert-toggle">
                <input
                  type="checkbox"
                  checked={alertEnabled}
                  onChange={(e) => setAlertEnabled((e.target as HTMLInputElement).checked)}
                />
                <span>启用每日爆款异动推送</span>
              </label>

              <div class="vip-drawer-sublabel">推送渠道（支持国内机器人 Webhook 与邮件）</div>
              <div class="vip-mini-seg" role="group" aria-label="推送渠道">
                {CHANNEL_OPTIONS.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    class={alertChannel === ch.id ? 'is-active' : ''}
                    onClick={() => setAlertChannel(ch.id)}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>

              <label class="vip-field">
                <span>推送目标地址</span>
                <input
                  type={alertChannel === 'email' ? 'email' : 'url'}
                  class="vip-webhook-input mono"
                  placeholder={currentChannelMeta.placeholder}
                  value={alertTarget}
                  onInput={(e) => setAlertTarget((e.target as HTMLInputElement).value)}
                />
              </label>

              <div class="vip-drawer-sublabel">
                关注栏目（不勾选则默认推送全部 {ALERT_ELIGIBLE_SECTIONS.length} 个信号栏目）
              </div>
              <div class="vip-alert-sections-grid" role="group" aria-label="关注栏目选择">
                {ALERT_ELIGIBLE_SECTIONS.map((sec) => {
                  const checked = alertSections.includes(sec.id);
                  return (
                    <label
                      key={sec.id}
                      class={`vip-section-check ${checked ? 'is-checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAlertSection(sec.id)}
                      />
                      <span>{sec.name}</span>
                    </label>
                  );
                })}
              </div>

              {alertMsg && (
                <div class={`vip-form-msg ${alertMsg.isError ? 'is-error' : ''}`} role="status">
                  {alertMsg.text}
                </div>
              )}

              <div class="vip-drawer-actions-row">
                <button type="submit" class="vip-btn-gold" disabled={alertBusy}>
                  {alertBusy ? '保存中…' : '保存推送配置'}
                </button>
                <button
                  type="button"
                  class="vip-btn-ghost"
                  disabled={alertBusy}
                  onClick={() => void handleTestAlert()}
                >
                  发送测试推送
                </button>
              </div>
            </form>
          )}
        </div>
      </aside>
    </div>
  );
}
