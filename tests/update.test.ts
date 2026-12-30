import { afterEach, describe, expect, test } from 'bun:test';
import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppStateResponse, UpdateState } from '../shared/types';
import { createApp } from '../src/app';
import { AppError } from '../src/appError';
import { createDeltaPatch } from '../src/patch';
import {
  UpdateManager,
  compareVersions,
  renderApplyUpdateScript,
  updatePatchesSignaturePayload,
  updateSignaturePayload,
  type UpdatePatch,
  type UpdateSpawnContext,
} from '../src/update';

interface ManifestBase {
  version: string;
  url: string;
  sha256: string;
  size: number;
  notes: string | null;
  publishedAt: string | null;
}

type FeedBody = string | Uint8Array;

interface FeedServer {
  baseUrl: string;
  routes: Map<string, { body: FeedBody; contentType: string }>;
  server: ReturnType<typeof Bun.serve>;
}

let feeds: FeedServer[] = [];
let tempDirs: string[] = [];

afterEach(() => {
  for (const feed of feeds) {
    try {
      feed.server.stop(true);
    } catch {
      // already stopped
    }
  }
  feeds = [];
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalo-tool-update-'));
  tempDirs.push(dir);
  return dir;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function startFeed(): FeedServer {
  const routes = new Map<string, { body: FeedBody; contentType: string }>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const route = routes.get(url.pathname);
      if (!route) return new Response('not found', { status: 404 });
      return new Response(typeof route.body === 'string' ? route.body : toArrayBuffer(route.body), {
        headers: { 'Content-Type': route.contentType },
      });
    },
  });
  const feed: FeedServer = { baseUrl: `http://127.0.0.1:${server.port}`, routes, server };
  feeds.push(feed);
  return feed;
}

function setRoute(feed: FeedServer, pathname: string, body: FeedBody, contentType: string): void {
  feed.routes.set(pathname, { body, contentType });
}

function sha256Hex(bytes: Uint8Array | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function signManifest(base: ManifestBase, privateKey?: KeyObject): Record<string, unknown> {
  if (!privateKey) return { ...base };
  const payload = updateSignaturePayload(base);
  const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
  return { ...base, signature };
}

function makeManifest(
  fields: Pick<ManifestBase, 'version' | 'url' | 'sha256' | 'size'> & Partial<ManifestBase>,
  privateKey?: KeyObject,
): Record<string, unknown> {
  return signManifest({ notes: null, publishedAt: null, ...fields }, privateKey);
}

function addPatches(
  manifest: Record<string, unknown>,
  patches: UpdatePatch[],
  privateKey?: KeyObject,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...manifest, patches };
  if (privateKey) {
    const payload = updatePatchesSignaturePayload({
      version: manifest.version as string,
      sha256: manifest.sha256 as string,
      size: manifest.size as number,
      patches,
    });
    next.patchesSignature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
  }
  return next;
}

function recordRequests(): { urls: string[]; fetchImpl: (input: string | URL | Request) => Promise<Response> } {
  const urls: string[] = [];
  return {
    urls,
    fetchImpl: (input) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      return fetch(input);
    },
  };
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

