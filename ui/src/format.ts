import type { BatchDetail, BatchSettings } from '../../shared/types';

export function formatDateTime(at: number | null | undefined): string {
  if (!at) return '—';
  return new Date(at).toLocaleString('vi-VN', { hour12: false });
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds} giây`;
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes} phút`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
}

export function formatCountdown(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

export function estimateDurationSeconds(count: number, settings: BatchSettings): number {
  if (count <= 1) return 0;
  const averageDelay = (settings.delayMinSec + settings.delayMaxSec) / 2;
  const pauses = settings.pauseEvery > 0 ? Math.floor((count - 1) / settings.pauseEvery) : 0;
  const regularWaits = Math.max(0, count - 1 - pauses);
  return regularWaits * averageDelay + pauses * settings.pauseMinSec * 60;
}

export function estimateMessagesPerRecipient(detail: Pick<BatchDetail, 'attachments'>): number {
  if (detail.attachments.length === 0) return 1;
  if (detail.attachments.length === 1 && detail.attachments[0]?.kind === 'image') return 1;
  return 2;
}

export function kindLabel(kind: 'image' | 'gif' | 'video' | 'file'): string {
  if (kind === 'image') return 'Ảnh';
  if (kind === 'gif') return 'GIF';
  if (kind === 'video') return 'Video';
  return 'Tệp';
}
