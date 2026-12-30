export type SendErrorKind = 'rate_limit' | 'needs_friend' | 'recipient' | 'transient' | 'auth' | 'unknown';

/** Thrown by the gateway when Zalo accepts the request but returns no msgId (spam/rate-limit signal). */
export class RateLimitSignalError extends Error {
  constructor(message = 'Zalo không trả về msgId (có thể đang giới hạn gửi tin)') {
    super(message);
    this.name = 'RateLimitSignalError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function errorCode(err: unknown): number | null {
  if (!isRecord(err)) return null;
  const code = err.code;
  if (typeof code === 'number' && Number.isFinite(code)) return code;
  if (typeof code === 'string' && /^-?\d+$/.test(code)) return Number(code);
  return null;
}

function errorText(err: unknown, depth = 0): string {
  if (depth > 2) return '';
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.name, err.message);
  } else if (typeof err === 'string') {
    parts.push(err);
  } else if (isRecord(err)) {
    try {
      parts.push(JSON.stringify(err));
    } catch {
      parts.push(String(err));
    }
  } else {
    parts.push(String(err));
  }
  if (isRecord(err)) {
    if (typeof err.code === 'string') parts.push(err.code);
    if (err.cause !== undefined) parts.push(errorText(err.cause, depth + 1));
  }
  return parts.join(' ');
}

const RATE_LIMIT_RE =
  /vượt quá số request|vuot qua so request|quá giới hạn|qua gioi han|rate[\s_-]?limit|too many requests|spam|tần suất|tan suat/i;
const NEEDS_FRIEND_RE = /không thể nhận tin nhắn từ bạn|khong the nhan tin nhan tu ban/i;
const AUTH_RE = /not logged in|chưa đăng nhập|session expired|phiên đăng nhập[^.]*hết hạn|mất phiên|đăng nhập thất bại/i;
const TRANSIENT_RE =
  /fetch failed|econn|etimedout|econnreset|econnrefused|enotfound|eai_again|socket|network|timeout|timed out|temporar|bad gateway|service unavailable|\b50[234]\b/i;

export function classifySendError(err: unknown): SendErrorKind {
  if (err instanceof RateLimitSignalError) return 'rate_limit';
  if (isRecord(err) && err.name === 'RateLimitSignalError') return 'rate_limit';

  const code = errorCode(err);
  const text = errorText(err);

  if (code === 221 || RATE_LIMIT_RE.test(text)) return 'rate_limit';
  if (NEEDS_FRIEND_RE.test(text)) return 'needs_friend';
  if (code === 123) return 'recipient';
  if (AUTH_RE.test(text)) return 'auth';
  if (code === null && (err instanceof TypeError || TRANSIENT_RE.test(text))) return 'transient';
  return 'unknown';
}

export function formatSendError(err: unknown): string {
  if (err === null || err === undefined) return 'Lỗi không xác định';
  let raw = '';
  if (err instanceof Error) raw = err.message;
  else if (typeof err === 'string') raw = err;
  else if (typeof err === 'object' && 'message' in err && typeof err.message === 'string') raw = err.message;
  else {
    try {
      raw = JSON.stringify(err) ?? String(err);
    } catch {
      raw = String(err);
    }
  }
  const message = raw.trim() ? raw.trim() : 'Lỗi không xác định';
  const code = errorCode(err);
  if (code !== null && code !== 0 && !message.includes(`mã ${code}`)) return `${message} (mã ${code})`;
  return message;
}
