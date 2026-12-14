import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { memoryCount, rateLimit } from './rate-limit';

// Site-wide guard against code guessing that does not depend on client IPs
// (which proxies may let clients fake). Every claim of a code that doesn't
// exist counts as a miss. While misses in the last 10 minutes are above the
// threshold, new transfers get 5-character codes, which are impractical to
// guess. Receivers are never blocked by this.
//
// The count lives in the database (rate_counters) so it survives restarts,
// with an in-memory fallback if the database is unreachable.

const KEY = 'guard:missed-claims';
const WINDOW_MS = 10 * 60 * 1000;
const MISS_THRESHOLD = 60;

export async function recordMissedClaim() {
  // The limit is irrelevant here: only the count is used.
  await rateLimit(KEY, 2_000_000_000, WINDOW_MS); // fits a Postgres integer
}

export async function guessingSuspected(): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient()
      .from('rate_counters')
      .select('count, reset_at')
      .eq('key', KEY)
      .maybeSingle();
    if (error) throw error;
    return Boolean(data && new Date(data.reset_at) > new Date() && data.count > MISS_THRESHOLD);
  } catch {
    return memoryCount(KEY) > MISS_THRESHOLD;
  }
}
