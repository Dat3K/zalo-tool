import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const PATCH_MAGIC = Buffer.from('ZTPATCH1', 'ascii');
const PATCH_HEADER_SIZE = 8 + 4 + 32 + 4 + 32;
const RECORD_END = 0;
const RECORD_COPY = 1;
const RECORD_ADD = 2;
const MAX_FILE_BYTES = 0xffffffff;
const LARGE_FILE_THRESHOLD = 1024 * 1024;
const LARGE_BLOCK_SIZE = 4096;
const SMALL_BLOCK_SIZE = 64;
const MATCH_COMPARE_CHUNK = 1024 * 1024;
const APPLY_CHUNK_SIZE = 1024 * 1024;
const HASH_BASE = 257;

export interface PatchHeader {
  oldSize: number;
  oldSha256: string;
  newSize: number;
  newSha256: string;
}

export interface ApplyPatchResult {
  size: number;
  sha256: string;
}

function asBuffer(bytes: Uint8Array): Buffer {
  if (Buffer.isBuffer(bytes)) return bytes;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function sha256FileStream(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const reader = Bun.file(filePath).stream().getReader();
  for (; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) hash.update(value);
  }
  return hash.digest('hex');
}

function encodeVarint(value: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Giá trị số nguyên không hợp lệ.');
  const bytes: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining > 0);
  return bytes;
}

function readVarint(buffer: Buffer, cursor: number): [number, number] {
  let value = 0;
  let multiplier = 1;
  let position = cursor;
  for (let index = 0; index < 6; index++) {
    if (position >= buffer.length) throw new Error('Bản vá bị cắt ngắn.');
    const byte = buffer[position++];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(value)) throw new Error('Bản vá không hợp lệ.');
      return [value, position];
    }
    multiplier *= 128;
  }
  throw new Error('Bản vá không hợp lệ.');
}

function encodeRecord(kind: number, varints: number[], payload?: Buffer): Buffer {
  const header: number[] = [kind];
  for (const value of varints) header.push(...encodeVarint(value));
  const prefix = Buffer.from(header);
  return payload ? Buffer.concat([prefix, payload]) : prefix;
}

function hashWindow(buffer: Buffer, start: number, length: number): number {
  let hash = 0;
  const end = start + length;
  for (let index = start; index < end; index++) {
    hash = (Math.imul(hash, HASH_BASE) + buffer[index]!) >>> 0;
  }
  return hash;
}

function equalRange(oldBuffer: Buffer, oldStart: number, newBuffer: Buffer, newStart: number, length: number): boolean {
  return oldBuffer.compare(newBuffer, newStart, newStart + length, oldStart, oldStart + length) === 0;
}

function extendMatch(
  oldBuffer: Buffer,
  oldOffset: number,
  newBuffer: Buffer,
  newOffset: number,
  matchedLength: number,
): number {
  const maxLength = Math.min(oldBuffer.length - oldOffset, newBuffer.length - newOffset);
  let length = matchedLength;
  while (length < maxLength) {
    const chunk = Math.min(MATCH_COMPARE_CHUNK, maxLength - length);
    if (equalRange(oldBuffer, oldOffset + length, newBuffer, newOffset + length, chunk)) {
      length += chunk;
      continue;
    }
    while (length < maxLength && oldBuffer[oldOffset + length] === newBuffer[newOffset + length]) length++;
    break;
  }
  return length;
}

function buildBlockIndex(oldBuffer: Buffer, blockSize: number): Map<number, number[]> {
  const index = new Map<number, number[]>();
  for (let offset = 0; offset + blockSize <= oldBuffer.length; offset += blockSize) {
    const hash = hashWindow(oldBuffer, offset, blockSize);
    const list = index.get(hash);
    if (list) list.push(offset);
    else index.set(hash, [offset]);
  }
  return index;
}

