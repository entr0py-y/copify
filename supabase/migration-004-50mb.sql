-- Copify migration 004: raise the upload limit for images and files to 50 MB
-- (the most Supabase's free plan allows per file). Keep in step with
-- MAX_UPLOAD_MB in lib/limits.ts. Safe to run more than once.
UPDATE storage.buckets
SET file_size_limit = 52428800 -- 50 MB
WHERE id = 'transfers';
