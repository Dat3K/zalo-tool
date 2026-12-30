import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FRIEND_REQUEST_GREETING_MAX_LENGTH } from '../shared/types';
import type {
  AttachmentValidation,
  BatchDetail,
  BatchRuntimeInfo,
  BatchSettings,
  BatchSummary,
  HistoryItem,
  ImportInfo,
  PreviewItem,
  RecipientCounts,
  RecipientDTO,
  RecipientStatus,
  SessionLimits,
} from '../shared/types';
import { AppError } from './appError';
import type { AuthManager } from './auth';
import type { AttachmentRow, BatchRow, NewRecipient, RecipientRow } from './db';
import { Store } from './db';
import {
  DEFAULT_BATCH_SETTINGS,
  DEFAULT_COOLDOWN_MS,
  MAX_ATTACHMENT_BYTES,
  RATE_LIMIT_CONSECUTIVE_LIMIT,
  RATE_LIMIT_MAX_RETRIES,
  RATE_LIMIT_RETRY_DELAY_MS,
} from './defaults';
import { classifySendError, errorCode, formatSendError } from './errors';
import type { SendErrorKind } from './errors';
import { findIdentityColumns, resolveRecipients } from './friends';
import type { FriendSyncResult } from './friends';
import type { AccountGateway } from './gateway';
import { parseImageDimensions } from './imageMetadata';
import { parseSheetBuffer, SheetError } from './sheet';
import { checkTemplate, renderParsedTemplate } from './template';

export type BatchAuth = Pick<AuthManager, 'getGateway' | 'getSharefileLimits' | 'getFriends' | 'findUserByPhone'>;

export interface BatchServiceOptions {
  store: Store;
  dataDir: string;
  auth: BatchAuth;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  rng?: () => number;
  cooldownMs?: number;
  minDelaySec?: number;
}

type SendOutcome =
  | { type: 'done' }
  | { type: 'rate_limited'; message: string }
  | { type: 'auth'; message: string };

type StageResult<T> = { ok: true; value: T } | { ok: false; kind: SendErrorKind; error: unknown };
type FailureStage = 'text' | 'caption' | 'attachments';

function sleepFor(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function parseSettingsInput(input: unknown, minDelaySec: number): BatchSettings {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new AppError(400, 'Cài đặt gửi không hợp lệ.');
  }
  const values: Record<string, unknown> = {};
  Object.assign(values, input);
  const readInt = (key: keyof BatchSettings, label: string): number => {
    const value = values[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new AppError(400, `${label} phải là số nguyên.`);
    }
    return value;
  };
  const delayMinSec = readInt('delayMinSec', 'Delay tối thiểu');
  const delayMaxSec = readInt('delayMaxSec', 'Delay tối đa');
  const pauseEvery = readInt('pauseEvery', 'Số người trước khi nghỉ');
  const pauseMinSec = readInt('pauseMinSec', 'Thời gian nghỉ (phút)');
  if (delayMinSec < minDelaySec) throw new AppError(400, `Delay tối thiểu phải từ ${minDelaySec} giây trở lên.`);
  if (delayMaxSec < delayMinSec) throw new AppError(400, 'Delay tối đa phải lớn hơn hoặc bằng delay tối thiểu.');
  if (delayMaxSec > 86400) throw new AppError(400, 'Delay tối đa quá lớn.');
  if (pauseEvery < 1) throw new AppError(400, 'Số người trước khi nghỉ phải từ 1 trở lên.');
  if (pauseMinSec < 0) throw new AppError(400, 'Thời gian nghỉ không được âm.');
  return { delayMinSec, delayMaxSec, pauseEvery, pauseMinSec };
}

function attachmentKind(ext: string): AttachmentRow['kind'] {
  if (ext === 'gif') return 'gif';
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp') return 'image';
  if (ext === 'mp4') return 'video';
  return 'file';
}

function isExtensionRestricted(ext: string, limits: SessionLimits): boolean {
  const normalized = ext.toLowerCase().replace(/^\./, '');
  return limits.restrictedExt.some((item) => item.toLowerCase().replace(/^\./, '') === normalized);
}

function safeBaseName(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, '/')).trim();
  if (!base) return 'tep';
  if (base.length <= 120) return base;
  const ext = path.extname(base);
  const stem = base.slice(0, Math.max(1, 120 - ext.length));
  return `${stem}${ext}`;
}

export class BatchService {
  readonly minDelaySec: number;
  readonly cooldownMs: number;
  private readonly store: Store;
  private readonly dataDir: string;
  private readonly auth: BatchAuth;
  private readonly now: () => number;
  private readonly injectedSleep: ((ms: number) => Promise<void>) | null;
  private readonly rng: () => number;
  private readonly runtimes = new Map<string, BatchRuntimeInfo>();
  private readonly rateLimitStreaks = new Map<string, Set<number>>();
  private readonly pauseRequests = new Set<string>();
  private readonly running = new Set<string>();
  private readonly loopPromises = new Map<string, Promise<void>>();

  constructor(options: BatchServiceOptions) {
    this.store = options.store;
    this.dataDir = options.dataDir;
    this.auth = options.auth;
    this.now = options.now ?? Date.now;
    this.injectedSleep = options.sleep ?? null;
    this.rng = options.rng ?? Math.random;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.minDelaySec = options.minDelaySec ?? 10;
  }

  recoverOnStartup(): void {
    this.store.recoverInterrupted(this.now());
  }

  getActiveSummary(): BatchSummary | null {
    const batch = this.store.getActiveBatch();
    if (!batch) return null;
    const attachments = this.store.listAttachments(batch.id);
    const counts = this.store.countRecipientsByStatus(batch.id);
    return this.buildSummary(batch, counts, attachments, this.validateAttachments(attachments, this.auth.getSharefileLimits()));
  }

