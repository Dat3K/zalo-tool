import { describe, expect, test } from 'bun:test';
import { RateLimitSignalError, classifySendError, formatSendError } from '../src/errors';

describe('classifySendError', () => {
  test('detects rate limit signals', () => {
    expect(classifySendError(new RateLimitSignalError())).toBe('rate_limit');
    expect(classifySendError({ name: 'RateLimitSignalError', message: 'missing msgId' })).toBe('rate_limit');
    expect(classifySendError({ name: 'ZaloApiError', code: 221, message: 'Vượt quá số request cho phép' })).toBe(
      'rate_limit',
    );
    expect(classifySendError(new Error('Zalo đang rate limit, thử lại sau'))).toBe('rate_limit');
  });

  test('classifies blocked-stranger messages as needs_friend and other 123 errors as recipient', () => {
    expect(classifySendError({ name: 'ZaloApiError', code: 123, message: 'Không thể nhận tin nhắn từ bạn' })).toBe(
      'needs_friend',
    );
    expect(classifySendError(new Error('Không thể nhận tin nhắn từ bạn'))).toBe('needs_friend');
    expect(classifySendError({ name: 'ZaloApiError', code: 123, message: 'Người nhận không hợp lệ' })).toBe(
      'recipient',
    );
  });

  test('detects transient network errors including nested causes', () => {
    expect(classifySendError(new TypeError('fetch failed'))).toBe('transient');
    expect(classifySendError(Object.assign(new Error('connect'), { code: 'ECONNRESET' }))).toBe('transient');
    const nested = new Error('outer', { cause: new Error('getaddrinfo ENOTFOUND chat.zalo.me') });
    expect(classifySendError(nested)).toBe('transient');
  });

  test('detects auth errors and leaves unknown API errors as unknown', () => {
    expect(classifySendError(new Error('Đăng nhập thất bại'))).toBe('auth');
    expect(classifySendError({ name: 'ZaloApiError', code: 114, message: 'Tham số không hợp lệ' })).toBe('unknown');
    expect(classifySendError({ name: 'ZaloApiError', code: 999, message: 'Lỗi gửi tin giả lập' })).toBe('unknown');
  });
});

describe('formatSendError', () => {
  test('appends numeric API code to the message', () => {
    expect(formatSendError({ code: 221, message: 'Vượt quá số request cho phép' })).toBe(
      'Vượt quá số request cho phép (mã 221)',
    );
    expect(formatSendError(new Error('fetch failed'))).toBe('fetch failed');
    expect(formatSendError(null)).toBe('Lỗi không xác định');
  });
});
