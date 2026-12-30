import { describe, expect, test } from 'bun:test';
import * as XLSX from 'xlsx';
import type { BatchDetail, RecipientCounts, RecipientDTO } from '../shared/types';
import { buildBatchReportXlsx, reportFileName } from '../src/report';

const ZERO_COUNTS: RecipientCounts = {
  pending: 0,
  invalid: 0,
  duplicate: 0,
  sending: 0,
  sent: 0,
  partial: 0,
  failed: 0,
  held: 0,
  needs_friend: 0,
  already_friend: 0,
};

function recipient(overrides: Partial<RecipientDTO> & Pick<RecipientDTO, 'id' | 'rowIndex'>): RecipientDTO {
  return {
    zaloUid: null,
    sdt: null,
    resolvedUid: null,
    displayName: null,
    rawData: {},
    status: 'pending',
    error: null,
    identityError: null,
    renderError: null,
    sendError: null,
    renderedText: null,
    textSent: false,
    attachmentsSent: false,
    retryAttachment: false,
    duplicateOf: null,
    attempts: 0,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<BatchDetail> = {}): BatchDetail {
  return {
    id: 'batch-1',
    status: 'completed',
    kind: 'send',
    sourceBatchId: null,
    friendBatchId: null,
    template: 'Chào {{ten}}',
    templateErrors: [],
    settings: { delayMinSec: 15, delayMaxSec: 30, pauseEvery: 25, pauseMinSec: 180 },
    createdAt: Date.UTC(2026, 11, 30, 1, 0, 0),
    updatedAt: Date.UTC(2026, 11, 30, 1, 5, 0),
    startedAt: Date.UTC(2026, 11, 30, 1, 0, 10),
    finishedAt: Date.UTC(2026, 11, 30, 1, 4, 0),
    cooldownUntil: null,
    pauseReason: null,
    error: null,
    importInfo: {
      fileName: 'danh-sach.xlsx',
      totalRows: 5,
      friendCount: 3,
      syncedAt: 1_700_000_000_000,
      importedAt: 1_700_000_001_000,
    },
    counts: { ...ZERO_COUNTS },
    totalRecipients: 0,
    sendableCount: 0,
    processedCount: 0,
    attachmentsCount: 0,
    attachmentValidation: { ok: true, errors: [] },
    columns: [],
    recipients: [],
    attachments: [],
    preview: [],
    runtime: null,
    ...overrides,
  };
}

function sheetRows(workbook: XLSX.WorkBook, name: string): unknown[][] {
  const sheet = workbook.Sheets[name];
  if (!sheet) throw new Error(`missing sheet ${name}`);
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true });
}

