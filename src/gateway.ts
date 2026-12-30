import path from 'node:path';
import { ThreadType, Zalo } from 'zca-js';
import type { API as ZaloApi } from 'zca-js';
import type { AccountInfo, SessionLimits } from '../shared/types';
import { RateLimitSignalError } from './errors';
import type { FriendRecord } from './friends';
import { imageMetadataGetter } from './imageMetadata';
import { normalizePhone } from './phone';

export interface SendStageResult {
  msgIds: string[];
}

export interface SendGateway {
  sendText(uid: string, text: string): Promise<SendStageResult>;
  sendCaption(uid: string, text: string, imagePath: string): Promise<SendStageResult>;
  sendAttachments(uid: string, paths: string[]): Promise<SendStageResult>;
}

export interface AccountGateway extends SendGateway {
  fetchAccountInfo(): Promise<AccountInfo>;
  getAllFriends(): Promise<FriendRecord[]>;
  findUser(phone: string): Promise<FriendRecord | null>;
  sendFriendRequest(uid: string, message: string): Promise<void>;
  getSharefileLimits(): SessionLimits;
  logout(): Promise<void>;
}

export type ZaloApiLike = Pick<
  ZaloApi,
  'sendMessage' | 'getContext' | 'getAllFriends' | 'findUser' | 'sendFriendRequest' | 'fetchAccountInfo' | 'logout'
>;

export function createZaloClient(): Zalo {
  return new Zalo({
    imageMetadataGetter,
    logging: false,
    checkUpdate: false,
    selfListen: false,
  });
}

function toPosixPath(filePath: string): string {
  // zca-js derives image fileName with filePath.split("/").pop(); forward slashes keep Windows paths safe.
  return path.resolve(filePath).replace(/\\/g, '/');
}

function extractMsgId(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || !('msgId' in result)) return null;
  const msgId = result.msgId;
  if (typeof msgId === 'number' && Number.isFinite(msgId) && msgId !== 0) return String(msgId);
  if (typeof msgId === 'string' && msgId.trim() !== '' && msgId !== '0') return msgId.trim();
  return null;
}

export class RealZaloGateway implements AccountGateway {
  private api: ZaloApiLike;

  constructor(api: ZaloApiLike) {
    this.api = api;
  }

  async sendText(uid: string, text: string): Promise<SendStageResult> {
    const response = await this.api.sendMessage({ msg: text }, uid, ThreadType.User);
    const msgId = extractMsgId(response.message);
    if (!msgId) throw new RateLimitSignalError();
    return { msgIds: [msgId] };
  }

  async sendCaption(uid: string, text: string, imagePath: string): Promise<SendStageResult> {
    const response = await this.api.sendMessage(
      { msg: text, attachments: [toPosixPath(imagePath)] },
      uid,
      ThreadType.User,
    );
    const ids = response.attachment.map(extractMsgId);
    if (ids.length !== 1 || ids.some((id) => id === null)) throw new RateLimitSignalError();
    return { msgIds: ids.filter((id): id is string => id !== null) };
  }

  async sendAttachments(uid: string, paths: string[]): Promise<SendStageResult> {
    const response = await this.api.sendMessage(
      { msg: '', attachments: paths.map(toPosixPath) },
      uid,
      ThreadType.User,
    );
    const ids = response.attachment.map(extractMsgId);
    if (ids.length !== paths.length || ids.some((id) => id === null)) throw new RateLimitSignalError();
    return { msgIds: ids.filter((id): id is string => id !== null) };
  }

  async fetchAccountInfo(): Promise<AccountInfo> {
    const context = this.api.getContext();
    let name = '';
    let avatar: string | null = null;
    try {
      const info = await this.api.fetchAccountInfo();
      const profile = info?.profile;
      if (profile) {
        name = profile.displayName || profile.zaloName || '';
        avatar = profile.avatar || null;
      }
    } catch {
      // Profile lookup is best-effort; uid still allows the session to work.
    }
    if (!context.uid) throw new Error('Không lấy được thông tin tài khoản Zalo');
    return { uid: context.uid, name: name || context.uid, avatar };
  }

