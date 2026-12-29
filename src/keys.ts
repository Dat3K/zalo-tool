export function normalizeKey(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}
