import { after, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidCodeFormat } from '@/lib/code-generator';
import { STORAGE_BUCKET } from '@/lib/limits';
import { itemPaths, type ClaimResponse, type StoredItem } from '@/lib/transfer-types';
import { clientIp, rateLimit } from '@/lib/server/rate-limit';
import { errorResponse, tooManyRequests } from '@/lib/server/responses';
import { recordMissedClaim } from '@/lib/server/guess-guard';
import { generateSenderToken, hashSenderToken } from '@/lib/server/sender-token';
import { DOWNLOAD_LINK_SECONDS, maybeCleanup } from '@/lib/server/cleanup';
import { reportError } from '@/lib/server/alert';

// 30 attempts per 10 minutes per IP.
const CLAIM_LIMIT = 30;
const CLAIM_WINDOW_MS = 10 * 60 * 1000;
const KEY_HASH = /^[0-9a-f]{64}$/;

type ClaimedRow = {
  id: string;
  kind: 'text' | 'image' | 'file';
  content: string | null;
  storage_path: string | null;
  mime_type: string | null;
  file_name: string | null;
  items: StoredItem[] | null;
  encrypted: boolean;
  multi_use: boolean;
};

const noStore = { 'Cache-Control': 'no-store' };

// POST, not GET: claiming uses the transfer up, so link previews and
// prefetchers must not be able to trigger it.
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(`claim:${clientIp(request)}`, CLAIM_LIMIT, CLAIM_WINDOW_MS);
  if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

  const code = (await params).code.toUpperCase();
  if (!isValidCodeFormat(code)) {
    // Counted after answering: the person shouldn't wait for the bookkeeping.
    after(recordMissedClaim);
    return errorResponse(400, 'INVALID_CODE', 'That code is not valid. Codes never contain 0, O, 1, I, 5 or S.');
  }
  const header = request.headers.get('x-key-hash');
  const keyHash = header && KEY_HASH.test(header) ? header : null;

  try {
    const supabase = createAdminClient();
    after(() => maybeCleanup(supabase));

    // Atomic: marks the transfer used and returns it, at most once.
    const { data, error } = await supabase.rpc('claim_transfer', { p_code: code, p_key_hash: keyHash });
    if (error) throw error;
    const claimed = (data as ClaimedRow[] | null)?.[0];
    if (!claimed) return explainUnclaimable(code, keyHash);

    if (claimed.kind === 'text') {
      const body: ClaimResponse = { kind: 'text', content: claimed.content ?? '', encrypted: claimed.encrypted };
      return NextResponse.json(body, { headers: noStore });
    }

    // Transfers from before migration 005 have a single storage_path.
    const items: StoredItem[] =
      claimed.items ??
      (claimed.storage_path
        ? [{ path: claimed.storage_path, mime_type: claimed.mime_type ?? 'application/octet-stream', file_name: claimed.file_name, size_bytes: 0 }]
        : []);
    if (items.length === 0) throw new Error(`Transfer ${code} has no files`);

    // Short-lived links: the browser downloads straight from storage.
    // The receiver sends the receipt back once it has everything, and the
    // files are deleted straight away. A transfer many people can receive
    // keeps its files until it expires, so no receipt is kept for it.
    // Both are written at the same time: each trip to the database is slow.
    const paths = items.flatMap(itemPaths);
    const receipt = generateSenderToken();
    const [{ data: signed, error: signError }, receiptResult] = await Promise.all([
      supabase.storage.from(STORAGE_BUCKET).createSignedUrls(paths, DOWNLOAD_LINK_SECONDS),
      claimed.multi_use
        ? null
        : supabase.from('transfers').update({ receipt_hash: hashSenderToken(receipt) }).eq('id', claimed.id),
    ]);
    if (signError || !signed) throw signError ?? new Error('No download links returned');
    if (receiptResult?.error) throw receiptResult.error;
    const urlFor = (path: string) => {
      const url = signed[paths.indexOf(path)]?.signedUrl;
      if (!url) throw new Error(`No download link for ${path}`);
      return url;
    };

    const body: ClaimResponse = {
      kind: claimed.kind,
      encrypted: claimed.encrypted,
      receipt,
      items: items.map((item) => ({
        urls: itemPaths(item).map(urlFor),
        mime_type: item.mime_type,
        file_name: item.file_name,
        size_bytes: item.size_bytes,
      })),
    };
    return NextResponse.json(body, { headers: noStore });
  } catch (error) {
    reportError('claim transfer', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}

async function explainUnclaimable(code: string, keyHash: string | null) {
  const { data: transfer } = await createAdminClient()
    .from('transfers')
    .select('ready, consumed_at, expires_at, encrypted')
    .eq('code', code)
    .maybeSingle();

  if (!transfer) {
    after(recordMissedClaim);
    return errorResponse(404, 'NOT_FOUND', 'Code not found');
  }
  if (transfer.consumed_at) return errorResponse(410, 'CONSUMED', 'This code has already been used');
  if (new Date(transfer.expires_at) < new Date()) return errorResponse(410, 'EXPIRED', 'This code has expired');
  if (transfer.encrypted) {
    return errorResponse(
      403,
      'ENCRYPTED',
      keyHash
        ? "This link's key doesn't match the transfer. Ask the sender for the link again."
        : 'This transfer is end-to-end encrypted. Open the link or scan the QR code from the sender.'
    );
  }
  if (!transfer.ready) {
    return errorResponse(409, 'NOT_READY', 'Still uploading. Try again in a moment.');
  }
  return errorResponse(404, 'NOT_FOUND', 'Code not found');
}
