import { after, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import { STORAGE_BUCKET } from '@/lib/limits';
import { clientIp, rateLimit } from '@/lib/server/rate-limit';
import { errorResponse, tooManyRequests } from '@/lib/server/responses';
import { recordMissedClaim } from '@/lib/server/guess-guard';

// 30 attempts per 10 minutes per IP. With ~24 million possible codes this
// makes guessing someone else's code impractical.
const CLAIM_LIMIT = 30;
const CLAIM_WINDOW_MS = 10 * 60 * 1000;

type ClaimedRow = {
  kind: 'text' | 'image' | 'file';
  content: string | null;
  storage_path: string | null;
  mime_type: string | null;
  file_name?: string | null; // added by migration 003
};

// POST, not GET: claiming uses the transfer up, so link previews and
// prefetchers must not be able to trigger it.
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const limited = rateLimit(`claim:${clientIp(request)}`, CLAIM_LIMIT, CLAIM_WINDOW_MS);
  if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

  const code = (await params).code.toUpperCase();
  if (!isValidCodeFormat(code)) {
    recordMissedClaim();
    return errorResponse(
      400,
      'INVALID_CODE',
      'That code is not valid. Codes never contain 0, O, 1, I, 5 or S.'
    );
  }

  try {
    const supabase = createAdminClient();

    // Atomic: marks the transfer used and returns it, at most once.
    const { data, error } = await supabase.rpc('claim_transfer', { p_code: code });
    if (error) throw error;
    const claimed = (data as ClaimedRow[] | null)?.[0];

    if (!claimed) return explainUnclaimable(code);

    if (claimed.kind === 'text') {
      return NextResponse.json(
        { kind: 'text', content: claimed.content ?? '' },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const path = claimed.storage_path;
    if (!path) throw new Error(`Transfer ${code} has no storage path`);

    // Delete the file once the response is done, whether or not it succeeded:
    // the transfer is already used up.
    after(async () => {
      const { error: removeError } = await supabase.storage.from(STORAGE_BUCKET).remove([path]);
      if (removeError) console.error('Failed to delete file', path, removeError);
      await supabase.from('transfers').update({ storage_path: null }).eq('storage_path', path);
    });

    const { data: file, error: downloadError } = await supabase.storage.from(STORAGE_BUCKET).download(path);
    if (downloadError || !file) throw downloadError ?? new Error('Empty download');

    const headers: Record<string, string> = {
      'Content-Type': claimed.mime_type ?? 'application/octet-stream',
      'Content-Length': String(file.size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Transfer-Kind': claimed.kind,
    };
    if (claimed.kind === 'file') {
      // Documents are always downloads, never rendered by the browser.
      const name = encodeURIComponent(claimed.file_name || `copify-${code}`);
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Disposition'] = `attachment; filename*=UTF-8''${name}`;
      headers['X-File-Name'] = name;
    }

    return new Response(file, { status: 200, headers });
  } catch (error) {
    console.error('Error claiming transfer:', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}

async function explainUnclaimable(code: string) {
  const { data: transfer } = await createAdminClient()
    .from('transfers')
    .select('ready, consumed_at, expires_at')
    .eq('code', code)
    .maybeSingle();

  if (!transfer) {
    recordMissedClaim();
    return errorResponse(404, 'NOT_FOUND', 'Code not found');
  }
  if (transfer.consumed_at) return errorResponse(410, 'CONSUMED', 'This code has already been used');
  if (new Date(transfer.expires_at) < new Date()) return errorResponse(410, 'EXPIRED', 'This code has expired');
  if (!transfer.ready) {
    return errorResponse(409, 'NOT_READY', 'The image is still uploading. Try again in a moment.');
  }
  return errorResponse(404, 'NOT_FOUND', 'Code not found');
}
