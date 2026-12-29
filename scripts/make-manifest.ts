import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { updateSignaturePayload } from '../src/update';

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
let parsedUrl: URL;
try {
  parsedUrl = new URL(url);
} catch {
  fail('--url không hợp lệ.');
}
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(parsedUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase());
if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && loopback)) {
  fail('--url phải dùng HTTPS (HTTP chỉ cho phép với loopback khi thử nghiệm).');
}

const filePath = path.resolve(argValue('--file') ?? path.join(root, 'dist', 'zalo-tool.exe'));
if (!fs.existsSync(filePath)) fail(`Không tìm thấy tệp thực thi: ${filePath}`);
const outPath = path.resolve(argValue('--out') ?? path.join(root, 'dist', 'latest.json'));
const notes = argValue('--notes') ?? '';
const publishedAt = argValue('--published-at') ?? new Date().toISOString();
const bytes = fs.readFileSync(filePath);
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
const base = { version, url, sha256, size: bytes.byteLength, notes, publishedAt };

let signature: string | undefined;
const signingKey = process.env.ZALOTOOL_UPDATE_SIGNING_KEY?.trim();
if (signingKey) {
  let privateKey: KeyObject;
  try {
    privateKey = crypto.createPrivateKey({
      key: Buffer.from(signingKey, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch {
    fail('ZALOTOOL_UPDATE_SIGNING_KEY không hợp lệ (cần base64 DER PKCS8 của khóa Ed25519).');
  }
  signature = crypto
    .sign(null, Buffer.from(updateSignaturePayload({ ...base, notes, publishedAt }), 'utf8'), privateKey)
    .toString('base64');
}

const manifest = signature ? { ...base, signature } : base;
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Đã tạo ${outPath}`);
console.log(`  version: ${version}`);
console.log(`  size: ${bytes.byteLength} bytes`);
console.log(`  sha256: ${sha256}`);
console.log(`  signature: ${signature ? 'Ed25519 (đã ký)' : 'không có'}`);
