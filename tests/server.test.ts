import { describe, expect, it } from 'vitest';
import { memoryCount, memoryRateLimit } from '@/lib/server/rate-limit';
import { storagePaths } from '@/lib/server/cleanup';

describe('in-memory rate limit fallback', () => {
  it('allows up to the limit, then blocks until the window resets', () => {
    const key = `test:${Math.random()}`;
    const t0 = 1_000_000;
    for (let i = 1; i <= 3; i++) expect(memoryRateLimit(key, 3, 60_000, t0 + i).ok).toBe(true);
    const blocked = memoryRateLimit(key, 3, 60_000, t0 + 10);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(memoryCount(key, t0 + 20)).toBe(4);
    expect(memoryRateLimit(key, 3, 60_000, t0 + 60_001).ok).toBe(true);
  });
});

describe('storagePaths', () => {
  it('collects item paths and an older single path', () => {
    const item = { mime_type: 'image/png', file_name: null, size_bytes: 1 };
    expect(
      storagePaths({ storage_path: 'old.png', items: [{ ...item, path: 'a/0.png' }, { ...item, path: 'a/1.png' }] })
    ).toEqual(['a/0.png', 'a/1.png', 'old.png']);
    expect(storagePaths({ storage_path: null, items: null })).toEqual([]);
  });
});
