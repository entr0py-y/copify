import { describe, expect, it } from 'vitest';
import {
  MEDIA_EXTENSIONS,
  cleanFileName,
  fileExtension,
  formatBytes,
  storageExtension,
  isAllowedMediaType,
  isExpiryOption,
  isVideoType,
} from '@/lib/limits';

describe('file names', () => {
  it('reads extensions case-insensitively', () => {
    expect(fileExtension('Part.STL')).toBe('stl');
    expect(fileExtension('noext')).toBe('');
    expect(fileExtension('.hidden')).toBe('');
  });

  it('stores any file under a plain extension', () => {
    expect(storageExtension('report.PDF')).toBe('pdf');
    expect(storageExtension('setup.exe')).toBe('exe');
    expect(storageExtension('Makefile')).toBe('bin');
    expect(storageExtension('weird.ext with spaces')).toBe('bin');
    expect(storageExtension('a.' + 'x'.repeat(40))).toBe('bin');
  });

  it('shortens long names without an extension cleanly', () => {
    expect(cleanFileName('n'.repeat(200))).toBe('n'.repeat(120));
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

describe('media types', () => {
  it('accepts common phone videos alongside images', () => {
    for (const t of ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp', 'image/heic']) {
      expect(isAllowedMediaType(t)).toBe(true);
    }
    expect(isAllowedMediaType('video/x-msvideo')).toBe(false);
    expect(isAllowedMediaType('application/pdf')).toBe(false);
  });

  it('stores each type with a matching extension', () => {
    expect(MEDIA_EXTENSIONS['video/quicktime']).toBe('mov');
    expect(MEDIA_EXTENSIONS['video/mp4']).toBe('mp4');
    expect(MEDIA_EXTENSIONS['image/jpeg']).toBe('jpg');
    expect(isVideoType('video/webm')).toBe(true);
    expect(isVideoType('image/png')).toBe(false);
  });
});

describe('splitting big files', () => {
  it('splits at 40 MB and keeps small files whole', async () => {
    const { partSizes, PART_BYTES, MAX_PART_BYTES } = await import('@/lib/limits');
    expect(partSizes(1234)).toEqual([1234]);
    expect(partSizes(PART_BYTES)).toEqual([PART_BYTES]);
    expect(partSizes(PART_BYTES * 2 + 5)).toEqual([PART_BYTES, PART_BYTES, 5]);
    // An encrypted part (+28 bytes) still fits the storage limit.
    expect(PART_BYTES + 28).toBeLessThanOrEqual(MAX_PART_BYTES);
  });
});
