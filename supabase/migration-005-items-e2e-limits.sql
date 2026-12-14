-- Copify migration 005: several items per code, end-to-end encryption,
-- receipts for instant deletion, and rate limits stored in the database.
-- Run this in the Supabase SQL Editor AFTER migration-004. Safe to run more than once.
-- Run it BEFORE deploying the app version that needs it.

-- 1. New columns.
--    items: [{ "path", "mime_type", "file_name", "size_bytes" }] for image and file transfers.
--    encrypted / key_hash: content is encrypted in the browser; key_hash is the
--      SHA-256 of the key, so the server can check a receiver has the key
--      without ever seeing it.
--    receipt_hash: lets the receiver confirm it has downloaded everything, so
--      the files are deleted straight away.
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS items JSONB;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS encrypted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS key_hash TEXT;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS receipt_hash TEXT;

-- 2. claim_transfer now also takes the key hash. An encrypted transfer is only
--    claimed (and used up) when the hash matches, so someone with only the
--    code can't use it up. p_key_hash has a default, so callers that pass
--    only p_code keep working.
DROP FUNCTION IF EXISTS public.claim_transfer(TEXT);
DROP FUNCTION IF EXISTS public.claim_transfer(TEXT, TEXT);

CREATE FUNCTION public.claim_transfer(p_code TEXT, p_key_hash TEXT DEFAULT NULL)
RETURNS TABLE (
  id UUID,
  kind TEXT,
  content TEXT,
  storage_path TEXT,
  mime_type TEXT,
  file_name TEXT,
  items JSONB,
  encrypted BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH target AS (
    SELECT t.id, t.kind, t.content, t.storage_path, t.mime_type, t.file_name, t.items, t.encrypted
    FROM public.transfers t
    WHERE t.code = p_code
      AND t.consumed_at IS NULL
      AND t.ready
      AND t.expires_at > now()
      AND (NOT t.encrypted OR t.key_hash = p_key_hash)
    FOR UPDATE
  )
  UPDATE public.transfers t
  SET consumed_at = now(), content = NULL
  FROM target
  WHERE t.id = target.id
  RETURNING target.id, target.kind, target.content, target.storage_path, target.mime_type,
            target.file_name, target.items, target.encrypted;
$$;

REVOKE ALL ON FUNCTION public.claim_transfer(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_transfer(TEXT, TEXT) TO service_role;

-- 3. Rate limits and the guessing guard, shared by every server instance and
--    kept across restarts.
CREATE TABLE IF NOT EXISTS public.rate_counters (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE public.rate_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_counters FROM anon, authenticated;

-- Counts one hit for p_key in a fixed window and says whether it is allowed.
CREATE OR REPLACE FUNCTION public.hit_rate_limit(p_key TEXT, p_limit INTEGER, p_window_seconds INTEGER)
RETURNS TABLE (allowed BOOLEAN, hits INTEGER, retry_after INTEGER)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.rate_counters AS c (key, count, reset_at)
  VALUES (p_key, 1, now() + make_interval(secs => p_window_seconds))
  ON CONFLICT (key) DO UPDATE SET
    count = CASE WHEN c.reset_at <= now() THEN 1 ELSE c.count + 1 END,
    reset_at = CASE WHEN c.reset_at <= now()
      THEN now() + make_interval(secs => p_window_seconds) ELSE c.reset_at END
  RETURNING c.count <= p_limit,
            c.count,
            greatest(0, ceil(extract(epoch FROM c.reset_at - now())))::INTEGER;
$$;

REVOKE ALL ON FUNCTION public.hit_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hit_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;
