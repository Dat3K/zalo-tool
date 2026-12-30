import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateProgress, UpdateState } from '../shared/types';
import { AppError } from './appError';
import { applyDeltaPatchToFile, parsePatchHeader } from './patch';

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_PATCHES_PER_MANIFEST = 16;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;
const MANIFEST_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface UpdatePatch {
  fromVersion: string;
  fromSha256: string;
  url: string;
  sha256: string;
  size: number;
}

export interface UpdateManifest {
  version: string;
  url: string;
  sha256: string;
  size: number;
  notes: string | null;
  publishedAt: string | null;
  signature: string | null;
  patches: UpdatePatch[];
  patchesSignature: string | null;
}

export interface ApplyUpdateScriptParams {
  parentPid: number;
  exePath: string;
  newExePath: string;
  backupPath: string;
  workDir: string;
  logPath: string;
}

export interface UpdateSpawnContext {
  scriptPath: string;
  logPath: string;
}

export interface UpdateManagerOptions {
  dataDir: string;
  currentVersion: string;
  manifestUrl?: string | null;
  publicKey?: string | null;
  exePath?: string;
  canInstall?: boolean;
  installDisabledReason?: string | null;
  fetchImpl?: FetchLike;
  now?: () => number;
  spawnApply?: (context: UpdateSpawnContext) => void | Promise<void>;
}

export interface UpdateManagerInput {
  currentVersion?: string;
  manifestUrl?: string | null;
  publicKey?: string | null;
  exePath?: string;
  canInstall?: boolean;
  installDisabledReason?: string | null;
  fetchImpl?: FetchLike;
  now?: () => number;
  spawnApply?: (context: UpdateSpawnContext) => void | Promise<void>;
}

