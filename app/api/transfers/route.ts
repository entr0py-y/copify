import { after, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  EXPIRY_MINUTES,
  UPLOAD_WINDOW_MINUTES,
  FILE_STORAGE_TYPE,
  MEDIA_EXTENSIONS,
  MAX_CONTENT_LENGTH,
  MAX_ENCRYPTED_CONTENT_LENGTH,
  MAX_ITEMS,
  MAX_PARTS,
  MAX_PART_BYTES,
  E2E_OVERHEAD_BYTES,
  MAX_TOTAL_BYTES,
  MAX_UPLOAD_LABEL,
  STORAGE_BUCKET,
  cleanFileName,
  storageExtension,
  isAllowedMediaType,
  isExpiryOption,
} from '@/lib/limits';
import { itemPaths, type StoredItem } from '@/lib/transfer-types';
import { clientIp, rateLimit } from '@/lib/server/rate-limit';
import { generateSenderToken, hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse, tooManyRequests } from '@/lib/server/responses';
import { maybeCleanup } from '@/lib/server/cleanup';
import { reportError } from '@/lib/server/alert';
import { chooseCodes, loadCodePlan, releaseStaleCodes } from '@/lib/server/pick-code';

const CREATE_LIMIT = 30; // per IP per window
const CREATE_WINDOW_MS = 10 * 60 * 1000;
const KEY_HASH = /^[0-9a-f]{64}$/;

type Insert = {
  kind: 'text' | 'image' | 'file';
  content: string | null;
  items: StoredItem[] | null;
  size_bytes: number | null;
  ready: boolean;
  encrypted: boolean;
  key_hash: string | null;
  /** Several people can receive it until it expires, instead of only one. */
  multi_use: boolean;
};

class BadRequest extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/**
 * Files over the storage per-file limit arrive in parts. Returns the parts'
 * storage paths, or undefined for a file stored whole.
 */
function parseParts(raw: unknown, size: number, path: string): string[] | undefined {
  if (raw === undefined || raw === null) {
    if (size > MAX_PART_BYTES) throw new BadRequest('INVALID_ITEMS', 'Large files must be sent in parts');
    return undefined;
  }
  const sizes = Array.isArray(raw) ? raw : [];
  const valid =
    sizes.length >= 1 &&
    sizes.length <= MAX_PARTS &&
    sizes.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= MAX_PART_BYTES) &&
    sizes.reduce((sum: number, n: number) => sum + n, 0) === size;
  if (!valid) throw new BadRequest('INVALID_ITEMS', "An item's parts don't add up");
  return sizes.length > 1 ? sizes.map((_, p) => `${path}.part${p}`) : undefined;
}

function parseItems(kind: 'image' | 'file', raw: unknown): StoredItem[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new BadRequest('INVALID_ITEMS', 'Add at least one item');
  if (raw.length > MAX_ITEMS) throw new BadRequest('TOO_MANY_ITEMS', `Send at most ${MAX_ITEMS} items at a time`);

  const folder = crypto.randomUUID();
  let total = 0;
  const items = raw.map((entry, i): StoredItem => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const size = item.size_bytes;
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
      throw new BadRequest('INVALID_ITEMS', 'An item is missing its size');
    }
    total += size;

    if (kind === 'image') {
      const mime = item.mime_type;
      if (typeof mime !== 'string' || !isAllowedMediaType(mime)) {
        throw new BadRequest('INVALID_IMAGE', 'Only PNG, JPEG, WebP, GIF and HEIC images and MP4, MOV, WebM and 3GP videos are supported');
      }
      const name = typeof item.file_name === 'string' ? cleanFileName(item.file_name) : '';
      const path = `${folder}/${i}.${MEDIA_EXTENSIONS[mime]}`;
      const parts = parseParts(item.part_sizes, size, path);
      return { path, mime_type: mime, file_name: name || null, size_bytes: size, ...(parts ? { parts } : {}) };
    }

    // Any type of file. A name is only for display and download.
    const name = (typeof item.file_name === 'string' ? cleanFileName(item.file_name) : '') || 'file';
    const path = `${folder}/${i}.${storageExtension(name)}`;
    const parts = parseParts(item.part_sizes, size, path);
    return { path, mime_type: FILE_STORAGE_TYPE, file_name: name, size_bytes: size, ...(parts ? { parts } : {}) };
  });

  // Encryption adds a few bytes to every part.
  const partCount = items.reduce((sum, item) => sum + itemPaths(item).length, 0);
  if (partCount > MAX_PARTS) throw new BadRequest('TOO_LARGE', `Together these are larger than ${MAX_UPLOAD_LABEL}`);
  if (total > MAX_TOTAL_BYTES + partCount * E2E_OVERHEAD_BYTES) {
    throw new BadRequest('TOO_LARGE', `Together these are larger than ${MAX_UPLOAD_LABEL}`);
  }
  return items;
}

