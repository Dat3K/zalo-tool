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

export interface RecipientLookupOptions {
  findUser?: (phone: string) => Promise<FriendRecord | null>;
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

/**
 * Resolves file rows against the sender's friend list first, then falls back to the
 * row's zalo_uid or a phone lookup for strangers (UIDs are per-viewing-account, so a
 * file UID is used as-is and Zalo rejects mismatched ones with code 114).
 */
export async function resolveRecipients(
  rows: RecipientSourceRow[],
  headers: string[],
  friends: FriendRecord[],
  options: RecipientLookupOptions = {},
): Promise<ResolvedRecipient[]> {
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

  const lookupCache = new Map<string, FriendRecord | null>();
  const lookupPhone = async (phone: string): Promise<FriendRecord | null> => {
    if (!options.findUser) return null;
    if (!lookupCache.has(phone)) {
      lookupCache.set(phone, await options.findUser(phone));
    }
    return lookupCache.get(phone) ?? null;
  };

  const firstRowByUid = new Map<string, number>();
  const resolved: ResolvedRecipient[] = [];

  for (const row of rows) {
    const zaloUid = (uidColumn ? (row.values[uidColumn] ?? '') : '').trim();
    const rawSdt = (phoneColumn ? (row.values[phoneColumn] ?? '') : '').trim();
    const sdt = restoreStrippedLeadingZero(rawSdt);
    const normalizedPhone = normalizePhone(sdt);
    const rawData = phoneColumn && sdt !== rawSdt ? { ...row.values, [phoneColumn]: sdt } : row.values;

    let resolvedUid: string | null = null;
    let displayName: string | null = null;
    let identityError: string | null = null;

    if (!uidColumn && !phoneColumn) {
      identityError = 'File thiếu cột zalo_uid hoặc sdt';
    } else if (!zaloUid && !sdt) {
      identityError = 'Thiếu zalo_uid/sdt';
    } else {
      let friend: FriendRecord | undefined;
      if (zaloUid) friend = byUid.get(zaloUid);
      if (!friend && normalizedPhone) friend = byPhone.get(normalizedPhone);

      if (friend) {
        resolvedUid = friend.userId.trim();
        displayName = (friend.displayName || friend.zaloName || resolvedUid).trim();
      } else if (zaloUid) {
        resolvedUid = zaloUid;
        displayName = zaloUid;
      } else if (normalizedPhone) {
        const found = await lookupPhone(normalizedPhone);
        if (found?.userId?.trim()) {
          resolvedUid = found.userId.trim();
          displayName = (found.displayName || found.zaloName || resolvedUid).trim();
        } else {
          identityError = `Không tìm thấy người dùng Zalo với sđt "${sdt}"`;
        }
      }
    }

    let duplicateOf: number | null = null;
    if (resolvedUid && identityError === null) {
      const firstRow = firstRowByUid.get(resolvedUid);
      if (firstRow !== undefined) duplicateOf = firstRow;
      else firstRowByUid.set(resolvedUid, row.rowIndex);
    }

    resolved.push({
      rowIndex: row.rowIndex,
      zaloUid,
      sdt,
      resolvedUid,
      displayName,
      identityError,
      duplicateOf,
      rawData,
    });
  }

  return resolved;
}