export function parsePatchHeader(patchBytes: Uint8Array): PatchHeader {
  const buffer = asBuffer(patchBytes);
  if (buffer.length < PATCH_HEADER_SIZE || !buffer.subarray(0, 8).equals(PATCH_MAGIC)) {
    throw new Error('Tệp bản vá không đúng định dạng hoặc bị cắt ngắn.');
  }
  return {
    oldSize: buffer.readUInt32BE(8),
    oldSha256: buffer.subarray(12, 44).toString('hex'),
    newSize: buffer.readUInt32BE(44),
    newSha256: buffer.subarray(48, 80).toString('hex'),
  };
}

export function createDeltaPatch(oldBytes: Uint8Array, newBytes: Uint8Array): Buffer {
  const oldBuffer = asBuffer(oldBytes);
  const newBuffer = asBuffer(newBytes);
  if (oldBuffer.length > MAX_FILE_BYTES || newBuffer.length > MAX_FILE_BYTES) {
    throw new Error('Tệp quá lớn để tạo bản vá.');
  }

  const header = Buffer.alloc(PATCH_HEADER_SIZE);
  PATCH_MAGIC.copy(header, 0);
  header.writeUInt32BE(oldBuffer.length, 8);
  Buffer.from(sha256Hex(oldBuffer), 'hex').copy(header, 12);
  header.writeUInt32BE(newBuffer.length, 44);
  Buffer.from(sha256Hex(newBuffer), 'hex').copy(header, 48);

  const parts: Buffer[] = [header];
  const blockSize = oldBuffer.length >= LARGE_FILE_THRESHOLD ? LARGE_BLOCK_SIZE : SMALL_BLOCK_SIZE;
  let literalStart = 0;

  const flushLiteral = (end: number): void => {
    if (end <= literalStart) return;
    const raw = newBuffer.subarray(literalStart, end);
    const compressed = zlib.deflateRawSync(raw);
    parts.push(encodeRecord(RECORD_ADD, [raw.length, compressed.length], compressed));
  };

  if (oldBuffer.length >= blockSize && newBuffer.length >= blockSize) {
    const index = buildBlockIndex(oldBuffer, blockSize);
    let basePower = 1;
    for (let indexValue = 0; indexValue < blockSize - 1; indexValue++) {
      basePower = Math.imul(basePower, HASH_BASE) >>> 0;
    }
    const lastWindowStart = newBuffer.length - blockSize;
    let position = 0;
    let hash = hashWindow(newBuffer, 0, blockSize);
    while (position <= lastWindowStart) {
      let matchedOffset = -1;
      const candidates = index.get(hash);
      if (candidates) {
        for (const candidate of candidates) {
          if (equalRange(oldBuffer, candidate, newBuffer, position, blockSize)) {
            matchedOffset = candidate;
            break;
          }
        }
      }
      if (matchedOffset >= 0) {
        const matchLength = extendMatch(oldBuffer, matchedOffset, newBuffer, position, blockSize);
        flushLiteral(position);
        parts.push(encodeRecord(RECORD_COPY, [matchedOffset, matchLength]));
        position += matchLength;
        literalStart = position;
        if (position <= lastWindowStart) hash = hashWindow(newBuffer, position, blockSize);
        continue;
      }
      if (position === lastWindowStart) break;
      const outgoing = newBuffer[position]!;
      const incoming = newBuffer[position + blockSize]!;
      hash = ((Math.imul((hash - Math.imul(outgoing, basePower)) >>> 0, HASH_BASE) + incoming) >>> 0);
      position++;
    }
  }

  flushLiteral(newBuffer.length);
  parts.push(Buffer.from([RECORD_END]));
  return Buffer.concat(parts);
}