  async getAllFriends(): Promise<FriendRecord[]> {
    const users = await this.api.getAllFriends();
    return users
      .filter((user) => Boolean(user?.userId))
      .map((user) => ({
        userId: String(user.userId),
        displayName: String(user.displayName ?? ''),
        zaloName: String(user.zaloName ?? ''),
        phoneNumber: String(user.phoneNumber ?? ''),
      }));
  }

  async findUser(phone: string): Promise<FriendRecord | null> {
    const user = await this.api.findUser(phone);
    if (!user || !user.uid) return null;
    return {
      userId: String(user.uid),
      displayName: String(user.display_name ?? ''),
      zaloName: String(user.zalo_name ?? ''),
      phoneNumber: '',
    };
  }

  async sendFriendRequest(uid: string, message: string): Promise<void> {
    await this.api.sendFriendRequest(message, uid);
  }

  getSharefileLimits(): SessionLimits {
    const sharefile = this.api.getContext().settings.features.sharefile;
    return {
      maxFile: Number(sharefile.max_file) || 1,
      maxSizeMb: Number(sharefile.max_size_share_file_v3) || 20,
      restrictedExt: Array.isArray(sharefile.restricted_ext_file)
        ? sharefile.restricted_ext_file.map((ext) => String(ext))
        : [],
    };
  }

  async logout(): Promise<void> {
    try {
      await this.api.logout();
    } catch {
      // Local session is cleared regardless of whether the remote logout succeeds.
    }
  }
}

export class MockGatewayError extends Error {
  code: number | null;

  constructor(message: string, code: number | null = null) {
    super(message);
    this.name = 'ZaloApiError';
    this.code = code;
  }
}

export const MOCK_STRANGERS: FriendRecord[] = [
  { userId: 'mock-stranger-open', displayName: 'Người Lạ Mở', zaloName: 'stranger.open', phoneNumber: '0911000001' },
  { userId: 'mock-stranger-blocked', displayName: 'Người Lạ Chặn Tin', zaloName: 'stranger.blocked', phoneNumber: '0911000002' },
  { userId: 'mock-stranger-fr-fail', displayName: 'Người Lạ Lỗi Kết Bạn', zaloName: 'stranger.frfail', phoneNumber: '0911000003' },
  { userId: 'mock-stranger-blocked-once', displayName: 'Người Lạ Lỗi Một Lần', zaloName: 'stranger.blockedonce', phoneNumber: '0911000004' },
];

export const MOCK_FRIENDS: FriendRecord[] = [
  { userId: 'mock-friend-1', displayName: 'Nguyễn Văn An', zaloName: 'an.nguyen', phoneNumber: '0900000001' },
  { userId: 'mock-friend-2', displayName: 'Trần Thị Bình', zaloName: 'binh.tran', phoneNumber: '0900000002' },
  { userId: 'mock-friend-3', displayName: 'Lê Văn Cường', zaloName: 'cuong.le', phoneNumber: '0900000003' },
  { userId: 'mock-friend-4', displayName: 'Phạm Thu Dung', zaloName: 'dung.pham', phoneNumber: '0900000004' },
  { userId: 'mock-ratelimit', displayName: 'Bạn Rate Limit', zaloName: 'ratelimit', phoneNumber: '0900000099' },
  { userId: 'mock-partial-ratelimit', displayName: 'Bạn Thiếu Tệp', zaloName: 'partial', phoneNumber: '0900000098' },
  { userId: 'mock-fail', displayName: 'Bạn Lỗi', zaloName: 'fail', phoneNumber: '0900000097' },
  { userId: 'mock-blocked', displayName: 'Bạn Chặn', zaloName: 'blocked', phoneNumber: '0900000096' },
  { userId: 'mock-transient-once', displayName: 'Bạn Chập Chờn', zaloName: 'transient', phoneNumber: '0900000095' },
  { userId: 'mock-ratelimit-once', displayName: 'Bạn Rate Limit Một Lần', zaloName: 'ratelimit-once', phoneNumber: '0900000094' },
];

