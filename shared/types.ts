export type UpdateStatus =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

export interface UpdateProgress {
  receivedBytes: number;
  totalBytes: number;
}

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  configured: boolean;
  canInstall: boolean;
  installDisabledReason: string | null;
  latestVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  progress: UpdateProgress | null;
  downloadedBytes: number | null;
  downloadMode: 'full' | 'patch' | null;
  signatureVerified: boolean;
  error: string | null;
  checkedAt: number | null;
}

export type RecipientStatus =
  | 'pending'
  | 'invalid'
  | 'duplicate'
  | 'sending'
  | 'sent'
  | 'partial'
  | 'failed'
  | 'held'
  | 'needs_friend'
  | 'already_friend';

export type BatchStatus = 'draft' | 'running' | 'paused' | 'rate_limited' | 'completed';

export type BatchKind = 'send' | 'friend_request';

export const FRIEND_REQUEST_GREETING_MAX_LENGTH = 150;

export interface AccountInfo {
  uid: string;
  name: string;
  avatar?: string | null;
}

export type QrStatus = 'idle' | 'waiting' | 'scanned' | 'expired' | 'declined' | 'error' | 'success';

export interface QrState {
  status: QrStatus;
  version: number;
  hasImage: boolean;
  scannedBy?: string | null;
  error?: string | null;
}

export interface SessionState {
  loggedIn: boolean;
  initializing: boolean;
  mock: boolean;
  account: AccountInfo | null;
  qr: QrState;
  error: string | null;
}

export interface BatchSettings {
  delayMinSec: number;
  delayMaxSec: number;
  pauseEvery: number;
  pauseMinSec: number;
}

export interface RecipientDTO {
  id: number;
  rowIndex: number;
  zaloUid: string | null;
  sdt: string | null;
  resolvedUid: string | null;
  displayName: string | null;
  rawData: Record<string, string>;
  status: RecipientStatus;
  error: string | null;
  identityError: string | null;
  renderError: string | null;
  sendError: string | null;
  renderedText: string | null;
  textSent: boolean;
  attachmentsSent: boolean;
  retryAttachment: boolean;
  duplicateOf: number | null;
  attempts: number;
}

export interface AttachmentInfo {
  id: string;
  name: string;
  size: number;
  kind: 'image' | 'gif' | 'video' | 'file';
  width: number | null;
  height: number | null;
}

export interface AttachmentValidation {
  ok: boolean;
  errors: string[];
}

export interface ImportInfo {
  fileName: string;
  totalRows: number;
  friendCount: number;
  syncedAt: number;
  importedAt: number;
}

export interface BatchRuntimeInfo {
  phase: 'sending' | 'delay' | 'long_pause' | 'idle';
  nextActionAt: number | null;
  currentRecipientId: number | null;
}

export type RecipientCounts = Record<RecipientStatus, number>;

export interface BatchSummary {
  id: string;
  status: BatchStatus;
  kind: BatchKind;
  sourceBatchId: string | null;
  friendBatchId: string | null;
  template: string;
  templateErrors: string[];
  settings: BatchSettings;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  cooldownUntil: number | null;
  pauseReason: string | null;
  error: string | null;
  importInfo: ImportInfo | null;
  counts: RecipientCounts;
  totalRecipients: number;
  sendableCount: number;
  processedCount: number;
  attachmentsCount: number;
  attachmentValidation: AttachmentValidation;
}

export interface PreviewItem {
  recipientId: number;
  displayName: string | null;
  renderedText: string;
  sdt: string | null;
  zaloUid: string | null;
}

export interface BatchDetail extends BatchSummary {
  columns: string[];
  recipients: RecipientDTO[];
  attachments: AttachmentInfo[];
  preview: PreviewItem[];
  runtime: BatchRuntimeInfo | null;
}

export interface HistoryItem {
  id: string;
  createdAt: number;
  finishedAt: number | null;
  status: BatchStatus;
  kind: BatchKind;
  counts: RecipientCounts;
  totalRecipients: number;
}

export interface SessionLimits {
  maxFile: number;
  maxSizeMb: number;
  restrictedExt: string[];
}

export interface AppStateResponse {
  session: SessionState;
  activeBatch: BatchSummary | null;
  history: HistoryItem[];
  minDelaySec: number;
  cooldownMs: number;
  limits: SessionLimits | null;
  update: UpdateState;
  appVersion: string;
}
