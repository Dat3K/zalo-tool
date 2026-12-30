import * as XLSX from 'xlsx';
import type { BatchDetail, BatchKind, BatchStatus, RecipientStatus } from '../shared/types';
import { normalizeKey } from './keys';

const RECIPIENT_STATUS_LABELS: Record<RecipientStatus, string> = {
  pending: 'Chờ gửi',
  invalid: 'Không hợp lệ',
  duplicate: 'Trùng',
  sending: 'Đang gửi',
  sent: 'Đã gửi',
  partial: 'Gửi một phần',
  failed: 'Lỗi',
  held: 'Chờ thử lại',
  needs_friend: 'Cần kết bạn',
  already_friend: 'Đã là bạn bè',
};

const FRIEND_REQUEST_STATUS_LABELS: Partial<Record<RecipientStatus, string>> = {
  sent: 'Đã gửi lời mời',
};

const OVERVIEW_STATUSES: Record<BatchKind, RecipientStatus[]> = {
  send: ['sent', 'partial', 'failed', 'pending', 'held', 'sending', 'needs_friend', 'invalid', 'duplicate'],
  friend_request: ['sent', 'failed', 'pending', 'held', 'sending', 'already_friend', 'invalid', 'duplicate'],
};

// These columns already have dedicated report columns (UID, SĐT).
const IDENTITY_COLUMNS: Record<string, true> = { zalo_uid: true, sdt: true };

function statusLabel(status: RecipientStatus, kind: BatchKind): string {
  if (kind === 'friend_request') return FRIEND_REQUEST_STATUS_LABELS[status] ?? RECIPIENT_STATUS_LABELS[status];
  return RECIPIENT_STATUS_LABELS[status];
}

function batchStatusLabel(status: BatchStatus, kind: BatchKind): string {
  if (status === 'draft') return 'Bản nháp';
  if (status === 'running') return kind === 'friend_request' ? 'Đang gửi lời mời' : 'Đang gửi';
  if (status === 'paused') return 'Tạm dừng';
  if (status === 'rate_limited') return 'Tạm dừng do giới hạn Zalo';
  return 'Hoàn tất';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDateTime(at: number | null): string {
  if (at === null) return '';
  const date = new Date(at);
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function fitColumns(rows: (string | number)[][]): XLSX.ColInfo[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((value, index) => {
      let longest = 0;
      for (const line of String(value).split(/\r?\n/)) longest = Math.max(longest, [...line].length);
      widths[index] = Math.max(widths[index] ?? 0, longest);
    });
  }
  return widths.map((width) => ({ wch: Math.max(10, Math.min(50, width + 2)) }));
}

export function reportFileName(kind: BatchKind, now: number = Date.now()): string {
  const date = new Date(now);
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`;
  return `${kind === 'friend_request' ? 'bao-cao-ket-ban' : 'bao-cao-gui'}-${stamp}.xlsx`;
}

export function buildBatchReportXlsx(detail: BatchDetail, now: number = Date.now()): Uint8Array {
  const isFriendRequest = detail.kind === 'friend_request';

  const overview: (string | number)[][] = [
    ['Loại đợt', isFriendRequest ? 'Kết bạn' : 'Gửi tin'],
    ['Trạng thái đợt', batchStatusLabel(detail.status, detail.kind)],
    ['Tạo lúc', formatDateTime(detail.createdAt)],
    ['Bắt đầu', formatDateTime(detail.startedAt)],
    ['Kết thúc', formatDateTime(detail.finishedAt)],
  ];
  if (detail.importInfo) overview.push(['File danh sách', detail.importInfo.fileName]);
  overview.push([isFriendRequest ? 'Lời chào kết bạn' : 'Mẫu tin', detail.template]);
  if (detail.attachments.length > 0) {
    overview.push(['Tệp đính kèm', detail.attachments.map((attachment) => attachment.name).join(', ')]);
  }
  overview.push(
    ['Tổng Người nhận', detail.totalRecipients],
    ['Người nhận hợp lệ (sẽ gửi)', detail.sendableCount],
    ['Đã xử lý', detail.processedCount],
  );
  for (const status of OVERVIEW_STATUSES[detail.kind]) {
    overview.push([statusLabel(status, detail.kind), detail.counts[status]]);
  }
  overview.push(['Xuất lúc', formatDateTime(now)]);

  const baseHeaders = ['Dòng', 'Người nhận', 'UID', 'SĐT', 'Trạng thái', 'Ghi chú'];
  if (isFriendRequest) baseHeaders.push('Lời chào kết bạn', 'Số lần thử');
  else baseHeaders.push('Nội dung gửi', 'Đã gửi nội dung', 'Đã gửi tệp', 'Số lần thử');

  const usedHeaders = new Set(baseHeaders.map((header) => header.toLowerCase()));
  const rawColumns: { key: string; header: string }[] = [];
  for (const column of detail.columns) {
    if (IDENTITY_COLUMNS[normalizeKey(column)]) continue;
    let header = column;
    while (usedHeaders.has(header.toLowerCase())) header = `${header} (file gốc)`;
    usedHeaders.add(header.toLowerCase());
    rawColumns.push({ key: column, header });
  }

  const headers = [...baseHeaders, ...rawColumns.map((column) => column.header)];
  const rows: (string | number)[][] = [headers];
  for (const recipient of detail.recipients) {
    const notes: string[] = [];
    if (recipient.error) notes.push(recipient.error);
    if (recipient.duplicateOf !== null) notes.push(`Trùng với dòng ${recipient.duplicateOf}`);
    if (recipient.status === 'needs_friend' && detail.friendBatchId) notes.push('Đã chuyển sang Đợt kết bạn');
    const row: (string | number)[] = [
      recipient.rowIndex,
      recipient.displayName ?? '',
      recipient.resolvedUid || recipient.zaloUid || '',
      recipient.sdt ?? '',
      statusLabel(recipient.status, detail.kind),
      notes.join(' · '),
    ];
    if (isFriendRequest) {
      row.push(recipient.renderedText ?? '', recipient.attempts);
    } else {
      row.push(
        recipient.renderedText ?? '',
        recipient.textSent ? 'Có' : 'Không',
        recipient.attachmentsSent ? 'Có' : 'Không',
        recipient.attempts,
      );
    }
    for (const column of rawColumns) row.push(recipient.rawData[column.key] ?? '');
    rows.push(row);
  }

  const overviewSheet = XLSX.utils.aoa_to_sheet(overview);
  overviewSheet['!cols'] = fitColumns(overview);

  const detailSheet = XLSX.utils.aoa_to_sheet(rows);
  detailSheet['!cols'] = fitColumns(rows);
  if (detailSheet['!ref']) detailSheet['!autofilter'] = { ref: detailSheet['!ref'] };

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, overviewSheet, 'Tổng quan');
  XLSX.utils.book_append_sheet(workbook, detailSheet, 'Chi tiết');
  const output: ArrayBuffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
  return new Uint8Array(output);
}
