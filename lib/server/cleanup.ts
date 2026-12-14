import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { STORAGE_BUCKET } from '@/lib/limits';
import { itemPaths, type StoredItem } from '@/lib/transfer-types';
import { reportError } from './alert';

// Rows are kept for an hour after expiry so the sender's status check can
// still answer "expired", then removed.
const ROW_RETENTION_MS = 60 * 60 * 1000;
// Received files are normally deleted at once (the receiver sends a receipt).
// If the receipt never comes, they go once their download links have expired.
// Long enough to fetch every part of a 200 MB transfer on a slow connection.
export const DOWNLOAD_LINK_SECONDS = 15 * 60;
const RECEIVED_FILE_GRACE_MS = (DOWNLOAD_LINK_SECONDS + 60) * 1000;
const MIN_INTERVAL_MS = 60 * 1000;

type FileRow = { id: string; storage_path: string | null; items: StoredItem[] | null };

export function storagePaths(row: Pick<FileRow, 'storage_path' | 'items'>): string[] {
  const paths = (row.items ?? []).flatMap(itemPaths);
  if (row.storage_path) paths.push(row.storage_path);
  return paths;
}

/** Deletes the files of these rows and clears their content. */
export async function wipeRows(supabase: SupabaseClient, rows: FileRow[]) {
  if (rows.length === 0) return;
  const paths = rows.flatMap(storagePaths);
  if (paths.length > 0) {
    const { error } = await supabase.storage.from(STORAGE_BUCKET).remove(paths);
    if (error) throw error;
  }
  const { error } = await supabase
    .from('transfers')
    .update({ content: null, storage_path: null, items: null })
    .in('id', rows.map((r) => r.id));
  if (error) throw error;
}

export async function cleanupExpiredTransfers(supabase: SupabaseClient) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const hasData = 'content.not.is.null,storage_path.not.is.null,items.not.is.null';

  // 1. Transfers that expired: wipe their content and files.
  const { data: expired, error: expiredError } = await supabase
    .from('transfers')
    .select('id, storage_path, items')
    .lt('expires_at', iso(now))
    .or(hasData)
    .limit(100);
  if (expiredError) throw expiredError;
  await wipeRows(supabase, (expired ?? []) as FileRow[]);

  // 2. Received transfers whose receiver never confirmed the download.
  const { data: received, error: receivedError } = await supabase
    .from('transfers')
    .select('id, storage_path, items')
    .lt('consumed_at', iso(now - RECEIVED_FILE_GRACE_MS))
    .or('storage_path.not.is.null,items.not.is.null')
    .limit(100);
  if (receivedError) throw receivedError;
  await wipeRows(supabase, (received ?? []) as FileRow[]);

  // 3. Rows well past expiry, and stale rate-limit counters.
  const { error: deleteError } = await supabase.from('transfers').delete().lt('expires_at', iso(now - ROW_RETENTION_MS));
  if (deleteError) throw deleteError;
  await supabase.from('rate_counters').delete().lt('reset_at', iso(now - ROW_RETENTION_MS));
}

let lastRun = 0;

/** Runs cleanup at most once a minute per server process. Never throws. */
export function maybeCleanup(supabase: SupabaseClient) {
  const now = Date.now();
  if (now - lastRun < MIN_INTERVAL_MS) return Promise.resolve();
  lastRun = now;
  return cleanupExpiredTransfers(supabase).catch((e) => reportError('cleanup', e));
}
