// Limits and settings shared by the browser and the server.

export const MAX_CONTENT_LENGTH = 50_000;
// Encrypted text travels as base64 of UTF-8 bytes plus a nonce and tag, so it
// can be up to about 5.4x longer than the text itself.
export const MAX_ENCRYPTED_CONTENT_LENGTH = 300_000;

// How long a code stays usable. The sender picks one of these.
export const EXPIRY_OPTIONS = [1, 10, 60] as const;
export type ExpiryMinutes = (typeof EXPIRY_OPTIONS)[number];
export const EXPIRY_MINUTES: ExpiryMinutes = 10; // default
export function isExpiryOption(n: unknown): n is ExpiryMinutes {
  return (EXPIRY_OPTIONS as readonly unknown[]).includes(n);
}

// Files: the code is only shown once the upload is done, and its timer starts
// then. Until that point the transfer has this long to finish uploading.
export const UPLOAD_WINDOW_MINUTES = 30;

/** The expiry the sender chose, from a file transfer's creation and upload deadline. */
export function chosenExpiry(createdAt: Date, uploadDeadline: Date): ExpiryMinutes {
  const minutes = (uploadDeadline.getTime() - createdAt.getTime()) / 60_000 - UPLOAD_WINDOW_MINUTES;
  return EXPIRY_OPTIONS.reduce((best, option) =>
    Math.abs(option - minutes) < Math.abs(best - minutes) ? option : best
  );
}

// Several images or files can travel under one code.
export const MAX_ITEMS = 10;
// Bytes that encryption adds to each part (12-byte nonce + 16-byte tag).
export const E2E_OVERHEAD_BYTES = 28;

export const STORAGE_BUCKET = 'transfers';
// Most one code can carry, all items together.
export const MAX_UPLOAD_MB = 200;
export const MAX_UPLOAD_LABEL = `${MAX_UPLOAD_MB} MB`;
export const MAX_TOTAL_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

// Supabase's free plan stores files of at most 50 MB (the bucket's
// file_size_limit, supabase/migration-004-50mb.sql). Bigger files are split
// into parts in the browser and joined again on the receiving device.
export const MAX_PART_BYTES = 50 * 1024 * 1024;
// The browser splits at a much smaller size: several parts going up or down
// at once are about 1.5x faster than one big one.
export const PART_BYTES = 8 * 1024 * 1024;
// Parts uploaded or downloaded at the same time.
export const PARALLEL_PARTS = 4;
export const MAX_PARTS = Math.ceil(MAX_TOTAL_BYTES / PART_BYTES) + MAX_ITEMS;

export const MAX_IMAGE_BYTES = MAX_TOTAL_BYTES;

export const ALLOWED_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
] as const;

export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];

export function isAllowedImageType(type: string): type is AllowedImageType {
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(type);
}

export const IMAGE_EXTENSIONS: Record<AllowedImageType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

// Videos travel in the same "Media" transfers as images, sent untouched.
export const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp'] as const;

export const ALLOWED_MEDIA_TYPES = [...ALLOWED_IMAGE_TYPES, ...ALLOWED_VIDEO_TYPES] as const;
export type AllowedMediaType = (typeof ALLOWED_MEDIA_TYPES)[number];

export function isAllowedMediaType(type: string): type is AllowedMediaType {
  return (ALLOWED_MEDIA_TYPES as readonly string[]).includes(type);
}

export function isVideoType(type: string): boolean {
  return type.startsWith('video/');
}

export const MEDIA_EXTENSIONS: Record<AllowedMediaType, string> = {
  ...IMAGE_EXTENSIONS,
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
};

// "File" transfers take any type of file. They are stored and served as
// opaque bytes and only ever downloaded, never opened in the page.
export const FILE_STORAGE_TYPE = 'application/octet-stream';

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The extension used in the storage path: the file's own if it's plain, otherwise "bin". */
export function storageExtension(name: string): string {
  const ext = fileExtension(name);
  return /^[a-z0-9]{1,16}$/.test(ext) ? ext : 'bin';
}

/** A safe display and download name: no paths, control characters or quotes, at most 120 characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim();
  if (cleaned.length <= 120) return cleaned;
  const ext = fileExtension(cleaned);
  if (!ext || ext.length > 16) return cleaned.slice(0, 120);
  return `${cleaned.slice(0, 120 - ext.length - 1)}.${ext}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Sizes of the parts a file of `size` bytes is uploaded in (before encryption). */
export function partSizes(size: number): number[] {
  const sizes: number[] = [];
  for (let left = size; left > 0; left -= PART_BYTES) sizes.push(Math.min(PART_BYTES, left));
  return sizes;
}
