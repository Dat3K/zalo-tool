import { readFile } from 'node:fs/promises';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageMetadata extends ImageDimensions {
  size: number;
}

function ascii(buf: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < buf.length; i++) out += String.fromCharCode(buf[offset + i] ?? 0);
  return out;
}

function u16be(buf: Uint8Array, o: number): number {
  return ((buf[o] ?? 0) << 8) | (buf[o + 1] ?? 0);
}

function u16le(buf: Uint8Array, o: number): number {
  return (buf[o] ?? 0) | ((buf[o + 1] ?? 0) << 8);
}

function u24le(buf: Uint8Array, o: number): number {
  return (buf[o] ?? 0) | ((buf[o + 1] ?? 0) << 8) | ((buf[o + 2] ?? 0) << 16);
}

function u32be(buf: Uint8Array, o: number): number {
  return (((buf[o] ?? 0) << 24) | ((buf[o + 1] ?? 0) << 16) | ((buf[o + 2] ?? 0) << 8) | (buf[o + 3] ?? 0)) >>> 0;
}

function u32le(buf: Uint8Array, o: number): number {
  return ((buf[o] ?? 0) | ((buf[o + 1] ?? 0) << 8) | ((buf[o + 2] ?? 0) << 16) | ((buf[o + 3] ?? 0) << 24)) >>> 0;
}

function parsePng(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((b, i) => buf[i] === b)) return null;
  if (ascii(buf, 12, 4) !== 'IHDR') return null;
  const width = u32be(buf, 16);
  const height = u32be(buf, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseGif(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 10) return null;
  const sig = ascii(buf, 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  const width = u16le(buf, 6);
  const height = u16le(buf, 8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseJpeg(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 1 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    let marker = buf[offset + 1] ?? 0;
    offset += 2;
    while (marker === 0xff) {
      if (offset >= buf.length) return null;
      marker = buf[offset] ?? 0;
      offset++;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 2 > buf.length) return null;
    const length = u16be(buf, offset);
    if (length < 2) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (offset + 7 > buf.length) return null;
      const height = u16be(buf, offset + 3);
      const width = u16be(buf, offset + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

function parseWebp(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 16 || ascii(buf, 0, 4) !== 'RIFF' || ascii(buf, 8, 4) !== 'WEBP') return null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = ascii(buf, offset, 4);
    const chunkSize = u32le(buf, offset + 4);
    const data = offset + 8;
    if (fourcc === 'VP8 ') {
      if (data + 10 > buf.length) return null;
      if (buf[data + 3] !== 0x9d || buf[data + 4] !== 0x01 || buf[data + 5] !== 0x2a) return null;
      const width = u16le(buf, data + 6) & 0x3fff;
      const height = u16le(buf, data + 8) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (fourcc === 'VP8L') {
      if (data + 5 > buf.length || buf[data] !== 0x2f) return null;
      const bits = u32le(buf, data + 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (fourcc === 'VP8X') {
      if (data + 10 > buf.length) return null;
      const width = u24le(buf, data + 4) + 1;
      const height = u24le(buf, data + 7) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    const next = data + chunkSize + (chunkSize & 1);
    if (next <= offset) return null;
    offset = next;
  }
  return null;
}

export function parseImageDimensions(buf: Uint8Array): ImageDimensions | null {
  return parsePng(buf) ?? parseGif(buf) ?? parseWebp(buf) ?? parseJpeg(buf);
}

export async function imageMetadataGetter(filePath: string): Promise<ImageMetadata | null> {
  const buf = await readFile(filePath);
  const dims = parseImageDimensions(buf);
  if (!dims) return null;
  return { width: dims.width, height: dims.height, size: buf.length };
}
