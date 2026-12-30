import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccountInfo, BatchDetail, BatchSettings, SessionLimits } from '../shared/types';
import { AppError } from '../src/appError';
import { BatchService } from '../src/batchService';
import type { BatchAuth } from '../src/batchService';
import { Store } from '../src/db';
import { RateLimitSignalError } from '../src/errors';
import type { FriendRecord, FriendSyncResult } from '../src/friends';
import type { AccountGateway, SendStageResult } from '../src/gateway';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n5sAAAAASUVORK5CYII=',
  'base64',
);
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4 fake-pdf');

const FRIENDS: FriendRecord[] = [
  { userId: 'u1', displayName: 'An', zaloName: 'an', phoneNumber: '0900000001' },
  { userId: 'u2', displayName: 'Bình', zaloName: 'binh', phoneNumber: '0900000002' },
  { userId: 'u3', displayName: 'Cường', zaloName: 'cuong', phoneNumber: '0900000003' },
];

function encodeCsv(rows: string[]): Uint8Array {
  return new TextEncoder().encode(['zalo_uid,sdt,ten,goi', ...rows].join('\n'));
}

function catchAppError(operation: () => unknown): AppError {
  try {
    operation();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error('Expected AppError but no error was thrown');
}

interface GatewayCall {
  stage: 'text' | 'caption' | 'attachments' | 'friend-request';
  uid: string;
  text?: string;
  paths?: string[];
}

class FakeGateway implements AccountGateway {
  calls: GatewayCall[] = [];
  friends: FriendRecord[];
  limits: SessionLimits = { maxFile: 10, maxSizeMb: 20, restrictedExt: ['exe'] };
  textHandler: ((uid: string, text: string) => Promise<SendStageResult>) | null = null;
  captionHandler: ((uid: string, text: string, imagePath: string) => Promise<SendStageResult>) | null = null;
  attachmentsHandler: ((uid: string, paths: string[]) => Promise<SendStageResult>) | null = null;
  friendRequestHandler: ((uid: string, message: string) => Promise<void>) | null = null;
  findUserHandler: ((phone: string) => Promise<FriendRecord | null>) | null = null;
  private counter = 0;

  constructor(friends: FriendRecord[]) {
    this.friends = friends;
  }

  async sendText(uid: string, text: string): Promise<SendStageResult> {
    this.calls.push({ stage: 'text', uid, text });
    if (this.textHandler) return this.textHandler(uid, text);
    return { msgIds: [`text-${++this.counter}`] };
  }

  async sendCaption(uid: string, text: string, imagePath: string): Promise<SendStageResult> {
    this.calls.push({ stage: 'caption', uid, text, paths: [imagePath] });
    if (this.captionHandler) return this.captionHandler(uid, text, imagePath);
    return { msgIds: [`caption-${++this.counter}`] };
  }

  async sendAttachments(uid: string, paths: string[]): Promise<SendStageResult> {
    this.calls.push({ stage: 'attachments', uid, paths });
    if (this.attachmentsHandler) return this.attachmentsHandler(uid, paths);
    return { msgIds: paths.map(() => `file-${++this.counter}`) };
  }

  async fetchAccountInfo(): Promise<AccountInfo> {
    return { uid: 'own-uid', name: 'Chủ tài khoản' };
  }

  async getAllFriends(): Promise<FriendRecord[]> {
    return this.friends.map((friend) => ({ ...friend }));
  }

  async findUser(phone: string): Promise<FriendRecord | null> {
    if (this.findUserHandler) return this.findUserHandler(phone);
    return null;
  }

  async sendFriendRequest(uid: string, message: string): Promise<void> {
    this.calls.push({ stage: 'friend-request', uid, text: message });
    if (this.friendRequestHandler) return this.friendRequestHandler(uid, message);
  }

  getSharefileLimits(): SessionLimits {
    return { ...this.limits, restrictedExt: [...this.limits.restrictedExt] };
  }

  async logout(): Promise<void> {
    // no-op
  }
}

interface Harness {
  dir: string;
  store: Store;
  gateway: FakeGateway;
  service: BatchService;
  sleepCalls: number[];
  now: () => number;
  setNow: (value: number) => void;
  advance: (ms: number) => void;
  setSleepHook: (hook: ((ms: number) => void) | null) => void;
}

let harnesses: Harness[] = [];

afterEach(() => {
  const current = harnesses;
  harnesses = [];
  for (const harness of current) {
    try {
      harness.store.close();
    } catch {
      // ignore
    }
    fs.rmSync(harness.dir, { recursive: true, force: true });
  }
});

function createHarness(minDelaySec = 0): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalo-tool-batch-'));
  const store = new Store(path.join(dir, 'app.db'));
  const gateway = new FakeGateway(FRIENDS.map((friend) => ({ ...friend })));
  let nowValue = 1_700_000_000_000;
  const sleepCalls: number[] = [];
  let sleepHook: ((ms: number) => void) | null = null;
  const auth: BatchAuth = {
    getGateway: () => gateway,
    getSharefileLimits: () => gateway.getSharefileLimits(),
    getFriends: async (): Promise<FriendSyncResult> => ({
      friends: gateway.friends.map((friend) => ({ ...friend })),
      syncedAt: nowValue,
    }),
    findUserByPhone: async (phone: string) => gateway.findUser(phone),
  };
  const service = new BatchService({
    store,
    dataDir: dir,
    auth,
    now: () => nowValue,
    sleep: async (ms) => {
      sleepCalls.push(ms);
      sleepHook?.(ms);
    },
    rng: () => 0.5,
    cooldownMs: 60_000,
    minDelaySec,
  });
  const harness: Harness = {
    dir,
    store,
    gateway,
    service,
    sleepCalls,
    now: () => nowValue,
    setNow: (value) => {
      nowValue = value;
    },
    advance: (ms) => {
      nowValue += ms;
    },
    setSleepHook: (hook) => {
      sleepHook = hook;
    },
  };
  harnesses.push(harness);
  return harness;
}

