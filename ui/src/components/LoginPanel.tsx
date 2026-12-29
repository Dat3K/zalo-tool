import { useEffect, useRef, useState } from 'react';
import type { SessionState } from '../../../shared/types';
import { errorText, startQrLogin } from '../api';
import { Notice } from './bits';

interface Props {
  session: SessionState;
  onSessionUpdate: (session: SessionState) => void;
}

export function LoginPanel({ session, onSessionUpdate }: Props) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoStarted = useRef(false);

  const begin = async () => {
    setStarting(true);
    setError(null);
    try {
      const next = await startQrLogin();
      onSessionUpdate(next);
    } catch (err) {
      setError(errorText(err, 'Không tạo được mã QR đăng nhập'));
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    if (autoStarted.current) return;
    if (!session.loggedIn && !session.initializing && session.qr.status === 'idle' && !session.error) {
      autoStarted.current = true;
      void begin();
    }
  }, [session.loggedIn, session.initializing, session.qr.status, session.error]);

  const qr = session.qr;
  let statusText = '';
  if (session.initializing) statusText = 'Đang kiểm tra phiên đăng nhập đã lưu...';
  else if (qr.status === 'waiting') {
    statusText = qr.hasImage
      ? 'Mở ứng dụng Zalo trên điện thoại, chọn quét mã QR và xác nhận đăng nhập.'
      : 'Đang tạo mã QR...';
  } else if (qr.status === 'scanned') {
    statusText = `Đã quét bởi ${qr.scannedBy || 'tài khoản của bạn'}. Vui lòng xác nhận đăng nhập trên điện thoại.`;
  } else if (qr.status === 'expired') {
    statusText = 'Mã QR đã hết hạn. Bấm "Tạo mã QR mới" để thử lại.';
  } else if (qr.status === 'declined') {
    statusText = qr.error || 'Đăng nhập đã bị từ chối trên điện thoại.';
  } else if (qr.status === 'error') {
    statusText = qr.error || 'Không tạo được mã QR đăng nhập.';
  } else if (qr.status === 'success') {
    statusText = 'Đăng nhập thành công...';
  }

  const showImage = qr.hasImage && (qr.status === 'waiting' || qr.status === 'scanned');
  const buttonLabel = qr.status === 'waiting' ? 'Tạo mã QR khác' : 'Tạo mã QR đăng nhập';

  return (
    <div className="login-layout">
      <section className="card login-card">
        <div className="login-card-head">
          <h1>Đăng nhập Zalo</h1>
          <p className="muted">
            Quét mã QR bằng ứng dụng Zalo trên điện thoại để kết nối tài khoản Zalo của bạn với công cụ.
          </p>
        </div>

        {session.mock && (
          <Notice kind="info">
            <strong>Chế độ mô phỏng (mock):</strong> không kết nối Zalo thật và không gửi tin nhắn thật.
          </Notice>
        )}
        {session.error && <Notice kind="error">{session.error}</Notice>}
        {error && <Notice kind="error">{error}</Notice>}

        <div className="qr-panel">
          {showImage ? (
            <img
              key={qr.version}
              className="qr-image"
              src={`/api/auth/qr?v=${qr.version}`}
              alt="Mã QR đăng nhập Zalo"
            />
          ) : (
            <div className="qr-placeholder" aria-hidden="true">
              {session.initializing || starting ? 'Đang tạo mã QR...' : 'QR'}
            </div>
          )}
          <p className="qr-status">{statusText}</p>
          {!session.initializing && qr.status !== 'success' && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={starting || qr.status === 'scanned'}
              onClick={() => void begin()}
            >
              {starting ? 'Đang tạo mã QR...' : buttonLabel}
            </button>
          )}
        </div>

        <div className="login-notes">
          <h3>Lưu ý quan trọng</h3>
          <ul>
            <li>Tài khoản Zalo được dùng với thư viện không chính thức <code>zca-js</code> — có thể bị Zalo tạm khoá hoặc ban.</li>
            <li>Chỉ gửi cho danh sách liên hệ đã đồng ý nhận tin. Không gửi tin nhắn quảng cáo lạnh.</li>
            <li>Phiên đăng nhập chỉ được lưu cục bộ trên máy này (trong thư mục <code>data/</code>).</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
