import { describe, expect, test } from 'bun:test';
import { checkTemplate, parseTemplate, renderTemplate } from '../src/template';

describe('template placeholders', () => {
  test('renders placeholder values case-insensitively with Vietnamese column names', () => {
    const result = renderTemplate('Chào {{tên}}, công ty {{CÔNG TY}}!', {
      'Tên': 'An',
      'Công ty': 'ACME',
    });
    expect(result).toEqual({ ok: true, text: 'Chào An, công ty ACME!' });
  });

  test('uses default when cell is empty or missing and default exists', () => {
    const result = renderTemplate('Chào {{ten}} — {{cong_ty|bạn}}', { ten: 'An', cong_ty: '   ' });
    expect(result).toEqual({ ok: true, text: 'Chào An — bạn' });

    const missingColumn = renderTemplate('Chào {{ten}}, {{vip|quý khách}}', { ten: 'An' });
    expect(missingColumn).toEqual({ ok: true, text: 'Chào An, quý khách' });
  });

  test('errors on missing data without default and on unknown column', () => {
    const missing = renderTemplate('Chào {{ten}}', {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors).toContain('Thiếu dữ liệu cho {{ten}}');

    const check = checkTemplate('Chào {{ten}} {{khong_co}}', ['ten']);
    expect(check.errors.some((message) => message.includes('khong_co'))).toBe(true);
    expect(checkTemplate('Chào {{khong_co|bạn}}', ['ten']).errors).toEqual([]);
  });

  test('rejects malformed placeholders', () => {
    const unclosed = renderTemplate('Chào {{ten', { ten: 'An' });
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) expect(unclosed.errors[0]).toContain('Placeholder thiếu dấu đóng');

    const empty = parseTemplate('{{}}');
    expect(empty.errors.length).toBeGreaterThan(0);
  });

  test('does not reinterpret inserted values as placeholders or spintax', () => {
    const result = renderTemplate('{{ten}}', { ten: '{A|B} {{other}}' });
    expect(result).toEqual({ ok: true, text: '{A|B} {{other}}' });
  });

  test('rejects empty rendered content', () => {
    const result = renderTemplate('   ', {});
    expect(result.ok).toBe(false);
  });
});

describe('template spintax', () => {
  test('chooses an option deterministically with rng and supports placeholders inside options', () => {
    const first = renderTemplate('{Chào|Xin chào|Chào bạn} {{ten}}', { ten: 'An' }, () => 0);
    expect(first).toEqual({ ok: true, text: 'Chào An' });

    const last = renderTemplate('{Chào|Xin chào|Chào bạn} {{ten}}', { ten: 'An' }, () => 0.99);
    expect(last).toEqual({ ok: true, text: 'Chào bạn An' });

    const inside = renderTemplate('{Chào {{ten}}|Xin chào {{ten|bạn}}}', {}, () => 0.9);
    expect(inside).toEqual({ ok: true, text: 'Xin chào bạn' });
  });

  test('treats braces without a top-level pipe as literal text', () => {
    const priced = renderTemplate('Giá {100k} cho {{ten}}', { ten: 'An' }, () => 0.5);
    expect(priced).toEqual({ ok: true, text: 'Giá {100k} cho An' });

    const wrapped = renderTemplate('{Chào {{ten}}}', { ten: 'An' }, () => 0.5);
    expect(wrapped).toEqual({ ok: true, text: '{Chào An}' });
  });

  test('rejects nested spintax', () => {
    const result = renderTemplate('{A|{B|C}}', {}, () => 0);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((message) => message.includes('lồng nhau'))).toBe(true);
    expect(parseTemplate('{A|{B|C}}').errors.length).toBeGreaterThan(0);
  });

  test('allows pipes inside placeholder defaults within an option', () => {
    const result = renderTemplate('{A {{x|mặc định}}|B}', {}, () => 0);
    expect(result).toEqual({ ok: true, text: 'A mặc định' });
  });
});
