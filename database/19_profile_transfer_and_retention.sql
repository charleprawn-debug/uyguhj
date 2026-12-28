-- 1) Profile sharing: a user moves a browser profile to another account.
-- 2) Retention: when the package ends, profiles are suspended for 30 days and
--    then permanently erased unless the user subscribes again.
-- Apply after 18_referrals.sql. Safe to run more than once.

-- Accounts that had already expired before this migration get the full 30 days
-- counted from the moment it was first applied.
CREATE TABLE IF NOT EXISTS public.profile_retention (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.profile_retention(id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

-- Public key used by senders; the private key is encrypted on the device with
-- the owner's sync key, so the server cannot read it.
CREATE TABLE IF NOT EXISTS public.user_transfer_keys (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  private_key_encrypted TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.profile_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id VARCHAR(128) NOT NULL,
  profile_name VARCHAR(255) NOT NULL DEFAULT '',
  from_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  to_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  -- One-time key, encrypted for the recipient; erased once claimed.
  wrapped_key TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending_claim' CHECK (status IN ('pending_claim','claimed','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_profile_transfers_to ON public.profile_transfers(to_user_id, status);
CREATE INDEX IF NOT EXISTS idx_profile_transfers_from ON public.profile_transfers(from_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_profile_transfers_pending
  ON public.profile_transfers(to_user_id, profile_id) WHERE status = 'pending_claim';

-- Server-only tables: row level security with no policies.
ALTER TABLE public.profile_retention ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_transfer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_transfers ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.profile_access(p_user_id UUID)
RETURNS TABLE(suspended BOOLEAN, delete_at TIMESTAMPTZ, active_until TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  until_at TIMESTAMPTZ;
  lapsed_at TIMESTAMPTZ;
  retention_start TIMESTAMPTZ;
BEGIN
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.role = 'admin') THEN
    RETURN QUERY SELECT FALSE, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  SELECT MAX(s.expires_at) INTO until_at FROM public.subscriptions s
    WHERE s.user_id = p_user_id AND s.subscription_plan_id IS NOT NULL
      AND s.status = 'active' AND s.expires_at > NOW();
  IF until_at IS NOT NULL THEN
    RETURN QUERY SELECT FALSE, NULL::TIMESTAMPTZ, until_at; RETURN;
  END IF;
  SELECT MAX(CASE WHEN s.status = 'cancelled' THEN LEAST(s.expires_at, s.updated_at, NOW())
                  ELSE LEAST(s.expires_at, NOW()) END)
    INTO lapsed_at FROM public.subscriptions s
    WHERE s.user_id = p_user_id AND s.subscription_plan_id IS NOT NULL;
  SELECT r.started_at INTO retention_start FROM public.profile_retention r;
  RETURN QUERY SELECT TRUE,
    GREATEST(COALESCE(lapsed_at, retention_start), retention_start) + INTERVAL '30 days',
    NULL::TIMESTAMPTZ;
END; $$;

-- Turns a profile into an empty tombstone and drops its archives.
CREATE OR REPLACE FUNCTION public.erase_browser_profile(p_user_id UUID, p_profile_id TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.browser_profile_states WHERE user_id = p_user_id AND profile_id = p_profile_id;
  UPDATE public.browser_profiles SET
    name = '', group_name = '', notes = '', tags = '[]'::jsonb, proxy_id = 'manual', protocol = 'direct',
    host = '', port = 0, username_encrypted = '', password_encrypted = '',
    language_mode = 'auto', language = '', time_zone_mode = 'auto', time_zone = '',
    location_mode = 'auto', latitude = '', longitude = '',
    detected_country = '', detected_city = '', detected_ip = '', detected_country_code = '',
    detected_locale = '', detected_time_zone = '', detected_latitude = '', detected_longitude = '',
    fingerprint = '{}'::jsonb, library_json = '{}'::jsonb, sync_version = sync_version + 1,
    state_sha256 = '', state_size_bytes = 0, state_cookie_count = 0, state_synced_at = NULL,
    last_opened_at = NULL, last_device_name = '', deleted_at = NOW(), updated_at = NOW()
  WHERE user_id = p_user_id AND profile_id = p_profile_id;
  UPDATE public.profile_transfers SET status = 'cancelled', wrapped_key = ''
    WHERE to_user_id = p_user_id AND profile_id = p_profile_id AND status = 'pending_claim';
END; $$;

-- Erases the profiles of accounts whose 30 days are over (one account or all).
CREATE OR REPLACE FUNCTION public.purge_expired_profiles(p_user_id UUID DEFAULT NULL)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  owner UUID;
  item RECORD;
  state RECORD;
  erased INTEGER := 0;
BEGIN
  FOR owner IN
    SELECT DISTINCT bp.user_id FROM public.browser_profiles bp
    WHERE bp.deleted_at IS NULL AND (p_user_id IS NULL OR bp.user_id = p_user_id)
    ORDER BY bp.user_id
  LOOP
    SELECT * INTO state FROM public.profile_access(owner);
    CONTINUE WHEN NOT state.suspended OR state.delete_at > NOW();
    -- Purchases lock the same row, so re-check after waiting for them.
    PERFORM 1 FROM public.users WHERE id = owner FOR UPDATE;
    SELECT * INTO state FROM public.profile_access(owner);
    CONTINUE WHEN NOT state.suspended OR state.delete_at > NOW();
    FOR item IN SELECT profile_id FROM public.browser_profiles WHERE user_id = owner AND deleted_at IS NULL LOOP
      PERFORM public.erase_browser_profile(owner, item.profile_id);
      erased := erased + 1;
    END LOOP;
  END LOOP;
  RETURN erased;
END; $$;

-- Moves a profile to another account in one transaction. Secrets arrive already
-- re-encrypted with a one-time key that only the recipient can open.
-- p_states: [{platform, revision, format, payload, checksum, compressed, uncompressed, cookies}]
CREATE OR REPLACE FUNCTION public.transfer_browser_profile(
  p_from UUID, p_to UUID, p_profile_id TEXT, p_sync_version BIGINT,
  p_username TEXT, p_password TEXT, p_library JSONB, p_states JSONB, p_wrapped_key TEXT
)
RETURNS TABLE(success BOOLEAN, message TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  source public.browser_profiles;
  access RECORD;
  allowed INTEGER;
  used INTEGER;
  previous_revision BIGINT;
  previous_version BIGINT;
  new_revision BIGINT;
  android JSONB;
BEGIN
  IF p_from = p_to THEN RETURN QUERY SELECT FALSE, 'SAME_ACCOUNT'::TEXT; RETURN; END IF;
  -- Fixed lock order so two opposite transfers cannot deadlock.
  PERFORM 1 FROM public.users WHERE id IN (p_from, p_to) ORDER BY id FOR UPDATE;

  SELECT * INTO access FROM public.profile_access(p_from);
  IF access.suspended THEN RETURN QUERY SELECT FALSE, 'PROFILES_SUSPENDED'::TEXT; RETURN; END IF;

  SELECT * INTO source FROM public.browser_profiles
    WHERE user_id = p_from AND profile_id = p_profile_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'PROFILE_NOT_FOUND'::TEXT; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.profile_transfers
             WHERE to_user_id = p_from AND profile_id = p_profile_id AND status = 'pending_claim') THEN
    RETURN QUERY SELECT FALSE, 'PROFILE_PENDING_CLAIM'::TEXT; RETURN;
  END IF;

  -- Refuse if another device saved something while the sender was re-encrypting.
  IF source.sync_version <> p_sync_version
     OR (SELECT COUNT(*) FROM public.browser_profile_states WHERE user_id = p_from AND profile_id = p_profile_id)
        <> jsonb_array_length(p_states)
     OR (SELECT COUNT(*) FROM public.browser_profile_states s
           JOIN jsonb_array_elements(p_states) e
             ON e->>'platform' = s.platform AND (e->>'revision')::BIGINT = s.revision
          WHERE s.user_id = p_from AND s.profile_id = p_profile_id) <> jsonb_array_length(p_states) THEN
    RETURN QUERY SELECT FALSE, 'PROFILE_CHANGED'::TEXT; RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_to AND COALESCE(status, 'active') = 'active') THEN
    RETURN QUERY SELECT FALSE, 'RECIPIENT_UNAVAILABLE'::TEXT; RETURN;
  END IF;
  SELECT sp.profile_limit INTO allowed
    FROM public.subscriptions s JOIN public.subscription_plans sp ON sp.id = s.subscription_plan_id
    WHERE s.user_id = p_to AND s.status = 'active' AND s.expires_at > NOW()
    ORDER BY s.started_at DESC, s.created_at DESC LIMIT 1;
  IF allowed IS NULL THEN RETURN QUERY SELECT FALSE, 'RECIPIENT_NO_PLAN'::TEXT; RETURN; END IF;
  SELECT COUNT(*) INTO used FROM public.browser_profiles WHERE user_id = p_to AND deleted_at IS NULL;
  IF used >= allowed THEN RETURN QUERY SELECT FALSE, 'RECIPIENT_FULL'::TEXT; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.browser_profiles
             WHERE user_id = p_to AND profile_id = p_profile_id AND deleted_at IS NULL) THEN
    RETURN QUERY SELECT FALSE, 'RECIPIENT_HAS_PROFILE'::TEXT; RETURN;
  END IF;

  -- A tombstone may remain from an earlier transfer; keep counters increasing.
  SELECT state_revision, sync_version INTO previous_revision, previous_version
    FROM public.browser_profiles WHERE user_id = p_to AND profile_id = p_profile_id;
  DELETE FROM public.browser_profiles WHERE user_id = p_to AND profile_id = p_profile_id;
  UPDATE public.profile_transfers SET status = 'cancelled', wrapped_key = ''
    WHERE to_user_id = p_to AND profile_id = p_profile_id AND status = 'pending_claim';

  SELECT e INTO android FROM jsonb_array_elements(p_states) e WHERE e->>'platform' = 'android';
  new_revision := GREATEST(source.state_revision, COALESCE(previous_revision, 0))
                  + CASE WHEN android IS NULL THEN 0 ELSE 1 END;

  INSERT INTO public.browser_profiles
  SELECT (jsonb_populate_record(NULL::public.browser_profiles, to_jsonb(source) || jsonb_build_object(
    'id', gen_random_uuid(), 'user_id', p_to,
    'username_encrypted', p_username, 'password_encrypted', p_password, 'library_json', p_library,
    'sync_version', GREATEST(source.sync_version, COALESCE(previous_version, 0)) + 1,
    'state_revision', new_revision,
    'state_sha256', COALESCE(android->>'checksum', ''),
    'state_size_bytes', COALESCE((android->>'compressed')::BIGINT, 0),
    'created_at', NOW(), 'updated_at', NOW()))).*;

  INSERT INTO public.browser_profile_states(
    user_id, profile_id, platform, revision, format, checksum_sha256,
    uncompressed_size_bytes, compressed_size_bytes, cookie_count, payload_encrypted, device_name)
  SELECT p_to, p_profile_id, e->>'platform',
    CASE WHEN e->>'platform' = 'android' THEN new_revision ELSE (e->>'revision')::BIGINT + 1 END,
    e->>'format', e->>'checksum', (e->>'uncompressed')::BIGINT, (e->>'compressed')::BIGINT,
    (e->>'cookies')::INTEGER, e->>'payload', ''
  FROM jsonb_array_elements(p_states) e;

  PERFORM public.erase_browser_profile(p_from, p_profile_id);
  INSERT INTO public.profile_transfers(profile_id, profile_name, from_user_id, to_user_id, wrapped_key)
    VALUES (p_profile_id, source.name, p_from, p_to, p_wrapped_key);
  RETURN QUERY SELECT TRUE, 'TRANSFERRED'::TEXT;
END; $$;

-- The recipient replaces the one-time encryption with their own.
CREATE OR REPLACE FUNCTION public.claim_browser_profile(
  p_user_id UUID, p_transfer_id UUID, p_username TEXT, p_password TEXT, p_library JSONB, p_states JSONB
)
RETURNS TABLE(success BOOLEAN, message TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  transfer public.profile_transfers;
  item JSONB;
  next_revision BIGINT;
BEGIN
  PERFORM 1 FROM public.users WHERE id = p_user_id FOR UPDATE;
  SELECT * INTO transfer FROM public.profile_transfers
    WHERE id = p_transfer_id AND to_user_id = p_user_id AND status = 'pending_claim' FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'TRANSFER_NOT_FOUND'::TEXT; RETURN; END IF;
  IF (SELECT COUNT(*) FROM public.browser_profile_states
        WHERE user_id = p_user_id AND profile_id = transfer.profile_id) <> jsonb_array_length(p_states) THEN
    RETURN QUERY SELECT FALSE, 'PROFILE_CHANGED'::TEXT; RETURN;
  END IF;

  UPDATE public.browser_profiles SET username_encrypted = p_username, password_encrypted = p_password,
      library_json = p_library, sync_version = sync_version + 1, updated_at = NOW()
    WHERE user_id = p_user_id AND profile_id = transfer.profile_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'TRANSFER_NOT_FOUND'::TEXT; RETURN; END IF;

  FOR item IN SELECT * FROM jsonb_array_elements(p_states) LOOP
    UPDATE public.browser_profile_states SET revision = revision + 1, format = item->>'format',
        checksum_sha256 = item->>'checksum', compressed_size_bytes = (item->>'compressed')::BIGINT,
        payload_encrypted = item->>'payload', updated_at = NOW()
      WHERE user_id = p_user_id AND profile_id = transfer.profile_id AND platform = item->>'platform'
      RETURNING revision INTO next_revision;
    IF NOT FOUND THEN RAISE EXCEPTION 'STATE_PLATFORM_MISMATCH'; END IF;
    IF item->>'platform' = 'android' THEN
      UPDATE public.browser_profiles SET state_revision = next_revision, state_sha256 = item->>'checksum',
          state_size_bytes = (item->>'compressed')::BIGINT
        WHERE user_id = p_user_id AND profile_id = transfer.profile_id;
    END IF;
  END LOOP;

  UPDATE public.profile_transfers SET status = 'claimed', wrapped_key = '', claimed_at = NOW()
    WHERE id = transfer.id;
  RETURN QUERY SELECT TRUE, 'CLAIMED'::TEXT;
END; $$;

DO $$
DECLARE fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('profile_access', 'erase_browser_profile', 'purge_expired_profiles',
                        'transfer_browser_profile', 'claim_browser_profile')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.signature);
  END LOOP;
END $$;