export function compareVersions(a: string, b: string): number {
  if (!VERSION_PATTERN.test(a) || !VERSION_PATTERN.test(b)) {
    throw new Error('Phiên bản không hợp lệ.');
  }
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function updateSignaturePayload(
  manifest: Pick<UpdateManifest, 'version' | 'url' | 'sha256' | 'size' | 'notes' | 'publishedAt'>,
): string {
  return [
    'zalo-tool-update-v1',
    manifest.version,
    manifest.url,
    manifest.sha256,
    String(manifest.size),
    manifest.notes ?? '',
    manifest.publishedAt ?? '',
  ].join('\n');
}

export function updatePatchesSignaturePayload(
  manifest: Pick<UpdateManifest, 'version' | 'sha256' | 'size' | 'patches'>,
): string {
  const lines = [
    'zalo-tool-update-patches-v1',
    manifest.version,
    manifest.sha256,
    String(manifest.size),
  ];
  const patches = [...manifest.patches].sort((left, right) => {
    if (left.fromVersion !== right.fromVersion) return left.fromVersion < right.fromVersion ? -1 : 1;
    if (left.fromSha256 !== right.fromSha256) return left.fromSha256 < right.fromSha256 ? -1 : 1;
    return 0;
  });
  for (const patch of patches) {
    lines.push(
      patch.fromVersion,
      patch.fromSha256,
      patch.url,
      patch.sha256,
      String(patch.size),
    );
  }
  return lines.join('\n');
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function validateUpdateUrl(raw: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} không hợp lệ.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} không được chứa thông tin đăng nhập.`);
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return url;
  throw new Error(`${label} phải dùng HTTPS.`);
}

function parsePatchEntry(raw: unknown, targetVersion: string): UpdatePatch {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Bản vá trong manifest không hợp lệ.');
  }
  const data = raw as Record<string, unknown>;
  const fromVersion = typeof data.fromVersion === 'string' ? data.fromVersion.trim() : '';
  if (!VERSION_PATTERN.test(fromVersion)) {
    throw new Error('Phiên bản nguồn của bản vá không hợp lệ.');
  }
  if (compareVersions(fromVersion, targetVersion) >= 0) {
    throw new Error('Phiên bản nguồn của bản vá phải nhỏ hơn phiên bản đích.');
  }
  const fromSha256 = typeof data.fromSha256 === 'string' ? data.fromSha256.trim().toLowerCase() : '';
  if (!SHA256_PATTERN.test(fromSha256)) {
    throw new Error('Mã SHA-256 tệp gốc của bản vá không hợp lệ.');
  }
  const url = typeof data.url === 'string' ? data.url.trim() : '';
  if (!url) throw new Error('Thiếu đường dẫn tải bản vá.');
  validateUpdateUrl(url, 'Đường dẫn tải bản vá');
  const sha256 = typeof data.sha256 === 'string' ? data.sha256.trim().toLowerCase() : '';
  if (!SHA256_PATTERN.test(sha256)) {
    throw new Error('Mã SHA-256 của bản vá trong manifest không hợp lệ.');
  }
  const size = data.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > MAX_ARTIFACT_BYTES) {
    throw new Error('Kích thước bản vá trong manifest không hợp lệ.');
  }
  return { fromVersion, fromSha256, url, sha256, size };
}

function parseManifest(raw: unknown, publicKey: string | null): UpdateManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Manifest cập nhật không hợp lệ.');
  }
  const data = raw as Record<string, unknown>;

  const version = typeof data.version === 'string' ? data.version.trim() : '';
  if (!VERSION_PATTERN.test(version)) {
    throw new Error('Phiên bản trong manifest cập nhật không hợp lệ.');
  }

  const url = typeof data.url === 'string' ? data.url.trim() : '';
  if (!url) throw new Error('Thiếu đường dẫn tải bản cập nhật.');
  validateUpdateUrl(url, 'Đường dẫn tải bản cập nhật');

  const sha256 = typeof data.sha256 === 'string' ? data.sha256.trim().toLowerCase() : '';
  if (!SHA256_PATTERN.test(sha256)) {
    throw new Error('Mã SHA-256 trong manifest cập nhật không hợp lệ.');
  }

  const size = data.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > MAX_ARTIFACT_BYTES) {
    throw new Error('Kích thước tệp cập nhật trong manifest không hợp lệ.');
  }

  let notes: string | null = null;
  if (data.notes !== undefined && data.notes !== null) {
    if (typeof data.notes !== 'string') throw new Error('Ghi chú cập nhật không hợp lệ.');
    if (data.notes.length > 4000) throw new Error('Ghi chú cập nhật quá dài.');
    notes = data.notes;
  }

  let publishedAt: string | null = null;
  if (data.publishedAt !== undefined && data.publishedAt !== null) {
    if (typeof data.publishedAt !== 'string' || data.publishedAt.length > 100) {
      throw new Error('Thời gian phát hành không hợp lệ.');
    }
    publishedAt = data.publishedAt;
  }

  let signature: string | null = null;
  if (data.signature !== undefined && data.signature !== null) {
    if (typeof data.signature !== 'string') throw new Error('Chữ ký manifest không hợp lệ.');
    signature = data.signature.trim();
  }

  const manifest: UpdateManifest = {
    version,
    url,
    sha256,
    size,
    notes,
    publishedAt,
    signature,
    patches: [],
    patchesSignature: null,
  };
  let verificationKey: KeyObject | null = null;
  if (publicKey) {
    if (!signature) throw new Error('Manifest cập nhật thiếu chữ ký số.');
    try {
      verificationKey = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    } catch {
      throw new Error('Khóa công khai cập nhật không hợp lệ.');
    }
    let valid = false;
    try {
      valid = crypto.verify(
        null,
        Buffer.from(updateSignaturePayload(manifest), 'utf8'),
        verificationKey,
        Buffer.from(signature, 'base64'),
      );
    } catch {
      valid = false;
    }
    if (!valid) throw new Error('Chữ ký số của manifest cập nhật không hợp lệ.');
  }

  if (data.patches !== undefined && data.patches !== null) {
    if (!Array.isArray(data.patches)) throw new Error('Danh sách bản vá trong manifest không hợp lệ.');
    if (data.patches.length > MAX_PATCHES_PER_MANIFEST) throw new Error('Danh sách bản vá trong manifest quá nhiều.');
    const seenVersions = new Set<string>();
    for (const rawPatch of data.patches) {
      const patch = parsePatchEntry(rawPatch, version);
      if (seenVersions.has(patch.fromVersion)) {
        throw new Error('Danh sách bản vá trong manifest bị trùng phiên bản nguồn.');
      }
      seenVersions.add(patch.fromVersion);
      manifest.patches.push(patch);
    }
  }

  if (data.patchesSignature !== undefined && data.patchesSignature !== null) {
    if (typeof data.patchesSignature !== 'string' || manifest.patches.length === 0) {
      throw new Error('Chữ ký danh sách bản vá trong manifest không hợp lệ.');
    }
    manifest.patchesSignature = data.patchesSignature.trim() || null;
  }

  if (verificationKey && manifest.patches.length > 0) {
    if (!manifest.patchesSignature) {
      throw new Error('Manifest cập nhật thiếu chữ ký số cho danh sách bản vá.');
    }
    let valid = false;
    try {
      valid = crypto.verify(
        null,
        Buffer.from(updatePatchesSignaturePayload(manifest), 'utf8'),
        verificationKey,
        Buffer.from(manifest.patchesSignature, 'base64'),
      );
    } catch {
      valid = false;
    }
    if (!valid) throw new Error('Chữ ký số của danh sách bản vá trong manifest cập nhật không hợp lệ.');
  }
  return manifest;
}

async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new Error('Manifest cập nhật quá lớn.');
    return buffer.toString('utf8');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Manifest cập nhật quá lớn.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const reader = Bun.file(filePath).stream().getReader();
  for (; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) hash.update(value);
  }
  return hash.digest('hex');
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function renderApplyUpdateScript(params: ApplyUpdateScriptParams): string {
  const parentPid = params.parentPid;
  const exePath = quotePowerShell(params.exePath);
  const newExePath = quotePowerShell(params.newExePath);
  const backupPath = quotePowerShell(params.backupPath);
  const workDir = quotePowerShell(params.workDir);
  const logPath = quotePowerShell(params.logPath);
  return `$ErrorActionPreference = 'Stop'
$logPath = ${logPath}
function Write-UpdateLog([string]$message) {
  try {
    Add-Content -LiteralPath $logPath -Value ('[{0}] {1}' -f (Get-Date -Format o), $message) -Encoding UTF8
  } catch {
  }
}
function Move-UpdateFile([string]$source, [string]$destination) {
  $attempt = 0
  while ($true) {
    try {
      Move-Item -LiteralPath $source -Destination $destination -Force -ErrorAction Stop
      return
    } catch {
      $attempt++
      if ($attempt -ge 15) { throw $_.Exception.Message }
      Start-Sleep -Milliseconds 200
    }
  }
}
$parentPid = ${parentPid}
$exePath = ${exePath}
$newExePath = ${newExePath}
$backupPath = ${backupPath}
$workDir = ${workDir}
$parentExited = $false
try {
  $deadline = (Get-Date).AddSeconds(60)
  while (Get-Process -Id $parentPid -ErrorAction SilentlyContinue) {
    if ((Get-Date) -gt $deadline) { throw 'Tiến trình cũ chưa thoát sau 60 giây.' }
    Start-Sleep -Milliseconds 200
  }
  $parentExited = $true
  Start-Sleep -Milliseconds 500
  Write-UpdateLog 'Bắt đầu thay thế tệp thực thi.'
  if (-not (Test-Path -LiteralPath $newExePath)) { throw 'Không tìm thấy tệp cập nhật.' }
  if (Test-Path -LiteralPath $backupPath) {
    Remove-Item -LiteralPath $backupPath -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $exePath) {
    Move-UpdateFile $exePath $backupPath
  }
  Move-UpdateFile $newExePath $exePath
  $newProcess = Start-Process -FilePath $exePath -WorkingDirectory $workDir -PassThru
  Write-UpdateLog ('Đã khởi động bản mới (PID {0}).' -f $newProcess.Id)
  Start-Sleep -Seconds 2
  if ($newProcess.HasExited) {
    throw ('Bản mới thoát ngay sau khi khởi động (mã {0}).' -f $newProcess.ExitCode)
  }
} catch {
  $failure = $_.Exception.Message
  Write-UpdateLog ('Lỗi cập nhật: ' + $failure)
  if ($parentExited) {
    try {
      if (Test-Path -LiteralPath $backupPath) {
        if (Test-Path -LiteralPath $exePath) {
          Remove-Item -LiteralPath $exePath -Force -ErrorAction SilentlyContinue
        }
        Move-UpdateFile $backupPath $exePath
        Write-UpdateLog 'Đã khôi phục bản cũ.'
      }
      if (Test-Path -LiteralPath $exePath) {
        Start-Process -FilePath $exePath -WorkingDirectory $workDir | Out-Null
        Write-UpdateLog 'Đã khởi động lại bản cũ.'
      }
    } catch {
      Write-UpdateLog ('Khôi phục thất bại: ' + $_.Exception.Message)
    }
  }
}
`;
}

export async function launchApplyHelper(context: UpdateSpawnContext): Promise<void> {
  // Bun's child processes do not reliably outlive the parent on Windows; a cmd launcher via `start` does.
  const dir = path.dirname(context.scriptPath);
  const launcherPath = path.join(dir, 'launch-apply-update.cmd');
  const scriptName = path.basename(context.scriptPath);
  fs.writeFileSync(
    launcherPath,
    `@echo off\r\nstart "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0${scriptName}"\r\n`,
    'ascii',
  );
  const child = Bun.spawn(['cmd.exe', '/c', launcherPath], {
    cwd: dir,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    throw new Error(`Không khởi chạy được tiến trình cập nhật (mã ${exitCode}).`);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

export class UpdateManager {
  private readonly manifestUrl: string;
  private readonly publicKey: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly spawnApply: (context: UpdateSpawnContext) => void | Promise<void>;
  private readonly updateDir: string;
  private readonly artifactBaseName = 'zalo-tool';
  private readonly exePath: string;
  private readonly canInstall: boolean;
  private readonly installDisabledReason: string | null;
  private readonly currentVersion: string;

  private status: UpdateState['status'];
  private latestVersion: string | null = null;
  private notes: string | null = null;
  private publishedAt: string | null = null;
  private progress: UpdateProgress | null = null;
  private downloadedBytes: number | null = null;
  private downloadMode: UpdateState['downloadMode'] = null;
  private signatureVerified = false;
  private error: string | null = null;
  private checkedAt: number | null = null;
  private manifest: UpdateManifest | null = null;
  private checkInFlight: Promise<UpdateState> | null = null;
  private currentExeSha256: Promise<string | null> | null = null;
  private installStarting = false;

  constructor(options: UpdateManagerOptions) {
    this.manifestUrl = (options.manifestUrl ?? '').trim();
    this.publicKey = (options.publicKey ?? '').trim() || null;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.spawnApply = options.spawnApply ?? launchApplyHelper;
    this.exePath = path.resolve(options.exePath ?? process.execPath);
    this.updateDir = path.join(options.dataDir, 'updates');
    this.currentVersion = options.currentVersion;
    this.canInstall = options.canInstall === true;
    this.installDisabledReason = this.canInstall
      ? null
      : (options.installDisabledReason ?? 'Tự cập nhật chỉ khả dụng khi chạy bản .exe trên Windows.');
    this.status = this.manifestUrl ? 'idle' : 'disabled';
  }

  getState(): UpdateState {
    return {
      status: this.status,
      currentVersion: this.currentVersion,
      configured: Boolean(this.manifestUrl),
      canInstall: this.canInstall,
      installDisabledReason: this.installDisabledReason,
      latestVersion: this.latestVersion,
      notes: this.notes,
      publishedAt: this.publishedAt,
      progress: this.progress ? { ...this.progress } : null,
      downloadedBytes: this.downloadedBytes,
      downloadMode: this.downloadMode,
      signatureVerified: this.signatureVerified,
      error: this.error,
      checkedAt: this.checkedAt,
    };
  }

  async check(options: { silent?: boolean } = {}): Promise<UpdateState> {
    if (!this.manifestUrl) return this.getState();
    if (this.checkInFlight) return this.checkInFlight;
    if (this.status === 'downloading' || this.status === 'installing') {
      if (options.silent) return this.getState();
      throw new AppError(409, 'Đang xử lý cập nhật. Vui lòng đợi hoàn tất.');
    }
    if (this.status === 'ready') return this.getState();
    const silent = options.silent === true;
    this.status = 'checking';
    this.error = null;
    this.checkInFlight = this.performCheck(silent).finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async performCheck(silent: boolean): Promise<UpdateState> {
    try {
      const manifest = await this.fetchManifest();
      this.checkedAt = this.now();
      if (compareVersions(manifest.version, this.currentVersion) <= 0) {
        this.manifest = null;
        this.latestVersion = manifest.version;
        this.notes = null;
        this.publishedAt = null;
        this.progress = null;
        this.downloadedBytes = null;
        this.downloadMode = null;
        this.signatureVerified = false;
        this.error = null;
        this.status = 'up_to_date';
        this.cleanupArtifacts(null);
        return this.getState();
      }

      this.manifest = manifest;
      this.latestVersion = manifest.version;
      this.notes = manifest.notes;
      this.publishedAt = manifest.publishedAt;
      this.signatureVerified = Boolean(this.publicKey);
      this.progress = null;
      this.downloadMode = null;
      this.error = null;
      this.cleanupArtifacts(manifest.version);

      const artifact = this.artifactPath(manifest.version);
      if (await this.verifyCachedArtifact(manifest, artifact)) {
        this.status = 'ready';
        this.downloadedBytes = manifest.size;
      } else {
        this.status = 'available';
        this.downloadedBytes = null;
      }
      return this.getState();
    } catch (err) {
      this.manifest = null;
      this.latestVersion = null;
      this.notes = null;
      this.publishedAt = null;
      this.progress = null;
      this.downloadedBytes = null;
      this.downloadMode = null;
      this.signatureVerified = false;
      if (silent) {
        this.status = 'idle';
        this.error = null;
      } else {
        this.status = 'error';
        this.error = errorMessage(err);
      }
      return this.getState();
    }
  }

  private async fetchManifest(): Promise<UpdateManifest> {
    const url = validateUpdateUrl(this.manifestUrl, 'Địa chỉ kiểm tra cập nhật');
    url.searchParams.set('_zt', String(this.now()));
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        redirect: 'follow',
        signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      });
    } catch (err) {
      if (isTimeoutError(err)) throw new Error('Hết thời gian kết nối máy chủ cập nhật.');
      throw new Error(`Không kết nối được máy chủ cập nhật: ${errorMessage(err)}`);
    }
    if (!response.ok) {
      throw new Error(`Máy chủ cập nhật trả lỗi HTTP ${response.status}.`);
    }
    if (response.url) validateUpdateUrl(response.url, 'Địa chỉ kiểm tra cập nhật');
    const text = await readTextLimited(response, MAX_MANIFEST_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Manifest cập nhật không phải JSON hợp lệ.');
    }
    return parseManifest(parsed, this.publicKey);
  }

  startDownload(): UpdateState {
    if (!this.manifestUrl) throw new AppError(400, 'Chưa cấu hình nguồn cập nhật.');
    if (this.status === 'downloading' || this.status === 'installing' || this.status === 'checking') {
      throw new AppError(409, 'Đang xử lý cập nhật. Vui lòng đợi hoàn tất.');
    }
    if (this.status === 'ready') return this.getState();
    const manifest = this.manifest;
    if (!manifest) {
      throw new AppError(409, 'Chưa có bản cập nhật để tải. Hãy kiểm tra cập nhật trước.');
    }
    if (compareVersions(manifest.version, this.currentVersion) <= 0) {
      throw new AppError(409, 'Bạn đang dùng bản mới nhất.');
    }
    this.status = 'downloading';
    this.error = null;
    this.downloadedBytes = null;
    this.downloadMode = null;
    this.progress = { receivedBytes: 0, totalBytes: manifest.size };
    void this.performDownload(manifest);
    return this.getState();
  }

  private async selectPatch(manifest: UpdateManifest): Promise<UpdatePatch | null> {
    const candidate = manifest.patches.find((patch) => patch.fromVersion === this.currentVersion);
    if (!candidate) return null;
    if (!this.currentExeSha256) {
      this.currentExeSha256 = sha256File(this.exePath).catch(() => null);
    }
    const digest = await this.currentExeSha256;
    return digest === candidate.fromSha256 ? candidate : null;
  }

  private cleanupDownloadTemps(manifest: UpdateManifest): void {
    const base = path.join(this.updateDir, `${this.artifactBaseName}-${manifest.version}`);
    for (const suffix of ['.exe.part', '.patch.part']) {
      try {
        fs.rmSync(`${base}${suffix}`, { force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }

  private async performDownload(manifest: UpdateManifest): Promise<void> {
    const patch = await this.selectPatch(manifest);
    if (patch) {
      this.downloadMode = 'patch';
      this.progress = { receivedBytes: 0, totalBytes: patch.size };
      try {
        await this.performPatchDownload(manifest, patch);
        return;
      } catch {
        this.cleanupDownloadTemps(manifest);
        this.progress = { receivedBytes: 0, totalBytes: manifest.size };
        this.downloadedBytes = null;
      }
    }
    try {
      await this.performFullDownload(manifest);
    } catch (err) {
      this.cleanupDownloadTemps(manifest);
      this.progress = null;
      this.downloadedBytes = null;
      this.downloadMode = null;
      this.error = errorMessage(err);
      this.status = 'error';
    }
  }

  private async downloadResource(
    rawUrl: string,
    destPath: string,
    expectedSize: number,
    expectedSha256: string,
    urlLabel: string,
    subject: string,
  ): Promise<void> {
    const url = validateUpdateUrl(rawUrl, urlLabel);
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        headers: { 'Cache-Control': 'no-cache' },
      });
    } catch (err) {
      if (isTimeoutError(err)) throw new Error(`Hết thời gian tải ${subject}.`);
      throw new Error(`Không tải được ${subject}: ${errorMessage(err)}`);
    }
    if (!response.ok) throw new Error(`Tải ${subject} thất bại (HTTP ${response.status}).`);
    if (response.url) validateUpdateUrl(response.url, urlLabel);
    if (!response.body) throw new Error('Máy chủ cập nhật không trả về dữ liệu.');

    fs.mkdirSync(this.updateDir, { recursive: true });
    try {
      fs.rmSync(destPath, { force: true });
    } catch {
      // A stale partial file is overwritten below.
    }
    let fd: number | null = null;
    try {
      fd = fs.openSync(destPath, 'w');
      const reader = response.body.getReader();
      const hash = crypto.createHash('sha256');
      let received = 0;
      for (; ;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        received += value.byteLength;
        if (received > expectedSize) {
          await reader.cancel();
          throw new Error(`Tệp ${subject} lớn hơn kích thước công bố.`);
        }
        hash.update(value);
        let offset = 0;
        while (offset < value.byteLength) {
          offset += fs.writeSync(fd, value, offset, value.byteLength - offset);
        }
        this.progress = { receivedBytes: received, totalBytes: expectedSize };
      }
      if (received !== expectedSize) {
        throw new Error(`Tệp ${subject} không đủ kích thước (${received}/${expectedSize} byte).`);
      }
      const digest = hash.digest('hex');
      if (digest !== expectedSha256) {
        throw new Error(`Mã kiểm tra SHA-256 của ${subject} không khớp. Đã huỷ tệp tải về.`);
      }
      fs.closeSync(fd);
      fd = null;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // File descriptor already closed.
        }
      }
      try {
        fs.rmSync(destPath, { force: true });
      } catch {
        // Best-effort cleanup.
      }
      throw err;
    }
  }

  private async performFullDownload(manifest: UpdateManifest): Promise<void> {
    const artifact = this.artifactPath(manifest.version);
    const partPath = `${artifact}.part`;
    this.downloadMode = 'full';
    await this.downloadResource(
      manifest.url,
      partPath,
      manifest.size,
      manifest.sha256,
      'Đường dẫn tải bản cập nhật',
      'bản cập nhật',
    );
    try {
      fs.rmSync(artifact, { force: true });
    } catch {
      // The rename below fails if the existing artifact cannot be replaced.
    }
    fs.renameSync(partPath, artifact);
    this.progress = null;
    this.downloadedBytes = manifest.size;
    this.error = null;
    this.status = 'ready';
  }

  private async performPatchDownload(manifest: UpdateManifest, patch: UpdatePatch): Promise<void> {
    const artifact = this.artifactPath(manifest.version);
    const partPath = `${artifact}.part`;
    const patchPartPath = path.join(this.updateDir, `${this.artifactBaseName}-${manifest.version}.patch.part`);
    await this.downloadResource(
      patch.url,
      patchPartPath,
      patch.size,
      patch.sha256,
      'Đường dẫn tải bản vá',
      'bản vá',
    );
    const patchBytes = fs.readFileSync(patchPartPath);
    const header = parsePatchHeader(patchBytes);
    if (
      header.oldSha256 !== patch.fromSha256 ||
      header.newSha256 !== manifest.sha256 ||
      header.newSize !== manifest.size
    ) {
      throw new Error('Bản vá không khớp thông tin cập nhật.');
    }
    try {
      fs.rmSync(partPath, { force: true });
    } catch {
      // The patch apply step overwrites the temporary file.
    }
    await applyDeltaPatchToFile(this.exePath, patchBytes, partPath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(partPath);
    } catch {
      throw new Error('Không tạo được tệp cập nhật từ bản vá.');
    }
    if (!stat.isFile() || stat.size !== manifest.size) {
      throw new Error('Tệp cập nhật từ bản vá không đúng kích thước.');
    }
    if ((await sha256File(partPath)) !== manifest.sha256) {
      throw new Error('Tệp cập nhật từ bản vá không khớp SHA-256.');
    }
    try {
      fs.rmSync(artifact, { force: true });
    } catch {
      // The rename below fails if the existing artifact cannot be replaced.
    }
    fs.renameSync(partPath, artifact);
    try {
      fs.rmSync(patchPartPath, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    this.progress = null;
    this.downloadedBytes = manifest.size;
    this.error = null;
    this.status = 'ready';
  }

  private artifactPath(version: string): string {
    return path.join(this.updateDir, `${this.artifactBaseName}-${version}.exe`);
  }

  private async verifyCachedArtifact(manifest: UpdateManifest, artifact: string): Promise<boolean> {
    try {
      const stat = fs.statSync(artifact);
      if (!stat.isFile() || stat.size !== manifest.size) {
        try {
          fs.rmSync(artifact, { force: true });
        } catch {
          // Best-effort cleanup.
        }
        return false;
      }
      const digest = await sha256File(artifact);
      if (digest === manifest.sha256) return true;
    } catch {
      // Missing or unreadable cached artifact.
    }
    try {
      fs.rmSync(artifact, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    return false;
  }

  private cleanupArtifacts(keepVersion: string | null): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.updateDir);
    } catch {
      return;
    }
    const keepName = keepVersion ? `${this.artifactBaseName}-${keepVersion}.exe` : null;
    for (const name of names) {
      if (name === keepName) continue;
      if (/^zalo-tool-\d+\.\d+\.\d+\.(?:exe|patch)(?:\.part)?$/.test(name)) {
        try {
          fs.rmSync(path.join(this.updateDir, name), { force: true });
        } catch {
          // Best-effort cleanup.
        }
      }
    }
  }

  async startInstall(options: { beforeLaunch?: () => void } = {}): Promise<UpdateState> {
    if (!this.canInstall) {
      throw new AppError(409, this.installDisabledReason ?? 'Không hỗ trợ tự cập nhật trên môi trường này.');
    }
    if (this.status === 'installing' || this.installStarting) {
      throw new AppError(409, 'Ứng dụng đang được cập nhật.');
    }
    if (this.status !== 'ready' || !this.manifest) {
      throw new AppError(409, 'Chưa có bản cập nhật nào được tải và kiểm tra xong.');
    }

    this.installStarting = true;
    try {
      const manifest = this.manifest;
      const artifact = this.artifactPath(manifest.version);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(artifact);
      } catch {
        this.markArtifactInvalid(artifact, 'Không tìm thấy tệp cập nhật đã tải. Hãy tải lại.');
      }
      if (!stat.isFile() || stat.size !== manifest.size) {
        this.markArtifactInvalid(artifact, 'Tệp cập nhật không còn hợp lệ. Hãy tải lại.');
      }
      const digest = await sha256File(artifact);
      if (digest !== manifest.sha256) {
        this.markArtifactInvalid(artifact, 'Tệp cập nhật trên máy không khớp mã kiểm tra. Hãy tải lại.');
      }
      if (this.status !== 'ready') {
        throw new AppError(409, 'Trạng thái cập nhật đã thay đổi.');
      }

      options.beforeLaunch?.();

      fs.mkdirSync(this.updateDir, { recursive: true });
      const scriptPath = path.join(this.updateDir, 'apply-update.ps1');
      const logPath = path.join(this.updateDir, 'apply-update.log');
      const script = renderApplyUpdateScript({
        parentPid: process.pid,
        exePath: this.exePath,
        newExePath: artifact,
        backupPath: `${this.exePath}.old`,
        workDir: path.dirname(this.exePath),
        logPath,
      });
      fs.writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8');
      try {
        await this.spawnApply({ scriptPath, logPath });
      } catch (err) {
        throw new AppError(500, `Không khởi động được trình cập nhật: ${errorMessage(err)}`);
      }
      this.status = 'installing';
      this.error = null;
      return this.getState();
    } finally {
      if (this.status !== 'installing') this.installStarting = false;
    }
  }

  private markArtifactInvalid(artifact: string, message: string): never {
    try {
      fs.rmSync(artifact, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    this.downloadedBytes = null;
    this.downloadMode = null;
    this.error = null;
    this.status = 'available';
    throw new AppError(409, message);
  }
}
