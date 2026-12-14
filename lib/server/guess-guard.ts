import 'server-only';

// Site-wide guard against code guessing that does not depend on client IPs
// (which proxies may let clients fake). Every claim of a code that doesn't
// exist counts as a miss. While misses in the last 10 minutes are above the
// threshold, new transfers get 5-character codes, which are impractical to
// guess. Receivers are never blocked by this.
//
// In memory, per server process: enough for a single Render instance.

const WINDOW_MS = 10 * 60 * 1000;
const MISS_THRESHOLD = 60;

const misses: number[] = [];

function prune(now: number) {
  while (misses.length > 0 && misses[0] <= now - WINDOW_MS) misses.shift();
}

export function recordMissedClaim() {
  const now = Date.now();
  prune(now);
  // Keep the list bounded: past the threshold the exact count doesn't matter.
  if (misses.length <= MISS_THRESHOLD * 2) misses.push(now);
}

export function guessingSuspected(): boolean {
  prune(Date.now());
  return misses.length > MISS_THRESHOLD;
}