export function applyDeltaPatch(oldBytes: Uint8Array, patchBytes: Uint8Array): Buffer {
  const oldBuffer = asBuffer(oldBytes);
  const patchBuffer = asBuffer(patchBytes);
  const header = parsePatchHeader(patchBuffer);
  if (oldBuffer.length !== header.oldSize) {
    throw new Error('Tệp gốc không đúng kích thước cho bản vá.');
  }
  if (sha256Hex(oldBuffer) !== header.oldSha256) {
    throw new Error('Tệp gốc không khớp SHA-256 của bản vá.');
  }

  const output = Buffer.allocUnsafe(header.newSize);
  let written = 0;
  let cursor = PATCH_HEADER_SIZE;
  for (; ;) {
    if (cursor >= patchBuffer.length) throw new Error('Bản vá bị cắt ngắn.');
    const kind = patchBuffer[cursor++]!;
    if (kind === RECORD_END) break;
    if (kind === RECORD_COPY) {
      let oldOffset: number;
      let length: number;
      [oldOffset, cursor] = readVarint(patchBuffer, cursor);
      [length, cursor] = readVarint(patchBuffer, cursor);
      if (length <= 0 || oldOffset + length > oldBuffer.length) {
        throw new Error('Lệnh sao chép trong bản vá không hợp lệ.');
      }
      if (written + length > header.newSize) {
        throw new Error('Bản vá tạo ra tệp lớn hơn kích thước công bố.');
      }
      oldBuffer.copy(output, written, oldOffset, oldOffset + length);
      written += length;
      continue;
    }
    if (kind === RECORD_ADD) {
      let rawLength: number;
      let compressedLength: number;
      [rawLength, cursor] = readVarint(patchBuffer, cursor);
      [compressedLength, cursor] = readVarint(patchBuffer, cursor);
      if (rawLength <= 0 || compressedLength <= 0 || compressedLength > patchBuffer.length - cursor) {
        throw new Error('Lệnh chèn dữ liệu trong bản vá không hợp lệ.');
      }
      if (written + rawLength > header.newSize) {
        throw new Error('Bản vá tạo ra tệp lớn hơn kích thước công bố.');
      }
      let inflated: Buffer;
      try {
        inflated = zlib.inflateRawSync(patchBuffer.subarray(cursor, cursor + compressedLength));
      } catch {
        throw new Error('Dữ liệu nén trong bản vá không hợp lệ.');
      }
      cursor += compressedLength;
      if (inflated.length !== rawLength) {
        throw new Error('Dữ liệu giải nén trong bản vá không đúng kích thước.');
      }
      inflated.copy(output, written);
      written += rawLength;
      continue;
    }
    throw new Error('Bản vá chứa lệnh không hợp lệ.');
  }
  if (cursor !== patchBuffer.length) throw new Error('Bản vá có dữ liệu thừa.');
  if (written !== header.newSize) throw new Error('Bản vá tạo ra tệp không đúng kích thước.');
  if (sha256Hex(output) !== header.newSha256) {
    throw new Error('Tệp tạo ra từ bản vá không khớp SHA-256.');
  }
  return output;
}

function readFully(fd: number, buffer: Buffer, length: number, position: number): number {
  let total = 0;
  while (total < length) {
    const read = fs.readSync(fd, buffer, total, length - total, position + total);
    if (read <= 0) break;
    total += read;
  }
  return total;
}

function writeFully(fd: number, buffer: Buffer, length: number): void {
  let offset = 0;
  while (offset < length) {
    offset += fs.writeSync(fd, buffer, offset, length - offset);
  }
}