describe('buildBatchReportXlsx', () => {
  test('exports overview and recipient detail with statuses, notes and raw columns', () => {
    const recipients: RecipientDTO[] = [
      recipient({
        id: 1,
        rowIndex: 2,
        displayName: 'Nguyễn Văn An',
        resolvedUid: 'uid-an',
        sdt: '0900000001',
        status: 'sent',
        renderedText: 'Chào An',
        textSent: true,
        attachmentsSent: true,
        attempts: 1,
        rawData: { ten: 'Nguyễn Văn An', sdt: '0900000001', goi_dich_vu: 'Gói A' },
      }),
      recipient({
        id: 2,
        rowIndex: 3,
        displayName: 'Trần Thị Bình',
        zaloUid: 'raw-binh',
        sdt: '0900000002',
        status: 'failed',
        error: 'Zalo từ chối',
        sendError: 'Zalo từ chối',
        renderedText: 'Chào Bình',
        attempts: 2,
        rawData: { ten: 'Trần Thị Bình', sdt: '0900000002', goi_dich_vu: 'Gói B' },
      }),
      recipient({
        id: 3,
        rowIndex: 4,
        displayName: 'Lê Văn Cường',
        resolvedUid: 'uid-cuong',
        sdt: '0900000003',
        status: 'partial',
        error: 'Gửi tệp lỗi',
        renderedText: 'Chào Cường',
        textSent: true,
        attachmentsSent: false,
        attempts: 1,
        rawData: { ten: 'Lê Văn Cường', sdt: '0900000003', goi_dich_vu: 'Gói C' },
      }),
      recipient({
        id: 4,
        rowIndex: 5,
        displayName: 'Phạm Trùng',
        sdt: '0900000004',
        status: 'duplicate',
        duplicateOf: 2,
        rawData: { ten: 'Phạm Trùng', sdt: '0900000004', goi_dich_vu: 'Gói D' },
      }),
      recipient({
        id: 5,
        rowIndex: 6,
        displayName: 'Người Chặn',
        resolvedUid: 'uid-chan',
        sdt: '0900000005',
        status: 'needs_friend',
        error: 'Không thể nhận tin nhắn từ bạn',
        renderedText: 'Chào Chặn',
        rawData: { ten: 'Người Chặn', sdt: '0900000005', goi_dich_vu: 'Gói E' },
      }),
    ];
    const detail = makeDetail({
      recipients,
      columns: ['ten', 'sdt', 'goi_dich_vu', 'Trạng thái'],
      counts: { ...ZERO_COUNTS, sent: 1, partial: 1, failed: 1, duplicate: 1, needs_friend: 1 },
      totalRecipients: 5,
      sendableCount: 3,
      processedCount: 3,
      friendBatchId: 'friend-batch-1',
      attachments: [{ id: 'a1', name: 'anh.png', size: 123, kind: 'image', width: 1, height: 1 }],
    });

    const bytes = buildBatchReportXlsx(detail, new Date(2026, 11, 30, 14, 5, 9).getTime());
    expect(Array.from(bytes.slice(0, 2))).toEqual([0x50, 0x4b]);

    const workbook = XLSX.read(bytes, { type: 'array' });
    expect(workbook.SheetNames).toEqual(['Tổng quan', 'Chi tiết']);

    const overview = sheetRows(workbook, 'Tổng quan');
    expect(overview).toContainEqual(['Loại đợt', 'Gửi tin']);
    expect(overview).toContainEqual(['Trạng thái đợt', 'Hoàn tất']);
    expect(overview).toContainEqual(['File danh sách', 'danh-sach.xlsx']);
    expect(overview).toContainEqual(['Mẫu tin', 'Chào {{ten}}']);
    expect(overview).toContainEqual(['Tệp đính kèm', 'anh.png']);
    expect(overview).toContainEqual(['Tổng Người nhận', 5]);
    expect(overview).toContainEqual(['Người nhận hợp lệ (sẽ gửi)', 3]);
    expect(overview).toContainEqual(['Đã gửi', 1]);
    expect(overview).toContainEqual(['Gửi một phần', 1]);
    expect(overview).toContainEqual(['Cần kết bạn', 1]);
    expect(overview).toContainEqual(['Xuất lúc', '30/12/2026 14:05:09']);

    const detailRows = sheetRows(workbook, 'Chi tiết');
    const expectedHeaders = [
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
      'ten',
      'goi_dich_vu',
      'Trạng thái (file gốc)',
    ];
    expect(detailRows[0]).toEqual(expectedHeaders);
    expect(detailRows).toEqual([
      expectedHeaders,
      [2, 'Nguyễn Văn An', 'uid-an', '0900000001', 'Đã gửi', '', 'Chào An', 'Có', 'Có', 1, 'Nguyễn Văn An', 'Gói A', ''],
      [3, 'Trần Thị Bình', 'raw-binh', '0900000002', 'Lỗi', 'Zalo từ chối', 'Chào Bình', 'Không', 'Không', 2, 'Trần Thị Bình', 'Gói B', ''],
      [4, 'Lê Văn Cường', 'uid-cuong', '0900000003', 'Gửi một phần', 'Gửi tệp lỗi', 'Chào Cường', 'Có', 'Không', 1, 'Lê Văn Cường', 'Gói C', ''],
      [5, 'Phạm Trùng', '', '0900000004', 'Trùng', 'Trùng với dòng 2', '', 'Không', 'Không', 0, 'Phạm Trùng', 'Gói D', ''],
      [
        6,
        'Người Chặn',
        'uid-chan',
        '0900000005',
        'Cần kết bạn',
        'Không thể nhận tin nhắn từ bạn · Đã chuyển sang Đợt kết bạn',
        'Chào Chặn',
        'Không',
        'Không',
        0,
        'Người Chặn',
        'Gói E',
        '',
      ],
    ]);

    const detailSheet = workbook.Sheets['Chi tiết'];
    if (!detailSheet) throw new Error('missing detail sheet');
    const phoneCell = detailSheet['D2'];
    expect(phoneCell?.t).toBe('s');
    expect(phoneCell?.v).toBe('0900000001');
    expect(String(phoneCell?.v)).toHaveLength(10);
    expect(detailSheet['!ref']).toBeDefined();
    expect(detailSheet['!autofilter']).toEqual({ ref: 'A1:M6' });
  });

  test('friend-request report uses invitation labels and omits attachment columns', () => {
    const detail = makeDetail({
      kind: 'friend_request',
      template: 'Chào {{ten}}, kết bạn nhé',
      columns: ['ten', 'sdt'],
      recipients: [
        recipient({
          id: 10,
          rowIndex: 2,
          displayName: 'Người Lạ',
          resolvedUid: 'uid-la',
          sdt: '0911000002',
          status: 'sent',
          renderedText: 'Chào Người Lạ, kết bạn nhé',
          attempts: 1,
          rawData: { ten: 'Người Lạ', sdt: '0911000002' },
        }),
      ],
      counts: { ...ZERO_COUNTS, sent: 1 },
      totalRecipients: 1,
      sendableCount: 1,
      processedCount: 1,
    });

    const workbook = XLSX.read(buildBatchReportXlsx(detail), { type: 'array' });
    const overview = sheetRows(workbook, 'Tổng quan');
    expect(overview).toContainEqual(['Loại đợt', 'Kết bạn']);
    expect(overview).toContainEqual(['Lời chào kết bạn', 'Chào {{ten}}, kết bạn nhé']);
    expect(overview).toContainEqual(['Đã gửi lời mời', 1]);

    const rows = sheetRows(workbook, 'Chi tiết');
    expect(rows[0]).toEqual([
      'Dòng',
      'Người nhận',
      'UID',
      'SĐT',
      'Trạng thái',
      'Ghi chú',
      'Lời chào kết bạn',
      'Số lần thử',
      'ten',
    ]);
    expect(rows[1]).toEqual([
      2,
      'Người Lạ',
      'uid-la',
      '0911000002',
      'Đã gửi lời mời',
      '',
      'Chào Người Lạ, kết bạn nhé',
      1,
      'Người Lạ',
    ]);
  });
});

describe('reportFileName', () => {
  test('names the file by batch kind and export minute', () => {
    const now = new Date(2026, 11, 30, 14, 5, 9).getTime();
    expect(reportFileName('send', now)).toBe('bao-cao-gui-20261230-1405.xlsx');
    expect(reportFileName('friend_request', now)).toBe('bao-cao-ket-ban-20261230-1405.xlsx');
  });
});
