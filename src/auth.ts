import fs from 'node:fs';
import path from 'node:path';
import { LoginQRCallbackEventType } from 'zca-js';
import type { API as ZaloApi, Credentials, LoginQRCallbackEvent } from 'zca-js';
import type { AccountInfo, QrState, SessionLimits, SessionState } from '../shared/types';
import { formatSendError } from './errors';
import type { FriendRecord, FriendSyncResult } from './friends';
import { normalizePhone } from './phone';
import { MockZaloGateway, RealZaloGateway, createZaloClient } from './gateway';
import type { AccountGateway } from './gateway';

export interface AuthManagerOptions {
  dataDir: string;
  mock: boolean;
}

function isAbortedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'ZaloApiLoginQRAborted' || /aborted/i.test(err.message);
}

function readCredentials(filePath: string): Credentials | null {
  if (!fs.existsSync(filePath)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  if (!('imei' in raw) || typeof raw.imei !== 'string' || raw.imei.trim() === '') return null;
  if (!('userAgent' in raw) || typeof raw.userAgent !== 'string' || raw.userAgent.trim() === '') return null;
  if (!('cookie' in raw) || !Array.isArray(raw.cookie)) return null;
  const language = 'language' in raw && typeof raw.language === 'string' ? raw.language : 'vi';
  const cookie: Credentials['cookie'] = raw.cookie as Credentials['cookie'];
  return { cookie, imei: raw.imei, userAgent: raw.userAgent, language };
}

export class AuthManager {
  readonly mock: boolean;
  private readonly credentialsPath: string;
  private gateway: AccountGateway | null = null;
  private mockGateway: MockZaloGateway | null = null;
  private account: AccountInfo | null = null;
  private initializing = false;
  private initError: string | null = null;
  private qr: QrState = { status: 'idle', version: 0, hasImage: false, scannedBy: null, error: null };
  private qrImageBase64: string | null = null;
  private qrAbort: (() => void) | null = null;
  private qrFlow = 0;
  private friendsCache: { friends: FriendRecord[]; syncedAt: number } | null = null;
  private phoneCache = new Map<string, FriendRecord | null>();

  constructor(options: AuthManagerOptions) {
    this.mock = options.mock;
    this.credentialsPath = path.join(options.dataDir, 'credentials.json');
  }

  async init(): Promise<void> {
    this.phoneCache.clear();
    if (this.mock) {
      this.mockGateway = new MockZaloGateway();
      this.gateway = this.mockGateway;
      this.account = { uid: 'mock-account-uid', name: 'Tài khoản Zalo (Mock)', avatar: null };
      this.initializing = false;
      return;
    }
    if (!fs.existsSync(this.credentialsPath)) return;
    this.initializing = true;
    try {
      const credentials = readCredentials(this.credentialsPath);
      if (!credentials) {
        this.initError = 'File phiên đăng nhập đã lưu không hợp lệ. Hãy đăng nhập lại bằng mã QR.';
        return;
      }
      const zalo = createZaloClient();
      const api = await zalo.login(credentials);
      this.gateway = new RealZaloGateway(api);
      try {
        this.account = await this.gateway.fetchAccountInfo();
      } catch {
        const context = api.getContext();
        this.account = { uid: context.uid, name: context.uid, avatar: null };
      }
      this.initError = null;
    } catch (err) {
      this.gateway = null;
      this.account = null;
      this.initError = `Không thể dùng phiên đăng nhập đã lưu: ${formatSendError(err)}`;
    } finally {
      this.initializing = false;
    }
  }

  getSessionState(): SessionState {
    return {
      loggedIn: this.gateway !== null,
      initializing: this.initializing,
      mock: this.mock,
      account: this.account,
      qr: { ...this.qr },
      error: this.initError,
    };
  }

  getGateway(): AccountGateway | null {
    return this.gateway;
  }

  getSharefileLimits(): SessionLimits | null {
    if (!this.gateway) return null;
    try {
      return this.gateway.getSharefileLimits();
    } catch {
      return null;
    }
  }

  getQrImage(): Uint8Array | null {
    if (!this.qrImageBase64) return null;
    return Buffer.from(this.qrImageBase64, 'base64');
  }

  async getFriends(force = false): Promise<FriendSyncResult> {
    if (!this.gateway) throw new Error('Chưa đăng nhập Zalo');
    if (!force && this.friendsCache) {
      return { friends: this.friendsCache.friends, syncedAt: this.friendsCache.syncedAt };
    }
    const friends = await this.gateway.getAllFriends();
    const syncedAt = Date.now();
    this.friendsCache = { friends, syncedAt };
    return { friends, syncedAt };
  }

  async findUserByPhone(phone: string): Promise<FriendRecord | null> {
    if (!this.gateway) throw new Error('Chưa đăng nhập Zalo');
    const key = normalizePhone(phone) || phone.trim();
    if (this.phoneCache.has(key)) return this.phoneCache.get(key) ?? null;
    const user = await this.gateway.findUser(key);
    this.phoneCache.set(key, user);
    return user;
  }

  async startQrLogin(): Promise<SessionState> {
    this.phoneCache.clear();
    if (this.mock) {
      this.mockGateway = this.mockGateway ?? new MockZaloGateway();
      this.gateway = this.mockGateway;
      this.account = await this.mockGateway.fetchAccountInfo();
      this.friendsCache = null;
      this.initError = null;
      this.qr = { status: 'success', version: this.qr.version + 1, hasImage: false, scannedBy: null, error: null };
      return this.getSessionState();
    }

    this.qrFlow += 1;
    const flowId = this.qrFlow;
    const previousAbort = this.qrAbort;
    this.qrAbort = null;
    if (previousAbort) {
      try {
        previousAbort();
      } catch {
        // Previous QR flow is already finished.
      }
    }
    this.qrImageBase64 = null;
    this.qr = { status: 'waiting', version: this.qr.version + 1, hasImage: false, scannedBy: null, error: null };

    const zalo = createZaloClient();
    void zalo
      .loginQR({}, (event) => this.handleQrEvent(flowId, event))
      .then(async (api) => {
        if (flowId !== this.qrFlow) return;
        await this.finishLogin(api);
      })
      .catch((err) => {
        if (flowId !== this.qrFlow) return;
        if (isAbortedError(err)) {
          this.qr = { ...this.qr, status: 'idle', hasImage: false };
          return;
        }
        this.qr = { ...this.qr, status: 'error', error: formatSendError(err), hasImage: false };
      });

    return this.getSessionState();
  }

  private handleQrEvent(flowId: number, event: LoginQRCallbackEvent): void {
    if (flowId !== this.qrFlow) return;
    switch (event.type) {
      case LoginQRCallbackEventType.QRCodeGenerated:
        this.qrImageBase64 = event.data.image;
        this.qrAbort = () => {
          event.actions.abort();
        };
        this.qr = {
          status: 'waiting',
          version: this.qr.version + 1,
          hasImage: true,
          scannedBy: null,
          error: null,
        };
        break;
      case LoginQRCallbackEventType.QRCodeExpired:
        this.qrImageBase64 = null;
        this.qr = { ...this.qr, status: 'expired', hasImage: false, scannedBy: null };
        break;
      case LoginQRCallbackEventType.QRCodeScanned:
        this.qr = { ...this.qr, status: 'scanned', scannedBy: event.data.display_name || '' };
        break;
      case LoginQRCallbackEventType.QRCodeDeclined:
        this.qrImageBase64 = null;
        this.qr = {
          ...this.qr,
          status: 'declined',
          hasImage: false,
          error: 'Bạn đã từ chối đăng nhập trên điện thoại.',
        };
        break;
      case LoginQRCallbackEventType.GotLoginInfo:
        break;
    }
  }

  private async finishLogin(api: ZaloApi): Promise<void> {
    this.phoneCache.clear();
    this.gateway = new RealZaloGateway(api);
    try {
      this.account = await this.gateway.fetchAccountInfo();
    } catch {
      const context = api.getContext();
      this.account = { uid: context.uid, name: this.qr.scannedBy || context.uid, avatar: null };
    }
    this.friendsCache = null;
    this.persistCredentials(api);
    this.qrAbort = null;
    this.initError = null;
    this.qr = { status: 'success', version: this.qr.version, hasImage: false, scannedBy: null, error: null };
  }

  private persistCredentials(api: ZaloApi): void {
    try {
      const context = api.getContext();
      const cookieJar = context.cookie.toJSON();
      const credentials = {
        version: 1,
        savedAt: Date.now(),
        cookie: cookieJar?.cookies ?? [],
        imei: context.imei,
        userAgent: context.userAgent,
        language: context.language || 'vi',
      };
      fs.mkdirSync(path.dirname(this.credentialsPath), { recursive: true });
      fs.writeFileSync(this.credentialsPath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
    } catch {
      // Login still works in-memory even if credentials cannot be saved.
    }
  }

  async logout(): Promise<void> {
    this.qrFlow += 1;
    const abort = this.qrAbort;
    this.qrAbort = null;
    if (abort) {
      try {
        abort();
      } catch {
        // QR flow already ended.
      }
    }
    if (this.gateway) {
      try {
        await this.gateway.logout();
      } catch {
        // Ignore remote logout errors; local session is cleared below.
      }
    }
    this.gateway = null;
    this.account = null;
    this.friendsCache = null;
    this.phoneCache.clear();
    this.qrImageBase64 = null;
    this.initError = null;
    this.qr = { status: 'idle', version: this.qr.version + 1, hasImage: false, scannedBy: null, error: null };
    if (!this.mock) {
      try {
        fs.rmSync(this.credentialsPath, { force: true });
      } catch {
        // Nothing else to do if the file cannot be removed.
      }
    }
  }
}
