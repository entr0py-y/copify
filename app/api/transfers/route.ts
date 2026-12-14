import { after, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  EXPIRY_MINUTES,
  IMAGE_EXTENSIONS,
  MAX_CONTENT_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_FILE_BYTES,
  MAX_UPLOAD_LABEL,
  STORAGE_BUCKET,
  cleanFileName,
  fileExtension,
  isAllowedFileName,
  isAllowedImageType,
  FILE_STORAGE_TYPE,
} from '@/lib/limits';
import { clientIp, rateLimit } from '@/lib/server/rate-limit';
import { generateSenderToken, hashSenderToken } from '@/lib/server/sender-token';
import { errorResponse, tooManyRequests } from '@/lib/server/responses';
import { cleanupExpiredTransfers } from '@/lib/server/cleanup';
import { candidateCodes, clashesWithPrefix, releaseStaleCode } from '@/lib/server/pick-code';

const CREATE_LIMIT = 30; // per IP per window
const CREATE_WINDOW_MS = 10 * 60 * 1000;

type TransferInsert =
  | { kind: 'text'; content: string; ready: true }
  | { kind: 'image'; storage_path: string; mime_type: string; size_bytes: number; ready: false }
  | { kind: 'file'; storage_path: string; mime_type: string; size_bytes: number; file_name: string; ready: false };

export async function POST(request: Request) {
  const limited = rateLimit(`create:${clientIp(request)}`, CREATE_LIMIT, CREATE_WINDOW_MS);
  if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, 'INVALID_REQUEST', 'Invalid JSON body');
  }

  const kind = body.kind ?? 'text';
  let insert: TransferInsert;

  if (kind === 'text') {
    const { content } = body;
    if (typeof content !== 'string' || content.trim().length === 0) {
      return errorResponse(400, 'INVALID_CONTENT', 'Content must be a non-empty string');
    }
    if (content.length > MAX_CONTENT_LENGTH) {
      return errorResponse(400, 'INVALID_CONTENT', `Text is longer than ${MAX_CONTENT_LENGTH.toLocaleString()} characters`);
    }
    insert = { kind: 'text', content, ready: true };
  } else if (kind === 'image') {
    const { mime_type, size_bytes } = body;
    if (typeof mime_type !== 'string' || !isAllowedImageType(mime_type)) {
      return errorResponse(400, 'INVALID_IMAGE', 'Only PNG, JPEG, WebP, GIF and HEIC images are supported');
    }
    if (typeof size_bytes !== 'number' || !Number.isInteger(size_bytes) || size_bytes <= 0) {
      return errorResponse(400, 'INVALID_IMAGE', 'Image size is missing');
    }
    if (size_bytes > MAX_IMAGE_BYTES) {
      return errorResponse(400, 'IMAGE_TOO_LARGE', `Image is larger than ${MAX_UPLOAD_LABEL}`);
    }
    insert = {
      kind: 'image',
      storage_path: `${crypto.randomUUID()}.${IMAGE_EXTENSIONS[mime_type]}`,
      mime_type,
      size_bytes,
      ready: false,
    };
  } else if (kind === 'file') {
    const { size_bytes } = body;
    const file_name = typeof body.file_name === 'string' ? cleanFileName(body.file_name) : '';
    if (!file_name || !isAllowedFileName(file_name)) {
      return errorResponse(400, 'INVALID_FILE', 'This file type is not supported');
    }
    if (typeof size_bytes !== 'number' || !Number.isInteger(size_bytes) || size_bytes <= 0) {
      return errorResponse(400, 'INVALID_FILE', 'File size is missing');
    }
    if (size_bytes > MAX_FILE_BYTES) {
      return errorResponse(400, 'FILE_TOO_LARGE', `File is larger than ${MAX_UPLOAD_LABEL}`);
    }
    insert = {
      kind: 'file',
      storage_path: `${crypto.randomUUID()}.${fileExtension(file_name)}`,
      mime_type: FILE_STORAGE_TYPE,
      size_bytes,
      file_name,
      ready: false,
    };
  } else {
    return errorResponse(400, 'INVALID_REQUEST', 'kind must be "text", "image" or "file"');
  }

  try {
    const supabase = createAdminClient();
    after(() => cleanupExpiredTransfers(supabase).catch((e) => console.error('Cleanup failed:', e)));

    const senderToken = generateSenderToken();
    const expires_at = new Date(Date.now() + EXPIRY_MINUTES * 60 * 1000).toISOString();

    for (const code of await candidateCodes(supabase)) {
      if (await clashesWithPrefix(supabase, code)) continue;
      if (code.length < 5) await releaseStaleCode(supabase, code);
      const { error } = await supabase.from('transfers').insert({
        ...insert,
        code,
        expires_at,
        sender_token_hash: hashSenderToken(senderToken),
      });

      if (error?.code === '23505') continue; // code already taken, try another
      if (error) throw error;

      if (insert.kind === 'text') {
        return NextResponse.json({ code, expires_at, sender_token: senderToken }, { status: 201 });
      }

      const { data: upload, error: uploadError } = await supabase.storage
        .from(STORAGE_BUCKET)
        .createSignedUploadUrl(insert.storage_path);
      if (uploadError || !upload) {
        await supabase.from('transfers').delete().eq('code', code);
        throw uploadError ?? new Error('No signed upload URL returned');
      }

      return NextResponse.json(
        {
          code,
          expires_at,
          sender_token: senderToken,
          upload: { path: upload.path, token: upload.token },
        },
        { status: 201 }
      );
    }

    return errorResponse(500, 'GENERATION_FAILED', 'Failed to generate a unique transfer code');
  } catch (error) {
    console.error('Error creating transfer:', error);
    return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }
}