async function setupBatch(
  harness: Harness,
  options: {
    rows: string[];
    template: string;
    settings?: Partial<BatchSettings>;
    attachments?: { name: string; buffer: Uint8Array }[];
  },
): Promise<BatchDetail> {
  const created = harness.service.createOrGetActiveBatch();
  await harness.service.importFile(created.id, 'list.csv', encodeCsv(options.rows));
  harness.service.setTemplate(created.id, options.template);
  if (options.attachments) harness.service.addAttachments(created.id, options.attachments);
  return harness.service.updateSettings(created.id, {
    delayMinSec: 0,
    delayMaxSec: 0,
    pauseEvery: 100,
    pauseMinSec: 0,
    ...(options.settings ?? {}),
  });
}

async function runToIdle(harness: Harness, batchId: string): Promise<BatchDetail> {
  harness.service.startBatch(batchId, true);
  await harness.service.waitForIdle(batchId);
  return harness.service.getBatchDetail(batchId);
}

describe('batch import and template validation', () => {
  test('imports CSV, resolves friends, dedupes and renders preview', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [
        ',0900000001,An,Goi A',
        'u2,,Bình,Goi B',
        ',+84900000003,Cường,Goi C',
        ',0900000099,Lạ,Goi D',
        ',0900000001,An trùng,Goi A2',
      ],
      template: 'Chào {{ten}} — {{goi|bạn}}',
    });
    expect(detail.counts.pending).toBe(3);
    expect(detail.counts.invalid).toBe(1);
    expect(detail.counts.duplicate).toBe(1);
    expect(detail.totalRecipients).toBe(5);
    expect(detail.sendableCount).toBe(3);
    expect(detail.columns).toEqual(['zalo_uid', 'sdt', 'ten', 'goi']);
    expect(detail.preview.map((item) => item.renderedText)).toEqual([
      'Chào An — Goi A',
      'Chào Bình — Goi B',
      'Chào Cường — Goi C',
    ]);
  });

  test('missing placeholder data marks only that recipient invalid', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [',0900000001,,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}}',
    });
    expect(detail.counts.pending).toBe(1);
    expect(detail.counts.invalid).toBe(1);
    const invalid = detail.recipients.find((recipient) => recipient.rowIndex === 2);
    expect(invalid?.status).toBe('invalid');
    expect(invalid?.renderError).toContain('Thiếu dữ liệu cho {{ten}}');
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(1);
    expect(h.gateway.calls.map((call) => call.uid)).toEqual(['u2']);
  });

  test('template errors and missing confirmation block start', async () => {
    const h = createHarness();
    const created = h.service.createOrGetActiveBatch();
    await h.service.importFile(created.id, 'list.csv', encodeCsv([',0900000001,An,Goi A']));
    const withBad = h.service.setTemplate(created.id, 'Chào {{khong_co}}');
    expect(withBad.templateErrors.length).toBeGreaterThan(0);
    expect(catchAppError(() => h.service.startBatch(created.id, true)).status).toBe(400);

    const fixed = h.service.setTemplate(created.id, 'Chào {{ten}}');
    expect(fixed.templateErrors).toEqual([]);
    expect(catchAppError(() => h.service.startBatch(created.id, false)).status).toBe(400);
    const started = h.service.startBatch(created.id, true);
    expect(started.status).toBe('running');
    await h.service.waitForIdle(created.id);
  });

  test('rejects files without identity columns or bad rows', async () => {
    const h = createHarness();
    const created = h.service.createOrGetActiveBatch();
    const noIdentity = new TextEncoder().encode('ten,goi\nAn,Goi A');
    await expect(h.service.importFile(created.id, 'bad.csv', noIdentity)).rejects.toBeInstanceOf(AppError);
    const error = await h.service.importFile(created.id, 'bad.csv', noIdentity).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppError);
    if (error instanceof AppError) expect(error.message).toContain('zalo_uid hoặc sdt');
  });
});

