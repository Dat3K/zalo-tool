import { useEffect, useState } from 'react';
import type { UpdateState } from '../../../shared/types';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

interface UpdateBannerProps {
  update: UpdateState;
  busy: boolean;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
}

export function UpdateBanner({ update, busy, onCheck, onDownload, onInstall }: UpdateBannerProps) {
  const { status } = update;

  if (status === 'checking') {
    return (
      <div className="notice notice-info update-banner">
        <div className="update-row">
          <div className="update-copy">
            <strong>Đang kiểm tra cập nhật...</strong>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'available' && update.latestVersion) {
    return (
      <div className="notice notice-info update-banner">
        <div className="update-row">
          <div className="update-copy">
            <strong>Có bản cập nhật v{update.latestVersion}</strong>
            <p>
              Bạn đang dùng v{update.currentVersion}.{' '}
              {update.signatureVerified
                ? 'Bản cập nhật đã được xác minh chữ ký số.'
                : 'Tệp tải về sẽ được kiểm tra SHA-256 trước khi sử dụng.'}
            </p>
            {update.notes && <p className="update-notes">{update.notes}</p>}
          </div>
          <div className="update-actions">
            <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={onDownload}>
              {busy ? 'Đang tải...' : 'Tải bản mới'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'downloading') {
    const received = update.progress?.receivedBytes ?? 0;
    const total = update.progress?.totalBytes ?? 1;
    const percent = Math.min(100, Math.max(0, Math.round((received / total) * 100)));
    return (
      <div className="notice notice-info update-banner">
        <div className="update-row">
          <div className="update-copy">
            <strong>
              {update.downloadMode === 'patch'
                ? `Đang tải bản vá cho v${update.latestVersion}...`
                : `Đang tải bản cập nhật v${update.latestVersion}...`}
            </strong>
            <p>
              {formatBytes(received)} / {formatBytes(total)} ({percent}%)
            </p>
          </div>
        </div>
        <div className="progress-block update-progress">
          <div
            className="progress"
            role="progressbar"
            aria-label="Tiến độ tải bản cập nhật"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
      </div>
    );
  }

  if (status === 'ready' && update.latestVersion) {
    return (
      <div className="notice notice-success update-banner">
        <div className="update-row">
          <div className="update-copy">
            <strong>Bản cập nhật v{update.latestVersion} đã sẵn sàng</strong>
            {update.canInstall ? (
              <p>
                Ứng dụng sẽ tạm dừng đợt gửi (nếu có), thay tệp thực thi và tự khởi động lại. Dữ liệu trong thư mục
                data/ được giữ nguyên.
              </p>
            ) : (
              <p>
                {update.installDisabledReason ?? 'Tự cập nhật chỉ khả dụng khi chạy bản .exe trên Windows.'}
              </p>
            )}
          </div>
          {update.canInstall && (
            <div className="update-actions">
              <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={onInstall}>
                {busy ? 'Đang chuẩn bị...' : 'Cập nhật & khởi động lại'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (status === 'error' && update.error) {
    const retryDownload = Boolean(update.latestVersion);
    return (
      <div className="notice notice-error update-banner">
        <div className="update-row">
          <div className="update-copy">
            <strong>Không kiểm tra / tải được cập nhật</strong>
            <p>{update.error}</p>
          </div>
          <div className="update-actions">
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={busy}
              onClick={retryDownload ? onDownload : onCheck}
            >
              {retryDownload ? 'Tải lại' : 'Thử lại'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}

export function UpdateInstallingScreen({ targetVersion }: { targetVersion: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stopped = false;
    let serverWentDown = false;
    let timerId: ReturnType<typeof setInterval> | null = null;
    const startedAt = Date.now();

    const stop = () => {
      stopped = true;
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    };

    const poll = async () => {
      try {
        const response = await fetch('/api/health', { cache: 'no-store' });
        if (!response.ok) throw new Error('health');
        const data = (await response.json()) as { version?: string };
        if (stopped) return;
        if (data.version === targetVersion) {
          stop();
          window.location.reload();
          return;
        }
        if (serverWentDown) {
          stop();
          setFailed(true);
        }
      } catch {
        if (!stopped) serverWentDown = true;
      }
      if (!stopped && Date.now() - startedAt > 45_000) {
        stop();
        setFailed(true);
      }
    };

    timerId = setInterval(() => {
      void poll();
    }, 500);
    return stop;
  }, [targetVersion]);

  return (
    <div className="shutdown-screen">
      <div className="card shutdown-card">
        <h1>{failed ? 'Chưa thấy bản cập nhật khởi động' : `Đang cập nhật lên v${targetVersion}...`}</h1>
        {failed ? (
          <>
            <p className="muted">
              Ứng dụng có thể đã khôi phục bản cũ do lỗi thay thế tệp. Xem log tại{' '}
              <code>data/updates/apply-update.log</code>.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              Tải lại trang
            </button>
          </>
        ) : (
          <p className="muted">
            Ứng dụng đang tắt, thay tệp thực thi và tự khởi động lại. Vui lòng đợi trong giây lát.
          </p>
        )}
      </div>
    </div>
  );
}
