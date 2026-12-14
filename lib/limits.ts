// Limits and settings shared by the browser and the server.

export const MAX_CONTENT_LENGTH = 50_000;
export const EXPIRY_MINUTES = 10;

export const STORAGE_BUCKET = 'transfers';
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // keep in step with the bucket's file_size_limit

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
