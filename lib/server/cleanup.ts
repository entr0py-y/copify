import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { STORAGE_BUCKET } from '@/lib/limits';

// Rows are kept for an hour after expiry so the sender's status check can
// still answer "expired", then removed.
const ROW_RETENTION_MS = 60 * 60 * 1000;

export async function cleanupExpiredTransfers(supabase: SupabaseClient) {
  const now = new Date();

  // 1. Wipe content and image files of transfers that expired unclaimed.
  const { data: expired, error: expiredError } = await supabase
    .from('transfers')
    .select('id, storage_path')
    .lt('expires_at', now.toISOString())
    .or('content.not.is.null,storage_path.not.is.null')
    .limit(100);
  if (expiredError) throw expiredError;

  if (expired && expired.length > 0) {
    const paths = expired.map((r) => r.storage_path).filter((p): p is string => Boolean(p));
    if (paths.length > 0) {
      const { error } = await supabase.storage.from(STORAGE_BUCKET).remove(paths);
      if (error) throw error;
    }
    const { error } = await supabase
      .from('transfers')
      .update({ content: null, storage_path: null })
      .in('id', expired.map((r) => r.id));
    if (error) throw error;
  }

  // 2. Delete rows well past expiry.
  const cutoff = new Date(now.getTime() - ROW_RETENTION_MS).toISOString();
  const { error: deleteError } = await supabase.from('transfers').delete().lt('expires_at', cutoff);
  if (deleteError) throw deleteError;
}
