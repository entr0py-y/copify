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

// Several images or files can travel under one code.
export const MAX_ITEMS = 10;
// Bytes that encryption adds to each item (12-byte nonce + 16-byte tag).
export const E2E_OVERHEAD_BYTES = 28;

export const STORAGE_BUCKET = 'transfers';
// Largest image, video or file upload. Keep in step with the storage bucket's
// file_size_limit (supabase/migration-004-50mb.sql). Supabase's free plan allows up to 50 MB.
export const MAX_UPLOAD_MB = 50;
export const MAX_UPLOAD_LABEL = `${MAX_UPLOAD_MB} MB`;

export const MAX_IMAGE_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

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

// Small documents ("File" transfers). They are stored and served as opaque
// downloads, never displayed in the page.
export const MAX_FILE_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
export const FILE_STORAGE_TYPE = 'application/octet-stream';
export const FILE_EXTENSIONS = [
  'pdf', 'stl', 'obj', '3mf', 'step', 'stp', 'gcode',
  'txt', 'md', 'csv', 'json', 'rtf', 'epub',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'zip',
] as const;
export const FILE_ACCEPT = FILE_EXTENSIONS.map((e) => `.${e}`).join(',');

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isAllowedFileName(name: string): boolean {
  return (FILE_EXTENSIONS as readonly string[]).includes(fileExtension(name));
}

/** A safe display and download name: no paths, control characters or quotes, at most 120 characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim();
  if (cleaned.length <= 120) return cleaned;
  const ext = fileExtension(cleaned);
  return `${cleaned.slice(0, 120 - ext.length - 1)}.${ext}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** All items of one transfer together. Same as the per-file cap. */
export const MAX_TOTAL_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