describe('batch sending paths', () => {
  test('sends personalized text messages in row order and completes', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}} ({{goi}})',
    });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(2);
    expect(done.processedCount).toBe(2);
    expect(done.startedAt).not.toBeNull();
    expect(done.finishedAt).not.toBeNull();
    expect(h.gateway.calls.map((call) => ({ stage: call.stage, uid: call.uid, text: call.text }))).toEqual([
      { stage: 'text', uid: 'u1', text: 'Chào An (Goi A)' },
      { stage: 'text', uid: 'u2', text: 'Chào Bình (Goi B)' },
    ]);
    expect(done.recipients.every((recipient) => recipient.status === 'sent' && recipient.textSent && recipient.attachmentsSent)).toBe(true);
  });

  test('single image plus text is sent as one caption message', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A'],
      template: 'Chào {{ten}}',
      attachments: [{ name: 'anh.png', buffer: PNG_BYTES }],
    });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(1);
    expect(h.gateway.calls.map((call) => call.stage)).toEqual(['caption']);
    expect(h.gateway.calls[0]?.text).toBe('Chào An');
    const imagePath = h.gateway.calls[0]?.paths?.[0] ?? '';
    expect(fs.existsSync(imagePath)).toBe(true);
    expect(done.recipients[0]?.textSent).toBe(true);
    expect(done.recipients[0]?.attachmentsSent).toBe(true);
  });

  test('multiple attachments send text first then attachments', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A'],
      template: 'Chào {{ten}}',
      attachments: [
        { name: '1.png', buffer: PNG_BYTES },
        { name: '2.png', buffer: PNG_BYTES },
      ],
    });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(h.gateway.calls.map((call) => call.stage)).toEqual(['text', 'attachments']);
    expect(h.gateway.calls[0]?.text).toBe('Chào An');
    expect(h.gateway.calls[1]?.paths?.length).toBe(2);
    expect(done.recipients[0]?.status).toBe('sent');
  });
});

describe('error handling and retries', () => {
  test('retries a transient text failure once and then succeeds', async () => {
    const h = createHarness();
    let attempts = 0;
    h.gateway.textHandler = async () => {
      attempts++;
      if (attempts === 1) throw new TypeError('fetch failed');
      return { msgIds: ['ok'] };
    };
    const detail = await setupBatch(h, { rows: [',0900000001,An,Goi A'], template: 'Chào {{ten}}' });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(1);
    expect(attempts).toBe(2);
    expect(done.recipients[0]?.error).toBeNull();
  });

  test('persistent transient failure marks failed and continues with next recipient', async () => {
    const h = createHarness();
    h.gateway.textHandler = async (uid) => {
      if (uid === 'u1') throw new TypeError('fetch failed');
      return { msgIds: ['ok'] };
    };
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}}',
    });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.failed).toBe(1);
    expect(done.counts.sent).toBe(1);
    expect(h.gateway.calls.filter((call) => call.uid === 'u1').length).toBe(2);
    expect(h.gateway.calls.filter((call) => call.uid === 'u2').length).toBe(1);
    const failed = done.recipients.find((recipient) => recipient.displayName === 'An');
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('fetch failed');
  });

  test('blocked-stranger message marks needs_friend, keeps the source row, and creates a friend-request batch on completion', async () => {
    const h = createHarness();
    h.gateway.textHandler = async (uid) => {
      if (uid === 'u1') throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
      return { msgIds: ['ok'] };
    };
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}}',
    });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.needs_friend).toBe(1);
    expect(done.counts.sent).toBe(1);
    expect(done.sendableCount).toBe(1);
    expect(done.processedCount).toBe(1);
    expect(h.gateway.calls.filter((call) => call.uid === 'u1').length).toBe(1);
    const blocked = done.recipients.find((recipient) => recipient.displayName === 'An');
    expect(blocked?.status).toBe('needs_friend');
    expect(blocked?.error).toContain('Không thể nhận tin nhắn từ bạn');
    expect(done.friendBatchId).toBeTruthy();

    const friend = h.service.getBatchDetail(done.friendBatchId ?? '');
    expect(friend.kind).toBe('friend_request');
    expect(friend.sourceBatchId).toBe(detail.id);
    expect(friend.status).toBe('draft');
    expect(friend.template).toBe('');
    expect(friend.recipients).toHaveLength(1);
    expect(friend.recipients[0]).toMatchObject({
      rowIndex: 2,
      resolvedUid: 'u1',
      displayName: 'An',
      status: 'pending',
    });
    expect(friend.recipients[0]?.rawData.ten).toBe('An');
    expect(h.store.getActiveBatch()?.id).toBe(friend.id);
  });

  test('recipient code 123 with another message stays failed without creating a friend batch', async () => {
    const h = createHarness();
    h.gateway.textHandler = async (uid) => {
      if (uid === 'u1') throw Object.assign(new Error('Người nhận không hợp lệ'), { code: 123 });
      return { msgIds: ['ok'] };
    };
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}}',
    });
    const done = await runToIdle(h, detail.id);
    expect(done.counts.failed).toBe(1);
    expect(done.counts.needs_friend).toBe(0);
    expect(done.friendBatchId).toBeNull();
    const failed = done.recipients.find((recipient) => recipient.displayName === 'An');
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('mã 123');
  });
});

