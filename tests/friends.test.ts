import { describe, expect, test } from 'bun:test';
import { findIdentityColumns, resolveRecipients } from '../src/friends';
import type { FriendRecord } from '../src/friends';
import { normalizePhone } from '../src/phone';

const FRIENDS: FriendRecord[] = [
  { userId: 'u-an', displayName: 'Nguyễn Văn An', zaloName: 'an', phoneNumber: '0900000001' },
  { userId: 'u-binh', displayName: '', zaloName: 'binh.zalo', phoneNumber: '+84900000002' },
  { userId: 'u-cuong', displayName: 'Lê Văn Cường', zaloName: 'cuong', phoneNumber: '' },
];

function row(rowIndex: number, values: Record<string, string>) {
  return { rowIndex, values };
}

describe('normalizePhone', () => {
  test('canonicalizes Vietnamese prefixes to local 0xxxxxxxxx form', () => {
    expect(normalizePhone('0900000001')).toBe('0900000001');
    expect(normalizePhone('+84 900 000 001')).toBe('0900000001');
    expect(normalizePhone('+840900000001')).toBe('0900000001');
    expect(normalizePhone('84900000001')).toBe('0900000001');
    expect(normalizePhone('0084900000001')).toBe('0900000001');
    expect(normalizePhone('090.000.0001')).toBe('0900000001');
    expect(normalizePhone('(090) 000-0001')).toBe('0900000001');
    expect(normalizePhone('938412345')).toBe('0938412345');
    expect(normalizePhone('2438221234')).toBe('02438221234');
    expect(normalizePhone('')).toBe('');
    expect(normalizePhone('   ')).toBe('');
  });
});

describe('findIdentityColumns', () => {
  test('finds identity columns case-insensitively', () => {
    expect(findIdentityColumns(['STT', 'Zalo_UID', 'SDT', 'ten'])).toEqual({
      uidColumn: 'Zalo_UID',
      phoneColumn: 'SDT',
    });
    expect(findIdentityColumns(['ten', 'goi'])).toEqual({ uidColumn: null, phoneColumn: null });
  });
});

describe('resolveRecipients', () => {
  test('matches by UID or normalized phone; display name falls back to zaloName', () => {
    const headers = ['zalo_uid', 'sdt', 'ten'];
    const rows = [
      row(2, { zalo_uid: 'u-an', sdt: '', ten: 'An' }),
      row(3, { zalo_uid: '', sdt: '+84 900 000 002', ten: 'Bình' }),
      row(4, { zalo_uid: 'u-cuong', sdt: '', ten: 'Cường' }),
    ];
    const resolved = resolveRecipients(rows, headers, FRIENDS);
    expect(resolved.map((item) => item.resolvedUid)).toEqual(['u-an', 'u-binh', 'u-cuong']);
    expect(resolved.map((item) => item.displayName)).toEqual(['Nguyễn Văn An', 'binh.zalo', 'Lê Văn Cường']);
    expect(resolved.every((item) => item.identityError === null)).toBe(true);
  });

  test('prefers UID, falls back to phone when UID does not match, and reports unknown rows', () => {
    const headers = ['Zalo_UID', 'SDT'];
    const rows = [
      row(2, { Zalo_UID: 'u-an', SDT: '0900000002' }),
      row(3, { Zalo_UID: 'u-khong-ton-tai', SDT: '0900000002' }),
      row(4, { Zalo_UID: '', SDT: '0900000099' }),
      row(5, { Zalo_UID: '', SDT: '' }),
    ];
    const resolved = resolveRecipients(rows, headers, FRIENDS);
    expect(resolved[0]?.resolvedUid).toBe('u-an');
    expect(resolved[1]?.resolvedUid).toBe('u-binh');
    expect(resolved[2]?.identityError).toContain('0900000099');
    expect(resolved[3]?.identityError).toBe('Thiếu zalo_uid/sdt');
  });

  test('restores the leading zero Excel strips from phone cells, including placeholder data', () => {
    const headers = ['sdt', 'ten'];
    const rows = [
      row(2, { sdt: '900000001', ten: 'An' }),
      row(3, { sdt: '900000099', ten: 'Khác' }),
    ];
    const resolved = resolveRecipients(rows, headers, FRIENDS);
    expect(resolved[0]?.resolvedUid).toBe('u-an');
    expect(resolved[0]?.sdt).toBe('0900000001');
    expect(resolved[0]?.rawData.sdt).toBe('0900000001');
    expect(resolved[1]?.identityError).toContain('0900000099');
  });

  test('marks duplicate valid recipients by first row number', () => {
    const rows = [
      row(2, { zalo_uid: '', sdt: '0900000001' }),
      row(3, { zalo_uid: 'u-an', sdt: '' }),
      row(4, { zalo_uid: '', sdt: '+84900000002' }),
    ];
    const resolved = resolveRecipients(rows, ['zalo_uid', 'sdt'], FRIENDS);
    expect(resolved[0]?.duplicateOf).toBeNull();
    expect(resolved[1]?.duplicateOf).toBe(2);
    expect(resolved[2]?.duplicateOf).toBeNull();
  });

  test('reports missing identity columns', () => {
    const resolved = resolveRecipients([row(2, { ten: 'An' })], ['ten'], FRIENDS);
    expect(resolved[0]?.identityError).toBe('File thiếu cột zalo_uid hoặc sdt');
  });
});