export class MockZaloGateway implements AccountGateway {
  private friendList: FriendRecord[];
  private limits: SessionLimits;
  private counter = 0;
  private transientFailures = new Map<string, number>();
  private onceRateLimits = new Set<string>();
  private friendRequestOnceFailures = new Set<string>();

  constructor(options: { friends?: FriendRecord[]; limits?: SessionLimits } = {}) {
    this.friendList = options.friends ?? MOCK_FRIENDS;
    this.limits = options.limits ?? {
      maxFile: 10,
      maxSizeMb: 20,
      restrictedExt: ['exe', 'bat', 'cmd', 'msi', 'dll', 'scr'],
    };
  }

  private nextId(stage: string): string {
    this.counter++;
    return `mock-${stage}-${this.counter}`;
  }

  private checkFailure(uid: string, stage: 'text' | 'attachment'): void {
    if (uid === 'mock-ratelimit') throw new MockGatewayError('Vượt quá số request cho phép', 221);
    if (uid === 'mock-partial-ratelimit' && stage === 'attachment') {
      if (!this.onceRateLimits.has(uid)) {
        this.onceRateLimits.add(uid);
        throw new MockGatewayError('Vượt quá số request cho phép', 221);
      }
    }
    if (uid === 'mock-ratelimit-once') {
      if (!this.onceRateLimits.has(uid)) {
        this.onceRateLimits.add(uid);
        throw new MockGatewayError('Vượt quá số request cho phép', 221);
      }
    }
    if (uid === 'mock-fail') throw new MockGatewayError('Lỗi gửi tin giả lập', 999);
    if (
      uid === 'mock-blocked' ||
      uid === 'mock-stranger-blocked' ||
      uid === 'mock-stranger-blocked-once'
    ) {
      throw new MockGatewayError('Không thể nhận tin nhắn từ bạn', 123);
    }
    if (uid === 'mock-transient-once') {
      const key = `${uid}:${stage}`;
      const count = this.transientFailures.get(key) ?? 0;
      if (count === 0) {
        this.transientFailures.set(key, 1);
        throw new TypeError('fetch failed');
      }
    }
  }

  async sendText(uid: string, _text: string): Promise<SendStageResult> {
    this.checkFailure(uid, 'text');
    return { msgIds: [this.nextId('text')] };
  }

  async sendCaption(uid: string, _text: string, _imagePath: string): Promise<SendStageResult> {
    this.checkFailure(uid, 'text');
    return { msgIds: [this.nextId('caption')] };
  }

  async sendAttachments(uid: string, paths: string[]): Promise<SendStageResult> {
    this.checkFailure(uid, 'attachment');
    return { msgIds: paths.map(() => this.nextId('file')) };
  }

  async fetchAccountInfo(): Promise<AccountInfo> {
    return { uid: 'mock-account-uid', name: 'Tài khoản Zalo (Mock)', avatar: null };
  }

  async getAllFriends(): Promise<FriendRecord[]> {
    return this.friendList.map((friend) => ({ ...friend }));
  }

  async findUser(phone: string): Promise<FriendRecord | null> {
    const target = normalizePhone(phone);
    if (!target) return null;
    const found = [...this.friendList, ...MOCK_STRANGERS].find(
      (user) => normalizePhone(user.phoneNumber) === target,
    );
    return found ? { ...found } : null;
  }

  async sendFriendRequest(uid: string, _message: string): Promise<void> {
    if (uid === 'mock-stranger-fr-fail') throw new MockGatewayError('Không thể gửi lời mời kết bạn', 215);
    if (uid === 'mock-stranger-blocked-once' && !this.friendRequestOnceFailures.has(uid)) {
      this.friendRequestOnceFailures.add(uid);
      throw new MockGatewayError('Tạm thời không gửi được lời mời', 215);
    }
    if (uid === 'mock-ratelimit') throw new MockGatewayError('Vượt quá số request cho phép', 221);
  }

  getSharefileLimits(): SessionLimits {
    return { ...this.limits, restrictedExt: [...this.limits.restrictedExt] };
  }

  async logout(): Promise<void> {
    // Nothing remote to clear in mock mode.
  }
}