export async function applyDeltaPatchToFile(
  oldPath: string,
  patchBytes: Uint8Array,
  outPath: string,
): Promise<ApplyPatchResult> {
  const patchBuffer = asBuffer(patchBytes);
  const header = parsePatchHeader(patchBuffer);

  let oldStat: fs.Stats;
  try {
    oldStat = fs.statSync(oldPath);
  } catch {
    throw new Error('Không đọc được tệp thực thi hiện tại để vá.');
  }
  if (!oldStat.isFile() || oldStat.size !== header.oldSize) {
    throw new Error('Tệp gốc không đúng kích thước cho bản vá.');
  }
  if ((await sha256FileStream(oldPath)) !== header.oldSha256) {
    throw new Error('Tệp gốc không khớp SHA-256 của bản vá.');
  }

  let oldFd: number | null = null;
  let outFd: number | null = null;
  let succeeded = false;
  try {
    oldFd = fs.openSync(oldPath, 'r');
    outFd = fs.openSync(outPath, 'w');
    const readBuffer = Buffer.allocUnsafe(APPLY_CHUNK_SIZE);
    const hash = crypto.createHash('sha256');
    let written = 0;
    let cursor = PATCH_HEADER_SIZE;

    for (; ;) {
      if (cursor >= patchBuffer.length) throw new Error('Bản vá bị cắt ngắn.');
      const kind = patchBuffer[cursor++]!;
      if (kind === RECORD_END) break;
      if (kind === RECORD_COPY) {
        let oldOffset: number;
        let length: number;
        [oldOffset, cursor] = readVarint(patchBuffer, cursor);
        [length, cursor] = readVarint(patchBuffer, cursor);
        if (length <= 0 || oldOffset + length > header.oldSize) {
          throw new Error('Lệnh sao chép trong bản vá không hợp lệ.');
        }
        if (written + length > header.newSize) {
          throw new Error('Bản vá tạo ra tệp lớn hơn kích thước công bố.');
        }
        let copied = 0;
        while (copied < length) {
          const chunk = Math.min(APPLY_CHUNK_SIZE, length - copied);
          const bytesRead = readFully(oldFd, readBuffer, chunk, oldOffset + copied);
          if (bytesRead !== chunk) throw new Error('Không đọc đủ dữ liệu từ tệp gốc.');
          writeFully(outFd, readBuffer, bytesRead);
          hash.update(readBuffer.subarray(0, bytesRead));
          copied += bytesRead;
        }
        written += length;
        continue;
      }
      if (kind === RECORD_ADD) {
        let rawLength: number;
        let compressedLength: number;
        [rawLength, cursor] = readVarint(patchBuffer, cursor);
        [compressedLength, cursor] = readVarint(patchBuffer, cursor);
        if (rawLength <= 0 || compressedLength <= 0 || compressedLength > patchBuffer.length - cursor) {
          throw new Error('Lệnh chèn dữ liệu trong bản vá không hợp lệ.');
        }
        if (written + rawLength > header.newSize) {
          throw new Error('Bản vá tạo ra tệp lớn hơn kích thước công bố.');
        }
        let inflated: Buffer;
        try {
          inflated = zlib.inflateRawSync(patchBuffer.subarray(cursor, cursor + compressedLength));
        } catch {
          throw new Error('Dữ liệu nén trong bản vá không hợp lệ.');
        }
        cursor += compressedLength;
        if (inflated.length !== rawLength) {
          throw new Error('Dữ liệu giải nén trong bản vá không đúng kích thước.');
        }
        let offset = 0;
        while (offset < inflated.length) {
          const chunk = Math.min(APPLY_CHUNK_SIZE, inflated.length - offset);
          writeFully(outFd, inflated, chunk);
          hash.update(inflated.subarray(offset, offset + chunk));
          offset += chunk;
        }
        written += rawLength;
        continue;
      }
      throw new Error('Bản vá chứa lệnh không hợp lệ.');
    }

    if (cursor !== patchBuffer.length) throw new Error('Bản vá có dữ liệu thừa.');
    if (written !== header.newSize) throw new Error('Bản vá tạo ra tệp không đúng kích thước.');
    const digest = hash.digest('hex');
    if (digest !== header.newSha256) {
      throw new Error('Tệp tạo ra từ bản vá không khớp SHA-256.');
    }
    fs.closeSync(outFd);
    outFd = null;
    fs.closeSync(oldFd);
    oldFd = null;
    succeeded = true;
    return { size: written, sha256: digest };
  } finally {
    if (outFd !== null) {
      try {
        fs.closeSync(outFd);
      } catch {
        // File descriptor already closed.
      }
    }
    if (oldFd !== null) {
      try {
        fs.closeSync(oldFd);
      } catch {
        // File descriptor already closed.
      }
    }
    if (!succeeded) {
      try {
        fs.rmSync(outPath, { force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}
