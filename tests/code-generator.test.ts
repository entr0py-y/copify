import { describe, expect, it } from 'vitest';
import { ALPHABET, generateCode, isValidCodeFormat } from '@/lib/code-generator';

describe('generateCode', () => {
  it.each([3, 5])('makes %i-character codes from the safe alphabet', (length) => {
    for (let i = 0; i < 200; i++) {
      const code = generateCode(length);
      expect(code).toHaveLength(length);
      for (const c of code) expect(ALPHABET).toContain(c);
    }
  });

  it('never uses characters that are easy to confuse', () => {
    const all = Array.from({ length: 500 }, () => generateCode(5)).join('');
    expect(all).not.toMatch(/[0O1I5S]/);
  });
});

describe('isValidCodeFormat', () => {
  it('accepts 3- and 5-character codes', () => {
    expect(isValidCodeFormat('AAA')).toBe(true);
    expect(isValidCodeFormat('7T7')).toBe(true);
    expect(isValidCodeFormat('XNX7A')).toBe(true);
  });

  it.each(['', 'AA', 'ABCD', 'ABCDEF', 'AB0', 'aaa', 'AAA-1234', 'S22'])('rejects %j', (code) => {
    expect(isValidCodeFormat(code)).toBe(false);
  });
});