  listHistory(): HistoryItem[] {
    return this.store.listCompletedBatches(50).map((batch) => {
      const counts = this.store.countRecipientsByStatus(batch.id);
      return {
        id: batch.id,
        createdAt: batch.createdAt,
        finishedAt: batch.finishedAt,
        status: batch.status,
        kind: batch.kind,
        counts,
        totalRecipients: Object.values(counts).reduce((sum, value) => sum + value, 0),
      };
    });
  }

  createOrGetActiveBatch(): BatchDetail {
    const active = this.store.getActiveBatch();
    if (active) return this.getBatchDetail(active.id);
    const created = this.store.createBatch(randomUUID(), this.now(), DEFAULT_BATCH_SETTINGS);
    return this.getBatchDetail(created.id);
  }

  getBatchDetail(batchId: string): BatchDetail {
    const batch = this.requireBatch(batchId);
    const recipients = this.store.listRecipients(batchId);
    const attachments = this.store.listAttachments(batchId);
    const counts = this.store.countRecipientsByStatus(batchId);
    const attachmentValidation = this.validateAttachments(attachments, this.auth.getSharefileLimits());
    const summary = this.buildSummary(batch, counts, attachments, attachmentValidation);

    const recipientDtos: RecipientDTO[] = recipients.map((recipient) => ({
      id: recipient.id,
      rowIndex: recipient.rowIndex,
      zaloUid: recipient.zaloUid || null,
      sdt: recipient.sdt || null,
      resolvedUid: recipient.resolvedUid,
      displayName: recipient.displayName,
      rawData: recipient.rawData,
      status: recipient.status,
      error: recipient.identityError ?? recipient.renderError ?? recipient.error ?? null,
      identityError: recipient.identityError,
      renderError: recipient.renderError,
      sendError: recipient.error,
      renderedText: recipient.renderedText,
      textSent: recipient.textSent,
      attachmentsSent: recipient.attachmentsSent,
      retryAttachment: recipient.retryAttachment,
      duplicateOf: recipient.duplicateOf,
      attempts: recipient.attempts,
    }));

    const preview: PreviewItem[] = recipients
      .filter((recipient) => recipient.identityError === null && recipient.duplicateOf === null && recipient.renderedText !== null)
      .slice(0, 5)
      .map((recipient) => ({
        recipientId: recipient.id,
        displayName: recipient.displayName,
        renderedText: recipient.renderedText ?? '',
        sdt: recipient.sdt || null,
        zaloUid: recipient.zaloUid || null,
      }));

    const runtime = this.runtimes.get(batchId);
    return {
      ...summary,
      columns: batch.columns,
      recipients: recipientDtos,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        size: attachment.size,
        kind: attachment.kind,
        width: attachment.width,
        height: attachment.height,
      })),
      preview,
      runtime: runtime ? { ...runtime } : null,
    };
  }

  async importFile(batchId: string, fileName: string, buffer: Uint8Array): Promise<BatchDetail> {
    const batch = this.requireBatch(batchId);
    if (batch.kind !== 'send') throw new AppError(409, 'Đợt kết bạn không nhận file danh sách.');
    if (batch.status !== 'draft') throw new AppError(409, 'Đợt gửi đã bắt đầu, không thể thay đổi danh sách.');
    if (!this.auth.getGateway()) throw new AppError(401, 'Chưa đăng nhập Zalo. Hãy đăng nhập bằng mã QR trước.');

    let sheet;
    try {
      sheet = parseSheetBuffer(fileName, buffer);
    } catch (err) {
      if (err instanceof SheetError) throw new AppError(400, err.message);
      throw err;
    }

    const { uidColumn, phoneColumn } = findIdentityColumns(sheet.headers);
    if (!uidColumn && !phoneColumn) throw new AppError(400, 'File phải có cột zalo_uid hoặc sdt.');

    let friendsResult: FriendSyncResult;
    try {
      friendsResult = await this.auth.getFriends();
    } catch (err) {
      throw new AppError(502, `Không tải được danh sách bạn bè Zalo: ${formatSendError(err)}`);
    }

    const resolved = await resolveRecipients(sheet.rows, sheet.headers, friendsResult.friends, {
      findUser: async (phone) => {
        try {
          return await this.auth.findUserByPhone(phone);
        } catch (err) {
          throw new AppError(502, `Không tra cứu được số điện thoại "${phone}": ${formatSendError(err)}`);
        }
      },
    });
    const newRecipients: NewRecipient[] = resolved.map((row) => {
      const status: RecipientStatus = row.identityError ? 'invalid' : row.duplicateOf !== null ? 'duplicate' : 'pending';
      return {
        rowIndex: row.rowIndex,
        zaloUid: row.zaloUid,
        sdt: row.sdt,
        resolvedUid: row.resolvedUid,
        displayName: row.displayName,
        rawData: row.rawData,
        identityError: row.identityError,
        status,
        duplicateOf: row.duplicateOf,
      };
    });

    const now = this.now();
    const importInfo: ImportInfo = {
      fileName: path.basename(fileName),
      totalRows: sheet.rows.length,
      friendCount: friendsResult.friends.length,
      syncedAt: friendsResult.syncedAt,
      importedAt: now,
    };
    this.store.replaceRecipients(batchId, newRecipients, now);
    this.store.updateBatch(batchId, { columns: sheet.headers, importInfo }, now);
    if (batch.template.trim() !== '') this.recomputeTemplate(batchId);
    return this.getBatchDetail(batchId);
  }

  setTemplate(batchId: string, template: string): BatchDetail {
    const batch = this.requireBatch(batchId);
    if (batch.status !== 'draft') {
      throw new AppError(
        409,
        batch.kind === 'friend_request'
          ? 'Đợt kết bạn đã bắt đầu, không thể sửa Lời chào kết bạn.'
          : 'Đợt gửi đã bắt đầu, không thể sửa Mẫu tin.',
      );
    }
    this.store.updateBatch(batchId, { template }, this.now());
    this.recomputeTemplate(batchId);
    return this.getBatchDetail(batchId);
  }

  updateSettings(batchId: string, input: unknown): BatchDetail {
    const batch = this.requireBatch(batchId);
    if (batch.status === 'running') {
      throw new AppError(409, 'Không thể đổi cài đặt khi đang gửi. Hãy tạm dừng trước.');
    }
    if (batch.status === 'completed') {
      throw new AppError(409, 'Đợt gửi đã hoàn tất, không thể đổi cài đặt.');
    }
    const settings = parseSettingsInput(input, this.minDelaySec);
    this.store.updateBatch(batchId, { settings }, this.now());
    return this.getBatchDetail(batchId);
  }

  addAttachments(batchId: string, files: { name: string; buffer: Uint8Array }[]): BatchDetail {
    const batch = this.requireBatch(batchId);
    if (batch.kind === 'friend_request') throw new AppError(409, 'Đợt kết bạn không hỗ trợ tệp đính kèm.');
    if (batch.status !== 'draft') throw new AppError(409, 'Đợt gửi đã bắt đầu, không thể thay đổi tệp đính kèm.');
    if (files.length === 0) throw new AppError(400, 'Chưa chọn tệp nào.');
    if (!this.auth.getGateway()) throw new AppError(401, 'Chưa đăng nhập Zalo. Hãy đăng nhập bằng mã QR trước.');
    const limits = this.auth.getSharefileLimits();
    if (!limits) throw new AppError(401, 'Chưa đăng nhập Zalo. Hãy đăng nhập bằng mã QR trước.');

    const existing = this.store.listAttachments(batchId);
    if (existing.length + files.length > limits.maxFile) {
      throw new AppError(
        400,
        `Tối đa ${limits.maxFile} tệp đính kèm cho mỗi đợt gửi (hiện có ${existing.length}, đang thêm ${files.length}).`,
      );
    }

    const now = this.now();
    const prepared: {
      id: string;
      name: string;
      storedRelPath: string;
      absolutePath: string;
      size: number;
      kind: AttachmentRow['kind'];
      width: number | null;
      height: number | null;
      buffer: Uint8Array;
    }[] = [];

    for (const file of files) {
      const name = safeBaseName(file.name);
      const ext = path.extname(name).toLowerCase().replace(/^\./, '');
      const size = file.buffer.length;
      if (size === 0) throw new AppError(400, `Tệp "${name}" rỗng.`);
      if (size > MAX_ATTACHMENT_BYTES) throw new AppError(400, `Tệp "${name}" quá lớn.`);
      if (isExtensionRestricted(ext, limits)) {
        throw new AppError(400, `Định dạng ".${ext}" của tệp "${name}" không được Zalo cho phép.`);
      }
      if (limits.maxSizeMb > 0 && size > limits.maxSizeMb * 1024 * 1024) {
        throw new AppError(400, `Tệp "${name}" vượt quá giới hạn ${limits.maxSizeMb} MB của Zalo.`);
      }
      const kind = attachmentKind(ext);
      let width: number | null = null;
      let height: number | null = null;
      if (kind === 'image' || kind === 'gif') {
        const dimensions = parseImageDimensions(file.buffer);
        if (!dimensions) {
          throw new AppError(400, `Không đọc được kích thước ảnh của tệp "${name}". Hãy kiểm tra tệp ảnh hợp lệ.`);
        }
        width = dimensions.width;
        height = dimensions.height;
      }
      const id = randomUUID();
      const uniqueName = `${id}_${name.replace(/[\\/:*?"<>|]/g, '_')}`;
      const storedRelPath = path.join('batches', batchId, 'attachments', uniqueName);
      prepared.push({
        id,
        name,
        storedRelPath,
        absolutePath: path.join(this.dataDir, storedRelPath),
        size,
        kind,
        width,
        height,
        buffer: file.buffer,
      });
    }

    const attachmentDir = path.join(this.dataDir, 'batches', batchId, 'attachments');
    fs.mkdirSync(attachmentDir, { recursive: true });
    const written: string[] = [];
    try {
      for (const item of prepared) {
        fs.writeFileSync(item.absolutePath, item.buffer);
        written.push(item.absolutePath);
      }
      for (const item of prepared) {
        this.store.addAttachment({
          id: item.id,
          batchId,
          name: item.name,
          storedRelPath: item.storedRelPath,
          size: item.size,
          kind: item.kind,
          width: item.width,
          height: item.height,
          createdAt: now,
        });
      }
    } catch (err) {
      for (const writtenPath of written) {
        try {
          fs.rmSync(writtenPath, { force: true });
        } catch {
          // Cleanup is best-effort.
        }
      }
      throw new AppError(500, `Không lưu được tệp đính kèm: ${formatSendError(err)}`);
    }

    return this.getBatchDetail(batchId);
  }

  deleteAttachment(batchId: string, attachmentId: string): BatchDetail {
    const batch = this.requireBatch(batchId);
    if (batch.kind === 'friend_request') throw new AppError(409, 'Đợt kết bạn không hỗ trợ tệp đính kèm.');
    if (batch.status !== 'draft') throw new AppError(409, 'Đợt gửi đã bắt đầu, không thể thay đổi tệp đính kèm.');
    const attachment = this.store.getAttachment(batchId, attachmentId);
    if (!attachment) throw new AppError(404, 'Không tìm thấy tệp đính kèm.');
    this.store.deleteAttachment(batchId, attachmentId);
    try {
      fs.rmSync(path.join(this.dataDir, attachment.storedRelPath), { force: true });
    } catch {
      // Removing the DB row is enough; missing files are ignored.
    }
    return this.getBatchDetail(batchId);
  }

  startBatch(batchId: string, confirmed: boolean): BatchDetail {
    if (!confirmed) throw new AppError(400, 'Cần xác nhận trước khi bắt đầu gửi.');
    let batch = this.requireBatch(batchId);
    if (batch.status !== 'draft') throw new AppError(409, 'Đợt gửi không ở trạng thái nháp.');
    if (!this.auth.getGateway()) throw new AppError(401, 'Chưa đăng nhập Zalo. Hãy đăng nhập bằng mã QR trước.');
    const isFriendRequest = batch.kind === 'friend_request';
    const templateLabel = isFriendRequest ? 'Lời chào kết bạn' : 'Mẫu tin';
    if (batch.template.trim() === '') throw new AppError(400, `Chưa nhập ${templateLabel}.`);
    if (batch.templateErrors.length > 0) {
      throw new AppError(400, `${templateLabel} còn lỗi: ${batch.templateErrors[0]}`);
    }

    let recipients = this.store.listRecipients(batchId);
    if (
      recipients.some(
        (recipient) =>
          recipient.identityError === null &&
          recipient.duplicateOf === null &&
          recipient.status === 'pending' &&
          !recipient.renderedText,
      )
    ) {
      this.recomputeTemplate(batchId);
      batch = this.requireBatch(batchId);
      recipients = this.store.listRecipients(batchId);
    }
    if (batch.templateErrors.length > 0) {
      throw new AppError(400, `${templateLabel} còn lỗi: ${batch.templateErrors[0]}`);
    }

    const pending = recipients.filter(
      (recipient) => recipient.status === 'pending' && recipient.identityError === null && recipient.duplicateOf === null,
    );
    if (pending.length === 0) {
      throw new AppError(400, isFriendRequest ? 'Không có Người nhận hợp lệ để gửi lời mời.' : 'Không có Người nhận hợp lệ để gửi.');
    }

    const attachments = this.store.listAttachments(batchId);
    const validation = this.validateAttachments(attachments, this.auth.getSharefileLimits());
    if (!validation.ok) throw new AppError(400, validation.errors.join(' '));

    const now = this.now();
    this.store.updateBatch(
      batchId,
      {
        status: 'running',
        startedAt: batch.startedAt ?? now,
        finishedAt: null,
        cooldownUntil: null,
        pauseReason: null,
        error: null,
      },
      now,
    );
    this.pauseRequests.delete(batchId);
    this.clearRateLimitStreak(batchId);
    this.kickLoop(batchId);
    return this.getBatchDetail(batchId);
  }

  pauseBatch(batchId: string): BatchDetail {
    const batch = this.requireBatch(batchId);
    if (batch.status === 'running') this.pauseRequests.add(batchId);
    return this.getBatchDetail(batchId);
  }

  resumeBatch(batchId: string): BatchDetail {
    const batch = this.requireBatch(batchId);
    if (batch.status !== 'paused' && batch.status !== 'rate_limited') {
      throw new AppError(409, 'Đợt gửi không ở trạng thái tạm dừng.');
    }
    const now = this.now();
    if (!this.auth.getGateway()) {
      throw new AppError(401, 'Chưa đăng nhập Zalo. Hãy đăng nhập lại rồi bấm Tiếp tục.');
    }
    const attachments = this.store.listAttachments(batchId);
    const validation = this.validateAttachments(attachments, this.auth.getSharefileLimits());
    if (!validation.ok) throw new AppError(400, validation.errors.join(' '));

    const next = this.store.findNextEligibleRecipient(batchId);
    if (!next) {
      this.completeBatch(batchId);
      return this.getBatchDetail(batchId);
    }

    this.pauseRequests.delete(batchId);
    this.clearRateLimitStreak(batchId);
    this.store.updateBatch(batchId, { status: 'running', cooldownUntil: null, pauseReason: null, error: null }, now);
    this.kickLoop(batchId);
    return this.getBatchDetail(batchId);
  }

  waitForIdle(batchId: string): Promise<void> {
    return this.loopPromises.get(batchId) ?? Promise.resolve();
  }

  private requireBatch(batchId: string): BatchRow {
    const batch = this.store.getBatch(batchId);
    if (!batch) throw new AppError(404, 'Không tìm thấy Đợt gửi.');
    return batch;
  }

  private recomputeTemplate(batchId: string): void {
    const batch = this.requireBatch(batchId);
    const now = this.now();
    const recipients = this.store.listRecipients(batchId);
    const isFriendRequest = batch.kind === 'friend_request';
    const keepStatus = (status: RecipientStatus): boolean =>
      status === 'sent' ||
      status === 'already_friend' ||
      status === 'sending' ||
      status === 'partial' ||
      status === 'held';

    if (batch.template.trim() === '') {
      this.store.updateBatch(batchId, { templateErrors: [] }, now);
      for (const recipient of recipients) {
        if (recipient.identityError || recipient.duplicateOf !== null || keepStatus(recipient.status)) continue;
        this.store.updateRecipient(
          recipient.id,
          { renderError: null, renderedText: null, status: 'pending' },
          now,
        );
      }
      return;
    }

    const check = checkTemplate(batch.template, batch.columns);
    this.store.updateBatch(batchId, { templateErrors: check.errors }, now);
    for (const recipient of recipients) {
      if (recipient.identityError || recipient.duplicateOf !== null || keepStatus(recipient.status)) continue;
      if (check.errors.length > 0) {
        this.store.updateRecipient(recipient.id, { renderError: null, renderedText: null, status: 'pending' }, now);
        continue;
      }
      const rendered = renderParsedTemplate(check.parsed, recipient.rawData, this.rng);
      if (rendered.ok) {
        const length = Array.from(rendered.text).length;
        if (isFriendRequest && length > FRIEND_REQUEST_GREETING_MAX_LENGTH) {
          this.store.updateRecipient(
            recipient.id,
            {
              renderError: `Lời chào kết bạn vượt quá ${FRIEND_REQUEST_GREETING_MAX_LENGTH} ký tự (${length} ký tự)`,
              renderedText: null,
              status: 'invalid',
            },
            now,
          );
        } else {
          this.store.updateRecipient(
            recipient.id,
            { renderError: null, renderedText: rendered.text, status: 'pending' },
            now,
          );
        }
      } else {
        this.store.updateRecipient(
          recipient.id,
          { renderError: rendered.errors.join('; '), renderedText: null, status: 'invalid' },
          now,
        );
      }
    }
  }

  private buildSummary(
    batch: BatchRow,
    counts: RecipientCounts,
    attachments: AttachmentRow[],
    attachmentValidation: AttachmentValidation,
  ): BatchSummary {
    const totalRecipients = Object.values(counts).reduce((sum, value) => sum + value, 0);
    const sendableCount = totalRecipients - counts.invalid - counts.duplicate - counts.needs_friend;
    const processedCount = counts.sent + counts.partial + counts.failed + counts.already_friend;
    const friendBatch = batch.kind === 'send' ? this.store.getFriendBatch(batch.id) : null;
    return {
      id: batch.id,
      status: batch.status,
      kind: batch.kind,
      sourceBatchId: batch.sourceBatchId,
      friendBatchId: friendBatch?.id ?? null,
      template: batch.template,
      templateErrors: batch.templateErrors,
      settings: batch.settings,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
      startedAt: batch.startedAt,
      finishedAt: batch.finishedAt,
      cooldownUntil: batch.cooldownUntil,
      pauseReason: batch.pauseReason,
      error: batch.error,
      importInfo: batch.importInfo,
      counts,
      totalRecipients,
      sendableCount,
      processedCount,
      attachmentsCount: attachments.length,
      attachmentValidation,
    };
  }

  private validateAttachments(attachments: AttachmentRow[], limits: SessionLimits | null): AttachmentValidation {
    if (attachments.length === 0) return { ok: true, errors: [] };
    if (!limits) return { ok: false, errors: ['Chưa đăng nhập Zalo để kiểm tra giới hạn tệp đính kèm.'] };
    const errors: string[] = [];
    if (attachments.length > limits.maxFile) {
      errors.push(`Đợt gửi có ${attachments.length} tệp, vượt quá giới hạn ${limits.maxFile} tệp của Zalo.`);
    }
    for (const attachment of attachments) {
      const absolutePath = path.join(this.dataDir, attachment.storedRelPath);
      if (!fs.existsSync(absolutePath)) {
        errors.push(`Không tìm thấy tệp "${attachment.name}" trên máy.`);
        continue;
      }
      let size: number;
      try {
        size = fs.statSync(absolutePath).size;
      } catch {
        errors.push(`Không đọc được tệp "${attachment.name}".`);
        continue;
      }
      if (limits.maxSizeMb > 0 && size > limits.maxSizeMb * 1024 * 1024) {
        errors.push(`Tệp "${attachment.name}" vượt quá giới hạn ${limits.maxSizeMb} MB của Zalo.`);
      }
      const ext = path.extname(attachment.name).toLowerCase().replace(/^\./, '');
      if (isExtensionRestricted(ext, limits)) {
        errors.push(`Định dạng ".${ext}" của tệp "${attachment.name}" không được Zalo cho phép.`);
      }
      if ((attachment.kind === 'image' || attachment.kind === 'gif') && (attachment.width === null || attachment.height === null)) {
        errors.push(`Không có thông tin kích thước ảnh cho tệp "${attachment.name}".`);
      }
    }
    return { ok: errors.length === 0, errors };
  }

  private kickLoop(batchId: string): void {
    if (this.running.has(batchId)) return;
    let promise: Promise<void>;
    promise = this.runLoop(batchId).finally(() => {
      if (this.loopPromises.get(batchId) === promise) this.loopPromises.delete(batchId);
    });
    this.loopPromises.set(batchId, promise);
  }

  private async runLoop(batchId: string): Promise<void> {
    this.running.add(batchId);
    const runtime: BatchRuntimeInfo = { phase: 'idle', nextActionAt: null, currentRecipientId: null };
    this.runtimes.set(batchId, runtime);
    let processedSincePause = 0;

    try {
      while (true) {
        const batch = this.store.getBatch(batchId);
        if (!batch || batch.status !== 'running') break;
        if (this.pauseRequests.has(batchId)) {
          this.setPaused(batchId, 'user', null);
          break;
        }
        const gateway = this.auth.getGateway();
        if (!gateway) {
          this.setPaused(batchId, 'auth', 'Phiên Zalo không khả dụng. Hãy đăng nhập lại rồi bấm Tiếp tục.');
          break;
        }
        const recipient = this.store.findNextEligibleRecipient(batchId);
        if (!recipient) {
          this.completeBatch(batchId);
          break;
        }

        const attachments = this.store.listAttachments(batchId);
        runtime.phase = 'sending';
        runtime.currentRecipientId = recipient.id;
        runtime.nextActionAt = null;
        const outcome =
          batch.kind === 'friend_request'
            ? await this.sendFriendRequestOne(recipient, gateway)
            : await this.sendOne(recipient, attachments, gateway);
        runtime.currentRecipientId = null;

        if (outcome.type === 'auth') {
          this.setPaused(
            batchId,
            'auth',
            'Phiên Zalo không hợp lệ hoặc đã hết hạn. Hãy đăng nhập lại rồi bấm Tiếp tục.',
          );
          break;
        }
        if (outcome.type === 'rate_limited') {
          if (this.recordRateLimitOutcome(batchId, recipient.id)) {
            this.enterRateLimited(batchId, outcome.message);
            break;
          }
        } else {
          this.clearRateLimitStreak(batchId);
        }

        processedSincePause++;
        const next = this.store.findNextEligibleRecipient(batchId);
        if (!next) continue;
        if (this.pauseRequests.has(batchId)) {
          this.setPaused(batchId, 'user', null);
          break;
        }

        const isLongPause = batch.settings.pauseEvery > 0 && processedSincePause >= batch.settings.pauseEvery;
        let delayMs: number;
        if (isLongPause) {
          delayMs = Math.max(0, Math.round(batch.settings.pauseMinSec * 60_000));
          processedSincePause = 0;
        } else {
          delayMs = this.pickDelayMs(batch.settings);
        }
        if (delayMs > 0) {
          runtime.phase = isLongPause ? 'long_pause' : 'delay';
          runtime.nextActionAt = this.now() + delayMs;
          const interrupted = await this.waitDelay(delayMs, batchId);
          runtime.phase = 'idle';
          runtime.nextActionAt = null;
          if (interrupted) {
            this.setPaused(batchId, 'user', null);
            break;
          }
        }
      }
    } catch (err) {
      try {
        this.store.resetSendingRecipients(this.now(), batchId);
        this.setPaused(batchId, 'error', `Lỗi không mong muốn khi gửi: ${formatSendError(err)}`);
      } catch {
        // Avoid crashing the process if the database itself failed.
      }
    } finally {
      this.pauseRequests.delete(batchId);
      this.clearRateLimitStreak(batchId);
      this.running.delete(batchId);
      this.runtimes.delete(batchId);
    }
  }

  private pickDelayMs(settings: BatchSettings): number {
    const min = Math.max(0, settings.delayMinSec) * 1000;
    const max = Math.max(min, settings.delayMaxSec * 1000);
    if (max <= min) return min;
    return Math.round(min + this.rng() * (max - min));
  }

  private async waitDelay(ms: number, batchId: string): Promise<boolean> {
    if (this.injectedSleep) {
      await this.injectedSleep(ms);
      return this.pauseRequests.has(batchId);
    }
    const deadline = this.now() + ms;
    while (!this.pauseRequests.has(batchId)) {
      const remaining = deadline - this.now();
      if (remaining <= 0) break;
      await sleepFor(Math.min(remaining, 250));
    }
    return this.pauseRequests.has(batchId);
  }

  private async retryWait(ms: number): Promise<void> {
    if (this.injectedSleep) {
      await this.injectedSleep(ms);
      return;
    }
    await sleepFor(ms);
  }

  private async attemptStage<T>(operation: () => Promise<T>): Promise<StageResult<T>> {
    let rateLimitRetriesLeft = RATE_LIMIT_MAX_RETRIES;
    let transientRetriesLeft = 1;
    while (true) {
      try {
        return { ok: true, value: await operation() };
      } catch (error) {
        const kind = classifySendError(error);
        if (kind === 'rate_limit' && rateLimitRetriesLeft > 0) {
          rateLimitRetriesLeft--;
          await this.retryWait(RATE_LIMIT_RETRY_DELAY_MS);
          continue;
        }
        if (kind === 'transient' && transientRetriesLeft > 0) {
          transientRetriesLeft--;
          await this.retryWait(2000);
          continue;
        }
        return { ok: false, kind, error };
      }
    }
  }

  private markSent(recipientId: number): void {
    this.store.updateRecipient(
      recipientId,
      {
        status: 'sent',
        textSent: true,
        attachmentsSent: true,
        retryAttachment: false,
        error: null,
      },
      this.now(),
    );
  }

  private handleStageFailure(
    recipient: RecipientRow,
    kind: SendErrorKind,
    error: unknown,
    stage: FailureStage,
  ): SendOutcome {
    const message = formatSendError(error);
    const attachmentStage = stage === 'attachments';

    if (kind === 'needs_friend' && !attachmentStage) {
      this.store.updateRecipient(
        recipient.id,
        { status: 'needs_friend', retryAttachment: false, error: message },
        this.now(),
      );
      return { type: 'done' };
    }

    if (kind === 'rate_limit') {
      return this.handleRateLimitFailure(recipient, message, attachmentStage);
    }

    if (kind === 'auth') {
      if (attachmentStage) {
        this.store.updateRecipient(
          recipient.id,
          {
            status: 'partial',
            attachmentsSent: false,
            retryAttachment: true,
            error: `Đã gửi nội dung nhưng phiên Zalo không hợp lệ khi gửi tệp: ${message}`,
          },
          this.now(),
        );
      } else {
        this.store.updateRecipient(
          recipient.id,
          { status: 'held', retryAttachment: false, error: `Phiên Zalo không hợp lệ: ${message}` },
          this.now(),
        );
      }
      return { type: 'auth', message };
    }

    if (attachmentStage) {
      this.store.updateRecipient(
        recipient.id,
        {
          status: 'partial',
          attachmentsSent: false,
          retryAttachment: false,
          error: `Đã gửi nội dung nhưng gửi tệp lỗi: ${message}`,
        },
        this.now(),
      );
    } else {
      this.store.updateRecipient(
        recipient.id,
        { status: 'failed', retryAttachment: false, error: message },
        this.now(),
      );
    }
    return { type: 'done' };
  }

  private handleRateLimitFailure(
    recipient: RecipientRow,
    message: string,
    attachmentStage: boolean,
  ): SendOutcome {
    const now = this.now();
    const retriesLabel = `Đã thử lại ${RATE_LIMIT_MAX_RETRIES} lần`;
    const canDefer = recipient.deferCount < 1;
    if (attachmentStage) {
      if (canDefer) {
        this.store.updateRecipient(
          recipient.id,
          {
            status: 'partial',
            attachmentsSent: false,
            retryAttachment: true,
            error: `Đã gửi nội dung nhưng Zalo giới hạn tần suất khi gửi tệp: ${message}. ${retriesLabel} và tạm hoãn xuống cuối hàng chờ.`,
            deferredAt: now,
            deferCount: recipient.deferCount + 1,
          },
          now,
        );
      } else {
        this.store.updateRecipient(
          recipient.id,
          {
            status: 'partial',
            attachmentsSent: false,
            retryAttachment: false,
            error: `Đã gửi nội dung nhưng Zalo vẫn giới hạn tần suất khi gửi tệp sau khi thử lại: ${message}`,
          },
          now,
        );
      }
    } else if (canDefer) {
      this.store.updateRecipient(
        recipient.id,
        {
          status: 'held',
          retryAttachment: false,
          error: `Zalo giới hạn tần suất: ${message}. ${retriesLabel} và tạm hoãn xuống cuối hàng chờ.`,
          deferredAt: now,
          deferCount: recipient.deferCount + 1,
        },
        now,
      );
    } else {
      this.store.updateRecipient(
        recipient.id,
        {
          status: 'failed',
          retryAttachment: false,
          error: `Zalo vẫn giới hạn tần suất sau khi thử lại ở hàng chờ: ${message}`,
        },
        now,
      );
    }
    return { type: 'rate_limited', message };
  }

  private async sendOne(
    recipient: RecipientRow,
    attachments: AttachmentRow[],
    gateway: AccountGateway,
  ): Promise<SendOutcome> {
    const uid = recipient.resolvedUid;
    const text = recipient.renderedText ?? '';
    this.store.updateRecipient(
      recipient.id,
      { status: 'sending', error: null, attempts: recipient.attempts + 1 },
      this.now(),
    );

    if (!uid) {
      this.store.updateRecipient(recipient.id, { status: 'failed', error: 'Thiếu UID Zalo của Người nhận.' }, this.now());
      return { type: 'done' };
    }
    if (text.trim() === '') {
      this.store.updateRecipient(recipient.id, { status: 'failed', error: 'Nội dung tin rỗng.' }, this.now());
      return { type: 'done' };
    }

    const absolutePaths = attachments.map((attachment) => path.resolve(this.dataDir, attachment.storedRelPath));
    const missing = attachments.find((_, index) => !fs.existsSync(absolutePaths[index] ?? ''));
    if (missing) {
      const message = `Không tìm thấy tệp "${missing.name}" trên máy.`;
      if (recipient.textSent) {
        this.store.updateRecipient(
          recipient.id,
          { status: 'partial', attachmentsSent: false, retryAttachment: false, error: message },
          this.now(),
        );
      } else {
        this.store.updateRecipient(recipient.id, { status: 'failed', error: message }, this.now());
      }
      return { type: 'done' };
    }

    const captionMode = attachments.length === 1 && attachments[0]?.kind === 'image';

    if (captionMode && !recipient.textSent) {
      const attempt = await this.attemptStage(() => gateway.sendCaption(uid, text, absolutePaths[0] ?? ''));
      if (attempt.ok) {
        this.markSent(recipient.id);
        return { type: 'done' };
      }
      return this.handleStageFailure(recipient, attempt.kind, attempt.error, 'caption');
    }

    let textSent = recipient.textSent;
    if (!textSent) {
      const textAttempt = await this.attemptStage(() => gateway.sendText(uid, text));
      if (!textAttempt.ok) {
        return this.handleStageFailure(recipient, textAttempt.kind, textAttempt.error, 'text');
      }
      textSent = true;
      this.store.updateRecipient(recipient.id, { textSent: true, error: null }, this.now());
    }

    if (attachments.length === 0) {
      this.markSent(recipient.id);
      return { type: 'done' };
    }

    const attachmentAttempt = await this.attemptStage(() => gateway.sendAttachments(uid, absolutePaths));
    if (attachmentAttempt.ok) {
      this.markSent(recipient.id);
      return { type: 'done' };
    }
    return this.handleStageFailure(recipient, attachmentAttempt.kind, attachmentAttempt.error, 'attachments');
  }

  private markFriendRequestSent(recipientId: number): void {
    this.store.updateRecipient(
      recipientId,
      { status: 'sent', retryAttachment: false, error: null },
      this.now(),
    );
  }

  private markAlreadyFriend(recipientId: number): void {
    this.store.updateRecipient(
      recipientId,
      { status: 'already_friend', retryAttachment: false, error: null },
      this.now(),
    );
  }

  private handleFriendRequestFailure(recipient: RecipientRow, kind: SendErrorKind, error: unknown): SendOutcome {
    const message = formatSendError(error);
    if (kind === 'rate_limit') {
      return this.handleRateLimitFailure(recipient, message, false);
    }
    if (kind === 'auth') {
      this.store.updateRecipient(
        recipient.id,
        { status: 'held', retryAttachment: false, error: `Phiên Zalo không hợp lệ: ${message}` },
        this.now(),
      );
      return { type: 'auth', message };
    }
    this.store.updateRecipient(
      recipient.id,
      { status: 'failed', retryAttachment: false, error: message },
      this.now(),
    );
    return { type: 'done' };
  }

  private async sendFriendRequestOne(recipient: RecipientRow, gateway: AccountGateway): Promise<SendOutcome> {
    const uid = recipient.resolvedUid;
    const message = recipient.renderedText ?? '';
    this.store.updateRecipient(
      recipient.id,
      { status: 'sending', error: null, attempts: recipient.attempts + 1 },
      this.now(),
    );

    if (!uid) {
      this.store.updateRecipient(recipient.id, { status: 'failed', error: 'Thiếu UID Zalo của Người nhận.' }, this.now());
      return { type: 'done' };
    }
    if (message.trim() === '') {
      this.store.updateRecipient(recipient.id, { status: 'failed', error: 'Nội dung lời chào rỗng.' }, this.now());
      return { type: 'done' };
    }

    try {
      const synced = await this.auth.getFriends();
      if (synced.friends.some((friend) => friend.userId.trim() === uid)) {
        this.markAlreadyFriend(recipient.id);
        return { type: 'done' };
      }
    } catch {
      // Stale or unavailable friend cache: Zalo's 225 response still catches already-friends.
    }

    const attempt = await this.attemptStage(() => gateway.sendFriendRequest(uid, message));
    if (attempt.ok) {
      this.markFriendRequestSent(recipient.id);
      return { type: 'done' };
    }
    const code = errorCode(attempt.error);
    if (code === 225) {
      this.markAlreadyFriend(recipient.id);
      return { type: 'done' };
    }
    if (code === 222) {
      this.markFriendRequestSent(recipient.id);
      return { type: 'done' };
    }
    return this.handleFriendRequestFailure(recipient, attempt.kind, attempt.error);
  }

  async sendFriendRequestNow(batchId: string, recipientId: number): Promise<BatchDetail> {
    const batch = this.requireBatch(batchId);
    if (batch.kind !== 'friend_request') {
      throw new AppError(400, 'Chỉ Đợt kết bạn mới gửi lời mời kết bạn.');
    }
    if (batch.status === 'running') {
      throw new AppError(409, 'Đợt kết bạn đang chạy, hãy tạm dừng hoặc dùng nút Gửi tất cả.');
    }
    const gateway = this.auth.getGateway();
    if (!gateway) throw new AppError(401, 'Chưa đăng nhập Zalo. Hãy đăng nhập bằng mã QR trước.');
    const recipient = this.store.getRecipient(recipientId);
    if (!recipient || recipient.batchId !== batchId) throw new AppError(404, 'Không tìm thấy Người nhận.');
    if (batch.template.trim() === '') throw new AppError(400, 'Chưa nhập Lời chào kết bạn.');
    if (batch.templateErrors.length > 0) {
      throw new AppError(400, `Lời chào kết bạn còn lỗi: ${batch.templateErrors[0]}`);
    }
    if (recipient.status === 'sending') throw new AppError(409, 'Người nhận này đang được gửi.');
    if (recipient.status !== 'pending' && recipient.status !== 'failed' && recipient.status !== 'held') {
      throw new AppError(409, 'Người nhận này không thể gửi lời mời.');
    }
    if (!recipient.resolvedUid) throw new AppError(400, 'Người nhận thiếu UID Zalo.');
    if (!recipient.renderedText || recipient.renderError) {
      throw new AppError(400, 'Lời chào kết bạn của Người nhận này không hợp lệ.');
    }

    const outcome = await this.sendFriendRequestOne(recipient, gateway);
    if (outcome.type === 'auth') {
      this.setPaused(batchId, 'auth', 'Phiên Zalo không hợp lệ hoặc đã hết hạn. Hãy đăng nhập lại rồi bấm Tiếp tục.');
      return this.getBatchDetail(batchId);
    }
    if (outcome.type === 'rate_limited') {
      if (this.recordRateLimitOutcome(batchId, recipient.id)) {
        this.enterRateLimited(batchId, outcome.message);
        return this.getBatchDetail(batchId);
      }
    } else {
      this.clearRateLimitStreak(batchId);
    }
    const fresh = this.requireBatch(batchId);
    if (
      (fresh.status === 'draft' || fresh.status === 'paused' || fresh.status === 'rate_limited') &&
      !this.store.findNextEligibleRecipient(batchId)
    ) {
      this.completeBatch(batchId);
    }
    return this.getBatchDetail(batchId);
  }

  private recordRateLimitOutcome(batchId: string, recipientId: number): boolean {
    let streak = this.rateLimitStreaks.get(batchId);
    if (!streak) {
      streak = new Set<number>();
      this.rateLimitStreaks.set(batchId, streak);
    }
    streak.add(recipientId);
    if (streak.size < RATE_LIMIT_CONSECUTIVE_LIMIT) return false;
    this.rateLimitStreaks.delete(batchId);
    return true;
  }

  private clearRateLimitStreak(batchId: string): void {
    this.rateLimitStreaks.delete(batchId);
  }

  private setPaused(batchId: string, reason: string, error: string | null): void {
    this.clearRateLimitStreak(batchId);
    this.store.updateBatch(
      batchId,
      { status: 'paused', pauseReason: reason, error, cooldownUntil: null },
      this.now(),
    );
    this.runtimes.delete(batchId);
  }

  private enterRateLimited(batchId: string, message: string): void {
    const now = this.now();
    const cooldownUntil = now + this.cooldownMs;
    const minutes = Math.max(1, Math.round(this.cooldownMs / 60_000));
    this.clearRateLimitStreak(batchId);
    this.store.updateBatch(
      batchId,
      {
        status: 'rate_limited',
        cooldownUntil,
        pauseReason: 'rate_limit',
        error: `Zalo giới hạn tần suất gửi tin (${message}). ${RATE_LIMIT_CONSECUTIVE_LIMIT} Người nhận liên tiếp vẫn bị giới hạn sau khi thử lại — đợt đã tạm dừng. Có thể chờ ${minutes} phút hoặc bấm Tiếp tục để thử lại ngay (bỏ qua thời gian chờ).`,
      },
      now,
    );
    this.runtimes.delete(batchId);
  }

  private completeBatch(batchId: string): void {
    const now = this.now();
    this.clearRateLimitStreak(batchId);
    const batch = this.store.getBatch(batchId);
    this.store.updateBatch(
      batchId,
      { status: 'completed', finishedAt: now, cooldownUntil: null, pauseReason: null, error: null },
      now,
    );
    this.runtimes.delete(batchId);
    if (batch && batch.kind === 'send') {
      this.createFriendBatchIfNeeded(batch, now);
    }
  }

  private createFriendBatchIfNeeded(source: BatchRow, now: number): void {
    if (this.store.getFriendBatch(source.id)) return;
    const needsFriend = this.store
      .listRecipients(source.id)
      .filter((recipient) => recipient.status === 'needs_friend');
    if (needsFriend.length === 0) return;
    const friendBatchId = randomUUID();
    this.store.createBatch(friendBatchId, now, DEFAULT_BATCH_SETTINGS, 'friend_request', source.id);
    this.store.updateBatch(friendBatchId, { columns: source.columns }, now);
    this.store.replaceRecipients(
      friendBatchId,
      needsFriend.map((recipient) => ({
        rowIndex: recipient.rowIndex,
        zaloUid: recipient.zaloUid,
        sdt: recipient.sdt,
        resolvedUid: recipient.resolvedUid,
        displayName: recipient.displayName,
        rawData: recipient.rawData,
        identityError: null,
        status: 'pending' as RecipientStatus,
        duplicateOf: null,
      })),
      now,
    );
  }
}
