import { useEffect, useState } from 'react';
import type { BatchDetail, RecipientStatus } from '../../../shared/types';
import { errorText, pauseBatch, resumeBatch, sendFriendRequest } from '../api';
import { formatCountdown, formatDateTime } from '../format';
import { Notice, StatusBadge } from './bits';

interface Props {
  detail: BatchDetail;
  readOnly?: boolean;
  onDetailChange?: (detail: BatchDetail) => void;
  onNewBatch?: () => void;
  onBackToHistory?: () => void;
  onOpenBatch?: (batchId: string) => void;
}

type FilterKey =
  | 'all'
  | 'sent'
  | 'partial'
  | 'failed'
  | 'waiting'
  | 'skipped'
  | 'needs_friend'
  | 'already_friend';

function matchesFilter(status: RecipientStatus, filter: FilterKey): boolean {
  if (filter === 'all') return true;
  if (filter === 'sent') return status === 'sent';
  if (filter === 'partial') return status === 'partial';
  if (filter === 'failed') return status === 'failed';
  if (filter === 'waiting') return status === 'pending' || status === 'sending' || status === 'held';
  if (filter === 'needs_friend') return status === 'needs_friend';
  if (filter === 'already_friend') return status === 'already_friend';
  return status === 'invalid' || status === 'duplicate';
}

function statusTitle(status: BatchDetail['status'], kind: BatchDetail['kind']): string {
  if (status === 'running') return kind === 'friend_request' ? 'Đang gửi lời mời' : 'Đang gửi';
  if (status === 'paused') return 'Tạm dừng';
  if (status === 'rate_limited') return 'Tạm dừng do giới hạn Zalo';
  if (status === 'completed') return kind === 'friend_request' ? 'Đợt kết bạn hoàn tất' : 'Hoàn tất';
  return kind === 'friend_request' ? 'Đợt kết bạn' : 'Đợt gửi';
}

