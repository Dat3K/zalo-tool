import { useEffect, useRef, useState } from 'react';
import type { BatchDetail, BatchSettings } from '../../../shared/types';
import { errorText, saveSettings, startBatch } from '../api';
import {
  estimateDurationSeconds,
  estimateMessagesPerRecipient,
  formatDuration,
  kindLabel,
} from '../format';
import { Notice } from './bits';

interface Props {
  detail: BatchDetail;
  minDelaySec: number;
  onDetailChange: (detail: BatchDetail) => void;
  onBack: () => void;
}

type SettingsParse = { ok: true; settings: BatchSettings } | { ok: false; error: string };

function readInteger(raw: string, label: string): number | string {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return `${label} phải là số nguyên.`;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return `${label} quá lớn.`;
  return value;
}

function parseSettingsInputs(
  delayMinRaw: string,
  delayMaxRaw: string,
  pauseEveryRaw: string,
  pauseMinRaw: string,
  minDelaySec: number,
): SettingsParse {
  const delayMinSec = readInteger(delayMinRaw, 'Delay tối thiểu');
  if (typeof delayMinSec === 'string') return { ok: false, error: delayMinSec };
  const delayMaxSec = readInteger(delayMaxRaw, 'Delay tối đa');
  if (typeof delayMaxSec === 'string') return { ok: false, error: delayMaxSec };
  const pauseEvery = readInteger(pauseEveryRaw, 'Số người trước khi nghỉ');
  if (typeof pauseEvery === 'string') return { ok: false, error: pauseEvery };
  const pauseMinSec = readInteger(pauseMinRaw, 'Thời gian nghỉ (phút)');
  if (typeof pauseMinSec === 'string') return { ok: false, error: pauseMinSec };

  if (delayMinSec < minDelaySec) {
    return { ok: false, error: `Delay tối thiểu phải từ ${minDelaySec} giây trở lên.` };
  }
  if (delayMaxSec < delayMinSec) {
    return { ok: false, error: 'Delay tối đa phải lớn hơn hoặc bằng delay tối thiểu.' };
  }
  if (pauseEvery < 1) return { ok: false, error: 'Số người trước khi nghỉ phải từ 1 trở lên.' };
  if (pauseMinSec < 0) return { ok: false, error: 'Thời gian nghỉ không được âm.' };
  return { ok: true, settings: { delayMinSec, delayMaxSec, pauseEvery, pauseMinSec } };
}

