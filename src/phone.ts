// Excel's General number format drops the leading 0 when a phone number is typed into a cell.
const VIETNAMESE_PHONE_WITHOUT_ZERO = /^(?:[35789]\d{8}|2\d{9})$/;

export function restoreStrippedLeadingZero(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  const digits = trimmed.replace(/[\s.\-()]/g, '');
  if (VIETNAMESE_PHONE_WITHOUT_ZERO.test(digits)) return `0${digits}`;
  return trimmed;
}

/**
 * Canonicalizes Vietnamese phone numbers to local 0xxxxxxxxx form so CSV values can
 * be matched against friend list phone numbers (0 vs +84 vs 84 prefixes).
 */
export function normalizePhone(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = String(raw).trim().replace(/[\s.\-()]/g, '');
  if (!s) return '';

  if (s.startsWith('00')) s = `+${s.slice(2)}`;

  if (s.startsWith('+84')) {
    const rest = s.slice(3).replace(/^0+/, '');
    s = rest ? `0${rest}` : '';
  } else if (s.startsWith('84') && s.length >= 11) {
    const rest = s.slice(2).replace(/^0+/, '');
    s = rest ? `0${rest}` : '';
  }

  const digits = s.replace(/\D/g, '');
  if (VIETNAMESE_PHONE_WITHOUT_ZERO.test(digits)) return `0${digits}`;
  return digits;
}
