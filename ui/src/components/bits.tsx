import type { ReactNode } from 'react';
import type { BatchKind, RecipientStatus } from '../../../shared/types';

export const RECIPIENT_STATUS_LABELS: Record<RecipientStatus, string> = {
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
  pending: 'Chờ gửi',
};

export function StatusBadge({ status, kind = 'send' }: { status: RecipientStatus; kind?: BatchKind }) {
  const label =
    kind === 'friend_request'
      ? (FRIEND_REQUEST_STATUS_LABELS[status] ?? RECIPIENT_STATUS_LABELS[status])
      : RECIPIENT_STATUS_LABELS[status];
  return <span className={`badge badge-${status}`}>{label}</span>;
}

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'error' | 'warning' | 'success';
  children: ReactNode;
}) {
  return <div className={`notice notice-${kind}`}>{children}</div>;
}
