import { Database } from 'bun:sqlite';
import type {
  BatchKind,
  BatchSettings,
  BatchStatus,
  ImportInfo,
  RecipientCounts,
  RecipientStatus,
} from '../shared/types';
import { DEFAULT_BATCH_SETTINGS } from './defaults';
import { emptyRecipientCounts } from './counts';

export interface BatchRow {
  id: string;
  status: BatchStatus;
  kind: BatchKind;
  sourceBatchId: string | null;
  template: string;
  templateErrors: string[];
  settings: BatchSettings;
  columns: string[];
  importInfo: ImportInfo | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  cooldownUntil: number | null;
  pauseReason: string | null;
  error: string | null;
}

export interface RecipientRow {
  id: number;
  batchId: string;
  rowIndex: number;
  zaloUid: string;
  sdt: string;
  resolvedUid: string | null;
  displayName: string | null;
  rawData: Record<string, string>;
  identityError: string | null;
  renderError: string | null;
  renderedText: string | null;
  status: RecipientStatus;
  duplicateOf: number | null;
  error: string | null;
  textSent: boolean;
  attachmentsSent: boolean;
  retryAttachment: boolean;
  attempts: number;
  deferredAt: number | null;
  deferCount: number;
  updatedAt: number;
}

export interface AttachmentRow {
  id: string;
  batchId: string;
  name: string;
  storedRelPath: string;
  size: number;
  kind: 'image' | 'gif' | 'video' | 'file';
  width: number | null;
  height: number | null;
  createdAt: number;
}

export interface NewRecipient {
  rowIndex: number;
  zaloUid: string;
  sdt: string;
  resolvedUid: string | null;
  displayName: string | null;
  rawData: Record<string, string>;
  identityError: string | null;
  renderError?: string | null;
  renderedText?: string | null;
  status: RecipientStatus;
  duplicateOf: number | null;
}

export interface BatchPatch {
  status?: BatchStatus;
  template?: string;
  templateErrors?: string[];
  settings?: BatchSettings;
  columns?: string[];
  importInfo?: ImportInfo | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  cooldownUntil?: number | null;
  pauseReason?: string | null;
  error?: string | null;
}

