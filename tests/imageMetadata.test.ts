import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { imageMetadataGetter, parseImageDimensions } from '../src/imageMetadata';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n5sAAAAASUVORK5CYII=',
  'base64',
);
const GIF_1X1 = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const JPEG_16X32 = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03,
  0x11, 0x01, 0xff, 0xd9,
]);

function buildVp8x(width: number, height: number): Buffer {
  const data = Buffer.alloc(10);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  const chunk = Buffer.concat([Buffer.from('VP8X'), Buffer.alloc(4), data]);
  chunk.writeUInt32LE(10, 4);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function buildVp8l(width: number, height: number): Buffer {
  const data = Buffer.alloc(5);
  data[0] = 0x2f;
  const bits = (width - 1) | ((height - 1) << 14);
  data.writeUInt32LE(bits >>> 0, 1);
  const chunk = Buffer.concat([Buffer.from('VP8L'), Buffer.alloc(4), data]);
  chunk.writeUInt32LE(5, 4);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalo-tool-img-'));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('parseImageDimensions', () => {
  test('parses PNG, GIF, JPEG, WebP VP8X and VP8L', () => {
    expect(parseImageDimensions(PNG_1X1)).toEqual({ width: 1, height: 1 });
    expect(parseImageDimensions(GIF_1X1)).toEqual({ width: 1, height: 1 });
    expect(parseImageDimensions(JPEG_16X32)).toEqual({ width: 32, height: 16 });
    expect(parseImageDimensions(buildVp8x(640, 480))).toEqual({ width: 640, height: 480 });
    expect(parseImageDimensions(buildVp8l(120, 90))).toEqual({ width: 120, height: 90 });
  });

  test('returns null for unknown or invalid data', () => {
    expect(parseImageDimensions(Buffer.from('not an image'))).toBeNull();
    expect(parseImageDimensions(Buffer.alloc(0))).toBeNull();
    expect(parseImageDimensions(JPEG_16X32.subarray(0, 8))).toBeNull();
  });
});

describe('imageMetadataGetter', () => {
  test('reads dimensions and byte size from disk', async () => {
    const file = path.join(tempDir, 'one.png');
    fs.writeFileSync(file, PNG_1X1);
    const metadata = await imageMetadataGetter(file);
    expect(metadata).toEqual({ width: 1, height: 1, size: PNG_1X1.length });
  });

  test('returns null when the image cannot be parsed', async () => {
    const file = path.join(tempDir, 'broken.png');
    fs.writeFileSync(file, Buffer.from('broken'));
    expect(await imageMetadataGetter(file)).toBeNull();
  });
});
