import { useState } from 'preact/hooks';
import type { VipMeResponse } from '@shared/index';
import { buildPageUrl } from '@src/lib/legal';

export interface VipAccountDeleteSectionProps {
  basePath: string;
  vipSession: VipMeResponse;
  tierLabel: string;
  submitting: boolean;
  onLogout: () => Promise<void>;
  onDeleteAccount: () => Promise<{ ok: true } | { ok: false; error: string }>;
  onDone: () => void;
}

export function VipAccountDeleteSection({
  basePath,
  vipSession,
  tierLabel,
  submitting,
  onLogout,
  onDeleteAccount,
  onDone,
}: VipAccountDeleteSectionProps) {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteAck, setDeleteAck] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const busy = submitting || deleting;

  const handleConfirmDeleteAccount = async () => {
    if (busy || !deleteAck) return;
    setDeleting(true);
    setDeleteError(null);
    const result = await onDeleteAccount();
    setDeleting(false);
    if (!result.ok) {
      setDeleteError(result.error);
      return;
    }
    onDone();
  };

  return (
    <>
      <div class="vip-member-status">
        <div>
          <strong>{vipSession.maskedEmail ?? vipSession.email}</strong>
          <span>{tierLabel}</span>
        </div>
        <div class="vip-member-actions">
          <button
            type="button"
            class="chip"
            disabled={busy}
            onClick={() => void onLogout()}
          >
            退出登录
          </button>
          <button
            type="button"
            class="vip-delete-trigger"
            disabled={busy}
            onClick={() => {
              setShowDeleteConfirm((prev) => !prev);
              setDeleteAck(false);
              setDeleteError(null);
            }}
          >
            注销账号
          </button>
        </div>
      </div>

      {showDeleteConfirm && (
        <div
          class="vip-delete-confirm"
          role="region"
          aria-label="注销账号二次确认"
        >
          <h3>确认永久注销账号？</h3>
          <p>
            注销操作<strong>不可逆</strong>，系统将一次性彻底删除您的账户记录、Webhook
            推送订阅、登录验证码与个人只读 API Token（仅保留脱敏后的已核销兑换码状态以防重放）。
          </p>
          <p>
            <strong>未到期的 Pro 会员权益将同步作废且不予退费</strong>；如您符合 7
            天未导出全额退款条件，请先查阅
            <a
              href={buildPageUrl(basePath, '/legal/vip')}
              target="_blank"
              rel="noopener noreferrer"
            >
              《Pro 会员与退款说明》
            </a>
            并联系退款后再执行注销。
          </p>
          <label class="vip-delete-confirm-check">
            <input
              type="checkbox"
              checked={deleteAck}
              onChange={(e) => setDeleteAck((e.target as HTMLInputElement).checked)}
            />
            <span>我已了解注销不可逆，且未到期 Pro 权益作废不退费</span>
          </label>
          {deleteError && (
            <div class="vip-form-msg is-error" role="alert">
              {deleteError}
            </div>
          )}
          <div class="vip-delete-confirm-actions">
            <button
              type="button"
              class="chip"
              disabled={busy}
              onClick={() => {
                setShowDeleteConfirm(false);
                setDeleteAck(false);
                setDeleteError(null);
              }}
            >
              取消
            </button>
            <button
              type="button"
              class="vip-btn-danger"
              disabled={!deleteAck || busy}
              onClick={() => void handleConfirmDeleteAccount()}
            >
              {deleting ? '正在注销…' : '确认永久注销'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
