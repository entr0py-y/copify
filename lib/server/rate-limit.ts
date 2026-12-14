import 'server-only';

// Simple in-memory fixed-window rate limiter. It is per server process,
// which is enough for a single Render instance. With several instances,
// move this to a shared store such as Redis.

type Window = { count: number; resetAt: number };

const windows = new Map<string, Window>();
let lastSweep = Date.now();

export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();

  if (now - lastSweep > 60_000) {
    for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
    lastSweep = now;
  }

  const current = windows.get(key);
  if (!current || current.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSeconds: 0 };
  }

  current.count += 1;
  if (current.count > limit) {
    return { ok: false, retryAfterSeconds: Math.ceil((current.resetAt - now) / 1000) };
  }
  return { ok: true, retryAfterSeconds: 0 };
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
