import * as XLSX from 'xlsx';
import { normalizeKey } from './keys';

export class SheetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetError';
  }
}

export interface ParsedRow {
  rowIndex: number;
  values: Record<string, string>;
}

export interface ParsedSheet {
  headers: string[];
  rows: ParsedRow[];
}

const MAX_IMPORT_ROWS = 5000;

export const SAMPLE_HEADERS = ['zalo_uid', 'sdt', 'ten', 'goi_dich_vu', 'so_tien'];
export const SAMPLE_ROWS = [
  ['', '0900000001', 'Nguyễn Văn An', 'Gói Tiêu Chuẩn', '299000'],
  ['', '0900000002', 'Trần Thị Bình', 'Gói Nâng Cao', '599000'],
  ['', '+84900000003', 'Lê Văn Cường', 'Gói Tiêu Chuẩn', '299000'],
];

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Date) {
    const dd = String(value.getDate()).padStart(2, '0');
    const mm = String(value.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${value.getFullYear()}`;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return String(value);
}

function detectDelimiter(text: string): string {
  const firstLineEnd = text.search(/\r|\n/);
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i] ?? '';
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] = (counts[ch] ?? 0) + 1;
  }
  let best = ',';
  if ((counts[';'] ?? 0) > (counts[best] ?? 0)) best = ';';
  if ((counts['\t'] ?? 0) > (counts[best] ?? 0)) best = '\t';
  return best;
}

export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i++;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && text[i + 1] === '\n') i += 2;
      else i++;
    } else {
      field += ch;
      i++;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length > 0 && (rows[rows.length - 1] ?? []).every((cell) => cell.trim() === '')) {
    rows.pop();
  }
  return rows;
}

function columnLabel(index: number): string {
  return XLSX.utils.encode_col(index);
}

export function parseTableRows(table: unknown[][], firstRowNumber: number): ParsedSheet {
  if (table.length === 0) throw new SheetError('File rỗng.');

  let headerRowPos = 0;
  while (headerRowPos < table.length && !(table[headerRowPos] ?? []).some((cell) => cellText(cell).trim() !== '')) {
    headerRowPos++;
  }
  if (headerRowPos >= table.length) throw new SheetError('Không tìm thấy dòng tiêu đề (tên cột) trong file.');

  const headerRaw = table[headerRowPos] ?? [];
  const headerCells = headerRaw.map((cell) => cellText(cell).trim());
  const headerIndexes: { index: number; name: string }[] = [];
  const seenKeys = new Map<string, string>();
  const ignoredIndexes: number[] = [];

  for (let c = 0; c < headerCells.length; c++) {
    const name = headerCells[c] ?? '';
    if (!name) {
      ignoredIndexes.push(c);
      continue;
    }
    const key = normalizeKey(name);
    const existing = seenKeys.get(key);
    if (existing !== undefined) {
      throw new SheetError(`Cột "${name}" bị trùng với cột "${existing}" trong file.`);
    }
    seenKeys.set(key, name);
    headerIndexes.push({ index: c, name });
  }
  if (headerIndexes.length === 0) throw new SheetError('Dòng tiêu đề không có tên cột nào.');

  const headers = headerIndexes.map((entry) => entry.name);
  const rows: ParsedRow[] = [];

  for (let r = headerRowPos + 1; r < table.length; r++) {
    const raw = table[r] ?? [];
    if (raw.every((cell) => cellText(cell).trim() === '')) continue;
    const rowNumber = firstRowNumber + r;

    for (let c = headerCells.length; c < raw.length; c++) {
      if (cellText(raw[c]).trim() !== '') {
        throw new SheetError(`Dòng ${rowNumber}: có dữ liệu ở cột ngoài tiêu đề (cột ${columnLabel(c)}).`);
      }
    }
    for (const c of ignoredIndexes) {
      if (cellText(raw[c]).trim() !== '') {
        throw new SheetError(`Dòng ${rowNumber}: cột ${columnLabel(c)} thiếu tiêu đề nhưng có dữ liệu.`);
      }
    }

    const values: Record<string, string> = {};
    let hasData = false;
    for (const header of headerIndexes) {
      const value = cellText(raw[header.index]).trim();
      values[header.name] = value;
      if (value !== '') hasData = true;
    }
    if (!hasData) continue;
    rows.push({ rowIndex: rowNumber, values });
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new SheetError(`File có quá ${MAX_IMPORT_ROWS} dòng dữ liệu.`);
    }
  }

  if (rows.length === 0) throw new SheetError('File không có dòng dữ liệu nào.');
  return { headers, rows };
}

export function parseSheetBuffer(fileName: string, buffer: Uint8Array): ParsedSheet {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (ext === 'csv') {
    const text = new TextDecoder('utf-8').decode(buffer);
    return parseTableRows(parseCsv(text), 1);
  }
  if (ext === 'xlsx' || ext === 'xls') {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
    } catch {
      throw new SheetError('Không đọc được file Excel. Hãy kiểm tra file có hợp lệ không.');
    }
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new SheetError('File Excel không có sheet nào.');
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) throw new SheetError('Không tìm thấy sheet đầu tiên trong file Excel.');
    const ref = sheet['!ref'];
    const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
      defval: '',
      blankrows: true,
    });
    return parseTableRows(table, range.s.r + 1);
  }
  throw new SheetError('Chỉ hỗ trợ file .csv, .xlsx hoặc .xls.');
}

function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function buildSampleCsv(): string {
  const lines = [SAMPLE_HEADERS, ...SAMPLE_ROWS].map((row) => row.map(csvEscape).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function buildSampleXlsx(): Uint8Array {
  const sheet = XLSX.utils.aoa_to_sheet([SAMPLE_HEADERS, ...SAMPLE_ROWS]);
  sheet['!cols'] = [{ wch: 20 }, { wch: 16 }, { wch: 24 }, { wch: 18 }, { wch: 12 }];
  const phoneCol = SAMPLE_HEADERS.indexOf('sdt');
  if (phoneCol >= 0) {
    for (let r = 0; r <= SAMPLE_ROWS.length; r++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c: phoneCol })];
      if (cell) cell.z = '@';
    }
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Danh sach');
  const output: ArrayBuffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
  return new Uint8Array(output);
}
