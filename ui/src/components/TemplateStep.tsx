import { useEffect, useRef, useState } from 'react';
import type { BatchDetail, SessionLimits } from '../../../shared/types';
import { deleteAttachment, errorText, saveTemplate, uploadAttachments } from '../api';
import { formatBytes, kindLabel } from '../format';
import { Notice } from './bits';

interface Props {
  detail: BatchDetail;
  limits: SessionLimits | null;
  onDetailChange: (detail: BatchDetail) => void;
  onBack: () => void;
  onNext: () => void;
}

export function TemplateStep({ detail, limits, onDetailChange, onBack, onNext }: Props) {
  const [template, setTemplate] = useState(detail.template);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const batchIdRef = useRef(detail.id);

  useEffect(() => {
    if (batchIdRef.current !== detail.id) {
      batchIdRef.current = detail.id;
      setTemplate(detail.template);
      setDirty(false);
      setError(null);
    }
  }, [detail.id, detail.template]);

  const isFriendRequest = detail.kind === 'friend_request';
  const rawLength = Array.from(template).length;
  const rowErrorCount = detail.recipients.filter((recipient) => recipient.renderError !== null).length;
  const busy = saving || uploading || removingId !== null;

  function insertColumn(column: string) {
    const token = `{{${column}}}`;
    const textarea = textareaRef.current;
    if (!textarea) {
      setTemplate((previous) => previous + token);
      setDirty(true);
      return;
    }
    const start = textarea.selectionStart ?? template.length;
    const end = textarea.selectionEnd ?? start;
    const nextValue = template.slice(0, start) + token + template.slice(end);
    setTemplate(nextValue);
    setDirty(true);
    requestAnimationFrame(() => {
      textarea.focus();
      const position = start + token.length;
      textarea.setSelectionRange(position, position);
    });
  }

  async function persistTemplate(): Promise<BatchDetail | null> {
    setSaving(true);
    setError(null);
    try {
      const updated = await saveTemplate(detail.id, template);
      onDetailChange(updated);
      setDirty(false);
      return updated;
    } catch (err) {
      setError(errorText(err, isFriendRequest ? 'Không lưu được Lời chào kết bạn' : 'Không lưu được Mẫu tin'));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleNext() {
    setError(null);
    if (template.trim() === '') {
      setError(isFriendRequest ? 'Chưa nhập Lời chào kết bạn.' : 'Chưa nhập Mẫu tin.');
      return;
    }
    const needsSave = dirty || template !== detail.template;
    const updated = needsSave ? await persistTemplate() : detail;
    if (!updated) return;
    if (updated.templateErrors.length > 0) {
      setError(
        isFriendRequest
          ? 'Lời chào kết bạn còn lỗi — hãy sửa các lỗi bên trên trước khi tiếp tục.'
          : 'Mẫu tin còn lỗi — hãy sửa các lỗi bên trên trước khi tiếp tục.',
      );
      return;
    }
    onNext();
  }

  async function handleFiles(fileList: FileList | null) {
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const updated = await uploadAttachments(detail.id, files);
      onDetailChange(updated);
    } catch (err) {
      setError(errorText(err, 'Không tải được tệp đính kèm'));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleRemove(attachmentId: string) {
    setRemovingId(attachmentId);
    setError(null);
    try {
      const updated = await deleteAttachment(detail.id, attachmentId);
      onDetailChange(updated);
    } catch (err) {
      setError(errorText(err, 'Không xoá được tệp đính kèm'));
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <section className="card step-card">
      <div className="step-heading">
        <div>
          <h2>{isFriendRequest ? 'Lời chào kết bạn' : 'Bước 2 · Mẫu tin & Tệp đính kèm'}</h2>
          <p className="muted">
            {isFriendRequest
              ? 'Soạn lời chào gửi kèm lời mời kết bạn. Mỗi Người nhận sẽ có lời chào đã điền dữ liệu riêng và chọn Biến thể ngẫu nhiên; tối đa 150 ký tự sau khi render, không có tệp đính kèm.'
              : 'Soạn nội dung một lần cho cả Đợt gửi. Mỗi Người nhận sẽ nhận nội dung đã điền dữ liệu riêng và chọn Biến thể ngẫu nhiên.'}
          </p>
        </div>
      </div>

      {error && <Notice kind="error">{error}</Notice>}

      <div className="form-block">
        <label className="field-label" htmlFor="template-textarea">
          {isFriendRequest ? 'Nội dung Lời chào kết bạn' : 'Nội dung Mẫu tin'}
        </label>
        <textarea
          id="template-textarea"
          ref={textareaRef}
          className="template-textarea"
          rows={isFriendRequest ? 4 : 10}
          value={template}
          placeholder={
            isFriendRequest
              ? 'Ví dụ: Chào {{ten}}, mình gửi lời mời kết bạn để tiện trao đổi nhé.'
              : 'Ví dụ: Chào {{ten}}, {đơn hàng|gói dịch vụ} {{goi_dich_vu}} của bạn đã sẵn sàng. Tổng tiền: {{so_tien}}đ.'
          }
          onChange={(event) => {
            setTemplate(event.target.value);
            setDirty(true);
          }}
        />
        {isFriendRequest && (
          <p className={rawLength > 150 ? 'field-error' : 'muted small'}>
            Ký tự mẫu: {rawLength}/150. Sau khi điền placeholder và chọn biến thể, lời chào quá 150 ký tự sẽ bị đánh dấu
            Không hợp lệ và không gửi.
          </p>
        )}
        {detail.columns.length > 0 && (
          <div className="column-chips">
            <span className="muted small">Chèn cột từ file:</span>
            {detail.columns.map((column) => (
              <button
                key={column}
                type="button"
                className="chip-button"
                onClick={() => insertColumn(column)}
                title={`Chèn {{${column}}}`}
              >
                {`{{${column}}}`}
              </button>
            ))}
          </div>
        )}
        <div className="syntax-help">
          <p>
            <strong>Placeholder:</strong> <code>{'{{ten_cot}}'}</code> lấy dữ liệu từ cột tương ứng;{' '}
            <code>{'{{ten_cot|bạn}}'}</code> dùng giá trị mặc định khi ô trống. Thiếu dữ liệu và không có mặc định → Người nhận
            đó bị chặn ở bước kiểm tra.
          </p>
          <p>
            <strong>Biến thể:</strong> <code>{'{Chào|Xin chào|Chào bạn}'}</code> chọn ngẫu nhiên một phương án cho mỗi Người
            nhận; không hỗ trợ lồng nhau. Chỉ đoạn trong <code>{'{ }'}</code> có ít nhất một dấu <code>|</code> mới là biến
            thể.
          </p>
          <p className="muted">
            Placeholder lấy theo tên cột trong file, không phân biệt chữ hoa/thường. Giá trị được chèn vào sẽ không bị hiểu
            nhầm là placeholder hay biến thể.
          </p>
        </div>
      </div>

      {detail.templateErrors.length > 0 && (
        <Notice kind="error">
          <strong>{isFriendRequest ? 'Lời chào kết bạn còn lỗi:' : 'Mẫu tin còn lỗi:'}</strong>
          <ul className="notice-list">
            {detail.templateErrors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Notice>
      )}
      {rowErrorCount > 0 && detail.templateErrors.length === 0 && (
        <Notice kind="warning">
          {rowErrorCount} Người nhận{' '}
          {isFriendRequest
            ? 'thiếu dữ liệu cho placeholder hoặc có lời chào vượt quá 150 ký tự'
            : 'thiếu dữ liệu cho placeholder'}{' '}
          và sẽ bị đánh dấu Không hợp lệ (bỏ qua khi gửi). Bạn có thể sửa dữ liệu hoặc thêm giá trị mặc định{' '}
          <code>{'{{cot|giá trị}}'}</code>.
        </Notice>
      )}

      {!isFriendRequest && (
        <div className="form-block attachment-block">
          <div className="attachment-head">
            <div>
              <h3>Tệp đính kèm (dùng chung cho cả Đợt gửi)</h3>
              <p className="muted small">
                {limits
                  ? `Tối đa ${limits.maxFile} tệp, mỗi tệp ≤ ${limits.maxSizeMb} MB (theo giới hạn Zalo).`
                  : 'Chưa đăng nhập Zalo để đọc giới hạn tệp.'}{' '}
                Ảnh đơn JPG/PNG/WEBP kèm nội dung sẽ gửi thành 1 tin (caption); nhiều tệp hoặc GIF/video/tệp thường sẽ gửi
                nội dung trước rồi gửi tệp.
              </p>
            </div>
            <div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="visually-hidden"
                onChange={(event) => void handleFiles(event.target.files)}
              />
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? 'Đang tải tệp...' : 'Thêm ảnh / tệp'}
              </button>
            </div>
          </div>

          {detail.attachments.length === 0 ? (
            <p className="muted empty-inline">Chưa có tệp đính kèm.</p>
          ) : (
            <ul className="attachment-list">
              {detail.attachments.map((attachment) => (
                <li key={attachment.id} className="attachment-item">
                  <div className="attachment-info">
                    <span className={`kind-tag kind-${attachment.kind}`}>{kindLabel(attachment.kind)}</span>
                    <span className="attachment-name">{attachment.name}</span>
                    <span className="muted small">
                      {formatBytes(attachment.size)}
                      {attachment.width && attachment.height ? ` · ${attachment.width}×${attachment.height}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    disabled={busy}
                    onClick={() => void handleRemove(attachment.id)}
                  >
                    {removingId === attachment.id ? 'Đang xoá...' : 'Xoá'}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!detail.attachmentValidation.ok && detail.attachments.length > 0 && (
            <Notice kind="error">
              <ul className="notice-list">
                {detail.attachmentValidation.errors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </Notice>
          )}
        </div>
      )}

      <div className="step-footer">
        {!isFriendRequest && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onBack}>
            Quay lại
          </button>
        )}
        <div className="footer-actions" style={isFriendRequest ? { marginLeft: 'auto' } : undefined}>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!dirty || busy}
            onClick={() => void persistTemplate()}
          >
            {saving ? 'Đang lưu...' : 'Lưu & kiểm tra'}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleNext()}>
            Tiếp tục: Xem trước
          </button>
        </div>
      </div>
    </section>
  );
}
