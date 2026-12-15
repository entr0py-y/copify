import { describe, expect, it } from 'vitest';
import { memoryCount, memoryRateLimit } from '@/lib/server/rate-limit';
import { storagePaths } from '@/lib/server/cleanup';
import { chooseCodes, type CodePlan, type CodeRow } from '@/lib/server/pick-code';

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

describe('chooseCodes', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const future = '2026-01-01T12:10:00Z';
  const past = '2026-01-01T11:50:00Z';
  const row = (code: string, extra: Partial<CodeRow> = {}): CodeRow => ({
    id: `id-${code}-0000`,
    code,
    consumed_at: null,
    expires_at: future,
    ...extra,
  });
  const plan = (extra: Partial<CodePlan> = {}): CodePlan => ({
    guessing: false,
    active: 0,
    short: ['ABC', 'DEF', 'GHJ'],
    long: ['KLMNP', 'QRTUV', 'WXYZ2', 'AAAB3', 'DEFG4'],
    rows: [],
    ...extra,
  });
  const first = () => 0; // always pick the first free repeated code
  const codes = (p: CodePlan) => chooseCodes(p, now, first).map((c) => c.code);

  it('offers repeated codes, then random short ones, then long ones while traffic is low', () => {
    expect(codes(plan())).toEqual(['222', '333', '444', 'ABC', 'DEF', 'GHJ', 'KLMNP', 'QRTUV', 'WXYZ2', 'AAAB3', 'DEFG4']);
  });

  it('skips repeated codes above 25 active transfers and short ones above 999', () => {
    expect(codes(plan({ active: 26 }))[0]).toBe('ABC');
    expect(codes(plan({ active: 1000 }))[0]).toBe('KLMNP');
  });

  it('only offers long codes while guessing is suspected', () => {
    expect(codes(plan({ guessing: true }))).toEqual(['KLMNP', 'QRTUV', 'WXYZ2', 'AAAB3', 'DEFG4']);
  });

  it('skips codes in use and keeps active codes prefix-free', () => {
    const rows = [row('222'), row('333XY'), row('ABC'), row('DEF12'), row('AAA')];
    const got = codes(plan({ rows }));
    expect(got).not.toContain('222'); // in use
    expect(got).not.toContain('333'); // an active long code starts with it
    expect(got).not.toContain('ABC');
    expect(got).not.toContain('DEF');
    expect(got).not.toContain('AAAB3'); // starts with an active short code
    expect(got).toContain('DEFG4'); // DEF itself isn't active, only DEF12
  });

  it('reuses codes of used or expired transfers, renaming their rows first', () => {
    const rows = [row('222', { consumed_at: past }), row('333', { expires_at: past }), row('444XY', { expires_at: past })];
    const got = chooseCodes(plan({ rows }), now, first);
    expect(got.slice(0, 3)).toEqual([
      { code: '222', stale: ['id-222-0000'] },
      { code: '333', stale: ['id-333-0000'] },
      { code: '444', stale: [] }, // an expired long code doesn't block it
    ]);
  });
});
