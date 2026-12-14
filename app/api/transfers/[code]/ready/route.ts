import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import { E2E_OVERHEAD_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_LABEL, STORAGE_BUCKET, chosenExpiry } from '@/lib/limits';
import { itemPaths, type StoredItem } from '@/lib/transfer-types';
import { hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse } from '@/lib/server/responses';
import { reportError } from '@/lib/server/alert';
import { wipeRows } from '@/lib/server/cleanup';

// Called by the sender after uploading. The transfer only becomes claimable
// once the server has checked that every file really is in storage.
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const token = request.headers.get('x-sender-token');
  if (!isValidCodeFormat(code) || !token) {
    return errorResponse(400, 'INVALID_REQUEST', 'Missing code or sender token');
  }

  try {
    const supabase = createAdminClient();
    // Looked up by token alone: a used short code's row may have been renamed.
    const { data: transfer, error } = await supabase
      .from('transfers')
      .select('id, kind, ready, storage_path, items, expires_at, created_at')
      .eq('sender_token_hash', hashSenderToken(token))
      .maybeSingle();
    if (error) throw error;

    const items = (transfer?.items ?? null) as StoredItem[] | null;
    if (!transfer || transfer.kind === 'text' || !items?.length) {
      return errorResponse(404, 'NOT_FOUND', 'Transfer not found');
    }
    if (transfer.ready) return NextResponse.json({ ok: true, expires_at: transfer.expires_at });
    if (new Date(transfer.expires_at) < new Date()) {
      return errorResponse(410, 'EXPIRED', 'Transfer has expired');
    }

    // Every part of every item must be in storage.
    const paths = items.flatMap(itemPaths);
    const infos = await Promise.all(paths.map((path) => supabase.storage.from(STORAGE_BUCKET).info(path)));
    if (infos.some((info) => info.error || !info.data)) {
      return errorResponse(409, 'UPLOAD_MISSING', 'The upload has not finished');
    }
    const total = infos.reduce((sum, info) => sum + (info.data?.size ?? 0), 0);
    if (total > MAX_TOTAL_BYTES + paths.length * E2E_OVERHEAD_BYTES) {
      await wipeRows(supabase, [{ id: transfer.id, storage_path: transfer.storage_path, items }]);
      return errorResponse(400, 'TOO_LARGE', `Larger than ${MAX_UPLOAD_LABEL}`);
    }

    const minutes = chosenExpiry(new Date(transfer.created_at), new Date(transfer.expires_at));
    const expires_at = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    const { error: updateError } = await supabase
      .from('transfers')
      .update({ ready: true, size_bytes: total, expires_at })
      .eq('id', transfer.id);
    if (updateError) throw updateError;

    // The code is shown now, so its timer starts now.
    return NextResponse.json({ ok: true, expires_at });
  } catch (error) {
    reportError('finish upload', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