describe('rate limiting and partial delivery', () => {
  test('rate-limit on text stops batch with cooldown; resume succeeds after cooldown', async () => {
    const h = createHarness();
    let textCalls = 0;
    h.gateway.textHandler = async () => {
      textCalls++;
      if (textCalls === 1) throw Object.assign(new Error('Vượt quá số request cho phép'), { code: 221 });
      return { msgIds: ['ok'] };
    };
    const detail = await setupBatch(h, { rows: [',0900000001,An,Goi A'], template: 'Chào {{ten}}' });
    const stopped = await runToIdle(h, detail.id);
    expect(stopped.status).toBe('rate_limited');
    expect(stopped.cooldownUntil).toBe(h.now() + 60_000);
    expect(stopped.error).toContain('giới hạn tần suất');
    expect(stopped.counts.held).toBe(1);
    expect(stopped.recipients[0]?.textSent).toBe(false);

    const early = catchAppError(() => h.service.resumeBatch(detail.id));
    expect(early.status).toBe(409);
    expect(early.extra?.cooldownUntil).toBe(stopped.cooldownUntil);

    h.advance(60_001);
    expect(h.service.resumeBatch(detail.id).status).toBe('running');
    await h.service.waitForIdle(detail.id);
    const done = h.service.getBatchDetail(detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(1);
    expect(textCalls).toBe(2);
    expect(done.recipients[0]?.error).toBeNull();
  });

  test('missing msgId signal from gateway also stops the batch', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw new RateLimitSignalError();
    };
    const detail = await setupBatch(h, { rows: [',0900000001,An,Goi A'], template: 'Chào {{ten}}' });
    const stopped = await runToIdle(h, detail.id);
    expect(stopped.status).toBe('rate_limited');
    expect(stopped.counts.held).toBe(1);
    expect(h.gateway.calls.length).toBe(1);
  });

  test('rate-limit on attachment after text marks partial retryable; resume sends only attachments', async () => {
    const h = createHarness();
    let attachmentCalls = 0;
    h.gateway.attachmentsHandler = async () => {
      attachmentCalls++;
      if (attachmentCalls === 1) throw Object.assign(new Error('Vượt quá số request cho phép'), { code: 221 });
      return { msgIds: ['file-ok'] };
    };
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A'],
      template: 'Chào {{ten}}',
      attachments: [{ name: 'tai-lieu.pdf', buffer: PDF_BYTES }],
    });
    const stopped = await runToIdle(h, detail.id);
    expect(stopped.status).toBe('rate_limited');
    const partial = stopped.recipients[0];
    expect(partial?.status).toBe('partial');
    expect(partial?.textSent).toBe(true);
    expect(partial?.attachmentsSent).toBe(false);
    expect(partial?.retryAttachment).toBe(true);
    expect(partial?.error).toContain('gửi tệp');
    expect(h.gateway.calls.map((call) => call.stage)).toEqual(['text', 'attachments']);

    h.advance(60_001);
    h.service.resumeBatch(detail.id);
    await h.service.waitForIdle(detail.id);
    const done = h.service.getBatchDetail(detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(1);
    expect(h.gateway.calls.filter((call) => call.stage === 'text').length).toBe(1);
    expect(h.gateway.calls.filter((call) => call.stage === 'attachments').length).toBe(2);
    expect(done.recipients[0]?.attachmentsSent).toBe(true);
    expect(done.recipients[0]?.error).toBeNull();
  });

  test('attachment network failure after text marks partial without retrying text', async () => {
    const h = createHarness();
    h.gateway.attachmentsHandler = async () => {
      throw new TypeError('fetch failed');
    };
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A'],
      template: 'Chào {{ten}}',
      attachments: [{ name: 'tai-lieu.pdf', buffer: PDF_BYTES }],
    });
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.partial).toBe(1);
    expect(done.counts.sent).toBe(0);
    expect(done.processedCount).toBe(1);
    const recipient = done.recipients[0];
    expect(recipient?.status).toBe('partial');
    expect(recipient?.textSent).toBe(true);
    expect(recipient?.attachmentsSent).toBe(false);
    expect(recipient?.retryAttachment).toBe(false);
    expect(recipient?.error).toContain('gửi tệp lỗi');
    expect(recipient?.error).toContain('fetch failed');
    expect(h.gateway.calls.filter((call) => call.stage === 'text').length).toBe(1);
    expect(h.gateway.calls.filter((call) => call.stage === 'attachments').length).toBe(2);
  });
});

