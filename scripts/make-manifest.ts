import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createDeltaPatch } from '../src/patch';
import {
  compareVersions,
  updatePatchesSignaturePayload,
  updateSignaturePayload,
  type UpdatePatch,
} from '../src/update';

function fail(message: string): never {
  console.error(`Lỗi: ${message}`);
  process.exit(1);
}

function argValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith('--')) fail(`Thiếu giá trị cho ${name}.`);
  return value;
}

function argValues(name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < process.argv.length; index++) {
    if (process.argv[index] !== name) continue;
    const value = process.argv[index + 1];
    if (value === undefined || value.startsWith('--')) fail(`Thiếu giá trị cho ${name}.`);
    values.push(value);
  }
  return values;
}

function validateHttpsUrl(raw: string, label: string): void {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    fail(`${label} không hợp lệ.`);
  }
  if (parsed.username || parsed.password) fail(`${label} không được chứa thông tin đăng nhập.`);
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    fail(`${label} phải dùng HTTPS (HTTP chỉ cho phép với loopback khi thử nghiệm).`);
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

const root = path.resolve(import.meta.dir, '..');

if (process.argv.includes('--generate-key')) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  console.log('PUBLIC KEY (gán vào package.json > zaloTool.updatePublicKey):');
  console.log(pub);
  console.log('');
  console.log('PRIVATE KEY (giữ bí mật; đặt vào ZALOTOOL_UPDATE_SIGNING_KEY khi tạo manifest):');
  console.log(priv);
  process.exit(0);
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
const version = (argValue('--version') ?? packageJson.version).trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) fail('Version phải có dạng x.y.z.');

const url = (argValue('--url') ?? '').trim();
if (!url) fail('Thiếu --url "https://.../zalo-tool.exe".');
validateHttpsUrl(url, '--url');

const filePath = path.resolve(argValue('--file') ?? path.join(root, 'dist', 'zalo-tool.exe'));
if (!fs.existsSync(filePath)) fail(`Không tìm thấy tệp thực thi: ${filePath}`);
const outPath = path.resolve(argValue('--out') ?? path.join(root, 'dist', 'latest.json'));
const notes = argValue('--notes') ?? '';
const publishedAt = argValue('--published-at') ?? new Date().toISOString();
const bytes = fs.readFileSync(filePath);
const sha256 = sha256Hex(bytes);

let privateKey: KeyObject | null = null;
const signingKey = process.env.ZALOTOOL_UPDATE_SIGNING_KEY?.trim();
if (signingKey) {
  try {
    privateKey = crypto.createPrivateKey({
      key: Buffer.from(signingKey, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch {
    fail('ZALOTOOL_UPDATE_SIGNING_KEY không hợp lệ (cần base64 DER PKCS8 của khóa Ed25519).');
  }
}

const patches: UpdatePatch[] = [];
const generatedPatches: { fromVersion: string; file: string; size: number }[] = [];
const seenPatchVersions = new Set<string>();
for (const spec of argValues('--patch')) {
  const parts = spec.split('|');
  if (parts.length !== 3 || parts.some((part) => part.trim() === '')) {
    fail('--patch phải có dạng "<fromVersion>|<đường dẫn exe cũ>|<url bản vá>".');
  }
  const fromVersion = parts[0]!.trim();
  if (!/^\d+\.\d+\.\d+$/.test(fromVersion)) fail('Phiên bản nguồn của --patch phải có dạng x.y.z.');
  if (compareVersions(fromVersion, version) >= 0) {
    fail(`Phiên bản nguồn của --patch (${fromVersion}) phải nhỏ hơn phiên bản đích (${version}).`);
  }
  if (seenPatchVersions.has(fromVersion)) fail(`Trùng --patch cho phiên bản nguồn ${fromVersion}.`);
  seenPatchVersions.add(fromVersion);
  const oldFilePath = path.resolve(parts[1]!.trim());
  if (!fs.existsSync(oldFilePath)) fail(`Không tìm thấy tệp thực thi cũ: ${oldFilePath}`);
  const patchUrl = parts[2]!.trim();
  validateHttpsUrl(patchUrl, 'Đường dẫn tải bản vá');

  const oldBytes = fs.readFileSync(oldFilePath);
  const patchBytes = createDeltaPatch(oldBytes, bytes);
  const patchOutPath = path.join(path.dirname(outPath), `zalo-tool-${fromVersion}-to-${version}.patch`);
  fs.mkdirSync(path.dirname(patchOutPath), { recursive: true });
  fs.writeFileSync(patchOutPath, patchBytes);
  patches.push({
    fromVersion,
    fromSha256: sha256Hex(oldBytes),
    url: patchUrl,
    sha256: sha256Hex(patchBytes),
    size: patchBytes.byteLength,
  });
  generatedPatches.push({ fromVersion, file: patchOutPath, size: patchBytes.byteLength });
}

const base = { version, url, sha256, size: bytes.byteLength, notes, publishedAt };
const signature = privateKey
  ? crypto.sign(null, Buffer.from(updateSignaturePayload(base), 'utf8'), privateKey).toString('base64')
  : undefined;
const patchesSignature =
  privateKey && patches.length > 0
    ? crypto
      .sign(
        null,
        Buffer.from(
          updatePatchesSignaturePayload({ version, sha256, size: bytes.byteLength, patches }),
          'utf8',
        ),
        privateKey,
      )
      .toString('base64')
    : undefined;

const manifest: Record<string, unknown> = { ...base };
if (patches.length > 0) {
  manifest.patches = patches;
  if (patchesSignature) manifest.patchesSignature = patchesSignature;
}
if (signature) manifest.signature = signature;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Đã tạo ${outPath}`);
console.log(`  version: ${version}`);
console.log(`  size: ${bytes.byteLength} bytes`);
console.log(`  sha256: ${sha256}`);
console.log(`  signature: ${signature ? 'Ed25519 (đã ký)' : 'không có'}`);
if (patches.length > 0) {
  console.log(`  patches: ${patches.length}${patchesSignature ? ' (Ed25519 đã ký)' : ' (chưa ký)'}`);
  for (const generated of generatedPatches) {
    console.log(
      `    ${generated.fromVersion} -> ${version}: ${generated.file} (${generated.size} bytes, nén ${(generated.size / 1024).toFixed(1)} KB)`,
    );
  }
}