function parseBody(body: Record<string, unknown>): { insert: Insert; expiresMinutes: number } {
  const expiresMinutes = body.expires_minutes ?? EXPIRY_MINUTES;
  if (!isExpiryOption(expiresMinutes)) throw new BadRequest('INVALID_EXPIRY', 'Choose 1, 10 or 60 minutes');

  const encrypted = body.encrypted === true;
  const keyHash = typeof body.key_hash === 'string' ? body.key_hash : null;
  if (encrypted && (!keyHash || !KEY_HASH.test(keyHash))) throw new BadRequest('INVALID_KEY', 'Encrypted transfers need a key hash');
  const base = { encrypted, key_hash: encrypted ? keyHash : null, multi_use: body.multi === true };

  const kind = body.kind ?? 'text';
  if (kind === 'text') {
    const { content } = body;
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new BadRequest('INVALID_CONTENT', 'Content must be a non-empty string');
    }
    if (content.length > (encrypted ? MAX_ENCRYPTED_CONTENT_LENGTH : MAX_CONTENT_LENGTH)) {
      throw new BadRequest('INVALID_CONTENT', `Text is longer than ${MAX_CONTENT_LENGTH.toLocaleString()} characters`);
    }
    return { expiresMinutes, insert: { kind, content, items: null, size_bytes: null, ready: true, ...base } };
  }
  if (kind === 'image' || kind === 'file') {
    const items = parseItems(kind, body.items);
    const size = items.reduce((sum, i) => sum + i.size_bytes, 0);
    return { expiresMinutes, insert: { kind, content: null, items, size_bytes: size, ready: false, ...base } };
  }
  throw new BadRequest('INVALID_REQUEST', 'kind must be "text", "image" or "file"');
}

export async function POST(request: Request) {
  let parsed: ReturnType<typeof parseBody> | null = null;
  let badRequest: Response | null = null;
  try {
    parsed = parseBody(await request.json());
  } catch (error) {
    badRequest =
      error instanceof BadRequest
        ? errorResponse(400, error.code, error.message)
        : errorResponse(400, 'INVALID_REQUEST', 'Invalid JSON body');
  }

  try {
    const supabase = createAdminClient();
    // Each trip to the database costs a noticeable fraction of a second, so
    // the rate limit and everything needed to choose a code are read together.
    const [limited, plan] = await Promise.all([
      rateLimit(`create:${clientIp(request)}`, CREATE_LIMIT, CREATE_WINDOW_MS),
      parsed ? loadCodePlan(supabase) : null,
    ]);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);
    if (!parsed || !plan) return badRequest!;
    const { insert, expiresMinutes } = parsed;
    after(() => maybeCleanup(supabase));

    const senderToken = generateSenderToken();
    // Files get an upload deadline first; the chosen timer starts once they're uploaded.
    const minutes = expiresMinutes + (insert.items ? UPLOAD_WINDOW_MINUTES : 0);
    const expires_at = new Date(Date.now() + minutes * 60 * 1000).toISOString();

    // One signed upload per part: items in order, each item's parts in order.
    // Their paths are already known, so they're signed while the row is written.
    const signing = insert.items
      ? Promise.all(
          insert.items.flatMap(itemPaths).map((path) =>
            supabase.storage
              .from(STORAGE_BUCKET)
              .createSignedUploadUrl(path)
              .catch((error: Error) => ({ data: null, error }))
          )
        )
      : null;

    for (const candidate of chooseCodes(plan)) {
      const { code } = candidate;
      if (candidate.stale.length > 0) await releaseStaleCodes(supabase, candidate);
      const { data: row, error } = await supabase
        .from('transfers')
        .insert({ ...insert, code, expires_at, sender_token_hash: hashSenderToken(senderToken) })
        .select('id')
        .single();

      if (error?.code === '23505') continue; // code already taken, try another
      if (error) throw error;

      const created = { code, expires_at, sender_token: senderToken };
      if (!signing) return NextResponse.json(created, { status: 201 });

      const signed = await signing;
      const failed = signed.find((s) => s.error || !s.data);
      if (failed) {
        await supabase.from('transfers').delete().eq('id', row.id);
        throw failed.error ?? new Error('No signed upload URL returned');
      }
      const uploads = signed.map((s) => ({ path: s.data!.path, token: s.data!.token }));
      return NextResponse.json({ ...created, uploads }, { status: 201 });
    }

    return errorResponse(500, 'GENERATION_FAILED', 'Failed to generate a unique transfer code');
  } catch (error) {
    reportError('create transfer', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
