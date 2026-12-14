import { after, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  EXPIRY_MINUTES,
  FILE_STORAGE_TYPE,
  MEDIA_EXTENSIONS,
  MAX_CONTENT_LENGTH,
  MAX_ENCRYPTED_CONTENT_LENGTH,
  MAX_ITEMS,
  MAX_TOTAL_BYTES,
  MAX_UPLOAD_LABEL,
  STORAGE_BUCKET,
  cleanFileName,
  fileExtension,
  isAllowedFileName,
  isAllowedMediaType,
  isExpiryOption,
} from '@/lib/limits';
import type { StoredItem } from '@/lib/transfer-types';
import { clientIp, rateLimit } from '@/lib/server/rate-limit';
import { generateSenderToken, hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse, tooManyRequests } from '@/lib/server/responses';
import { maybeCleanup } from '@/lib/server/cleanup';
import { reportError } from '@/lib/server/alert';
import { candidateCodes, clashesWithPrefix, releaseStaleCode } from '@/lib/server/pick-code';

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
};

class BadRequest extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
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
      return { path: `${folder}/${i}.${MEDIA_EXTENSIONS[mime]}`, mime_type: mime, file_name: name || null, size_bytes: size };
    }

    const name = typeof item.file_name === 'string' ? cleanFileName(item.file_name) : '';
    if (!name || !isAllowedFileName(name)) throw new BadRequest('INVALID_FILE', `${name || 'A file'}: this file type is not supported`);
    return { path: `${folder}/${i}.${fileExtension(name)}`, mime_type: FILE_STORAGE_TYPE, file_name: name, size_bytes: size };
  });

  if (total > MAX_TOTAL_BYTES) throw new BadRequest('TOO_LARGE', `Together these are larger than ${MAX_UPLOAD_LABEL}`);
  return items;
}

function parseBody(body: Record<string, unknown>): { insert: Insert; expiresMinutes: number } {
  const expiresMinutes = body.expires_minutes ?? EXPIRY_MINUTES;
  if (!isExpiryOption(expiresMinutes)) throw new BadRequest('INVALID_EXPIRY', 'Choose 1, 10 or 60 minutes');

  const encrypted = body.encrypted === true;
  const keyHash = typeof body.key_hash === 'string' ? body.key_hash : null;
  if (encrypted && (!keyHash || !KEY_HASH.test(keyHash))) throw new BadRequest('INVALID_KEY', 'Encrypted transfers need a key hash');
  const base = { encrypted, key_hash: encrypted ? keyHash : null };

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
  const limited = await rateLimit(`create:${clientIp(request)}`, CREATE_LIMIT, CREATE_WINDOW_MS);
  if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

  let parsed: ReturnType<typeof parseBody>;
  try {
    parsed = parseBody(await request.json());
  } catch (error) {
    if (error instanceof BadRequest) return errorResponse(400, error.code, error.message);
    return errorResponse(400, 'INVALID_REQUEST', 'Invalid JSON body');
  }
  const { insert, expiresMinutes } = parsed;

  try {
    const supabase = createAdminClient();
    after(() => maybeCleanup(supabase));

    const senderToken = generateSenderToken();
    const expires_at = new Date(Date.now() + expiresMinutes * 60 * 1000).toISOString();

    for (const code of await candidateCodes(supabase)) {
      if (await clashesWithPrefix(supabase, code)) continue;
      if (code.length < 5) await releaseStaleCode(supabase, code);
      const { data: row, error } = await supabase
        .from('transfers')
        .insert({ ...insert, code, expires_at, sender_token_hash: hashSenderToken(senderToken) })
        .select('id')
        .single();

      if (error?.code === '23505') continue; // code already taken, try another
      if (error) throw error;

      const created = { code, expires_at, sender_token: senderToken };
      if (!insert.items) return NextResponse.json(created, { status: 201 });

      const uploads: { path: string; token: string }[] = [];
      for (const item of insert.items) {
        const { data: upload, error: uploadError } = await supabase.storage
          .from(STORAGE_BUCKET)
          .createSignedUploadUrl(item.path);
        if (uploadError || !upload) {
          await supabase.from('transfers').delete().eq('id', row.id);
          throw uploadError ?? new Error('No signed upload URL returned');
        }
        uploads.push({ path: upload.path, token: upload.token });
      }
      return NextResponse.json({ ...created, uploads }, { status: 201 });
    }

    return errorResponse(500, 'GENERATION_FAILED', 'Failed to generate a unique transfer code');
  } catch (error) {
    reportError('create transfer', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
