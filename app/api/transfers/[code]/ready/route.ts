import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import { MAX_IMAGE_BYTES, MAX_UPLOAD_LABEL, STORAGE_BUCKET } from '@/lib/limits';
import { hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse } from '@/lib/server/responses';

// Called by the sender after uploading the image. The transfer only becomes
// claimable once the server has checked that the file really is in storage.
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const token = request.headers.get('x-sender-token');
  if (!isValidCodeFormat(code) || !token) {
    return errorResponse(400, 'INVALID_REQUEST', 'Missing code or sender token');
  }

  try {
    const supabase = createAdminClient();
    const { data: transfer, error } = await supabase
      .from('transfers')
      .select('id, kind, ready, storage_path, mime_type, expires_at')
      .eq('sender_token_hash', hashSenderToken(token))
      .maybeSingle();
    // Looked up by token alone: a used short code's row may have been renamed
    // to free the code for someone else.
    if (error) throw error;

    if (!transfer || transfer.kind === 'text' || !transfer.storage_path) {
      return errorResponse(404, 'NOT_FOUND', 'Transfer not found');
    }
    if (transfer.ready) return NextResponse.json({ ok: true });
    if (new Date(transfer.expires_at) < new Date()) {
      return errorResponse(410, 'EXPIRED', 'Transfer has expired');
    }

    const { data: info, error: infoError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .info(transfer.storage_path);
    if (infoError || !info) {
      return errorResponse(409, 'UPLOAD_MISSING', 'The upload has not finished');
    }
    if ((info.size ?? 0) > MAX_IMAGE_BYTES) {
      await supabase.storage.from(STORAGE_BUCKET).remove([transfer.storage_path]);
      return errorResponse(400, 'FILE_TOO_LARGE', `File is larger than ${MAX_UPLOAD_LABEL}`);
    }

    const { error: updateError } = await supabase
      .from('transfers')
      .update({ ready: true, size_bytes: info.size ?? null })
      .eq('id', transfer.id);
    if (updateError) throw updateError;

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Error finishing upload:', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
