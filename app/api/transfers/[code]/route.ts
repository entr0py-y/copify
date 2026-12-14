import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import { STORAGE_BUCKET } from '@/lib/limits';
import { hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse } from '@/lib/server/responses';

// Sender cancels a transfer: the code stops working and the image is deleted.
export async function DELETE(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const token = request.headers.get('x-sender-token');
  if (!isValidCodeFormat(code) || !token) {
    return errorResponse(400, 'INVALID_REQUEST', 'Missing code or sender token');
  }

  try {
    const supabase = createAdminClient();
    const { data: deleted, error } = await supabase
      .from('transfers')
      .delete()
      .eq('sender_token_hash', hashSenderToken(token))
      .select('storage_path');
    // Looked up by token alone: a used short code's row may have been renamed
    // to free the code for someone else.
    if (error) throw error;

    const paths = (deleted ?? []).map((r) => r.storage_path).filter((p): p is string => Boolean(p));
    if (paths.length > 0) {
      const { error: removeError } = await supabase.storage.from(STORAGE_BUCKET).remove(paths);
      if (removeError) console.error('Failed to delete cancelled image', removeError);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Error cancelling transfer:', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