export function ReportView({ detail, readOnly = false, onDetailChange, onNewBatch, onBackToHistory, onOpenBatch }: Props) {
  const [filter, setFilter] = useState<FilterKey>('all');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    setFilter('all');
    setActionError(null);
  }, [detail.id]);

  useEffect(() => {
    if (detail.status !== 'running' && detail.status !== 'rate_limited') return;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [detail.status]);

  async function runAction(
    action: () => Promise<BatchDetail>,
    fallback = 'Không thực hiện được thao tác',
  ) {
    setBusy(true);
    setActionError(null);
    try {
      const updated = await action();
      onDetailChange?.(updated);
    } catch (err) {
      setActionError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  const isFriendRequest = detail.kind === 'friend_request';
  const counts = detail.counts;
  const totalToProcess = detail.sendableCount;
  const processed = detail.processedCount;
  const percent = totalToProcess > 0 ? Math.min(100, Math.round((processed / totalToProcess) * 100)) : 0;
  const cooldownRemaining =
    detail.status === 'rate_limited' && detail.cooldownUntil
      ? Math.max(0, Math.ceil((detail.cooldownUntil - Date.now()) / 1000))
      : 0;
  const manualSendLocked =
    detail.status === 'running' || (detail.status === 'rate_limited' && cooldownRemaining > 0);
  const linkedBatchId = isFriendRequest ? detail.sourceBatchId : detail.friendBatchId;
  const linkedBatchLabel = isFriendRequest ? 'Xem đợt gửi gốc' : 'Mở Đợt kết bạn';

  const runtime = detail.runtime;
  let runtimeLine = '';
  if (detail.status === 'running') {
    if (runtime?.phase === 'sending') {
      const current = runtime.currentRecipientId
        ? detail.recipients.find((recipient) => recipient.id === runtime.currentRecipientId)
        : null;
      if (isFriendRequest) {
        runtimeLine = current?.displayName
          ? `Đang gửi lời mời cho ${current.displayName}...`
          : 'Đang gửi lời mời...';
      } else {
        runtimeLine = current?.displayName ? `Đang gửi cho ${current.displayName}...` : 'Đang gửi tin...';
      }
    } else if (runtime?.nextActionAt) {
      const remaining = Math.max(0, Math.ceil((runtime.nextActionAt - Date.now()) / 1000));
      runtimeLine =
        runtime.phase === 'long_pause'
          ? `Đang nghỉ giữa đợt — còn ${remaining} giây.`
          : `Chờ ${remaining} giây trước Người nhận tiếp theo...`;
    } else {
      runtimeLine = 'Đang xử lý...';
    }
  }

  const filterItems: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'Tất cả', count: detail.recipients.length },
    { key: 'sent', label: isFriendRequest ? 'Đã gửi lời mời' : 'Đã gửi', count: counts.sent },
  ];
  if (!isFriendRequest) {
    filterItems.push({ key: 'partial', label: 'Gửi một phần', count: counts.partial });
  }
  filterItems.push({ key: 'failed', label: 'Lỗi', count: counts.failed });
  if (isFriendRequest) {
    filterItems.push({ key: 'already_friend', label: 'Đã là bạn bè', count: counts.already_friend });
  } else {
    filterItems.push({ key: 'needs_friend', label: 'Cần kết bạn', count: counts.needs_friend });
  }
  filterItems.push(
    { key: 'waiting', label: 'Chờ / Chờ thử lại', count: counts.pending + counts.sending + counts.held },
    { key: 'skipped', label: 'Bỏ qua', count: counts.invalid + counts.duplicate },
  );

  const filtered = detail.recipients.filter((recipient) => matchesFilter(recipient.status, filter));

  const countChips: { status: RecipientStatus; label: string }[] = isFriendRequest
    ? [
      { status: 'sent', label: 'Đã gửi lời mời' },
      { status: 'failed', label: 'Lỗi' },
      { status: 'pending', label: 'Chờ gửi' },
      { status: 'held', label: 'Chờ thử lại' },
      { status: 'sending', label: 'Đang gửi' },
      { status: 'already_friend', label: 'Đã là bạn bè' },
      { status: 'invalid', label: 'Không hợp lệ' },
      { status: 'duplicate', label: 'Trùng' },
    ]
    : [
      { status: 'sent', label: 'Đã gửi' },
      { status: 'partial', label: 'Gửi một phần' },
      { status: 'failed', label: 'Lỗi' },
      { status: 'pending', label: 'Chờ gửi' },
      { status: 'held', label: 'Chờ thử lại' },
      { status: 'sending', label: 'Đang gửi' },
      { status: 'needs_friend', label: 'Cần kết bạn' },
      { status: 'invalid', label: 'Không hợp lệ' },
      { status: 'duplicate', label: 'Trùng' },
    ];

  return (
    <section className="card step-card report-card">
      <div className="report-head">
        <div>
          <div className="report-title-row">
            <h2>{statusTitle(detail.status, detail.kind)}</h2>
            {detail.status === 'running' && <span className="live-dot" aria-hidden="true" />}
            {detail.status === 'rate_limited' && <span className="badge badge-rate-limited">Giới hạn Zalo</span>}
          </div>
          <p className="muted small">
            Tạo lúc {formatDateTime(detail.createdAt)}
            {detail.startedAt ? ` · Bắt đầu ${formatDateTime(detail.startedAt)}` : ''}
            {detail.finishedAt ? ` · Kết thúc ${formatDateTime(detail.finishedAt)}` : ''}
          </p>
        </div>
        {!readOnly && (
          <div className="report-actions">
            {linkedBatchId && onOpenBatch && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onOpenBatch(linkedBatchId)}>
                {linkedBatchLabel}
              </button>
            )}
            {detail.recipients.length > 0 && (
              <a
                className="btn btn-secondary"
                href={`/api/batches/${encodeURIComponent(detail.id)}/export.xlsx`}
                download
              >
                Xuất Excel
              </a>
            )}
            {detail.status === 'running' && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void runAction(() => pauseBatch(detail.id))}
              >
                Tạm dừng
              </button>
            )}
            {detail.status === 'paused' && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void runAction(() => resumeBatch(detail.id))}
              >
                {busy ? 'Đang tiếp tục...' : 'Tiếp tục'}
              </button>
            )}
            {detail.status === 'rate_limited' && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || cooldownRemaining > 0}
                onClick={() => void runAction(() => resumeBatch(detail.id))}
              >
                {cooldownRemaining > 0 ? `Tiếp tục sau ${formatCountdown(cooldownRemaining)}` : 'Tiếp tục'}
              </button>
            )}
            {detail.status === 'completed' && onNewBatch && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={onNewBatch}>
                Tạo đợt gửi mới
              </button>
            )}
          </div>
        )}
        {readOnly && (onBackToHistory || (linkedBatchId && onOpenBatch)) && (
          <div className="report-actions">
            {linkedBatchId && onOpenBatch && (
              <button type="button" className="btn btn-secondary" onClick={() => onOpenBatch(linkedBatchId)}>
                {linkedBatchLabel}
              </button>
            )}
            {detail.recipients.length > 0 && (
              <a
                className="btn btn-secondary"
                href={`/api/batches/${encodeURIComponent(detail.id)}/export.xlsx`}
                download
              >
                Xuất Excel
              </a>
            )}
            {onBackToHistory && (
              <button type="button" className="btn btn-secondary" onClick={onBackToHistory}>
                Quay lại lịch sử
              </button>
            )}
          </div>
        )}
      </div>

      {actionError && <Notice kind="error">{actionError}</Notice>}
      {detail.error && (
        <Notice kind={detail.status === 'completed' ? 'info' : 'error'}>
          {detail.error}
          {detail.status === 'rate_limited' && cooldownRemaining > 0 && (
            <> Còn khoảng <strong>{formatCountdown(cooldownRemaining)}</strong> mới có thể tiếp tục.</>
          )}
        </Notice>
      )}
      {detail.status === 'paused' && detail.pauseReason === 'auth' && (
        <Notice kind="warning">
          Phiên Zalo đã mất hoặc hết hạn. Hãy đăng nhập lại (nếu chưa) rồi bấm <strong>Tiếp tục</strong>.
        </Notice>
      )}
      {detail.status === 'paused' && detail.pauseReason === 'user' && (
        <Notice kind="info">
          {isFriendRequest ? 'Đợt kết bạn' : 'Đợt gửi'} đang tạm dừng. Bấm Tiếp tục để gửi các Người nhận còn lại.
        </Notice>
      )}

      {runtimeLine && (
        <p className="runtime-line">
          <span className="live-dot" aria-hidden="true" /> {runtimeLine}
        </p>
      )}

      <div className="progress-block">
        <div className="progress-label">
          <span>
            Đã xử lý <strong>{processed}</strong> / {totalToProcess} Người nhận hợp lệ
          </span>
          <span>{percent}%</span>
        </div>
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div className="progress-fill" style={{ width: `${percent}%` }} />
        </div>
      </div>

      <div className="counts-grid">
        {countChips.map((chip) => (
          <div key={chip.status} className={`count-chip count-${chip.status}`}>
            <span className="count-value">{counts[chip.status]}</span>
            <span className="count-label">{chip.label}</span>
          </div>
        ))}
      </div>

      <div className="table-toolbar">
        <div className="filter-tabs" role="tablist" aria-label="Lọc Người nhận">
          {filterItems.map((item) => (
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
              <th>UID</th>
              <th>SĐT</th>
              <th>Trạng thái</th>
              <th>Ghi chú</th>
              {isFriendRequest && <th>Thao tác</th>}
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={isFriendRequest ? 7 : 6} className="empty-cell">
                  Không có Người nhận nào trong nhóm này.
                </td>
              </tr>
            ) : (
              filtered.map((recipient) => (
                <tr key={recipient.id}>
                  <td className="num">{recipient.rowIndex}</td>
                  <td>{recipient.displayName || '—'}</td>
                  <td className="mono">{recipient.resolvedUid || recipient.zaloUid || '—'}</td>
                  <td className="mono">{recipient.sdt || '—'}</td>
                  <td>
                    <StatusBadge status={recipient.status} kind={detail.kind} />
                  </td>
                  <td className="note-cell">
                    {recipient.error ??
                      (recipient.duplicateOf !== null ? `Trùng với dòng ${recipient.duplicateOf}` : '—')}
                    {recipient.status === 'needs_friend' && detail.friendBatchId
                      ? ' · Đã chuyển sang Đợt kết bạn'
                      : ''}
                  </td>
                  {isFriendRequest && (
                    <td>
                      {!readOnly &&
                        (recipient.status === 'pending' ||
                          recipient.status === 'failed' ||
                          recipient.status === 'held') ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-small"
                          disabled={busy || manualSendLocked}
                          onClick={() =>
                            void runAction(
                              () => sendFriendRequest(detail.id, recipient.id),
                              'Không gửi được lời mời kết bạn',
                            )
                          }
                        >
                          Kết bạn
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