describe('pause, resume and recovery', () => {
  test('pause during delay stops before next recipient and resume continues', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}}',
      settings: { delayMinSec: 1, delayMaxSec: 1, pauseEvery: 10, pauseMinSec: 0 },
    });
    let pausedOnce = false;
    h.setSleepHook(() => {
      if (!pausedOnce) {
        pausedOnce = true;
        h.service.pauseBatch(detail.id);
      }
    });
    h.service.startBatch(detail.id, true);
    await h.service.waitForIdle(detail.id);
    let current = h.service.getBatchDetail(detail.id);
    expect(current.status).toBe('paused');
    expect(current.pauseReason).toBe('user');
    expect(current.counts.sent).toBe(1);
    expect(current.counts.pending).toBe(1);
    expect(h.sleepCalls).toContain(1000);

    h.setSleepHook(null);
    h.service.resumeBatch(detail.id);
    await h.service.waitForIdle(detail.id);
    current = h.service.getBatchDetail(detail.id);
    expect(current.status).toBe('completed');
    expect(current.counts.sent).toBe(2);
  });

  test('recoverInterrupted restores running batches and sending recipients', async () => {
    const h = createHarness();
    const detail = await setupBatch(h, {
      rows: [',0900000001,An,Goi A', ',0900000002,Bình,Goi B'],
      template: 'Chào {{ten}}',
    });
    const [first, second] = detail.recipients;
    if (!first || !second) throw new Error('missing recipients');
    h.store.updateRecipient(first.id, { status: 'sending', textSent: true, attachmentsSent: false }, h.now());
    h.store.updateRecipient(second.id, { status: 'sending' }, h.now());
    h.store.updateBatch(detail.id, { status: 'running', startedAt: h.now() }, h.now());
    h.store.recoverInterrupted(h.now());
    const batch = h.store.getBatch(detail.id);
    expect(batch?.status).toBe('paused');
    expect(batch?.pauseReason).toBe('interrupted');
    expect(batch?.error).toContain('Tiếp tục');
    const recipients = h.store.listRecipients(detail.id);
    expect(recipients[0]).toMatchObject({
      status: 'partial',
      textSent: true,
      attachmentsSent: false,
      retryAttachment: true,
    });
    expect(recipients[1]).toMatchObject({ status: 'held', retryAttachment: false });
  });
});

describe('validation and attachments', () => {
  test('validates settings and enforces minimum delay', () => {
    const h = createHarness(10);
    const created = h.service.createOrGetActiveBatch();
    const lowDelay = catchAppError(() =>
      h.service.updateSettings(created.id, { delayMinSec: 5, delayMaxSec: 20, pauseEvery: 25, pauseMinSec: 3 }),
    );
    expect(lowDelay.status).toBe(400);
    expect(lowDelay.message).toMatch(/Delay tối thiểu/);

    const reversed = catchAppError(() =>
      h.service.updateSettings(created.id, { delayMinSec: 20, delayMaxSec: 10, pauseEvery: 25, pauseMinSec: 3 }),
    );
    expect(reversed.message).toMatch(/Delay tối đa/);

    const decimal = catchAppError(() =>
      h.service.updateSettings(created.id, { delayMinSec: 15.5, delayMaxSec: 20, pauseEvery: 25, pauseMinSec: 3 }),
    );
    expect(decimal.message).toMatch(/số nguyên/);

    const updated = h.service.updateSettings(created.id, {
      delayMinSec: 10,
      delayMaxSec: 15,
      pauseEvery: 25,
      pauseMinSec: 3,
    });
    expect(updated.settings).toEqual({ delayMinSec: 10, delayMaxSec: 15, pauseEvery: 25, pauseMinSec: 3 });
  });

  test('validates file count, size, restricted extension and image metadata', async () => {
    const h = createHarness();
    h.gateway.limits = { maxFile: 2, maxSizeMb: 1, restrictedExt: ['exe'] };
    const created = h.service.createOrGetActiveBatch();
    await h.service.importFile(created.id, 'list.csv', encodeCsv([',0900000001,An,Goi A']));

    expect(
      catchAppError(() =>
        h.service.addAttachments(created.id, [{ name: 'virus.exe', buffer: Buffer.from('x') }]),
      ).message,
    ).toMatch(/không được Zalo cho phép/);
    expect(
      catchAppError(() =>
        h.service.addAttachments(created.id, [{ name: 'bad.png', buffer: Buffer.from('not-png') }]),
      ).message,
    ).toMatch(/kích thước ảnh/);
    expect(
      catchAppError(() =>
        h.service.addAttachments(created.id, [{ name: 'big.pdf', buffer: new Uint8Array(1024 * 1024 + 10) }]),
      ).message,
    ).toMatch(/vượt quá giới hạn 1 MB/);

    let detail = h.service.addAttachments(created.id, [{ name: 'anh.png', buffer: PNG_BYTES }]);
    expect(detail.attachments.length).toBe(1);
    expect(detail.attachments[0]).toMatchObject({ name: 'anh.png', kind: 'image', width: 1, height: 1 });
    detail = h.service.addAttachments(created.id, [{ name: 'tai-lieu.pdf', buffer: PDF_BYTES }]);
    expect(detail.attachments.length).toBe(2);
    expect(detail.attachmentValidation.ok).toBe(true);
    expect(
      catchAppError(() =>
        h.service.addAttachments(created.id, [{ name: 'them.pdf', buffer: PDF_BYTES }]),
      ).message,
    ).toMatch(/Tối đa 2 tệp/);

    const attachmentId = detail.attachments[0]?.id;
    if (!attachmentId) throw new Error('missing attachment id');
    detail = h.service.deleteAttachment(created.id, attachmentId);
    expect(detail.attachments.length).toBe(1);
    expect(detail.attachments[0]?.name).toBe('tai-lieu.pdf');
  });
});

