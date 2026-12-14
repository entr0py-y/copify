-- Copify migration 003: small document ("file") transfers such as PDF or STL.
-- Run this in the Supabase SQL Editor AFTER migration-002. Safe to run more than once.
-- The app version that was live before this migration keeps working after it.

-- 1. Allow the new kind and store the original file name.
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS file_name TEXT;
ALTER TABLE public.transfers DROP CONSTRAINT IF EXISTS transfers_kind_check;
ALTER TABLE public.transfers
  ADD CONSTRAINT transfers_kind_check CHECK (kind IN ('text', 'image', 'file'));

-- 2. claim_transfer also returns the file name. The return type changes, so
--    the function is dropped and created again.
DROP FUNCTION IF EXISTS public.claim_transfer(TEXT);

CREATE FUNCTION public.claim_transfer(p_code TEXT)
RETURNS TABLE (kind TEXT, content TEXT, storage_path TEXT, mime_type TEXT, file_name TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH target AS (
    SELECT t.id, t.kind, t.content, t.storage_path, t.mime_type, t.file_name
    FROM public.transfers t
    WHERE t.code = p_code
      AND t.consumed_at IS NULL
      AND t.ready
      AND t.expires_at > now()
    FOR UPDATE
  )
  UPDATE public.transfers t
  SET consumed_at = now(), content = NULL
  FROM target
  WHERE t.id = target.id
  RETURNING target.kind, target.content, target.storage_path, target.mime_type, target.file_name;
$$;

REVOKE ALL ON FUNCTION public.claim_transfer(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_transfer(TEXT) TO service_role;

-- 3. Documents are stored as opaque binary files, so the bucket accepts that type too.
UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
  'application/octet-stream'
]
WHERE id = 'transfers';
