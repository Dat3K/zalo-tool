import fs from 'node:fs';
import path from 'node:path';
import type { AppStateResponse } from '../shared/types';
import { AppError } from './appError';
import { AuthManager } from './auth';
import { BatchService } from './batchService';
import { Store } from './db';
import { APP_NAME, APP_VERSION, MAX_ATTACHMENT_BYTES, UPDATE_MANIFEST_URL, UPDATE_PUBLIC_KEY } from './defaults';
import { formatSendError } from './errors';
import { buildBatchReportXlsx, reportFileName } from './report';
import { buildSampleCsv, buildSampleXlsx } from './sheet';
import { UpdateManager, type UpdateManagerInput } from './update';

export interface AppOptions {
  dataDir: string;
  webDistDir: string;
  mock: boolean;
  minDelaySec: number;
  cooldownMs: number;
  onShutdown?: () => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  update?: UpdateManagerInput;
}

export interface AppInstance {
  store: Store;
  auth: AuthManager;
  batchService: BatchService;
  update: UpdateManager;
  fetch: (request: Request) => Promise<Response>;
  close: () => void;
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function isAllowedHost(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.toLowerCase();
  return (
    host === '127.0.0.1' ||
    host.startsWith('127.0.0.1:') ||
    host === 'localhost' ||
    host.startsWith('localhost:') ||
    host === '[::1]' ||
    host.startsWith('[::1]:')
  );
}

function isAllowedOrigin(originHeader: string | null, hostHeader: string | null): boolean {
  if (!originHeader) return true;
  try {
    const origin = new URL(originHeader);
    return origin.host.toLowerCase() === (hostHeader ?? '').toLowerCase() && isAllowedHost(origin.host);
  } catch {
    return false;
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError(400, 'Dữ liệu JSON không hợp lệ.');
  }
}

async function readFormData(request: Request): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    throw new AppError(400, 'Dữ liệu biểu mẫu không hợp lệ.');
  }
}

