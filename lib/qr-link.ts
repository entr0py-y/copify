import { isValidCodeFormat } from './code-generator';

export type ParsedLink = { code: string; secret: string | null };

/**
 * Reads what a scanned QR code says: a Copify link (…/?c=CODE#k=KEY) from any
 * copy of the site, or just a code. Returns null for anything else.
 */
export function parseCopifyLink(text: string): ParsedLink | null {
  const value = text.trim();
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const code = url.searchParams.get('c')?.toUpperCase() ?? '';
    if (!isValidCodeFormat(code)) return null;
    const secret = new URLSearchParams(url.hash.slice(1)).get('k');
    return { code, secret: secret || null };
  } catch {
    const code = value.toUpperCase();
    return isValidCodeFormat(code) ? { code, secret: null } : null;
  }
}