describe('stranger resolution and friend-request batches', () => {
  test('resolves non-friend phone via findUser and non-friend UID directly', async () => {
    const h = createHarness();
    const lookupPhones: string[] = [];
    h.gateway.findUserHandler = async (phone) => {
      lookupPhones.push(phone);
      if (phone === '0911000001') {
        return { userId: 'stranger-1', displayName: 'Người Lạ', zaloName: 'la', phoneNumber: '' };
      }
      return null;
    };
    const detail = await setupBatch(h, {
      rows: [',0911000001,Lạ,Goi L', 'stranger-uid,,Lạ UID,Goi U', ',0911000099,Không có,Goi X'],
      template: 'Chào {{ten}}',
    });
    expect(detail.counts.pending).toBe(2);
    expect(detail.counts.invalid).toBe(1);
    expect(lookupPhones).toEqual(['0911000001', '0911000099']);
    const byPhone = detail.recipients.find((recipient) => recipient.rowIndex === 2);
    expect(byPhone).toMatchObject({ resolvedUid: 'stranger-1', displayName: 'Người Lạ', status: 'pending' });
    const byUid = detail.recipients.find((recipient) => recipient.rowIndex === 3);
    expect(byUid).toMatchObject({ resolvedUid: 'stranger-uid', displayName: 'stranger-uid', status: 'pending' });
    const invalid = detail.recipients.find((recipient) => recipient.rowIndex === 4);
    expect(invalid?.status).toBe('invalid');
    expect(invalid?.identityError).toContain('Không tìm thấy người dùng Zalo');
    const done = await runToIdle(h, detail.id);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(2);
    expect(h.gateway.calls.map((call) => call.uid)).toEqual(['stranger-1', 'stranger-uid']);
  });

  test('dedupes phone lookups per import and aborts import on rate-limit lookup errors', async () => {
    const h = createHarness();
    let lookups = 0;
    h.gateway.findUserHandler = async () => {
      lookups++;
      return { userId: 'stranger-1', displayName: 'Lạ', zaloName: '', phoneNumber: '' };
    };
    const created = h.service.createOrGetActiveBatch();
    const first = await h.service.importFile(
      created.id,
      'list.csv',
      encodeCsv([',0911000001,Lạ A,x', ',+84911000001,Lạ B,y']),
    );
    expect(lookups).toBe(1);
    expect(first.counts.pending).toBe(1);
    expect(first.counts.duplicate).toBe(1);

    h.gateway.findUserHandler = async () => {
      throw Object.assign(new Error('Vượt quá số request cho phép'), { code: 221 });
    };
    const error = await h.service
      .importFile(created.id, 'list2.csv', encodeCsv([',0911000099,Lỗi,x']))
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppError);
    if (error instanceof AppError) {
      expect(error.status).toBe(502);
      expect(error.message).toContain('Không tra cứu được số điện thoại');
    }
    const unchanged = h.service.getBatchDetail(created.id);
    expect(unchanged.recipients.map((recipient) => recipient.resolvedUid)).toEqual(['stranger-1', 'stranger-1']);
  });

  test('caption-stage blocked error marks needs_friend; attachment-stage error after text stays partial', async () => {
    const h = createHarness();
    h.gateway.captionHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const captionBatch = await setupBatch(h, {
      rows: [',0900000001,An,Goi A'],
      template: 'Chào {{ten}}',
      attachments: [{ name: 'anh.png', buffer: PNG_BYTES }],
    });
    const captionDone = await runToIdle(h, captionBatch.id);
    expect(captionDone.counts.needs_friend).toBe(1);
    expect(captionDone.recipients[0]?.status).toBe('needs_friend');
    expect(captionDone.friendBatchId).toBeTruthy();
    expect(h.gateway.calls.map((call) => call.stage)).toEqual(['caption']);

    const h2 = createHarness();
    h2.gateway.attachmentsHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const attachBatch = await setupBatch(h2, {
      rows: [',0900000001,An,Goi A'],
      template: 'Chào {{ten}}',
      attachments: [{ name: 'tai-lieu.pdf', buffer: PDF_BYTES }],
    });
    const attachDone = await runToIdle(h2, attachBatch.id);
    expect(attachDone.counts.partial).toBe(1);
    expect(attachDone.counts.needs_friend).toBe(0);
    expect(attachDone.friendBatchId).toBeNull();
    expect(attachDone.recipients[0]?.status).toBe('partial');
    expect(attachDone.recipients[0]?.textSent).toBe(true);
  });

  test('greeting validates rendered length at 150 Unicode characters and is required before start', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, { rows: ['s1,,Lạ Một,Goi A'], template: 'Chào {{ten}}' });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    expect(catchAppError(() => h.service.startBatch(friendId, true)).status).toBe(400);

    const tooLong = h.service.setTemplate(friendId, 'ạ'.repeat(151));
    expect(tooLong.templateErrors).toEqual([]);
    expect(tooLong.counts.invalid).toBe(1);
    expect(tooLong.recipients[0]?.status).toBe('invalid');
    expect(tooLong.recipients[0]?.renderError).toContain('150');

    const exact = h.service.setTemplate(friendId, 'ạ'.repeat(150));
    expect(exact.counts.pending).toBe(1);
    expect(exact.recipients[0]?.renderedText).toBe('ạ'.repeat(150));

    const withPlaceholder = h.service.setTemplate(friendId, 'Chào {{ten}}, kết bạn nhé');
    expect(withPlaceholder.templateErrors).toEqual([]);
    expect(withPlaceholder.recipients[0]?.status).toBe('pending');
    expect(withPlaceholder.recipients[0]?.renderedText).toBe('Chào Lạ Một, kết bạn nhé');
    expect(
      catchAppError(() => h.service.addAttachments(friendId, [{ name: 'a.pdf', buffer: PDF_BYTES }])).status,
    ).toBe(409);
    const sourceRecipientId = source.recipients[0]?.id;
    if (sourceRecipientId === undefined) throw new Error('missing source recipient');
    const wrongKind = await h.service.sendFriendRequestNow(source.id, sourceRecipientId).catch((err: unknown) => err);
    expect(wrongKind).toBeInstanceOf(AppError);
    if (wrongKind instanceof AppError) expect(wrongKind.status).toBe(400);
  });

  test('sends friend requests with success, 225, 222 and already-friend outcomes', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, {
      rows: ['s1,,Lạ 1,Goi A', 's2,,Lạ 2,Goi B', 's3,,Lạ 3,Goi C', 's4,,Lạ 4,Goi D'],
      template: 'Chào {{ten}}',
    });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    h.service.setTemplate(friendId, 'Chào {{ten}}, kết bạn nhé');
    h.gateway.friends.push({ userId: 's4', displayName: 'Đã Là Bạn', zaloName: '', phoneNumber: '' });
    h.gateway.friendRequestHandler = async (uid) => {
      if (uid === 's2') throw Object.assign(new Error('Đã là bạn bè'), { code: 225 });
      if (uid === 's3') throw Object.assign(new Error('Họ đã gửi lời mời trước'), { code: 222 });
    };
    h.service.updateSettings(friendId, { delayMinSec: 0, delayMaxSec: 0, pauseEvery: 100, pauseMinSec: 0 });
    const done = await runToIdle(h, friendId);
    expect(done.status).toBe('completed');
    const byUid = new Map(done.recipients.map((recipient) => [recipient.resolvedUid, recipient]));
    expect(byUid.get('s1')?.status).toBe('sent');
    expect(byUid.get('s2')?.status).toBe('already_friend');
    expect(byUid.get('s3')?.status).toBe('sent');
    expect(byUid.get('s4')?.status).toBe('already_friend');
    expect(done.counts.sent).toBe(2);
    expect(done.counts.already_friend).toBe(2);
    expect(done.processedCount).toBe(4);
    expect(done.sendableCount).toBe(4);
    expect(
      h.gateway.calls
        .filter((call) => call.stage === 'friend-request')
        .map((call) => call.uid),
    ).toEqual(['s1', 's2', 's3']);
    expect(
      h.gateway.calls.find((call) => call.stage === 'friend-request' && call.uid === 's1')?.text,
    ).toBe('Chào Lạ 1, kết bạn nhé');
  });

  test('215 marks failed and can be retried manually via sendFriendRequestNow', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, { rows: ['s1,,Lạ 1,Goi A'], template: 'Chào {{ten}}' });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    h.service.setTemplate(friendId, 'Chào {{ten}}, kết bạn nhé');
    h.service.updateSettings(friendId, { delayMinSec: 0, delayMaxSec: 0, pauseEvery: 10, pauseMinSec: 0 });
    h.gateway.friendRequestHandler = async () => {
      throw Object.assign(new Error('Người nhận có thể đã chặn bạn'), { code: 215 });
    };
    const failedDone = await runToIdle(h, friendId);
    expect(failedDone.status).toBe('completed');
    expect(failedDone.recipients[0]?.status).toBe('failed');
    expect(failedDone.recipients[0]?.error).toContain('mã 215');

    const recipientId = failedDone.recipients[0]?.id;
    if (recipientId === undefined) throw new Error('missing recipient');
    h.gateway.friendRequestHandler = async () => { };
    const retried = await h.service.sendFriendRequestNow(friendId, recipientId);
    expect(retried.status).toBe('completed');
    expect(retried.recipients[0]?.status).toBe('sent');
    expect(retried.counts.sent).toBe(1);
  });

  test('manual send works in draft and completes the batch when no pending remain', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, {
      rows: ['s1,,Lạ 1,Goi A', 's2,,Lạ 2,Goi B'],
      template: 'Chào {{ten}}',
    });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    h.service.setTemplate(friendId, 'Chào {{ten}}, kết bạn nhé');
    const draft = h.service.getBatchDetail(friendId);
    expect(draft.status).toBe('draft');
    const [first, second] = draft.recipients;
    if (!first || !second) throw new Error('missing recipients');
    const afterFirst = await h.service.sendFriendRequestNow(friendId, first.id);
    expect(afterFirst.status).toBe('draft');
    expect(afterFirst.recipients.find((recipient) => recipient.id === first.id)?.status).toBe('sent');
    const afterSecond = await h.service.sendFriendRequestNow(friendId, second.id);
    expect(afterSecond.status).toBe('completed');
    expect(afterSecond.counts.sent).toBe(2);
  });

  test('manual send is rejected while the batch is running', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, {
      rows: ['s1,,Lạ 1,Goi A', 's2,,Lạ 2,Goi B'],
      template: 'Chào {{ten}}',
    });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    h.service.setTemplate(friendId, 'Chào {{ten}}');
    h.service.updateSettings(friendId, { delayMinSec: 1, delayMaxSec: 1, pauseEvery: 10, pauseMinSec: 0 });
    const detail = h.service.getBatchDetail(friendId);
    const secondId = detail.recipients[1]?.id;
    if (secondId === undefined) throw new Error('missing recipient');
    const manualPromises: Promise<BatchDetail>[] = [];
    h.setSleepHook(() => {
      if (manualPromises.length === 0) manualPromises.push(h.service.sendFriendRequestNow(friendId, secondId));
    });
    h.service.startBatch(friendId, true);
    await h.service.waitForIdle(friendId);
    const manualPromise = manualPromises[0];
    if (!manualPromise) throw new Error('manual send was not triggered while running');
    const runningError = await manualPromise.catch((err: unknown) => err);
    expect(runningError).toBeInstanceOf(AppError);
    if (runningError instanceof AppError) expect(runningError.status).toBe(409);
  });

  test('manual send is rejected during rate-limit cooldown and allowed after cooldown', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, {
      rows: ['s1,,Lạ 1,Goi A', 's2,,Lạ 2,Goi B'],
      template: 'Chào {{ten}}',
    });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    h.service.setTemplate(friendId, 'Chào {{ten}}');
    h.service.updateSettings(friendId, { delayMinSec: 0, delayMaxSec: 0, pauseEvery: 10, pauseMinSec: 0 });
    let failOnce = true;
    h.gateway.friendRequestHandler = async (uid) => {
      if (uid === 's1' && failOnce) {
        failOnce = false;
        throw Object.assign(new Error('Vượt quá số request cho phép'), { code: 221 });
      }
    };
    const stopped = await runToIdle(h, friendId);
    expect(stopped.status).toBe('rate_limited');
    expect(stopped.counts.held).toBe(1);
    const held = stopped.recipients.find((recipient) => recipient.status === 'held');
    if (!held) throw new Error('missing held recipient');
    const blocked = await h.service.sendFriendRequestNow(friendId, held.id).catch((err: unknown) => err);
    expect(blocked).toBeInstanceOf(AppError);
    if (blocked instanceof AppError) {
      expect(blocked.status).toBe(409);
      expect(blocked.extra?.cooldownUntil).toBe(stopped.cooldownUntil);
    }
    h.advance(60_001);
    const sent = await h.service.sendFriendRequestNow(friendId, held.id);
    expect(sent.recipients.find((recipient) => recipient.id === held.id)?.status).toBe('sent');
  });

  test('pause and resume work for a friend-request batch', async () => {
    const h = createHarness();
    h.gateway.textHandler = async () => {
      throw Object.assign(new Error('Không thể nhận tin nhắn từ bạn'), { code: 123 });
    };
    const source = await setupBatch(h, {
      rows: ['s1,,Lạ 1,Goi A', 's2,,Lạ 2,Goi B'],
      template: 'Chào {{ten}}',
    });
    const sourceDone = await runToIdle(h, source.id);
    const friendId = sourceDone.friendBatchId;
    if (!friendId) throw new Error('missing friend batch');
    h.service.setTemplate(friendId, 'Chào {{ten}}');
    h.service.updateSettings(friendId, { delayMinSec: 1, delayMaxSec: 1, pauseEvery: 10, pauseMinSec: 0 });
    let pausedOnce = false;
    h.setSleepHook(() => {
      if (!pausedOnce) {
        pausedOnce = true;
        h.service.pauseBatch(friendId);
      }
    });
    h.service.startBatch(friendId, true);
    await h.service.waitForIdle(friendId);
    const paused = h.service.getBatchDetail(friendId);
    expect(paused.status).toBe('paused');
    expect(paused.counts.sent).toBe(1);
    expect(paused.counts.pending).toBe(1);
    h.setSleepHook(null);
    h.service.resumeBatch(friendId);
    await h.service.waitForIdle(friendId);
    const done = h.service.getBatchDetail(friendId);
    expect(done.status).toBe('completed');
    expect(done.counts.sent).toBe(2);
  });
});