export interface RecipientPatch {
  resolvedUid?: string | null;
  displayName?: string | null;
  rawData?: Record<string, string>;
  identityError?: string | null;
  renderError?: string | null;
  renderedText?: string | null;
  status?: RecipientStatus;
  duplicateOf?: number | null;
  error?: string | null;
  textSent?: boolean;
  attachmentsSent?: boolean;
  retryAttachment?: boolean;
  attempts?: number;
  deferredAt?: number | null;
  deferCount?: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'send',
  source_batch_id TEXT,
  template TEXT NOT NULL DEFAULT '',
  template_errors_json TEXT NOT NULL DEFAULT '[]',
  settings_json TEXT NOT NULL,
  columns_json TEXT NOT NULL DEFAULT '[]',
  import_info_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  cooldown_until INTEGER,
  pause_reason TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  row_index INTEGER NOT NULL,
  zalo_uid TEXT NOT NULL DEFAULT '',
  sdt TEXT NOT NULL DEFAULT '',
  resolved_uid TEXT,
  display_name TEXT,
  raw_json TEXT NOT NULL,
  identity_error TEXT,
  render_error TEXT,
  rendered_text TEXT,
  status TEXT NOT NULL,
  duplicate_of INTEGER,
  error TEXT,
  text_sent INTEGER NOT NULL DEFAULT 0,
  attachments_sent INTEGER NOT NULL DEFAULT 0,
  retry_attachment INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  deferred_at INTEGER,
  defer_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recipients_batch_row ON recipients(batch_id, row_index);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  stored_rel_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_batch ON attachments(batch_id, created_at);
`;

interface BatchDbRow {
  id: string;
  status: string;
  kind: string;
  source_batch_id: string | null;
  template: string;
  template_errors_json: string;
  settings_json: string;
  columns_json: string;
  import_info_json: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  finished_at: number | null;
  cooldown_until: number | null;
  pause_reason: string | null;
  error: string | null;
}

interface RecipientDbRow {
  id: number;
  batch_id: string;
  row_index: number;
  zalo_uid: string;
  sdt: string;
  resolved_uid: string | null;
  display_name: string | null;
  raw_json: string;
  identity_error: string | null;
  render_error: string | null;
  rendered_text: string | null;
  status: string;
  duplicate_of: number | null;
  error: string | null;
  text_sent: number;
  attachments_sent: number;
  retry_attachment: number;
  attempts: number;
  deferred_at: number | null;
  defer_count: number;
  updated_at: number;
}

interface AttachmentDbRow {
  id: string;
  batch_id: string;
  name: string;
  stored_rel_path: string;
  size: number;
  kind: string;
  width: number | null;
  height: number | null;
  created_at: number;
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function mapBatch(row: BatchDbRow): BatchRow {
  const settings = parseJson<BatchSettings>(row.settings_json, DEFAULT_BATCH_SETTINGS);
  return {
    id: row.id,
    status: row.status as BatchStatus,
    kind: row.kind === 'friend_request' ? 'friend_request' : 'send',
    sourceBatchId: row.source_batch_id ?? null,
    template: row.template,
    templateErrors: parseJson<string[]>(row.template_errors_json, []),
    settings: {
      delayMinSec: Number(settings.delayMinSec),
      delayMaxSec: Number(settings.delayMaxSec),
      pauseEvery: Number(settings.pauseEvery),
      pauseMinSec: Number(settings.pauseMinSec),
    },
    columns: parseJson<string[]>(row.columns_json, []),
    importInfo: parseJson<ImportInfo | null>(row.import_info_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    cooldownUntil: row.cooldown_until,
    pauseReason: row.pause_reason,
    error: row.error,
  };
}

function mapRecipient(row: RecipientDbRow): RecipientRow {
  return {
    id: row.id,
    batchId: row.batch_id,
    rowIndex: row.row_index,
    zaloUid: row.zalo_uid,
    sdt: row.sdt,
    resolvedUid: row.resolved_uid,
    displayName: row.display_name,
    rawData: parseJson<Record<string, string>>(row.raw_json, {}),
    identityError: row.identity_error,
    renderError: row.render_error,
    renderedText: row.rendered_text,
    status: row.status as RecipientStatus,
    duplicateOf: row.duplicate_of,
    error: row.error,
    textSent: row.text_sent === 1,
    attachmentsSent: row.attachments_sent === 1,
    retryAttachment: row.retry_attachment === 1,
    attempts: row.attempts,
    deferredAt: row.deferred_at,
    deferCount: row.defer_count,
    updatedAt: row.updated_at,
  };
}

function mapAttachment(row: AttachmentDbRow): AttachmentRow {
  return {
    id: row.id,
    batchId: row.batch_id,
    name: row.name,
    storedRelPath: row.stored_rel_path,
    size: row.size,
    kind: row.kind as AttachmentRow['kind'],
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
  };
}

type SqlValue = string | number | null;

export class Store {
  private db: Database;

  constructor(filePath: string) {
    this.db = new Database(filePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
    this.migrate();
  }

  private migrate(): void {
    const columns = this.db
      .query<{ name: string }, []>("PRAGMA table_info('batches')")
      .all()
      .map((row) => row.name);
    if (!columns.includes('kind')) {
      this.db.exec("ALTER TABLE batches ADD COLUMN kind TEXT NOT NULL DEFAULT 'send'");
    }
    if (!columns.includes('source_batch_id')) {
      this.db.exec('ALTER TABLE batches ADD COLUMN source_batch_id TEXT');
    }
    this.db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_source_friend ON batches(source_batch_id) WHERE source_batch_id IS NOT NULL',
    );
    const recipientColumns = this.db
      .query<{ name: string }, []>("PRAGMA table_info('recipients')")
      .all()
      .map((row) => row.name);
    if (!recipientColumns.includes('deferred_at')) {
      this.db.exec('ALTER TABLE recipients ADD COLUMN deferred_at INTEGER');
    }
    if (!recipientColumns.includes('defer_count')) {
      this.db.exec('ALTER TABLE recipients ADD COLUMN defer_count INTEGER NOT NULL DEFAULT 0');
    }
  }

  close(): void {
    this.db.close();
  }

  createBatch(
    id: string,
    now: number,
    settings: BatchSettings = DEFAULT_BATCH_SETTINGS,
    kind: BatchKind = 'send',
    sourceBatchId: string | null = null,
  ): BatchRow {
    this.db
      .query(
        `INSERT INTO batches (id, status, kind, template, template_errors_json, settings_json, columns_json, source_batch_id, created_at, updated_at)
         VALUES (?, 'draft', ?, '', '[]', ?, '[]', ?, ?, ?)`,
      )
      .run(id, kind, JSON.stringify(settings), sourceBatchId, now, now);
    const row = this.getBatch(id);
    if (!row) throw new Error('Không tạo được Đợt gửi');
    return row;
  }

  getFriendBatch(sourceBatchId: string): BatchRow | null {
    const row = this.db
      .query<BatchDbRow, [string]>(
        'SELECT * FROM batches WHERE source_batch_id = ? ORDER BY created_at ASC LIMIT 1',
      )
      .get(sourceBatchId);
    return row ? mapBatch(row) : null;
  }

  getBatch(id: string): BatchRow | null {
    const row = this.db.query<BatchDbRow, [string]>('SELECT * FROM batches WHERE id = ?').get(id);
    return row ? mapBatch(row) : null;
  }

  getActiveBatch(): BatchRow | null {
    const row = this.db
      .query<BatchDbRow, []>(
        `SELECT * FROM batches WHERE status IN ('draft','running','paused','rate_limited')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get();
    return row ? mapBatch(row) : null;
  }

  listCompletedBatches(limit = 50): BatchRow[] {
    return this.db
      .query<BatchDbRow, [number]>(
        `SELECT * FROM batches WHERE status = 'completed'
         ORDER BY COALESCE(finished_at, updated_at) DESC LIMIT ?`,
      )
      .all(limit)
      .map(mapBatch);
  }

  updateBatch(id: string, patch: BatchPatch, now: number): void {
    const columns: Record<string, SqlValue> = { updated_at: now };
    if (patch.status !== undefined) columns.status = patch.status;
    if (patch.template !== undefined) columns.template = patch.template;
    if (patch.templateErrors !== undefined) columns.template_errors_json = JSON.stringify(patch.templateErrors);
    if (patch.settings !== undefined) columns.settings_json = JSON.stringify(patch.settings);
    if (patch.columns !== undefined) columns.columns_json = JSON.stringify(patch.columns);
    if (patch.importInfo !== undefined) columns.import_info_json = patch.importInfo ? JSON.stringify(patch.importInfo) : null;
    if (patch.startedAt !== undefined) columns.started_at = patch.startedAt;
    if (patch.finishedAt !== undefined) columns.finished_at = patch.finishedAt;
    if (patch.cooldownUntil !== undefined) columns.cooldown_until = patch.cooldownUntil;
    if (patch.pauseReason !== undefined) columns.pause_reason = patch.pauseReason;
    if (patch.error !== undefined) columns.error = patch.error;

    const keys = Object.keys(columns);
    const sql = `UPDATE batches SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`;
    const values = keys.map((key) => columns[key] ?? null);
    this.db.query(sql).run(...values, id);
  }

  replaceRecipients(batchId: string, recipients: NewRecipient[], now: number): void {
    const stmt = this.db.prepare(
      `INSERT INTO recipients
       (batch_id, row_index, zalo_uid, sdt, resolved_uid, display_name, raw_json, identity_error, render_error, rendered_text, status, duplicate_of, error, text_sent, attachments_sent, retry_attachment, attempts, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
    );
    try {
      this.db.transaction(() => {
        this.db.query('DELETE FROM recipients WHERE batch_id = ?').run(batchId);
        for (const item of recipients) {
          stmt.run(
            batchId,
            item.rowIndex,
            item.zaloUid,
            item.sdt,
            item.resolvedUid,
            item.displayName,
            JSON.stringify(item.rawData),
            item.identityError,
            item.renderError ?? null,
            item.renderedText ?? null,
            item.status,
            item.duplicateOf,
            null,
            now,
          );
        }
      })();
    } finally {
      stmt.finalize();
    }
  }

  listRecipients(batchId: string): RecipientRow[] {
    return this.db
      .query<RecipientDbRow, [string]>('SELECT * FROM recipients WHERE batch_id = ? ORDER BY row_index ASC, id ASC')
      .all(batchId)
      .map(mapRecipient);
  }

  getRecipient(id: number): RecipientRow | null {
    const row = this.db.query<RecipientDbRow, [number]>('SELECT * FROM recipients WHERE id = ?').get(id);
    return row ? mapRecipient(row) : null;
  }

  findNextEligibleRecipient(batchId: string): RecipientRow | null {
    const row = this.db
      .query<RecipientDbRow, [string]>(
        `SELECT * FROM recipients
         WHERE batch_id = ? AND (status IN ('pending','held') OR (status = 'partial' AND retry_attachment = 1))
         ORDER BY CASE WHEN deferred_at IS NULL THEN 0 ELSE 1 END ASC,
                  CASE WHEN deferred_at IS NULL THEN row_index ELSE deferred_at END ASC,
                  row_index ASC, id ASC
         LIMIT 1`,
      )
      .get(batchId);
    return row ? mapRecipient(row) : null;
  }

  updateRecipient(id: number, patch: RecipientPatch, now: number): void {
    const columns: Record<string, SqlValue> = { updated_at: now };
    if (patch.resolvedUid !== undefined) columns.resolved_uid = patch.resolvedUid;
    if (patch.displayName !== undefined) columns.display_name = patch.displayName;
    if (patch.rawData !== undefined) columns.raw_json = JSON.stringify(patch.rawData);
    if (patch.identityError !== undefined) columns.identity_error = patch.identityError;
    if (patch.renderError !== undefined) columns.render_error = patch.renderError;
    if (patch.renderedText !== undefined) columns.rendered_text = patch.renderedText;
    if (patch.status !== undefined) columns.status = patch.status;
    if (patch.duplicateOf !== undefined) columns.duplicate_of = patch.duplicateOf;
    if (patch.error !== undefined) columns.error = patch.error;
    if (patch.textSent !== undefined) columns.text_sent = patch.textSent ? 1 : 0;
    if (patch.attachmentsSent !== undefined) columns.attachments_sent = patch.attachmentsSent ? 1 : 0;
    if (patch.retryAttachment !== undefined) columns.retry_attachment = patch.retryAttachment ? 1 : 0;
    if (patch.attempts !== undefined) columns.attempts = patch.attempts;
    if (patch.deferredAt !== undefined) columns.deferred_at = patch.deferredAt;
    if (patch.deferCount !== undefined) columns.defer_count = patch.deferCount;

    const keys = Object.keys(columns);
    const sql = `UPDATE recipients SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`;
    const values = keys.map((key) => columns[key] ?? null);
    this.db.query(sql).run(...values, id);
  }

  countRecipientsByStatus(batchId: string): RecipientCounts {
    const counts = emptyRecipientCounts();
    const rows = this.db
      .query<{ status: string; n: number }, [string]>(
        'SELECT status, COUNT(*) AS n FROM recipients WHERE batch_id = ? GROUP BY status',
      )
      .all(batchId);
    for (const row of rows) {
      if (row.status in counts) counts[row.status as RecipientStatus] = row.n;
    }
    return counts;
  }

  addAttachment(row: AttachmentRow): void {
    this.db
      .query(
        `INSERT INTO attachments (id, batch_id, name, stored_rel_path, size, kind, width, height, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.batchId,
        row.name,
        row.storedRelPath,
        row.size,
        row.kind,
        row.width,
        row.height,
        row.createdAt,
      );
  }

  listAttachments(batchId: string): AttachmentRow[] {
    return this.db
      .query<AttachmentDbRow, [string]>('SELECT * FROM attachments WHERE batch_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(batchId)
      .map(mapAttachment);
  }

  getAttachment(batchId: string, id: string): AttachmentRow | null {
    const row = this.db
      .query<AttachmentDbRow, [string, string]>('SELECT * FROM attachments WHERE batch_id = ? AND id = ?')
      .get(batchId, id);
    return row ? mapAttachment(row) : null;
  }

  deleteAttachment(batchId: string, id: string): void {
    this.db.query('DELETE FROM attachments WHERE batch_id = ? AND id = ?').run(batchId, id);
  }

  resetSendingRecipients(now: number, batchId?: string): void {
    const sql = `UPDATE recipients
       SET status = CASE
             WHEN text_sent = 1 AND attachments_sent = 1 THEN 'sent'
             WHEN text_sent = 1 THEN 'partial'
             ELSE 'held'
           END,
           retry_attachment = CASE
             WHEN text_sent = 1 AND attachments_sent = 0 THEN 1
             ELSE retry_attachment
           END,
           error = CASE
             WHEN text_sent = 1 AND attachments_sent = 1 THEN NULL
             WHEN text_sent = 0 THEN 'Ứng dụng đã dừng khi đang gửi — sẽ thử lại khi tiếp tục'
             WHEN attachments_sent = 0 THEN 'Đã gửi nội dung, còn thiếu tệp — sẽ gửi tiếp khi tiếp tục'
             ELSE error
           END,
           updated_at = ?
       WHERE status = 'sending'${batchId ? ' AND batch_id = ?' : ''}`;
    if (batchId) this.db.query(sql).run(now, batchId);
    else this.db.query(sql).run(now);
  }

  recoverInterrupted(now: number): void {
    this.resetSendingRecipients(now);
    this.db
      .query(
        `UPDATE batches
         SET status = 'paused',
             pause_reason = 'interrupted',
             cooldown_until = NULL,
             error = 'Ứng dụng đã dừng giữa chừng — bấm "Tiếp tục" để gửi tiếp.',
             updated_at = ?
         WHERE status = 'running'`,
      )
      .run(now);
  }
}