function contentTypeFor(filePath: string): string {
  return STATIC_MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function fileResponse(filePath: string, extraHeaders: Record<string, string> = {}): Response | null {
  if (!fs.existsSync(filePath)) return null;
  return new Response(Bun.file(filePath), {
    headers: {
      'Content-Type': contentTypeFor(filePath),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function createApp(options: AppOptions): AppInstance {
  const { dataDir, webDistDir } = options;
  fs.mkdirSync(dataDir, { recursive: true });

  const store = new Store(path.join(dataDir, 'app.db'));
  const auth = new AuthManager({ dataDir, mock: options.mock });
  const batchService = new BatchService({
    store,
    dataDir,
    auth,
    now: options.now,
    sleep: options.sleep,
    cooldownMs: options.cooldownMs,
    minDelaySec: options.minDelaySec,
  });

  batchService.recoverOnStartup();
  auth.init().catch(() => {
    // AuthManager records initialization errors in session state.
  });

  const updateInput = options.update ?? {};
  const update = new UpdateManager({
    dataDir,
    currentVersion: updateInput.currentVersion ?? APP_VERSION,
    manifestUrl: updateInput.manifestUrl !== undefined ? updateInput.manifestUrl : UPDATE_MANIFEST_URL,
    publicKey: updateInput.publicKey !== undefined ? updateInput.publicKey : UPDATE_PUBLIC_KEY,
    exePath: updateInput.exePath,
    canInstall: updateInput.canInstall ?? false,
    installDisabledReason: updateInput.installDisabledReason,
    fetchImpl: updateInput.fetchImpl,
    now: updateInput.now ?? options.now,
    spawnApply: updateInput.spawnApply,
  });

  const buildState = (): AppStateResponse => ({
    session: auth.getSessionState(),
    activeBatch: batchService.getActiveSummary(),
    history: batchService.listHistory(),
    minDelaySec: batchService.minDelaySec,
    cooldownMs: batchService.cooldownMs,
    limits: auth.getSharefileLimits(),
    update: update.getState(),
    appVersion: APP_VERSION,
  });

  const serveStatic = (pathname: string): Response => {
    if (pathname.startsWith('/assets/')) {
      const assetName = pathname.slice('/assets/'.length);
      if (!/^[A-Za-z0-9._-]+$/.test(assetName)) {
        return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      const response = fileResponse(path.join(webDistDir, 'assets', assetName));
      if (response) return response;
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const indexResponse = fileResponse(path.join(webDistDir, 'index.html'));
    if (indexResponse) return indexResponse;
    return new Response('UI chưa được build (thiếu web-dist). Chạy "bun run build:ui".', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  };

  const handleApi = async (request: Request, method: string, pathname: string): Promise<Response> => {
    if (method === 'GET' && pathname === '/api/health') {
      return json({ ok: true, app: APP_NAME, version: APP_VERSION });
    }
    if (method === 'GET' && pathname === '/api/state') {
      return json(buildState());
    }
    if (method === 'POST' && pathname === '/api/auth/qr/start') {
      return json({ session: await auth.startQrLogin() });
    }
    if (method === 'GET' && pathname === '/api/auth/qr') {
      const image = auth.getQrImage();
      if (!image) {
        return new Response('Không có mã QR.', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      return new Response(toArrayBuffer(image), {
        headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    if (method === 'POST' && pathname === '/api/auth/logout') {
      const active = store.getActiveBatch();
      if (active && active.status === 'running') batchService.pauseBatch(active.id);
      await auth.logout();
      return json({ session: auth.getSessionState(), activeBatch: batchService.getActiveSummary() });
    }

    if (method === 'GET' && pathname === '/api/sample.csv') {
      return new Response(buildSampleCsv(), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="mau-danh-sach.csv"',
          'Cache-Control': 'no-store',
        },
      });
    }
    if (method === 'GET' && pathname === '/api/sample.xlsx') {
      const buffer = buildSampleXlsx();
      return new Response(toArrayBuffer(buffer), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="mau-danh-sach.xlsx"',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (method === 'POST' && pathname === '/api/shutdown') {
      const response = json({ ok: true });
      setTimeout(() => {
        try {
          options.onShutdown?.();
        } catch {
          // Shutdown is best-effort.
        }
      }, 30);
      return response;
    }

    if (method === 'GET' && pathname === '/api/update') {
      return json(update.getState());
    }
    if (method === 'POST' && pathname === '/api/update/check') {
      return json(await update.check());
    }
    if (method === 'POST' && pathname === '/api/update/download') {
      return json(update.startDownload());
    }
    if (method === 'POST' && pathname === '/api/update/install') {
      const body = await readJsonBody(request);
      const confirmed = typeof body === 'object' && body !== null && 'confirmed' in body && body.confirmed === true;
      if (!confirmed) throw new AppError(400, 'Cần xác nhận cập nhật.');
      const next = await update.startInstall({
        beforeLaunch: () => {
          const active = store.getActiveBatch();
          if (active && active.status === 'running') batchService.pauseBatch(active.id);
        },
      });
      const response = json(next);
      setTimeout(() => {
        try {
          options.onShutdown?.();
        } catch {
          // Shutdown is best-effort.
        }
      }, 300);
      return response;
    }

    if (method === 'POST' && pathname === '/api/batches') {
      return json(batchService.createOrGetActiveBatch());
    }

    const friendRequestMatch = /^\/api\/batches\/([^/]+)\/recipients\/([^/]+)\/friend-request$/.exec(pathname);
    if (friendRequestMatch && method === 'POST') {
      const batchId = decodeURIComponent(friendRequestMatch[1] ?? '');
      const rawRecipientId = decodeURIComponent(friendRequestMatch[2] ?? '');
      const recipientId = Number(rawRecipientId);
      if (!Number.isInteger(recipientId) || recipientId <= 0) {
        throw new AppError(400, 'Người nhận không hợp lệ.');
      }
      return json(await batchService.sendFriendRequestNow(batchId, recipientId));
    }

    const attachmentMatch = /^\/api\/batches\/([^/]+)\/attachments\/([^/]+)$/.exec(pathname);
    if (attachmentMatch && method === 'DELETE') {
      const batchId = decodeURIComponent(attachmentMatch[1] ?? '');
      const attachmentId = decodeURIComponent(attachmentMatch[2] ?? '');
      return json(batchService.deleteAttachment(batchId, attachmentId));
    }

    const batchMatch = /^\/api\/batches\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
    if (batchMatch) {
      const batchId = decodeURIComponent(batchMatch[1] ?? '');
      const action = batchMatch[2] ? decodeURIComponent(batchMatch[2]) : '';

      if (!action && method === 'GET') {
        return json(batchService.getBatchDetail(batchId));
      }
      if (action === 'import' && method === 'POST') {
        const form = await readFormData(request);
        const file = form.get('file');
        if (!(file instanceof File)) throw new AppError(400, 'Thiếu tệp danh sách.');
        if (file.size === 0) throw new AppError(400, 'Tệp danh sách rỗng.');
        if (file.size > 5 * 1024 * 1024) throw new AppError(400, 'Tệp danh sách quá lớn (tối đa 5 MB).');
        const buffer = new Uint8Array(await file.arrayBuffer());
        return json(await batchService.importFile(batchId, file.name || 'danh-sach.csv', buffer));
      }
      if (action === 'template' && method === 'PUT') {
        const body = await readJsonBody(request);
        if (typeof body !== 'object' || body === null || !('template' in body) || typeof body.template !== 'string') {
          throw new AppError(400, 'Thiếu nội dung Mẫu tin.');
        }
        return json(batchService.setTemplate(batchId, body.template));
      }
      if (action === 'settings' && method === 'PUT') {
        return json(batchService.updateSettings(batchId, await readJsonBody(request)));
      }
      if (action === 'attachments' && method === 'POST') {
        const form = await readFormData(request);
        const candidates: File[] = [];
        for (const key of ['files', 'file']) {
          for (const entry of form.getAll(key)) {
            if (entry instanceof File) candidates.push(entry);
          }
        }
        if (candidates.length === 0) throw new AppError(400, 'Chưa chọn tệp nào.');
        const files: { name: string; buffer: Uint8Array }[] = [];
        for (const file of candidates) {
          if (file.size > MAX_ATTACHMENT_BYTES) throw new AppError(400, `Tệp "${file.name}" quá lớn.`);
          files.push({ name: file.name || 'tep', buffer: new Uint8Array(await file.arrayBuffer()) });
        }
        return json(batchService.addAttachments(batchId, files));
      }
      if (action === 'start' && method === 'POST') {
        const body = await readJsonBody(request);
        const confirmed = typeof body === 'object' && body !== null && 'confirmed' in body && body.confirmed === true;
        return json(batchService.startBatch(batchId, confirmed));
      }
      if (action === 'pause' && method === 'POST') {
        return json(batchService.pauseBatch(batchId));
      }
      if (action === 'resume' && method === 'POST') {
        return json(batchService.resumeBatch(batchId));
      }
      if (action === 'export.xlsx' && method === 'GET') {
        const detail = batchService.getBatchDetail(batchId);
        if (detail.recipients.length === 0) {
          throw new AppError(409, 'Chưa có Người nhận nào để xuất báo cáo.');
        }
        const now = options.now ? options.now() : Date.now();
        const buffer = buildBatchReportXlsx(detail, now);
        return new Response(toArrayBuffer(buffer), {
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': `attachment; filename="${reportFileName(detail.kind, now)}"`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      return json({ error: 'Không tìm thấy API.' }, 404);
    }

    return json({ error: 'Không tìm thấy API.' }, 404);
  };

  const fetchHandler = async (request: Request): Promise<Response> => {
    const hostHeader = request.headers.get('host');
    if (!isAllowedHost(hostHeader)) {
      return json({ error: 'Host không hợp lệ.' }, 403);
    }
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      if (!isAllowedOrigin(request.headers.get('origin'), hostHeader)) {
        return json({ error: 'Origin không hợp lệ.' }, 403);
      }
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, method, pathname);
      } catch (err) {
        if (err instanceof AppError) {
          return json({ error: err.message, ...(err.extra ?? {}) }, err.status);
        }
        console.error('[zalo-tool] API error:', err);
        return json({ error: `Lỗi hệ thống: ${formatSendError(err)}` }, 500);
      }
    }

    if (method === 'GET' || method === 'HEAD') return serveStatic(pathname);
    return json({ error: 'Không hỗ trợ phương thức.' }, 405);
  };

  return {
    store,
    auth,
    batchService,
    update,
    fetch: fetchHandler,
    close: () => {
      try {
        store.close();
      } catch {
        // Double-close during shutdown is harmless.
      }
    },
  };
}
