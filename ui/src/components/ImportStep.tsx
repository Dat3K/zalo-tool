import { useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import type { BatchDetail, RecipientDTO } from '../../../shared/types';
import { errorText, importListFile } from '../api';
import { formatDateTime } from '../format';
import { Notice, StatusBadge } from './bits';

interface Props {
  detail: BatchDetail;
  onDetailChange: (detail: BatchDetail) => void;
  onNext: () => void;
}

type FilterKey = 'all' | 'valid' | 'error' | 'duplicate';

function noteForRecipient(recipient: RecipientDTO): string {
  if (recipient.duplicateOf !== null) return `Trùng với dòng ${recipient.duplicateOf} — sẽ không gửi lại.`;
  if (recipient.identityError) return recipient.identityError;
  if (recipient.renderError) return recipient.renderError;
  return '—';
}

export function ImportStep({ detail, onDetailChange, onNext }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const validCount = detail.counts.pending;
  const invalidCount = detail.counts.invalid;
  const duplicateCount = detail.counts.duplicate;
  const hasRecipients = detail.recipients.length > 0;

  async function handleFile(file: File) {
    setBusy(true);
    setError(null);
    try {
      const updated = await importListFile(detail.id, file);
      onDetailChange(updated);
      setFilter('all');
    } catch (err) {
      setError(errorText(err, 'Không nhập được danh sách Người nhận'));
    } finally {
      setBusy(false);
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (busy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  }

  function openPicker() {
    if (!busy) fileInputRef.current?.click();
  }

  function handleDropzoneKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  }

  const filtered = detail.recipients.filter((recipient) => {
    if (filter === 'valid') return recipient.status === 'pending';
    if (filter === 'error') return recipient.status === 'invalid';
    if (filter === 'duplicate') return recipient.status === 'duplicate';
    return true;
  });

  const filters: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'Tất cả', count: detail.recipients.length },
    { key: 'valid', label: 'Hợp lệ', count: validCount },
    { key: 'error', label: 'Lỗi', count: invalidCount },
    { key: 'duplicate', label: 'Trùng', count: duplicateCount },
  ];

  return (
    <section className="card step-card">
      <div className="step-heading">
        <div>
          <h2>Bước 1 · Danh sách Người nhận</h2>
          <p className="muted">
            Nhập file CSV hoặc Excel (.xlsx). Mỗi dòng là một Người nhận; cần cột <code>zalo_uid</code> hoặc{' '}
            <code>sdt</code>. Công cụ đối chiếu danh sách bạn bè trước; nếu không khớp bạn bè, dùng <code>zalo_uid</code>{' '}
            hoặc tra số điện thoại bằng <code>findUser</code> để gửi tới Người lạ (tốn quota tra cứu SĐT của Zalo). Nếu
            nhập Excel, nên định dạng cột SĐT là Text để giữ số 0 đầu (công cụ tự khôi phục số 0 bị Excel cắt).
          </p>
        </div>
      </div>

      {error && <Notice kind="error">{error}</Notice>}

      <div
        className={`drop-zone${dragActive ? ' drag-active' : ''}${hasRecipients ? ' compact' : ''}${busy ? ' busy' : ''}`}
        role="button"
        tabIndex={0}
        onClick={openPicker}
        onKeyDown={handleDropzoneKey}
        onDragOver={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.xlsx,.xls"
          className="visually-hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void handleFile(file);
          }}
        />
        {busy ? (
          <p className="drop-title">Đang đọc file, đối chiếu bạn bè và tra cứu Người lạ…</p>
        ) : hasRecipients ? (
          <>
            <p className="drop-title">Kéo thả hoặc bấm để thay file danh sách khác</p>
            <p className="muted small">File CSV (UTF-8) hoặc Excel .xlsx / .xls</p>
          </>
        ) : (
          <>
            <p className="drop-title">Kéo thả hoặc bấm để chọn file danh sách</p>
            <p className="muted small">Hỗ trợ CSV (UTF-8) và Excel .xlsx / .xls</p>
          </>
        )}
      </div>

      <div className="sample-links">
        <span className="muted small">Chưa có file mẫu?</span>
        <a className="link" href="/api/sample.csv" download>
          Tải file mẫu CSV
        </a>
        <span className="muted">·</span>
        <a className="link" href="/api/sample.xlsx" download>
          Tải file mẫu XLSX
        </a>
      </div>

      {hasRecipients && (
        <>
          <div className="import-meta">
            {detail.importInfo && (
              <span>
                File <strong>{detail.importInfo.fileName}</strong> · {detail.importInfo.totalRows} dòng · đối chiếu{' '}
                {detail.importInfo.friendCount} bạn bè lúc {formatDateTime(detail.importInfo.syncedAt)}
              </span>
            )}
          </div>

          <div className="summary-grid">
            <div className="summary-cell">
              <span className="summary-value">{detail.recipients.length}</span>
              <span className="summary-label">Tổng dòng</span>
            </div>
            <div className="summary-cell success">
              <span className="summary-value">{validCount}</span>
              <span className="summary-label">Hợp lệ (bạn bè + người lạ)</span>
            </div>
            <div className="summary-cell danger">
              <span className="summary-value">{invalidCount}</span>
              <span className="summary-label">Lỗi</span>
            </div>
            <div className="summary-cell warning">
              <span className="summary-value">{duplicateCount}</span>
              <span className="summary-label">Trùng</span>
            </div>
          </div>

          <div className="table-toolbar">
            <div className="filter-tabs" role="tablist" aria-label="Lọc danh sách">
              {filters.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === item.key}
                  className={`filter-tab${filter === item.key ? ' active' : ''}`}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label} <span className="filter-count">{item.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Dòng</th>
                  <th>Người nhận</th>
                  <th>zalo_uid</th>
                  <th>sdt</th>
                  <th>Trạng thái</th>
                  <th>Ghi chú</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="empty-cell">
                      Không có dòng nào trong nhóm này.
                    </td>
                  </tr>
                ) : (
                  filtered.map((recipient) => (
                    <tr key={recipient.id}>
                      <td className="num">{recipient.rowIndex}</td>
                      <td>{recipient.displayName || '—'}</td>
                      <td className="mono">{recipient.zaloUid || '—'}</td>
                      <td className="mono">{recipient.sdt || '—'}</td>
                      <td>
                        <StatusBadge status={recipient.status} />
                      </td>
                      <td className="note-cell">{noteForRecipient(recipient)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {validCount === 0 && (
            <Notice kind="warning">
              Chưa có Người nhận hợp lệ. Hãy kiểm tra lại cột <code>zalo_uid</code> / <code>sdt</code> (với Người lạ chỉ có
              SĐT, Zalo có thể không tìm thấy hoặc người đó tắt tìm kiếm bằng SĐT).
            </Notice>
          )}

          <div className="step-footer">
            <div className="footer-hint muted small">
              {invalidCount + duplicateCount > 0
                ? `${invalidCount + duplicateCount} dòng lỗi/trùng sẽ không được gửi.`
                : 'Tất cả các dòng đều hợp lệ (gồm cả Người lạ sẽ gửi trực tiếp).'}
            </div>
            <button type="button" className="btn btn-primary" disabled={validCount === 0 || busy} onClick={onNext}>
              Tiếp tục: Soạn Mẫu tin
            </button>
          </div>
        </>
      )}
    </section>
  );
}
