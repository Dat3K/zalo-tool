import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import type { AppStateResponse, BatchDetail, SessionState } from '../shared/types';
import { createApp } from '../src/app';
import type { AppInstance } from '../src/app';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n5sAAAAASUVORK5CYII=',
  'base64',
);
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4 fake-pdf');

interface TestServer {
  app: AppInstance;
  server: ReturnType<typeof Bun.serve>;
  baseUrl: string;
  dataDir: string;
  advanceClock: (ms: number) => void;
}

let servers: TestServer[] = [];

afterEach(() => {
  const current = servers;
  servers = [];
  for (const testServer of current) {
    try {
      testServer.server.stop(true);
    } catch {
      // already stopped
    }
    try {
      testServer.app.close();
    } catch {
      // already closed
    }
    fs.rmSync(testServer.dataDir, { recursive: true, force: true });
  }
});

async function startTestApp(options: { cooldownMs?: number } = {}): Promise<TestServer> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalo-tool-app-'));
  let clock = 1_700_000_000_000;
  const app = createApp({
    dataDir,
    webDistDir: path.join(dataDir, 'missing-web-dist'),
    mock: true,
    minDelaySec: 0,
    cooldownMs: options.cooldownMs ?? 100,
    now: () => clock,
    sleep: async () => {
      // Delay waits are not needed in tests; async mock sends still yield.
    },
  });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app.fetch(request) });
  const testServer: TestServer = {
    app,
    server,
    baseUrl: `http://127.0.0.1:${server.port}`,
    dataDir,
    advanceClock: (ms) => {
      clock += ms;
    },
  };
  servers.push(testServer);
  return testServer;
}

async function getJson<T>(baseUrl: string, pathname: string): Promise<{ status: number; data: T }> {
  const response = await fetch(`${baseUrl}${pathname}`);
  return { status: response.status, data: (await response.json()) as T };
}

async function postJson<T>(baseUrl: string, pathname: string, body: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as T };
}

async function putJson<T>(baseUrl: string, pathname: string, body: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as T };
}

async function pollBatch(
  baseUrl: string,
  batchId: string,
  predicate: (detail: BatchDetail) => boolean,
): Promise<BatchDetail> {
  let last: BatchDetail | null = null;
  for (let attempt = 0; attempt < 500; attempt++) {
    const response = await fetch(`${baseUrl}/api/batches/${batchId}`);
    last = (await response.json()) as BatchDetail;
    if (predicate(last)) return last;
    await Promise.resolve();
  }
  throw new Error(`Batch did not reach expected state in time: ${last?.status ?? 'unknown'}`);
}

async function createBatchWithCsv(baseUrl: string, csvText: string, template: string): Promise<BatchDetail> {
  const created = await postJson<BatchDetail>(baseUrl, '/api/batches', {});
  expect(created.status).toBe(200);
  const form = new FormData();
  form.append('file', new File([csvText], 'danh-sach.csv', { type: 'text/csv' }));
  const imported = await fetch(`${baseUrl}/api/batches/${created.data.id}/import`, { method: 'POST', body: form });
  expect(imported.status).toBe(200);
  const templated = await putJson<BatchDetail>(baseUrl, `/api/batches/${created.data.id}/template`, { template });
  expect(templated.status).toBe(200);
  const settings = await putJson<BatchDetail>(baseUrl, `/api/batches/${created.data.id}/settings`, {
    delayMinSec: 0,
    delayMaxSec: 0,
    pauseEvery: 10,
    pauseMinSec: 0,
  });
  expect(settings.status).toBe(200);
  return settings.data;
}

