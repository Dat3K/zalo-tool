import type { AppStateResponse, BatchDetail, BatchSettings, SessionState, UpdateState } from '../../shared/types';

export class ApiError extends Error {
  status: number;
  extra: Record<string, unknown> | undefined;

  constructor(message: string, status: number, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.extra = extra;
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let message = `Lỗi máy chủ (${response.status})`;
  let extra: Record<string, unknown> | undefined;
  try {
    const data: unknown = await response.json();
    if (typeof data === 'object' && data !== null) {
      const payload: Record<string, unknown> = {};
      Object.assign(payload, data);
      if (typeof payload.error === 'string') message = payload.error;
      delete payload.error;
      if (Object.keys(payload).length > 0) extra = payload;
    }
  } catch {
    // Keep default status message when the body is not JSON.
  }
  return new ApiError(message, response.status, extra);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ApiError(`Không kết nối được ứng dụng: ${reason}`, 0);
  }
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as T;
}

function jsonBody(method: string, data: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

export function errorText(err: unknown, fallback = 'Có lỗi xảy ra'): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export function fetchState(): Promise<AppStateResponse> {
  return requestJson<AppStateResponse>('/api/state');
}

export async function startQrLogin(): Promise<SessionState> {
  const result = await requestJson<{ session: SessionState }>('/api/auth/qr/start', { method: 'POST' });
  return result.session;
}

export async function logoutSession(): Promise<SessionState> {
  const result = await requestJson<{ session: SessionState }>('/api/auth/logout', { method: 'POST' });
  return result.session;
}

export function createBatch(): Promise<BatchDetail> {
  return requestJson<BatchDetail>('/api/batches', { method: 'POST' });
}

export function getBatch(batchId: string): Promise<BatchDetail> {
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}`);
}

export function importListFile(batchId: string, file: File): Promise<BatchDetail> {
  const form = new FormData();
  form.append('file', file, file.name);
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/import`, { method: 'POST', body: form });
}

export function saveTemplate(batchId: string, template: string): Promise<BatchDetail> {
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/template`, jsonBody('PUT', { template }));
}

export function saveSettings(batchId: string, settings: BatchSettings): Promise<BatchDetail> {
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/settings`, jsonBody('PUT', settings));
}

export function uploadAttachments(batchId: string, files: File[]): Promise<BatchDetail> {
  const form = new FormData();
  for (const file of files) form.append('files', file, file.name);
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/attachments`, { method: 'POST', body: form });
}

export function deleteAttachment(batchId: string, attachmentId: string): Promise<BatchDetail> {
  return requestJson<BatchDetail>(
    `/api/batches/${encodeURIComponent(batchId)}/attachments/${encodeURIComponent(attachmentId)}`,
    { method: 'DELETE' },
  );
}

export function startBatch(batchId: string): Promise<BatchDetail> {
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/start`, jsonBody('POST', { confirmed: true }));
}

export function pauseBatch(batchId: string): Promise<BatchDetail> {
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/pause`, { method: 'POST' });
}

export function resumeBatch(batchId: string): Promise<BatchDetail> {
  return requestJson<BatchDetail>(`/api/batches/${encodeURIComponent(batchId)}/resume`, { method: 'POST' });
}

export function sendFriendRequest(batchId: string, recipientId: number): Promise<BatchDetail> {
  return requestJson<BatchDetail>(
    `/api/batches/${encodeURIComponent(batchId)}/recipients/${recipientId}/friend-request`,
    { method: 'POST' },
  );
}

export async function shutdownApp(): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/shutdown', { method: 'POST' });
}

export function fetchUpdate(): Promise<UpdateState> {
  return requestJson<UpdateState>('/api/update');
}

export function checkUpdate(): Promise<UpdateState> {
  return requestJson<UpdateState>('/api/update/check', { method: 'POST' });
}

export function downloadUpdate(): Promise<UpdateState> {
  return requestJson<UpdateState>('/api/update/download', { method: 'POST' });
}

export function installUpdate(): Promise<UpdateState> {
  return requestJson<UpdateState>('/api/update/install', jsonBody('POST', { confirmed: true }));
}
