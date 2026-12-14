import { describe, expect, it } from 'vitest';
import { cleanFileName, fileExtension, formatBytes, isAllowedFileName, isExpiryOption } from '@/lib/limits';

describe('file names', () => {
  it('reads extensions case-insensitively', () => {
    expect(fileExtension('Part.STL')).toBe('stl');
    expect(fileExtension('noext')).toBe('');
    expect(fileExtension('.hidden')).toBe('');
  });

  it('allows documents and 3D files, not executables', () => {
    expect(isAllowedFileName('report.pdf')).toBe(true);
    expect(isAllowedFileName('bracket.3mf')).toBe(true);
    expect(isAllowedFileName('setup.exe')).toBe(false);
    expect(isAllowedFileName('page.html')).toBe(false);
  });

  it('strips paths and unsafe characters', () => {
    expect(cleanFileName('../../etc/x.pdf')).toBe('x.pdf');
    expect(cleanFileName('C:\\Users\\me\\a"b<c>.pdf')).toBe('abc.pdf');
    expect(cleanFileName('my part (v2).stl')).toBe('my part (v2).stl');
  });

  it('shortens long names but keeps the extension', () => {
    const name = cleanFileName(`${'a'.repeat(300)}.pdf`);
    expect(name.length).toBe(120);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});

describe('formatBytes', () => {
  it('uses B, KB and MB', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('expiry options', () => {
  it('allows only 1, 10 and 60 minutes', () => {
    expect([1, 10, 60].every(isExpiryOption)).toBe(true);
    expect([0, 5, '10', null].some(isExpiryOption)).toBe(false);
  });
});
