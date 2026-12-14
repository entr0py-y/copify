import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';

// Fixed-window rate limits stored in the database (hit_rate_limit, migration
// 005), so they hold across restarts and server instances. If the database
// call fails, falls back to a per-process in-memory limiter rather than
// letting every request through or blocking everyone.

export type LimitResult = { ok: boolean; hits: number; retryAfterSeconds: number };

type Window = { count: number; resetAt: number };
const windows = new Map<string, Window>();
let lastSweep = Date.now();

/** In-memory fallback. Exported for tests. */
export function memoryRateLimit(key: string, limit: number, windowMs: number, now = Date.now()): LimitResult {
  if (now - lastSweep > 60_000) {
    for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
    lastSweep = now;
  }
  const current = windows.get(key);
  if (!current || current.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: limit >= 1, hits: 1, retryAfterSeconds: 0 };
  }
  current.count += 1;
  return {
    ok: current.count <= limit,
    hits: current.count,
    retryAfterSeconds: current.count <= limit ? 0 : Math.ceil((current.resetAt - now) / 1000),
  };
}

/** Current in-memory count for a key, without adding a hit. */
export function memoryCount(key: string, now = Date.now()): number {
  const w = windows.get(key);
  return w && w.resetAt > now ? w.count : 0;
}

export async function rateLimit(key: string, limit: number, windowMs: number): Promise<LimitResult> {
  try {
    const { data, error } = await createAdminClient().rpc('hit_rate_limit', {
      p_key: key,
      p_limit: limit,
      p_window_seconds: Math.ceil(windowMs / 1000),
    });
    if (error) throw error;
    const row = (data as { allowed: boolean; hits: number; retry_after: number }[] | null)?.[0];
    if (!row) throw new Error('hit_rate_limit returned nothing');
    return { ok: row.allowed, hits: row.hits, retryAfterSeconds: row.allowed ? 0 : row.retry_after };
  } catch (error) {
    console.error('[copify] rate limit store unavailable, using memory:', error);
    return memoryRateLimit(key, limit, windowMs);
  }
}

// Proxies in front of the app may pass along client-supplied forwarding
// headers, so this IP can be faked. Don't rely on it alone for security:
// see guess-guard.ts for the IP-independent protection against guessing.
export function clientIp(request: Request): string {
  return (
    request.headers.get('true-client-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}
