import { after, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import { hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse } from '@/lib/server/responses';
import { maybeCleanup } from '@/lib/server/cleanup';
import { reportError } from '@/lib/server/alert';

export type TransferStatus = 'uploading' | 'waiting' | 'consumed' | 'expired';

// Lets the sender's screen find out when the transfer has been received.
// Requires the sender token, so nobody else can probe a code with it.
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const token = request.headers.get('x-sender-token');
  if (!isValidCodeFormat(code) || !token) {
    return errorResponse(400, 'INVALID_REQUEST', 'Missing code or sender token');
  }

  try {
    const supabase = createAdminClient();
    // Senders poll this, so it also keeps cleanup going (at most once a minute).
    after(() => maybeCleanup(supabase));
    const { data: transfer, error } = await supabase
      .from('transfers')
      .select('ready, consumed_at, expires_at')
      .eq('sender_token_hash', hashSenderToken(token))
      .maybeSingle();
    // Looked up by token alone: a used short code's row may have been renamed
    // to free the code for someone else.
    if (error) throw error;

    let status: TransferStatus;
    if (!transfer) status = 'expired'; // already cleaned up
    else if (transfer.consumed_at) status = 'consumed';
    else if (new Date(transfer.expires_at) < new Date()) status = 'expired';
    else if (!transfer.ready) status = 'uploading';
    else status = 'waiting';

    return NextResponse.json({ status }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    reportError('transfer status', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
