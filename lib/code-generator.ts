// Cryptographically secure code generator for Copify
// Excludes ambiguous characters: 0, O, 1, I, 5, S

export const ALPHABET = '2346789ABCDEFGHJKLMNPQRTUVWXYZ';

/** Code lengths in use: 3 (AAA-style or random) and 5 (when traffic is high). */
export const CODE_LENGTHS = [3, 5] as const;

/**
 * Generates a cryptographically secure code of the given length
 * using rejection sampling to avoid modulo bias.
 */
export function generateCode(length: number = 5): string {
  const alphabetLength = ALPHABET.length;
  const mask = (2 << (31 - Math.clz32(alphabetLength - 1))) - 1;
  const step = Math.ceil((1.6 * mask * length) / alphabetLength);

  let result = '';
  while (result.length < length) {
    const bytes = new Uint8Array(step);
    crypto.getRandomValues(bytes);

    for (let i = 0; i < bytes.length && result.length < length; i++) {
      const byte = bytes[i] & mask;
      if (byte < alphabetLength) {
        result += ALPHABET[byte];
      }
    }
  }

  return result;
}

/**
 * Validates that a string is a valid Copify code format.
 */
export function isValidCodeFormat(code: string): boolean {
  if (!(CODE_LENGTHS as readonly number[]).includes(code.length)) return false;
  return code.split('').every((char) => ALPHABET.includes(char));
}