export function PreviewStep({ detail, minDelaySec, onDetailChange, onBack }: Props) {
  const [delayMin, setDelayMin] = useState(String(detail.settings.delayMinSec));
  const [delayMax, setDelayMax] = useState(String(detail.settings.delayMaxSec));
  const [pauseEvery, setPauseEvery] = useState(String(detail.settings.pauseEvery));
  const [pauseMin, setPauseMin] = useState(String(detail.settings.pauseMinSec));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [ackChecked, setAckChecked] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const batchIdRef = useRef(detail.id);

  useEffect(() => {
    if (batchIdRef.current !== detail.id) {
      batchIdRef.current = detail.id;
      setDelayMin(String(detail.settings.delayMinSec));
      setDelayMax(String(detail.settings.delayMaxSec));
      setPauseEvery(String(detail.settings.pauseEvery));
      setPauseMin(String(detail.settings.pauseMinSec));
      setConfirmOpen(false);
      setError(null);
      setConfirmError(null);
    }
  }, [detail.id, detail.settings]);

  const parsed = parseSettingsInputs(delayMin, delayMax, pauseEvery, pauseMin, minDelaySec);
  const settingsError = parsed.ok ? null : parsed.error;
  const effectiveSettings = parsed.ok ? parsed.settings : detail.settings;
  const isFriendRequest = detail.kind === 'friend_request';

  const validPending = detail.counts.pending;
  const invalidCount = detail.counts.invalid;
  const duplicateCount = detail.counts.duplicate;
  const skipped = invalidCount + duplicateCount;
  const messagesPerRecipient = estimateMessagesPerRecipient(detail);
  const estimatedMessages = validPending * messagesPerRecipient;
  const estimatedSeconds = estimateDurationSeconds(validPending, effectiveSettings);

  const skippedRows = detail.recipients.filter(
    (recipient) => recipient.status === 'invalid' || recipient.status === 'duplicate',
  );

  const blockers: string[] = [];
  if (detail.template.trim() === '') {
    blockers.push(isFriendRequest ? 'Chưa có nội dung Lời chào kết bạn.' : 'Chưa có nội dung Mẫu tin.');
  }
  if (detail.templateErrors.length > 0) {
    blockers.push(isFriendRequest ? 'Lời chào kết bạn còn lỗi cần sửa.' : 'Mẫu tin còn lỗi cần sửa.');
  }
  if (!isFriendRequest && !detail.attachmentValidation.ok) blockers.push('Tệp đính kèm chưa hợp lệ.');
  if (validPending === 0) {
    blockers.push(isFriendRequest ? 'Không có Người nhận hợp lệ để gửi lời mời.' : 'Không có Người nhận hợp lệ để gửi.');
  }
  if (settingsError) blockers.push(settingsError);

  async function handleOpenConfirm() {
    setError(null);
    const currentParse = parseSettingsInputs(delayMin, delayMax, pauseEvery, pauseMin, minDelaySec);
    if (!currentParse.ok) {
      setError(currentParse.error);
      return;
    }
    if (detail.templateErrors.length > 0) {
      setError(
        isFriendRequest
          ? 'Lời chào kết bạn còn lỗi — hãy quay lại sửa Lời chào kết bạn.'
          : 'Mẫu tin còn lỗi — hãy quay lại bước Mẫu tin để sửa.',
      );
      return;
    }
    if (!isFriendRequest && !detail.attachmentValidation.ok) {
      setError('Tệp đính kèm chưa hợp lệ — hãy kiểm tra lại.');
      return;
    }
    if (validPending === 0) {
      setError(isFriendRequest ? 'Không có Người nhận hợp lệ để gửi lời mời.' : 'Không có Người nhận hợp lệ để gửi.');
      return;
    }
    setBusy(true);
    try {
      const updated = await saveSettings(detail.id, currentParse.settings);
      onDetailChange(updated);
      setAckChecked(false);
      setConfirmError(null);
      setConfirmOpen(true);
    } catch (err) {
      setError(errorText(err, 'Không lưu được cài đặt gửi'));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmStart() {
    setConfirmError(null);
    setBusy(true);
    try {
      const updated = await startBatch(detail.id);
      onDetailChange(updated);
      setConfirmOpen(false);
    } catch (err) {
      setConfirmError(errorText(err, isFriendRequest ? 'Không bắt đầu được gửi lời mời' : 'Không bắt đầu được đợt gửi'));
    } finally {
      setBusy(false);
    }
  }

  const durationText =
    estimatedSeconds < 1 ? 'gần như ngay lập tức' : `khoảng ${formatDuration(estimatedSeconds)}`;

  return (
    <section className="card step-card">
      <div className="step-heading">
        <div>
          <h2>{isFriendRequest ? 'Xem trước & Gửi lời mời kết bạn' : 'Bước 3 · Xem trước & Gửi'}</h2>
          <p className="muted">
            {isFriendRequest
              ? 'Kiểm tra lời chào thực tế, cài đặt tốc độ gửi lời mời và xác nhận trước khi bắt đầu.'
              : 'Kiểm tra nội dung thực tế, cài đặt tốc độ gửi và xác nhận trước khi bắt đầu.'}
          </p>
        </div>
      </div>

      {error && <Notice kind="error">{error}</Notice>}
      {blockers.length > 0 && (
        <Notice kind="error">
          <ul className="notice-list">
            {blockers.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Notice>
      )}
      {validPending > 200 && (
        <Notice kind="warning">
          {isFriendRequest ? 'Đợt kết bạn' : 'Đợt gửi'} có {validPending} Người nhận (hơn 200). Rủi ro bị Zalo giới hạn tần
          suất hoặc khoá tài khoản tăng cao; hãy cân nhắc chia nhỏ hoặc tăng delay.
        </Notice>
      )}

      <div className={`summary-grid${isFriendRequest ? '' : ' five'}`}>
        <div className="summary-cell success">
          <span className="summary-value">{validPending}</span>
          <span className="summary-label">{isFriendRequest ? 'Hợp lệ sẽ gửi lời mời' : 'Hợp lệ sẽ gửi'}</span>
        </div>
        <div className="summary-cell danger">
          <span className="summary-value">{invalidCount}</span>
          <span className="summary-label">Lỗi bỏ qua</span>
        </div>
        <div className="summary-cell warning">
          <span className="summary-value">{duplicateCount}</span>
          <span className="summary-label">Trùng bỏ qua</span>
        </div>
        {!isFriendRequest && (
          <div className="summary-cell">
            <span className="summary-value">{detail.attachments.length}</span>
            <span className="summary-label">Tệp đính kèm</span>
          </div>
        )}
        <div className="summary-cell">
          <span className="summary-value">{estimatedMessages}</span>
          <span className="summary-label">{isFriendRequest ? 'Lời mời dự kiến' : 'Tin dự kiến'}</span>
        </div>
      </div>

      <div className="form-block">
        <h3>Cài đặt tốc độ gửi</h3>
        <div className="settings-grid">
          <label className="form-field">
            <span>Delay tối thiểu (giây)</span>
            <input
              type="number"
              min={minDelaySec}
              step={1}
              value={delayMin}
              onChange={(event) => setDelayMin(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>Delay tối đa (giây)</span>
            <input
              type="number"
              min={minDelaySec}
              step={1}
              value={delayMax}
              onChange={(event) => setDelayMax(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>Nghỉ sau mỗi (Người nhận)</span>
            <input
              type="number"
              min={1}
              step={1}
              value={pauseEvery}
              onChange={(event) => setPauseEvery(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>Thời gian nghỉ (phút)</span>
            <input
              type="number"
              min={0}
              step={1}
              value={pauseMin}
              onChange={(event) => setPauseMin(event.target.value)}
            />
          </label>
        </div>
        {settingsError && <p className="field-error">{settingsError}</p>}
        <p className="muted small">
          Delay ngẫu nhiên {effectiveSettings.delayMinSec}–{effectiveSettings.delayMaxSec} giây giữa các Người nhận; nghỉ{' '}
          {effectiveSettings.pauseMinSec} phút sau mỗi {effectiveSettings.pauseEvery} Người nhận. Delay tối thiểu cho phép:{' '}
          {minDelaySec} giây. Thời gian dự kiến: <strong>{durationText}</strong>.
        </p>
        <p className="muted small">
          Khi Zalo trả tín hiệu giới hạn tần suất (mã 221 hoặc không có msgId), đợt gửi sẽ tự dừng và chỉ cho tiếp tục sau
          thời gian chờ an toàn.
        </p>
      </div>

      <div className="preview-section">
        <h3>
          {isFriendRequest ? 'Xem trước lời chào' : 'Xem trước nội dung'} ({detail.preview.length} Người nhận đầu tiên)
        </h3>
        {detail.preview.length === 0 ? (
          <p className="muted">
            Chưa có bản xem trước — hãy kiểm tra lại {isFriendRequest ? 'Lời chào kết bạn' : 'Mẫu tin'}.
          </p>
        ) : (
          <div className="preview-list">
            {detail.preview.map((item) => (
              <div key={item.recipientId} className="preview-card">
                <div className="preview-head">
                  <strong>{item.displayName || 'Người nhận'}</strong>
                  <span className="muted small">
                    {item.sdt ? `SĐT: ${item.sdt}` : item.zaloUid ? `UID: ${item.zaloUid}` : ''}
                  </span>
                </div>
                <div className="message-bubble">{item.renderedText}</div>
                {detail.attachments.length > 0 && (
                  <div className="preview-attachments">
                    {detail.attachments.map((attachment) => (
                      <span key={attachment.id} className="attachment-chip">
                        {kindLabel(attachment.kind)} · {attachment.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <p className="muted small">
          Biến thể đã được chọn ngẫu nhiên và cố định cho từng Người nhận; nội dung xem trước khớp với nội dung sẽ gửi.
        </p>
      </div>

      {skippedRows.length > 0 && (
        <details className="details-block">
          <summary>
            Xem {skippedRows.length} dòng sẽ bỏ qua ({invalidCount} lỗi, {duplicateCount} trùng)
          </summary>
          <div className="table-wrap small-table">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Dòng</th>
                  <th>Loại</th>
                  <th>Người nhận / dữ liệu</th>
                  <th>Lý do</th>
                </tr>
              </thead>
              <tbody>
                {skippedRows.map((recipient) => (
                  <tr key={recipient.id}>
                    <td className="num">{recipient.rowIndex}</td>
                    <td>{recipient.status === 'invalid' ? 'Lỗi' : 'Trùng'}</td>
                    <td>{recipient.displayName || recipient.sdt || recipient.zaloUid || '—'}</td>
                    <td className="note-cell">
                      {recipient.duplicateOf !== null ? `Trùng với dòng ${recipient.duplicateOf}` : recipient.error || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <div className="step-footer">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onBack}>
          Quay lại: {isFriendRequest ? 'Lời chào kết bạn' : 'Mẫu tin'}
        </button>
        <button
          type="button"
          className="btn btn-primary btn-large"
          disabled={busy || blockers.length > 0}
          onClick={() => void handleOpenConfirm()}
        >
          {isFriendRequest ? 'Bắt đầu gửi lời mời...' : 'Bắt đầu gửi...'}
        </button>
      </div>

      {confirmOpen && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-start-title">
            <h3 id="confirm-start-title">
              {isFriendRequest ? 'Xác nhận gửi lời mời kết bạn' : 'Xác nhận bắt đầu gửi'}
            </h3>
            <ul className="confirm-list">
              <li>
                {isFriendRequest ? 'Gửi lời mời kết bạn tới' : 'Gửi tới'} <strong>{validPending}</strong> Người nhận hợp lệ.
              </li>
              {skipped > 0 && (
                <li>
                  Bỏ qua <strong>{skipped}</strong> dòng ({invalidCount} lỗi, {duplicateCount} trùng).
                </li>
              )}
              {!isFriendRequest && (
                <li>
                  Tệp đính kèm: <strong>{detail.attachments.length}</strong> tệp · dự kiến{' '}
                  <strong>{estimatedMessages}</strong> tin.
                </li>
              )}
              <li>
                Delay {effectiveSettings.delayMinSec}–{effectiveSettings.delayMaxSec} giây; nghỉ{' '}
                {effectiveSettings.pauseMinSec} phút sau mỗi {effectiveSettings.pauseEvery}{' '}
                {isFriendRequest ? 'lời mời' : 'Người nhận'}.
              </li>
              <li>Thời gian dự kiến: {durationText}.</li>
            </ul>
            <Notice kind="warning">
              {isFriendRequest ? (
                <>
                  <strong>Rủi ro:</strong> gửi lời mời kết bạn hàng loạt có thể khiến Zalo tạm khoá tính năng kết bạn.
                  Đợt kết bạn sẽ tự tạm dừng nếu gặp tín hiệu giới hạn.
                </>
              ) : (
                <>
                  <strong>Rủi ro:</strong> công cụ dùng <code>zca-js</code> không chính thức trên tài khoản Zalo chính. Zalo
                  có thể giới hạn tần suất hoặc khoá tài khoản. Đợt gửi sẽ tự tạm dừng nếu gặp tín hiệu giới hạn.
                </>
              )}
            </Notice>
            {skipped > 0 && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={ackChecked}
                  onChange={(event) => setAckChecked(event.target.checked)}
                />
                <span>Tôi đã xem danh sách dòng lỗi/trùng và đồng ý chỉ gửi các dòng hợp lệ.</span>
              </label>
            )}
            {confirmError && <Notice kind="error">{confirmError}</Notice>}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => setConfirmOpen(false)}
              >
                Huỷ
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || (skipped > 0 && !ackChecked)}
                onClick={() => void handleConfirmStart()}
              >
                {busy ? 'Đang bắt đầu...' : isFriendRequest ? 'Xác nhận gửi lời mời' : 'Xác nhận gửi'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
