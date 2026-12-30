import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyDeltaPatch, applyDeltaPatchToFile, createDeltaPatch, parsePatchHeader } from '../src/patch';

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  }
  tempDirs = [];
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalo-tool-patch-'));
  tempDirs.push(dir);
  return dir;
}

function pseudoRandomBytes(length: number, seed: number): Buffer {
  const bytes = Buffer.alloc(length);
  let state = seed >>> 0 || 1;
  for (let index = 0; index < length; index++) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    bytes[index] = state & 0xff;
  }
  return bytes;
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

describe('delta patch', () => {
  test('round-trips a large binary with insertion and modification using a compact patch', () => {
    const oldBytes = pseudoRandomBytes(1_200_000, 0x1234567);
    const insertion = pseudoRandomBytes(4096, 0x7654321);
    const modified = Buffer.from(pseudoRandomBytes(8192, 0x2468ace));
    const newBytes = Buffer.concat([
      oldBytes.subarray(0, 400_000),
      insertion,
      oldBytes.subarray(400_000, 700_000),
      modified,
      oldBytes.subarray(700_000),
    ]);

    const patch = createDeltaPatch(oldBytes, newBytes);
    expect(patch.subarray(0, 8).toString('ascii')).toBe('ZTPATCH1');
    expect(patch.length).toBeLessThan(newBytes.length / 4);

    const header = parsePatchHeader(patch);
    expect(header).toEqual({
      oldSize: oldBytes.length,
      oldSha256: sha256Hex(oldBytes),
      newSize: newBytes.length,
      newSha256: sha256Hex(newBytes),
    });

    const restored = applyDeltaPatch(oldBytes, patch);
    expect(restored.equals(newBytes)).toBe(true);
  });

  test('creates a tiny copy-only patch for identical binaries and is deterministic', () => {
    const bytes = pseudoRandomBytes(300_000, 42);
    const first = createDeltaPatch(bytes, bytes);
    const second = createDeltaPatch(bytes, bytes);
    expect(first.equals(second)).toBe(true);
    expect(first.length).toBeLessThan(1024);
    expect(applyDeltaPatch(bytes, first).equals(bytes)).toBe(true);
  });

  test('handles empty and small binaries', () => {
    const cases: [Buffer, Buffer][] = [
      [Buffer.alloc(0), Buffer.alloc(0)],
      [Buffer.from('abc'), Buffer.from('abc')],
      [Buffer.from('abc'), Buffer.from('xyz')],
      [Buffer.alloc(0), Buffer.from('fresh-content')],
      [Buffer.from('old-content'), Buffer.alloc(0)],
    ];
    for (const [oldBytes, newBytes] of cases) {
      const patch = createDeltaPatch(oldBytes, newBytes);
      const restored = applyDeltaPatch(oldBytes, patch);
      expect(restored.equals(newBytes)).toBe(true);
    }
  });

  test('rejects wrong source, tampered, truncated, and trailing-data patches', () => {
    const oldBytes = Buffer.from('old-binary-content');
    const newBytes = Buffer.from('new-binary-content');
    const patch = createDeltaPatch(oldBytes, newBytes);

    expect(() => applyDeltaPatch(Buffer.from('wrong-source'), patch)).toThrow();

    const wrongTargetHash = Buffer.from(patch);
    wrongTargetHash[48] = wrongTargetHash[48]! ^ 0xff;
    expect(() => applyDeltaPatch(oldBytes, wrongTargetHash)).toThrow(/SHA-256/);

    expect(() => applyDeltaPatch(oldBytes, patch.subarray(0, patch.length - 2))).toThrow();

    const corruptBody = Buffer.from(patch);
    corruptBody[patch.length - 3] = corruptBody[patch.length - 3]! ^ 0xff;
    expect(() => applyDeltaPatch(oldBytes, corruptBody)).toThrow();

    const trailing = Buffer.concat([patch, Buffer.from([0])]);
    expect(() => applyDeltaPatch(oldBytes, trailing)).toThrow(/dữ liệu thừa/);

    expect(() => parsePatchHeader(Buffer.from('not-a-patch'))).toThrow();
  });

  test('applies a patch to files and removes partial output on failure', async () => {
    const dir = makeTempDir();
    const oldPath = path.join(dir, 'old.exe');
    const outPath = path.join(dir, 'out.exe');
    const oldBytes = pseudoRandomBytes(200_000, 9);
    const newBytes = Buffer.concat([oldBytes.subarray(0, 50_000), Buffer.from('patched'), oldBytes.subarray(50_000)]);
    const patch = createDeltaPatch(oldBytes, newBytes);
    fs.writeFileSync(oldPath, oldBytes);

    const result = await applyDeltaPatchToFile(oldPath, patch, outPath);
    expect(result).toEqual({ size: newBytes.length, sha256: sha256Hex(newBytes) });
    expect(fs.readFileSync(outPath).equals(newBytes)).toBe(true);

    const wrongOldPath = path.join(dir, 'wrong.exe');
    fs.writeFileSync(wrongOldPath, Buffer.from('different-binary'));
    const badOutPath = path.join(dir, 'bad-out.exe');
    await expect(applyDeltaPatchToFile(wrongOldPath, patch, badOutPath)).rejects.toThrow();
    expect(fs.existsSync(badOutPath)).toBe(false);

    const corruptOutPath = path.join(dir, 'corrupt-out.exe');
    await expect(
      applyDeltaPatchToFile(oldPath, patch.subarray(0, patch.length - 3), corruptOutPath),
    ).rejects.toThrow();
    expect(fs.existsSync(corruptOutPath)).toBe(false);
  });
});
