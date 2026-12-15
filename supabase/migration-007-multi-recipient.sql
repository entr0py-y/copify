-- Copify migration 007: a transfer can be set to many receivers. Run this in
-- the Supabase SQL Editor AFTER migration-005 (and 006). Safe to run more than once.
-- Run it BEFORE deploying the app version that needs it.

-- 1. multi_use: when true, anyone with the code can receive the transfer until it
--    expires. Such a transfer is not used up by a claim, and its files are kept
--    until expiry instead of being deleted on the first receipt.
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS multi_use BOOLEAN NOT NULL DEFAULT false;

-- 2. claim_transfer returns multi_use too, and only uses up single-receiver transfers.
--    The signature is unchanged (code and key hash), so callers keep working.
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
  encrypted BOOLEAN,
  multi_use BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH target AS (
    SELECT t.id, t.kind, t.content, t.storage_path, t.mime_type, t.file_name, t.items, t.encrypted, t.multi_use
    FROM public.transfers t
    WHERE t.code = p_code
      AND t.consumed_at IS NULL
      AND t.ready
      AND t.expires_at > now()
      AND (NOT t.encrypted OR t.key_hash = p_key_hash)
    FOR UPDATE
  ),
  used AS (
    UPDATE public.transfers t
    SET consumed_at = now(), content = NULL
    FROM target
    WHERE t.id = target.id AND NOT target.multi_use
    RETURNING t.id
  )
  SELECT target.id, target.kind, target.content, target.storage_path, target.mime_type,
         target.file_name, target.items, target.encrypted, target.multi_use
  FROM target;
$$;

REVOKE ALL ON FUNCTION public.claim_transfer(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_transfer(TEXT, TEXT) TO service_role;
