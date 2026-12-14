import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import type { StoredItem } from '@/lib/transfer-types';
import { hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse } from '@/lib/server/responses';
import { wipeRows } from '@/lib/server/cleanup';
import { reportError } from '@/lib/server/alert';

// The receiver confirms it has downloaded everything: delete the files now
// instead of waiting for their download links to expire.
export async function POST(request: Request) {
  const receipt = request.headers.get('x-receipt');
  if (!receipt) return errorResponse(400, 'INVALID_REQUEST', 'Missing receipt');

  try {
    const supabase = createAdminClient();
    const { data: row, error } = await supabase
      .from('transfers')
      .select('id, storage_path, items')
      .eq('receipt_hash', hashSenderToken(receipt))
      .maybeSingle();
    if (error) throw error;
    if (row) {
      await wipeRows(supabase, [{ id: row.id, storage_path: row.storage_path, items: row.items as StoredItem[] | null }]);
      await supabase.from('transfers').update({ receipt_hash: null }).eq('id', row.id);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    reportError('receipt', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
