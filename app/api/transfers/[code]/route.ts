import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import type { StoredItem } from '@/lib/transfer-types';
import { hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse } from '@/lib/server/responses';
import { storagePaths } from '@/lib/server/cleanup';
import { STORAGE_BUCKET } from '@/lib/limits';
import { reportError } from '@/lib/server/alert';

// Sender cancels a transfer: the code stops working and its files are deleted.
export async function DELETE(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const token = request.headers.get('x-sender-token');
  if (!isValidCodeFormat(code) || !token) {
    return errorResponse(400, 'INVALID_REQUEST', 'Missing code or sender token');
  }

  try {
    const supabase = createAdminClient();
    // Looked up by token alone: a used short code's row may have been renamed.
    const { data: deleted, error } = await supabase
      .from('transfers')
      .delete()
      .eq('sender_token_hash', hashSenderToken(token))
      .select('storage_path, items');
    if (error) throw error;

    const paths = (deleted ?? []).flatMap((r) =>
      storagePaths({ storage_path: r.storage_path, items: r.items as StoredItem[] | null })
    );
    if (paths.length > 0) {
      const { error: removeError } = await supabase.storage.from(STORAGE_BUCKET).remove(paths);
      if (removeError) reportError('delete cancelled files', removeError);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    reportError('cancel transfer', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