describe('mock API end-to-end', () => {
  test('state, import, template, attachment, send, history and sample downloads', async () => {
    const server = await startTestApp();

    const health = await getJson<{ ok: boolean; app: string }>(server.baseUrl, '/api/health');
    expect(health.status).toBe(200);
    expect(health.data).toMatchObject({ ok: true, app: 'zalo-tool' });

    const state = await getJson<AppStateResponse>(server.baseUrl, '/api/state');
    expect(state.status).toBe(200);
    expect(state.data.session.loggedIn).toBe(true);
    expect(state.data.session.mock).toBe(true);
    expect(state.data.activeBatch).toBeNull();
    expect(state.data.history).toEqual([]);
    expect(state.data.limits?.maxFile).toBeGreaterThan(0);

    const created = await postJson<BatchDetail>(server.baseUrl, '/api/batches', {});
    expect(created.status).toBe(200);
    expect(created.data.status).toBe('draft');
    const batchId = created.data.id;

    const sampleCsvResponse = await fetch(`${server.baseUrl}/api/sample.csv`);
    expect(sampleCsvResponse.status).toBe(200);
    const sampleCsvBytes = new Uint8Array(await sampleCsvResponse.arrayBuffer());
    expect(Array.from(sampleCsvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const sampleCsv = new TextDecoder('utf-8').decode(sampleCsvBytes);

    const importForm = new FormData();
    importForm.append('file', new File([sampleCsv], 'mau-danh-sach.csv', { type: 'text/csv' }));
    const importedResponse = await fetch(`${server.baseUrl}/api/batches/${batchId}/import`, {
      method: 'POST',
      body: importForm,
    });
    expect(importedResponse.status).toBe(200);
    let detail = (await importedResponse.json()) as BatchDetail;
    expect(detail.counts.pending).toBe(3);
    expect(detail.recipients.map((recipient) => recipient.resolvedUid)).toEqual([
      'mock-friend-1',
      'mock-friend-2',
      'mock-friend-3',
    ]);
    expect(detail.importInfo?.fileName).toBe('mau-danh-sach.csv');

    const templateResponse = await putJson<BatchDetail>(server.baseUrl, `/api/batches/${batchId}/template`, {
      template: 'Chào {{ten}} — {gói|dịch vụ} {{goi_dich_vu}} ({{so_tien}}đ)',
    });
    expect(templateResponse.status).toBe(200);
    detail = templateResponse.data;
    expect(detail.templateErrors).toEqual([]);
    expect(detail.preview.length).toBe(3);
    expect(detail.preview[0]?.renderedText).toContain('Chào Nguyễn Văn An');

    const attachmentForm = new FormData();
    attachmentForm.append('files', new File([PNG_BYTES], 'anh.png', { type: 'image/png' }));
    const attachedResponse = await fetch(`${server.baseUrl}/api/batches/${batchId}/attachments`, {
      method: 'POST',
      body: attachmentForm,
    });
    expect(attachedResponse.status).toBe(200);
    detail = (await attachedResponse.json()) as BatchDetail;
    expect(detail.attachments.length).toBe(1);
    expect(detail.attachments[0]).toMatchObject({ name: 'anh.png', kind: 'image', width: 1, height: 1 });
    expect(detail.attachmentValidation.ok).toBe(true);

    const unconfirmed = await postJson<{ error: string }>(server.baseUrl, `/api/batches/${batchId}/start`, {});
    expect(unconfirmed.status).toBe(400);

    const started = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${batchId}/start`, { confirmed: true });
    expect(started.status).toBe(200);
    expect(started.data.status).toBe('running');

    const completed = await pollBatch(server.baseUrl, batchId, (value) => value.status === 'completed');
    expect(completed.counts.sent).toBe(3);
    expect(completed.processedCount).toBe(3);
    expect(completed.finishedAt).not.toBeNull();

    const afterState = await getJson<AppStateResponse>(server.baseUrl, '/api/state');
    expect(afterState.data.activeBatch).toBeNull();
    expect(afterState.data.history.map((item) => item.id)).toContain(batchId);
    expect(afterState.data.history[0]?.counts.sent).toBe(3);

    const historyDetail = await getJson<BatchDetail>(server.baseUrl, `/api/batches/${batchId}`);
    expect(historyDetail.status).toBe(200);
    expect(historyDetail.data.recipients.every((recipient) => recipient.status === 'sent')).toBe(true);

    const exportResponse = await fetch(`${server.baseUrl}/api/batches/${batchId}/export.xlsx`);
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(exportResponse.headers.get('content-disposition')).toMatch(
      /^attachment; filename="bao-cao-gui-\d{8}-\d{4}\.xlsx"$/,
    );
    const exportWorkbook = XLSX.read(new Uint8Array(await exportResponse.arrayBuffer()), { type: 'array' });
    expect(exportWorkbook.SheetNames).toEqual(['Tổng quan', 'Chi tiết']);
    const exportDetailSheet = exportWorkbook.Sheets['Chi tiết'];
    if (!exportDetailSheet) throw new Error('missing export detail sheet');
    const exportRows = XLSX.utils.sheet_to_json<unknown[]>(exportDetailSheet, { header: 1, defval: '' });
    expect(exportRows).toHaveLength(4);
    expect(exportRows[0]?.slice(0, 10)).toEqual([
      'Dòng',
      'Người nhận',
      'UID',
      'SĐT',
      'Trạng thái',
      'Ghi chú',
      'Nội dung gửi',
      'Đã gửi nội dung',
      'Đã gửi tệp',
      'Số lần thử',
    ]);
    expect([exportRows[1]?.[0], exportRows[1]?.[2], exportRows[1]?.[3], exportRows[1]?.[4], exportRows[1]?.[7], exportRows[1]?.[8]]).toEqual([
      2,
      'mock-friend-1',
      '0900000001',
      'Đã gửi',
      'Có',
      'Có',
    ]);
    expect(exportRows[3]?.[0]).toBe(4);
    expect(exportRows[3]?.[2]).toBe('mock-friend-3');

    const xlsxResponse = await fetch(`${server.baseUrl}/api/sample.xlsx`);
    expect(xlsxResponse.status).toBe(200);
    const xlsxBytes = new Uint8Array(await xlsxResponse.arrayBuffer());
    expect(xlsxBytes[0]).toBe(0x50);
    expect(xlsxBytes[1]).toBe(0x4b);
  });

  test('rate limit on text pauses batch; resume is gated by cooldown then completes', async () => {
    const server = await startTestApp({ cooldownMs: 120 });
    const csv = 'zalo_uid,sdt,ten\n,0900000094,Rate Limit Một Lần\n,0900000001,An';
    const batch = await createBatchWithCsv(server.baseUrl, csv, 'Chào {{ten}}');
    const started = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${batch.id}/start`, { confirmed: true });
    expect(started.status).toBe(200);

    const stopped = await pollBatch(server.baseUrl, batch.id, (value) => value.status === 'rate_limited');
    expect(stopped.counts.held).toBe(1);
    expect(stopped.cooldownUntil).not.toBeNull();
    expect(stopped.error).toContain('giới hạn tần suất');

    const earlyResume = await postJson<{ error: string; cooldownUntil?: number }>(
      server.baseUrl,
      `/api/batches/${batch.id}/resume`,
      {},
    );
    expect(earlyResume.status).toBe(409);
    expect(earlyResume.data.cooldownUntil).toBe(stopped.cooldownUntil ?? undefined);

    server.advanceClock(200);
    const resumed = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${batch.id}/resume`, {});
    expect(resumed.status).toBe(200);
    expect(resumed.data.status).toBe('running');

    const completed = await pollBatch(server.baseUrl, batch.id, (value) => value.status === 'completed');
    expect(completed.counts.sent).toBe(2);
    expect(completed.counts.held).toBe(0);
  });

  test('rate limit on attachment after text resumes only missing files', async () => {
    const server = await startTestApp({ cooldownMs: 120 });
    const csv = 'zalo_uid,sdt,ten\n,0900000098,Bạn Thiếu Tệp\n,0900000001,An';
    const batch = await createBatchWithCsv(server.baseUrl, csv, 'Chào {{ten}}');

    const attachmentForm = new FormData();
    attachmentForm.append('files', new File([PDF_BYTES], 'tai-lieu.pdf', { type: 'application/pdf' }));
    const attachedResponse = await fetch(`${server.baseUrl}/api/batches/${batch.id}/attachments`, {
      method: 'POST',
      body: attachmentForm,
    });
    expect(attachedResponse.status).toBe(200);

    const started = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${batch.id}/start`, { confirmed: true });
    expect(started.status).toBe(200);

    const stopped = await pollBatch(server.baseUrl, batch.id, (value) => value.status === 'rate_limited');
    const partial = stopped.recipients.find((recipient) => recipient.status === 'partial');
    expect(partial?.textSent).toBe(true);
    expect(partial?.attachmentsSent).toBe(false);
    expect(partial?.retryAttachment).toBe(true);

    server.advanceClock(200);
    const resumed = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${batch.id}/resume`, {});
    expect(resumed.status).toBe(200);
    const completed = await pollBatch(server.baseUrl, batch.id, (value) => value.status === 'completed');
    expect(completed.counts.sent).toBe(2);
    expect(completed.counts.partial).toBe(0);
    expect(completed.recipients.every((recipient) => recipient.textSent && recipient.attachmentsSent)).toBe(true);
  });

  test('sends to strangers directly, moves blocked strangers to a friend-request batch, and sends invitations', async () => {
    const server = await startTestApp();
    const csv = [
      'zalo_uid,sdt,ten',
      ',0911000001,Người Lạ Mở',
      ',0900000001,Người Bạn',
      ',0911000002,Người Lạ Chặn',
      ',0911000004,Người Lạ Lỗi Một Lần',
    ].join('\n');
    const batch = await createBatchWithCsv(server.baseUrl, csv, 'Chào {{ten}}');
    expect(batch.recipients.map((recipient) => recipient.resolvedUid)).toEqual([
      'mock-stranger-open',
      'mock-friend-1',
      'mock-stranger-blocked',
      'mock-stranger-blocked-once',
    ]);

    const started = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${batch.id}/start`, { confirmed: true });
    expect(started.status).toBe(200);
    const completed = await pollBatch(server.baseUrl, batch.id, (value) => value.status === 'completed');
    expect(completed.counts.sent).toBe(2);
    expect(completed.counts.needs_friend).toBe(2);
    expect(completed.friendBatchId).not.toBeNull();
    const friendBatchId = completed.friendBatchId ?? '';
    const blocked = completed.recipients.find((recipient) => recipient.resolvedUid === 'mock-stranger-blocked');
    expect(blocked?.status).toBe('needs_friend');

    const stateAfterSource = await getJson<AppStateResponse>(server.baseUrl, '/api/state');
    expect(stateAfterSource.data.activeBatch?.id).toBe(friendBatchId);
    expect(stateAfterSource.data.activeBatch?.kind).toBe('friend_request');

    const friendDraft = await getJson<BatchDetail>(server.baseUrl, `/api/batches/${friendBatchId}`);
    expect(friendDraft.data.kind).toBe('friend_request');
    expect(friendDraft.data.sourceBatchId).toBe(batch.id);
    expect(friendDraft.data.status).toBe('draft');
    expect(friendDraft.data.recipients).toHaveLength(2);
    expect(friendDraft.data.recipients[0]).toMatchObject({
      resolvedUid: 'mock-stranger-blocked',
      status: 'pending',
    });
    expect(friendDraft.data.recipients[1]).toMatchObject({
      resolvedUid: 'mock-stranger-blocked-once',
      status: 'pending',
    });

    const greeting = await putJson<BatchDetail>(server.baseUrl, `/api/batches/${friendBatchId}/template`, {
      template: 'Chào {{ten}}, kết bạn nhé',
    });
    expect(greeting.status).toBe(200);
    expect(greeting.data.templateErrors).toEqual([]);
    expect(greeting.data.recipients[0]?.renderedText).toBe('Chào Người Lạ Chặn, kết bạn nhé');

    const settings = await putJson<BatchDetail>(server.baseUrl, `/api/batches/${friendBatchId}/settings`, {
      delayMinSec: 0,
      delayMaxSec: 0,
      pauseEvery: 10,
      pauseMinSec: 0,
    });
    expect(settings.status).toBe(200);
    const friendStarted = await postJson<BatchDetail>(server.baseUrl, `/api/batches/${friendBatchId}/start`, {
      confirmed: true,
    });
    expect(friendStarted.status).toBe(200);
    const friendDone = await pollBatch(server.baseUrl, friendBatchId, (value) => value.status === 'completed');
    expect(friendDone.counts.sent).toBe(1);
    expect(friendDone.counts.failed).toBe(1);
    expect(friendDone.recipients[0]?.status).toBe('sent');
    const failedRecipient = friendDone.recipients.find((recipient) => recipient.status === 'failed');
    expect(failedRecipient?.resolvedUid).toBe('mock-stranger-blocked-once');
    if (!failedRecipient) throw new Error('missing failed friend-request recipient');

    const retried = await postJson<BatchDetail>(
      server.baseUrl,
      `/api/batches/${friendBatchId}/recipients/${failedRecipient.id}/friend-request`,
      {},
    );
    expect(retried.status).toBe(200);
    expect(retried.data.counts.sent).toBe(2);
    expect(retried.data.counts.failed).toBe(0);
    expect(retried.data.recipients.find((recipient) => recipient.id === failedRecipient.id)?.status).toBe('sent');

    const friendExport = await fetch(`${server.baseUrl}/api/batches/${friendBatchId}/export.xlsx`);
    expect(friendExport.status).toBe(200);
    expect(friendExport.headers.get('content-disposition')).toContain('bao-cao-ket-ban-');
    const friendWorkbook = XLSX.read(new Uint8Array(await friendExport.arrayBuffer()), { type: 'array' });
    const friendSheet = friendWorkbook.Sheets['Chi tiết'];
    if (!friendSheet) throw new Error('missing friend-request export sheet');
    const friendRows = XLSX.utils.sheet_to_json<unknown[]>(friendSheet, { header: 1, defval: '' });
    expect(friendRows[0]?.slice(0, 8)).toEqual([
      'Dòng',
      'Người nhận',
      'UID',
      'SĐT',
      'Trạng thái',
      'Ghi chú',
      'Lời chào kết bạn',
      'Số lần thử',
    ]);
    expect(friendRows.slice(1).map((row) => row[4])).toEqual(['Đã gửi lời mời', 'Đã gửi lời mời']);

    const sourceDetail = await getJson<BatchDetail>(server.baseUrl, `/api/batches/${batch.id}`);
    expect(sourceDetail.data.friendBatchId).toBe(friendBatchId);

    const finalState = await getJson<AppStateResponse>(server.baseUrl, '/api/state');
    expect(finalState.data.activeBatch).toBeNull();
    expect(finalState.data.history.map((item) => item.id)).toEqual(expect.arrayContaining([batch.id, friendBatchId]));
    expect(finalState.data.history.find((item) => item.id === friendBatchId)?.kind).toBe('friend_request');

    const sentRecipientId = friendDone.recipients[0]?.id;
    if (sentRecipientId === undefined) throw new Error('missing friend-request recipient');
    const manualRetry = await postJson<{ error: string }>(
      server.baseUrl,
      `/api/batches/${friendBatchId}/recipients/${sentRecipientId}/friend-request`,
      {},
    );
    expect(manualRetry.status).toBe(409);
    expect(manualRetry.data.error).toContain('không thể gửi lời mời');
  });

  test('logout and mock QR re-login update session state', async () => {
    const server = await startTestApp();
    const logout = await postJson<{ session: SessionState }>(server.baseUrl, '/api/auth/logout', {});
    expect(logout.status).toBe(200);
    expect(logout.data.session.loggedIn).toBe(false);

    const qr = await postJson<{ session: SessionState }>(server.baseUrl, '/api/auth/qr/start', {});
    expect(qr.status).toBe(200);
    expect(qr.data.session.loggedIn).toBe(true);
  });

  test('rejects invalid batches/files and enforces host/origin checks', async () => {
    const server = await startTestApp();

    const badHost = await server.app.fetch(
      new Request('http://127.0.0.1/api/state', { headers: { host: 'evil.example' } }),
    );
    expect(badHost.status).toBe(403);

    const badOrigin = await server.app.fetch(
      new Request('http://127.0.0.1:43117/api/batches', {
        method: 'POST',
        headers: { host: '127.0.0.1:43117', origin: 'http://evil.example' },
      }),
    );
    expect(badOrigin.status).toBe(403);

    const created = await postJson<BatchDetail>(server.baseUrl, '/api/batches', {});
    const emptyExport = await fetch(`${server.baseUrl}/api/batches/${created.data.id}/export.xlsx`);
    expect(emptyExport.status).toBe(409);
    const missingExport = await fetch(`${server.baseUrl}/api/batches/does-not-exist/export.xlsx`);
    expect(missingExport.status).toBe(404);
    const form = new FormData();
    form.append('file', new File(['ten,goi\nAn,Goi A'], 'bad.csv', { type: 'text/csv' }));
    const badImport = await fetch(`${server.baseUrl}/api/batches/${created.data.id}/import`, {
      method: 'POST',
      body: form,
    });
    expect(badImport.status).toBe(400);
    const badImportBody = (await badImport.json()) as { error: string };
    expect(badImportBody.error).toContain('zalo_uid hoặc sdt');

    const txtForm = new FormData();
    txtForm.append('file', new File(['data'], 'data.txt', { type: 'text/plain' }));
    const badExtension = await fetch(`${server.baseUrl}/api/batches/${created.data.id}/import`, {
      method: 'POST',
      body: txtForm,
    });
    expect(badExtension.status).toBe(400);

    const missing = await getJson<{ error: string }>(server.baseUrl, '/api/batches/khong-ton-tai');
    expect(missing.status).toBe(404);

    const traversal = await fetch(`${server.baseUrl}/assets/..%2F..%2Fpackage.json`);
    expect(traversal.status).toBe(404);

    const staticIndex = await fetch(`${server.baseUrl}/`);
    expect(staticIndex.status).toBe(404);
  });
});
