-- Copify migration 002: lock down the transfers table and add image transfers.
-- Run this in the Supabase SQL Editor AFTER migration.sql. Safe to run more than once.
--
-- After this migration the browser can no longer read or change the table directly.
-- All access goes through the Next.js API, which uses the server-only
-- SUPABASE_SERVICE_ROLE_KEY.

-- 1. Remove the public policies that let anyone read and edit every transfer.
DROP POLICY IF EXISTS "Allow public insert" ON public.transfers;
DROP POLICY IF EXISTS "Allow public select" ON public.transfers;
DROP POLICY IF EXISTS "Allow public update" ON public.transfers;

ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transfers FROM anon, authenticated;

-- 2. Stop broadcasting table changes (they included the transfer content).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'transfers'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.transfers;
  END IF;
END $$;

ALTER TABLE public.transfers REPLICA IDENTITY DEFAULT;

-- 3. New columns for image transfers and sender status checks.
ALTER TABLE public.transfers ALTER COLUMN content DROP NOT NULL;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'text';
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS storage_path TEXT;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS mime_type TEXT;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS size_bytes INTEGER;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS ready BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS sender_token_hash TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfers_kind_check') THEN
    ALTER TABLE public.transfers
      ADD CONSTRAINT transfers_kind_check CHECK (kind IN ('text', 'image'));
  END IF;
END $$;

-- 4. Claim a transfer in one atomic step: it succeeds at most once per code.
--    The text is cleared from the row as it is handed out.
CREATE OR REPLACE FUNCTION public.claim_transfer(p_code TEXT)
RETURNS TABLE (kind TEXT, content TEXT, storage_path TEXT, mime_type TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH target AS (
    SELECT t.id, t.kind, t.content, t.storage_path, t.mime_type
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
  RETURNING target.kind, target.content, target.storage_path, target.mime_type;
$$;

REVOKE ALL ON FUNCTION public.claim_transfer(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_transfer(TEXT) TO service_role;

-- 5. Private storage bucket for images: 10 MB limit, raster image types only.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'transfers',
  'transfers',
  false,
  10485760,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
-- No storage policies are added: browsers can only upload through one-time
-- signed upload links issued by the API, and cannot list or download files.
