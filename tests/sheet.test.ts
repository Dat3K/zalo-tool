import { describe, expect, test } from 'bun:test';
import * as XLSX from 'xlsx';
import { resolveRecipients } from '../src/friends';
import {
  SAMPLE_HEADERS,
  SheetError,
  buildSampleCsv,
  buildSampleXlsx,
  parseCsv,
  parseSheetBuffer,
  parseTableRows,
} from '../src/sheet';

describe('parseCsv', () => {
  test('parses quoted fields, escaped quotes, newlines and CRLF', () => {
    const csv = '\uFEFFten,ghi_chu\r\n"Nguyễn Văn An","Dòng 1\nDòng 2"\r\n"Trần ""B"" Bình",ok\r\n';
    expect(parseCsv(csv)).toEqual([
      ['ten', 'ghi_chu'],
      ['Nguyễn Văn An', 'Dòng 1\nDòng 2'],
      ['Trần "B" Bình', 'ok'],
    ]);
  });

  test('detects semicolon delimiter and ignores trailing blank rows', () => {
    const csv = 'ten;sdt\nAn;0900000001\n\n';
    expect(parseCsv(csv)).toEqual([
      ['ten', 'sdt'],
      ['An', '0900000001'],
    ]);
  });
});

describe('parseTableRows', () => {
  test('trims values, tracks row numbers, skips blank rows', () => {
    const sheet = parseTableRows(
      [
        ['', ''],
        [' ten ', 'sdt', 'cong_ty'],
        [' An ', ' 0900000001 ', ' ACME '],
        ['', '', ''],
        ['Bình', '0900000002', ''],
      ],
      1,
    );
    expect(sheet.headers).toEqual(['ten', 'sdt', 'cong_ty']);
    expect(sheet.rows).toEqual([
      { rowIndex: 3, values: { ten: 'An', sdt: '0900000001', cong_ty: 'ACME' } },
      { rowIndex: 5, values: { ten: 'Bình', sdt: '0900000002', cong_ty: '' } },
    ]);
  });

  test('rejects duplicate headers, empty header data, extra columns and empty files', () => {
    expect(() => parseTableRows([['ten', 'Ten'], ['A', 'B']], 1)).toThrow(SheetError);
    expect(() => parseTableRows([['ten', ''], ['A', 'giá trị']], 1)).toThrow(/thiếu tiêu đề/);
    expect(() => parseTableRows([['ten'], ['A', 'thừa']], 1)).toThrow(/ngoài tiêu đề/);
    expect(() => parseTableRows([], 1)).toThrow(SheetError);
    expect(() => parseTableRows([['ten', 'sdt']], 1)).toThrow(/không có dòng dữ liệu/);
  });
});

describe('sheet files and samples', () => {
  test('parses the CSV sample', () => {
    const buffer = new TextEncoder().encode(buildSampleCsv());
    const sheet = parseSheetBuffer('mau-danh-sach.csv', buffer);
    expect(sheet.headers).toEqual(SAMPLE_HEADERS);
    expect(sheet.rows.length).toBe(3);
    expect(sheet.rows[0]?.values.sdt).toBe('0900000001');
    expect(sheet.rows[2]?.values.sdt).toBe('+84900000003');
  });

  test('parses the XLSX sample generated in memory', () => {
    const buffer = buildSampleXlsx();
    expect(buffer[0]).toBe(0x50);
    expect(buffer[1]).toBe(0x4b);
    const sheet = parseSheetBuffer('mau-danh-sach.xlsx', buffer);
    expect(sheet.headers).toEqual(SAMPLE_HEADERS);
    expect(sheet.rows.length).toBe(3);
    expect(sheet.rows[1]?.values.ten).toBe('Trần Thị Bình');
    expect(sheet.rows[0]?.rowIndex).toBe(2);
  });

  test('restores the leading zero stripped from numeric phone cells in Excel', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['sdt', 'ten'],
      [938412345, 'An'],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Danh sach');
    const buffer = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }));
    const parsed = parseSheetBuffer('danh-sach.xlsx', buffer);
    expect(parsed.rows[0]?.values.sdt).toBe('938412345');
    const resolved = await resolveRecipients(parsed.rows, parsed.headers, [
      { userId: 'u-an', displayName: 'An', zaloName: 'an', phoneNumber: '0938412345' },
    ]);
    expect(resolved[0]?.resolvedUid).toBe('u-an');
    expect(resolved[0]?.sdt).toBe('0938412345');
    expect(resolved[0]?.rawData.sdt).toBe('0938412345');
  });

  test('rejects unsupported extensions and corrupt Excel', () => {
    expect(() => parseSheetBuffer('data.txt', new Uint8Array([1, 2, 3]))).toThrow(/Chỉ hỗ trợ/);
    expect(() => parseSheetBuffer('data.xlsx', new Uint8Array([1, 2, 3, 4]))).toThrow(SheetError);
  });
});
