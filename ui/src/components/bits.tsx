import type { ReactNode } from 'react';
import type { RecipientStatus } from '../../../shared/types';

export const RECIPIENT_STATUS_LABELS: Record<RecipientStatus, string> = {
  pending: 'Chờ gửi',
  invalid: 'Không hợp lệ',
  duplicate: 'Trùng',
  sending: 'Đang gửi',
  sent: 'Đã gửi',
  partial: 'Gửi một phần',
  failed: 'Lỗi',
  held: 'Chờ thử lại',
};

export function StatusBadge({ status }: { status: RecipientStatus }) {
  return <span className={`badge badge-${status}`}>{RECIPIENT_STATUS_LABELS[status]}</span>;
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
