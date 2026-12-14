-- Copify migration 006: let the storage bucket take videos (MP4, MOV, WebM, 3GP)
-- in Media transfers. Keep in step with ALLOWED_MEDIA_TYPES in lib/limits.ts.
-- Safe to run more than once.
UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
  'video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp',
  'application/octet-stream'
]
WHERE id = 'transfers';
