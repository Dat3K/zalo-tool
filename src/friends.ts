import { normalizeKey } from './keys';
import { normalizePhone, restoreStrippedLeadingZero } from './phone';

export interface FriendRecord {
  userId: string;
  displayName: string;
  zaloName: string;
  phoneNumber: string;
}

export interface RecipientSourceRow {
  rowIndex: number;
  values: Record<string, string>;
}

export interface ResolvedRecipient {
  rowIndex: number;
  zaloUid: string;
  sdt: string;
  resolvedUid: string | null;
  displayName: string | null;
  identityError: string | null;
  duplicateOf: number | null;
  rawData: Record<string, string>;
}

export interface IdentityColumns {
  uidColumn: string | null;
  phoneColumn: string | null;
}

export interface FriendSyncResult {
  friends: FriendRecord[];
  syncedAt: number;
}

export function findIdentityColumns(headers: string[]): IdentityColumns {
  let uidColumn: string | null = null;
  let phoneColumn: string | null = null;
  for (const header of headers) {
    const key = normalizeKey(header);
    if (key === 'zalo_uid' && uidColumn === null) uidColumn = header;
    if (key === 'sdt' && phoneColumn === null) phoneColumn = header;
  }
  return { uidColumn, phoneColumn };
}

export function resolveRecipients(
  rows: RecipientSourceRow[],
  headers: string[],
  friends: FriendRecord[],
): ResolvedRecipient[] {
  const { uidColumn, phoneColumn } = findIdentityColumns(headers);
  const byUid = new Map<string, FriendRecord>();
  const byPhone = new Map<string, FriendRecord>();

  for (const friend of friends) {
    const userId = friend.userId.trim();
    if (!userId) continue;
    if (!byUid.has(userId)) byUid.set(userId, friend);
    const phone = normalizePhone(friend.phoneNumber);
    if (phone && !byPhone.has(phone)) byPhone.set(phone, friend);
  }

  const firstRowByUid = new Map<string, number>();

  return rows.map((row) => {
    const zaloUid = (uidColumn ? (row.values[uidColumn] ?? '') : '').trim();
    const rawSdt = (phoneColumn ? (row.values[phoneColumn] ?? '') : '').trim();
    const sdt = restoreStrippedLeadingZero(rawSdt);
    const normalizedPhone = normalizePhone(sdt);
    const rawData = phoneColumn && sdt !== rawSdt ? { ...row.values, [phoneColumn]: sdt } : row.values;

    let friend: FriendRecord | undefined;
    if (zaloUid) friend = byUid.get(zaloUid);
    if (!friend && normalizedPhone) friend = byPhone.get(normalizedPhone);

    if (!friend) {
      let identityError: string;
      if (!uidColumn && !phoneColumn) identityError = 'File thiếu cột zalo_uid hoặc sdt';
      else if (!zaloUid && !sdt) identityError = 'Thiếu zalo_uid/sdt';
      else if (zaloUid && sdt) identityError = `Không tìm thấy bạn bè khớp zalo_uid "${zaloUid}" hoặc sđt "${sdt}"`;
      else if (zaloUid) identityError = `Không tìm thấy bạn bè với zalo_uid "${zaloUid}"`;
      else identityError = `Không tìm thấy bạn bè với sđt "${sdt}"`;
      return {
        rowIndex: row.rowIndex,
        zaloUid,
        sdt,
        resolvedUid: null,
        displayName: null,
        identityError,
        duplicateOf: null,
        rawData,
      };
    }

    const resolvedUid = friend.userId.trim();
    const displayName = (friend.displayName || friend.zaloName || resolvedUid).trim();
    const firstRow = firstRowByUid.get(resolvedUid);
    let duplicateOf: number | null = null;
    if (firstRow !== undefined) duplicateOf = firstRow;
    else firstRowByUid.set(resolvedUid, row.rowIndex);

    return {
      rowIndex: row.rowIndex,
      zaloUid,
      sdt,
      resolvedUid,
      displayName,
      identityError: null,
      duplicateOf,
      rawData,
    };
  });
}