async function waitForUpdate(
  manager: UpdateManager,
  predicate: (state: UpdateState) => boolean,
  timeoutMs = 5000,
): Promise<UpdateState> {
  const deadline = Date.now() + timeoutMs;
  for (; ;) {
    const current = manager.getState();
    if (predicate(current)) return current;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for update state: ${current.status} (${current.error ?? ''})`);
    }
    await Bun.sleep(10);
  }
}

describe('update versioning and manifest', () => {
  test('compares semantic versions numerically', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.10', '1.0.9')).toBe(1);
    expect(compareVersions('1.1.0', '1.0.99')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(() => compareVersions('v1.0.0', '1.0.0')).toThrow();
  });

  test('checks signed manifest, downloads with SHA-256 verification, and reuses cached artifact', async () => {
    const feed = startFeed();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const artifactBytes = Buffer.from('new-version-binary');
    const manifest = makeManifest(
      {
        version: '1.2.0',
        url: `${feed.baseUrl}/zalo-tool-1.2.0.exe`,
        sha256: sha256Hex(artifactBytes),
        size: artifactBytes.byteLength,
        notes: 'Cập nhật thử',
        publishedAt: '2026-12-29T00:00:00.000Z',
      },
      privateKey,
    );
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');
    setRoute(feed, '/zalo-tool-1.2.0.exe', artifactBytes, 'application/octet-stream');

    const dataDir = makeTempDir();
    const options = {
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      publicKey: publicKeyBase64,
      now: () => 1_700_000_000_000,
    };
    const manager = new UpdateManager(options);
    expect(manager.getState()).toMatchObject({
      status: 'idle',
      configured: true,
      currentVersion: '1.0.0',
      canInstall: false,
    });

    const checked = await manager.check();
    expect(checked.status).toBe('available');
    expect(checked.latestVersion).toBe('1.2.0');
    expect(checked.signatureVerified).toBe(true);
    expect(checked.notes).toBe('Cập nhật thử');

    const started = manager.startDownload();
    expect(['downloading', 'ready']).toContain(started.status);
    const ready = await waitForUpdate(manager, (state) => state.status === 'ready' || state.status === 'error');
    expect(ready.status).toBe('ready');
    expect(ready.error).toBeNull();
    expect(ready.downloadedBytes).toBe(artifactBytes.byteLength);
    expect(ready.progress).toBeNull();
    const savedPath = path.join(dataDir, 'updates', 'zalo-tool-1.2.0.exe');
    expect(fs.readFileSync(savedPath).equals(artifactBytes)).toBe(true);

    const second = new UpdateManager(options);
    const cached = await second.check();
    expect(cached.status).toBe('ready');
    expect(cached.downloadedBytes).toBe(artifactBytes.byteLength);
  });

  test('requires a valid Ed25519 signature when a public key is configured', async () => {
    const feed = startFeed();
    const signer = crypto.generateKeyPairSync('ed25519');
    const otherSigner = crypto.generateKeyPairSync('ed25519');
    const artifactBytes = Buffer.from('payload');
    const base: ManifestBase = {
      version: '2.0.0',
      url: `${feed.baseUrl}/artifact.exe`,
      sha256: sha256Hex(artifactBytes),
      size: artifactBytes.byteLength,
      notes: null,
      publishedAt: null,
    };
    setRoute(feed, '/artifact.exe', artifactBytes, 'application/octet-stream');
    setRoute(feed, '/latest.json', JSON.stringify(makeManifest(base)), 'application/json');

    const dataDir = makeTempDir();
    const verifierKey = signer.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      publicKey: verifierKey,
    });

    const missingSignature = await manager.check();
    expect(missingSignature.status).toBe('error');
    expect(missingSignature.error).toContain('chữ ký');

    setRoute(feed, '/latest.json', JSON.stringify(makeManifest(base, otherSigner.privateKey)), 'application/json');
    const wrongSignature = await manager.check();
    expect(wrongSignature.status).toBe('error');
    expect(wrongSignature.error?.toLowerCase()).toContain('chữ ký');

    setRoute(feed, '/latest.json', JSON.stringify(makeManifest(base, signer.privateKey)), 'application/json');
    const valid = await manager.check();
    expect(valid.status).toBe('available');
    expect(valid.signatureVerified).toBe(true);

    const noKeyManager = new UpdateManager({
      dataDir: makeTempDir(),
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
    });
    setRoute(feed, '/latest.json', JSON.stringify(makeManifest(base)), 'application/json');
    const unsigned = await noKeyManager.check();
    expect(unsigned.status).toBe('available');
    expect(unsigned.signatureVerified).toBe(false);
  });

  test('rejects a download with mismatched SHA-256 and cleans partial files', async () => {
    const feed = startFeed();
    const artifactBytes = Buffer.from('actual-bytes');
    setRoute(feed, '/artifact.exe', artifactBytes, 'application/octet-stream');
    const manifest = makeManifest({
      version: '1.3.0',
      url: `${feed.baseUrl}/artifact.exe`,
      sha256: '0'.repeat(64),
      size: artifactBytes.byteLength,
    });
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');

    const dataDir = makeTempDir();
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
    });
    expect((await manager.check()).status).toBe('available');
    manager.startDownload();
    const failed = await waitForUpdate(manager, (state) => state.status === 'error' || state.status === 'ready');
    expect(failed.status).toBe('error');
    expect(failed.error).toContain('SHA-256');
    const updatesDir = path.join(dataDir, 'updates');
    const files = fs.existsSync(updatesDir) ? fs.readdirSync(updatesDir) : [];
    expect(files.filter((name) => name.startsWith('zalo-tool-'))).toEqual([]);
  });

  test('enforces HTTPS for remote manifest URLs and validates manifest fields', async () => {
    const insecure = new UpdateManager({
      dataDir: makeTempDir(),
      currentVersion: '1.0.0',
      manifestUrl: 'http://example.com/latest.json',
    });
    const insecureResult = await insecure.check();
    expect(insecureResult.status).toBe('error');
    expect(insecureResult.error).toContain('HTTPS');

    const feed = startFeed();
    setRoute(
      feed,
      '/latest.json',
      JSON.stringify({ version: '1.2', url: `${feed.baseUrl}/a.exe`, sha256: 'abc', size: 1 }),
      'application/json',
    );
    const invalid = new UpdateManager({
      dataDir: makeTempDir(),
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
    });
    const invalidResult = await invalid.check();
    expect(invalidResult.status).toBe('error');
    expect(invalidResult.error).toContain('Phiên bản');
  });

  test('verifies downloaded artifact again before installing and spawns apply helper', async () => {
    const feed = startFeed();
    const artifactBytes = Buffer.from('update-binary');
    setRoute(feed, '/artifact.exe', artifactBytes, 'application/octet-stream');
    const manifest = makeManifest({
      version: '1.4.0',
      url: `${feed.baseUrl}/artifact.exe`,
      sha256: sha256Hex(artifactBytes),
      size: artifactBytes.byteLength,
    });
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');

    const rootDir = makeTempDir();
    const dataDir = path.join(rootDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const exePath = path.join(rootDir, 'zalo-tool.exe');
    fs.writeFileSync(exePath, 'old-binary');

    let spawnContext: UpdateSpawnContext | null = null;
    let beforeLaunchCalls = 0;
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      exePath,
      canInstall: true,
      spawnApply: (context) => {
        spawnContext = context;
      },
    });

    expect((await manager.check()).status).toBe('available');
    manager.startDownload();
    await waitForUpdate(manager, (state) => state.status === 'ready');

    const artifactPath = path.join(dataDir, 'updates', 'zalo-tool-1.4.0.exe');
    fs.writeFileSync(artifactPath, 'tampered');
    await expect(manager.startInstall()).rejects.toBeInstanceOf(AppError);
    expect(spawnContext).toBeNull();
    expect(manager.getState()).toMatchObject({ status: 'available', downloadedBytes: null });

    manager.startDownload();
    await waitForUpdate(manager, (state) => state.status === 'ready');
    const installed = await manager.startInstall({
      beforeLaunch: () => {
        beforeLaunchCalls++;
      },
    });
    expect(installed.status).toBe('installing');
    expect(beforeLaunchCalls).toBe(1);
    expect(spawnContext).not.toBeNull();
    const script = fs.readFileSync(spawnContext!.scriptPath, 'utf8');
    expect(script.startsWith('\uFEFF')).toBe(true);
    expect(script).toContain(exePath.replace(/'/g, "''"));
    expect(script).toContain(path.join(dataDir, 'updates', 'apply-update.log').replace(/'/g, "''"));
  });

  test(
    'apply script restores the old executable when the new one exits immediately',
    () => {
      if (process.platform !== 'win32') return;
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
      const oldSource = path.join(systemRoot, 'System32', 'where.exe');
      const newSource = path.join(systemRoot, 'System32', 'whoami.exe');
      if (!fs.existsSync(oldSource) || !fs.existsSync(newSource)) return;

      const dir = makeTempDir();
      const oldExe = path.join(dir, "zalo's tool.exe");
      const newExe = path.join(dir, 'new-tool.exe');
      const backup = `${oldExe}.old`;
      const logPath = path.join(dir, 'apply-update.log');
      fs.copyFileSync(oldSource, oldExe);
      fs.copyFileSync(newSource, newExe);
      const oldBytes = fs.readFileSync(oldExe);

      const scriptPath = path.join(dir, 'apply-update.ps1');
      const script = renderApplyUpdateScript({
        parentPid: 999_999_999,
        exePath: oldExe,
        newExePath: newExe,
        backupPath: backup,
        workDir: dir,
        logPath,
      });
      fs.writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8');

      const result = Bun.spawnSync(
        ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { stdout: 'ignore', stderr: 'ignore', timeout: 20_000 },
      );
      expect(result.exitCode).toBe(0);
      expect(fs.existsSync(backup)).toBe(false);
      expect(fs.existsSync(newExe)).toBe(false);
      expect(fs.readFileSync(oldExe).equals(oldBytes)).toBe(true);
      const log = fs.readFileSync(logPath, 'utf8');
      expect(log).toContain('Lỗi cập nhật');
      expect(log).toContain('Đã khôi phục bản cũ');
    },
    20_000,
  );

  test('exposes update endpoints through app and shuts down after confirmed install', async () => {
    const feed = startFeed();
    const artifactBytes = Buffer.from('bin');
    setRoute(feed, '/artifact.exe', artifactBytes, 'application/octet-stream');
    const manifest = makeManifest({
      version: '1.5.0',
      url: `${feed.baseUrl}/artifact.exe`,
      sha256: sha256Hex(artifactBytes),
      size: artifactBytes.byteLength,
    });
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');

    const rootDir = makeTempDir();
    const dataDir = path.join(rootDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const exePath = path.join(rootDir, 'zalo-tool.exe');
    fs.writeFileSync(exePath, 'old');
    let spawnCalled = 0;
    let shutdownCalled = 0;
    const app = createApp({
      dataDir,
      webDistDir: path.join(rootDir, 'missing-web-dist'),
      mock: true,
      minDelaySec: 0,
      cooldownMs: 0,
      update: {
        manifestUrl: `${feed.baseUrl}/latest.json`,
        publicKey: null,
        currentVersion: '1.0.0',
        exePath,
        canInstall: true,
        spawnApply: () => {
          spawnCalled++;
        },
      },
      onShutdown: () => {
        shutdownCalled++;
      },
    });
    try {
      const stateResponse = await app.fetch(new Request('http://127.0.0.1/api/state', { headers: { host: '127.0.0.1' } }));
      expect(stateResponse.status).toBe(200);
      const state = (await stateResponse.json()) as AppStateResponse;
      expect(state.update).toMatchObject({ status: 'idle', configured: true, currentVersion: '1.0.0' });

      const checkResponse = await app.fetch(
        new Request('http://127.0.0.1/api/update/check', { method: 'POST', headers: { host: '127.0.0.1' } }),
      );
      expect(checkResponse.status).toBe(200);
      const checked = (await checkResponse.json()) as UpdateState;
      expect(checked.status).toBe('available');

      const downloadResponse = await app.fetch(
        new Request('http://127.0.0.1/api/update/download', { method: 'POST', headers: { host: '127.0.0.1' } }),
      );
      expect(downloadResponse.status).toBe(200);
      await waitForUpdate(app.update, (value) => value.status === 'ready');

      const unconfirmed = await app.fetch(
        new Request('http://127.0.0.1/api/update/install', {
          method: 'POST',
          headers: { host: '127.0.0.1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: false }),
        }),
      );
      expect(unconfirmed.status).toBe(400);

      const installResponse = await app.fetch(
        new Request('http://127.0.0.1/api/update/install', {
          method: 'POST',
          headers: { host: '127.0.0.1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        }),
      );
      expect(installResponse.status).toBe(200);
      const installing = (await installResponse.json()) as UpdateState;
      expect(installing.status).toBe('installing');
      expect(spawnCalled).toBe(1);
      await Bun.sleep(380);
      expect(shutdownCalled).toBe(1);
    } finally {
      app.close();
    }
  });
});

describe('update delta patches', () => {
  test('verifies the signed patch list while keeping the legacy manifest signature', async () => {
    const feed = startFeed();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const artifactBytes = Buffer.from('new-artifact');
    const oldBytes = Buffer.from('old-artifact');
    const baseManifest = makeManifest(
      {
        version: '2.0.0',
        url: `${feed.baseUrl}/zalo-tool.exe`,
        sha256: sha256Hex(artifactBytes),
        size: artifactBytes.byteLength,
      },
      privateKey,
    );
    const patch: UpdatePatch = {
      fromVersion: '1.0.0',
      fromSha256: sha256Hex(oldBytes),
      url: `${feed.baseUrl}/zalo-tool-1.0.0-to-2.0.0.patch`,
      sha256: 'a'.repeat(64),
      size: 120,
    };
    const manifest = addPatches(baseManifest, [patch], privateKey);
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');

    const manager = new UpdateManager({
      dataDir: makeTempDir(),
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      publicKey: publicKeyBase64,
    });
    const accepted = await manager.check();
    expect(accepted.status).toBe('available');
    expect(accepted.signatureVerified).toBe(true);

    const tampered = { ...manifest, patches: [{ ...patch, url: `${feed.baseUrl}/evil.patch` }] };
    setRoute(feed, '/latest.json', JSON.stringify(tampered), 'application/json');
    const rejectedPatch = await manager.check();
    expect(rejectedPatch.status).toBe('error');
    expect(rejectedPatch.error?.toLowerCase()).toContain('chữ ký');

    const missingSignature = addPatches(baseManifest, [patch]);
    setRoute(feed, '/latest.json', JSON.stringify(missingSignature), 'application/json');
    const rejectedMissing = await manager.check();
    expect(rejectedMissing.status).toBe('error');
    expect(rejectedMissing.error?.toLowerCase()).toContain('chữ ký');

    const insecurePatch = addPatches(
      baseManifest,
      [{ ...patch, url: 'http://example.com/zalo-tool.patch' }],
      privateKey,
    );
    setRoute(feed, '/latest.json', JSON.stringify(insecurePatch), 'application/json');
    const rejectedInsecure = await manager.check();
    expect(rejectedInsecure.status).toBe('error');
    expect(rejectedInsecure.error).toContain('HTTPS');

    const futureSource = addPatches(baseManifest, [{ ...patch, fromVersion: '2.0.0' }], privateKey);
    setRoute(feed, '/latest.json', JSON.stringify(futureSource), 'application/json');
    const rejectedSource = await manager.check();
    expect(rejectedSource.status).toBe('error');
    expect(rejectedSource.error?.toLowerCase()).toContain('phiên bản nguồn');
  });

  test('downloads and applies a signed delta patch without fetching the full executable', async () => {
    const feed = startFeed();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const oldExe = pseudoRandomBytes(300_000, 111);
    const newExe = Buffer.concat([
      oldExe.subarray(0, 100_000),
      Buffer.from('new-code-payload'),
      oldExe.subarray(100_000, 200_000),
      pseudoRandomBytes(2048, 222),
      oldExe.subarray(200_000),
    ]);
    const patchBytes = createDeltaPatch(oldExe, newExe);

    const rootDir = makeTempDir();
    const dataDir = path.join(rootDir, 'data');
    const exePath = path.join(rootDir, 'zalo-tool.exe');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(exePath, oldExe);

    const manifest = addPatches(
      makeManifest(
        {
          version: '2.0.0',
          url: `${feed.baseUrl}/full.exe`,
          sha256: sha256Hex(newExe),
          size: newExe.byteLength,
        },
        privateKey,
      ),
      [
        {
          fromVersion: '1.0.0',
          fromSha256: sha256Hex(oldExe),
          url: `${feed.baseUrl}/patch.bin`,
          sha256: sha256Hex(patchBytes),
          size: patchBytes.byteLength,
        },
      ],
      privateKey,
    );
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');
    setRoute(feed, '/patch.bin', patchBytes, 'application/octet-stream');
    setRoute(feed, '/full.exe', newExe, 'application/octet-stream');

    const requests = recordRequests();
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      publicKey: publicKeyBase64,
      exePath,
      fetchImpl: requests.fetchImpl,
    });

    const checked = await manager.check();
    expect(checked.status).toBe('available');
    expect(checked.signatureVerified).toBe(true);

    manager.startDownload();
    const ready = await waitForUpdate(manager, (state) => state.status === 'ready' || state.status === 'error');
    expect(ready.status).toBe('ready');
    expect(ready.error).toBeNull();
    expect(ready.downloadMode).toBe('patch');
    expect(ready.downloadedBytes).toBe(newExe.byteLength);
    expect(ready.progress).toBeNull();

    const artifactPath = path.join(dataDir, 'updates', 'zalo-tool-2.0.0.exe');
    expect(fs.readFileSync(artifactPath).equals(newExe)).toBe(true);
    expect(requests.urls.some((url) => url.includes('/patch.bin'))).toBe(true);
    expect(requests.urls.some((url) => url.includes('/full.exe'))).toBe(false);
    expect(fs.readdirSync(path.join(dataDir, 'updates'))).toEqual(['zalo-tool-2.0.0.exe']);

    const cached = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      publicKey: publicKeyBase64,
      exePath,
    });
    expect((await cached.check()).status).toBe('ready');
  });

  test('downloads full executable when current binary does not match patch source hash', async () => {
    const feed = startFeed();
    const oldExe = Buffer.from('installed-binary');
    const newExe = Buffer.from('new-full-binary');
    const patchBytes = Buffer.from('unused-patch');

    const rootDir = makeTempDir();
    const dataDir = path.join(rootDir, 'data');
    const exePath = path.join(rootDir, 'zalo-tool.exe');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(exePath, oldExe);

    const manifest = addPatches(
      makeManifest({
        version: '2.0.0',
        url: `${feed.baseUrl}/full.exe`,
        sha256: sha256Hex(newExe),
        size: newExe.byteLength,
      }),
      [
        {
          fromVersion: '1.0.0',
          fromSha256: 'f'.repeat(64),
          url: `${feed.baseUrl}/patch.bin`,
          sha256: sha256Hex(patchBytes),
          size: patchBytes.byteLength,
        },
      ],
    );
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');
    setRoute(feed, '/patch.bin', patchBytes, 'application/octet-stream');
    setRoute(feed, '/full.exe', newExe, 'application/octet-stream');

    const requests = recordRequests();
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      exePath,
      fetchImpl: requests.fetchImpl,
    });

    expect((await manager.check()).status).toBe('available');
    manager.startDownload();
    const ready = await waitForUpdate(manager, (state) => state.status === 'ready' || state.status === 'error');
    expect(ready.status).toBe('ready');
    expect(ready.downloadMode).toBe('full');
    expect(fs.readFileSync(path.join(dataDir, 'updates', 'zalo-tool-2.0.0.exe')).equals(newExe)).toBe(true);
    expect(requests.urls.some((url) => url.includes('/patch.bin'))).toBe(false);
    expect(requests.urls.some((url) => url.includes('/full.exe'))).toBe(true);
  });

  test('falls back to full download when the patch cannot be applied', async () => {
    const feed = startFeed();
    const oldExe = pseudoRandomBytes(150_000, 333);
    const newExe = Buffer.concat([oldExe.subarray(0, 50_000), Buffer.from('new-build'), oldExe.subarray(50_000)]);
    const corruptPatch = Buffer.from('this-is-not-a-valid-patch');

    const rootDir = makeTempDir();
    const dataDir = path.join(rootDir, 'data');
    const exePath = path.join(rootDir, 'zalo-tool.exe');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(exePath, oldExe);

    const manifest = addPatches(
      makeManifest({
        version: '2.0.0',
        url: `${feed.baseUrl}/full.exe`,
        sha256: sha256Hex(newExe),
        size: newExe.byteLength,
      }),
      [
        {
          fromVersion: '1.0.0',
          fromSha256: sha256Hex(oldExe),
          url: `${feed.baseUrl}/patch.bin`,
          sha256: sha256Hex(corruptPatch),
          size: corruptPatch.byteLength,
        },
      ],
    );
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');
    setRoute(feed, '/patch.bin', corruptPatch, 'application/octet-stream');
    setRoute(feed, '/full.exe', newExe, 'application/octet-stream');

    const requests = recordRequests();
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      exePath,
      fetchImpl: requests.fetchImpl,
    });

    expect((await manager.check()).status).toBe('available');
    manager.startDownload();
    const ready = await waitForUpdate(manager, (state) => state.status === 'ready' || state.status === 'error');
    expect(ready.status).toBe('ready');
    expect(ready.error).toBeNull();
    expect(ready.downloadMode).toBe('full');
    expect(fs.readFileSync(path.join(dataDir, 'updates', 'zalo-tool-2.0.0.exe')).equals(newExe)).toBe(true);
    expect(requests.urls.some((url) => url.includes('/patch.bin'))).toBe(true);
    expect(requests.urls.some((url) => url.includes('/full.exe'))).toBe(true);
    expect(fs.readdirSync(path.join(dataDir, 'updates'))).toEqual(['zalo-tool-2.0.0.exe']);
  });

  test('falls back to full download when the patch file is missing on the server', async () => {
    const feed = startFeed();
    const oldExe = Buffer.from('old-installed-binary');
    const newExe = Buffer.from('new-installed-binary');

    const rootDir = makeTempDir();
    const dataDir = path.join(rootDir, 'data');
    const exePath = path.join(rootDir, 'zalo-tool.exe');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(exePath, oldExe);

    const manifest = addPatches(
      makeManifest({
        version: '2.0.0',
        url: `${feed.baseUrl}/full.exe`,
        sha256: sha256Hex(newExe),
        size: newExe.byteLength,
      }),
      [
        {
          fromVersion: '1.0.0',
          fromSha256: sha256Hex(oldExe),
          url: `${feed.baseUrl}/missing.patch`,
          sha256: 'b'.repeat(64),
          size: 42,
        },
      ],
    );
    setRoute(feed, '/latest.json', JSON.stringify(manifest), 'application/json');
    setRoute(feed, '/full.exe', newExe, 'application/octet-stream');

    const requests = recordRequests();
    const manager = new UpdateManager({
      dataDir,
      currentVersion: '1.0.0',
      manifestUrl: `${feed.baseUrl}/latest.json`,
      exePath,
      fetchImpl: requests.fetchImpl,
    });

    expect((await manager.check()).status).toBe('available');
    manager.startDownload();
    const ready = await waitForUpdate(manager, (state) => state.status === 'ready' || state.status === 'error');
    expect(ready.status).toBe('ready');
    expect(ready.downloadMode).toBe('full');
    expect(requests.urls.some((url) => url.includes('/missing.patch'))).toBe(true);
    expect(requests.urls.some((url) => url.includes('/full.exe'))).toBe(true);
    expect(fs.readFileSync(path.join(dataDir, 'updates', 'zalo-tool-2.0.0.exe')).equals(newExe)).toBe(true);
  });
});

