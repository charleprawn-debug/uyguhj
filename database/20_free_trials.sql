-- Free offers the admin creates and switches on or off. Each offer can be
-- activated once per account and once per phone.
-- Apply after 19_profile_transfer_and_retention.sql. Safe to run more than once.

-- Every offer owns a hidden, zero-price plan so the existing profile limit and
-- expiry rules apply to it unchanged. The plan stays inactive, so it can never
-- be listed or bought through the normal purchase path.
CREATE TABLE IF NOT EXISTS public.free_trial_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID NOT NULL UNIQUE REFERENCES public.subscription_plans(id) ON DELETE RESTRICT,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  duration_hours INTEGER NOT NULL CHECK (duration_hours BETWEEN 1 AND 8760),
  profile_limit INTEGER NOT NULL CHECK (profile_limit BETWEEN 1 AND 10000),
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Kept even if the account is deleted, so the phone stays used.
CREATE TABLE IF NOT EXISTS public.free_trial_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id UUID NOT NULL REFERENCES public.free_trial_offers(id) ON DELETE RESTRICT,
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  subscription_id UUID REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (offer_id, user_id)
);

-- One row per phone identifier; the primary key is what stops a second claim.
CREATE TABLE IF NOT EXISTS public.free_trial_devices (
  offer_id UUID NOT NULL REFERENCES public.free_trial_offers(id) ON DELETE CASCADE,
  device_hash CHAR(64) NOT NULL,
  claim_id UUID NOT NULL REFERENCES public.free_trial_claims(id) ON DELETE CASCADE,
  PRIMARY KEY (offer_id, device_hash)
);
CREATE INDEX IF NOT EXISTS idx_free_trial_claims_user ON public.free_trial_claims(user_id);

ALTER TABLE public.free_trial_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.free_trial_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.free_trial_devices ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.keep_trial_plan_hidden()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.free_trial_offers WHERE plan_id = NEW.id) THEN
    NEW.is_active := FALSE;
    NEW.price := 0;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS subscription_plans_keep_trial_hidden ON public.subscription_plans;
CREATE TRIGGER subscription_plans_keep_trial_hidden
BEFORE UPDATE ON public.subscription_plans
FOR EACH ROW EXECUTE FUNCTION public.keep_trial_plan_hidden();

-- Creates or edits an offer together with its hidden plan (p_offer_id NULL = new).
-- Edits apply to future claims; a changed profile limit also applies to running ones.
CREATE OR REPLACE FUNCTION public.save_free_trial_offer(
  p_offer_id UUID, p_name TEXT, p_description TEXT, p_hours INTEGER, p_profile_limit INTEGER, p_enabled BOOLEAN
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  plan UUID;
  offer UUID;
BEGIN
  IF p_offer_id IS NULL THEN
    INSERT INTO public.subscription_plans(name, description, price, duration_days, profile_limit, is_active)
      VALUES (p_name, p_description, 0, GREATEST(1, CEIL(p_hours / 24.0)::INTEGER), p_profile_limit, FALSE)
      RETURNING id INTO plan;
    INSERT INTO public.free_trial_offers(plan_id, name, description, duration_hours, profile_limit, is_enabled)
      VALUES (plan, p_name, p_description, p_hours, p_profile_limit, p_enabled)
      RETURNING id INTO offer;
    RETURN offer;
  END IF;
  UPDATE public.free_trial_offers SET name = p_name, description = p_description, duration_hours = p_hours,
      profile_limit = p_profile_limit, is_enabled = p_enabled, updated_at = NOW()
    WHERE id = p_offer_id RETURNING plan_id INTO plan;
  IF plan IS NULL THEN RETURN NULL; END IF;
  UPDATE public.subscription_plans SET name = p_name, description = p_description,
      duration_days = GREATEST(1, CEIL(p_hours / 24.0)::INTEGER), profile_limit = p_profile_limit, updated_at = NOW()
    WHERE id = plan;
  RETURN p_offer_id;
END; $$;

-- Only offers that were never used can be removed; used ones are switched off.
CREATE OR REPLACE FUNCTION public.delete_free_trial_offer(p_offer_id UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE plan UUID;
BEGIN
  SELECT plan_id INTO plan FROM public.free_trial_offers WHERE id = p_offer_id FOR UPDATE;
  IF plan IS NULL THEN RETURN 'NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.free_trial_claims WHERE offer_id = p_offer_id) THEN RETURN 'HAS_CLAIMS'; END IF;
  DELETE FROM public.free_trial_offers WHERE id = p_offer_id;
  DELETE FROM public.subscription_plans WHERE id = plan;
  RETURN 'DELETED';
END; $$;

-- What one account on one phone may still activate.
CREATE OR REPLACE FUNCTION public.available_free_trials(p_user_id UUID, p_devices TEXT[])
RETURNS TABLE(id UUID, name VARCHAR, description VARCHAR, duration_hours INTEGER, profile_limit INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.name, o.description, o.duration_hours, o.profile_limit
  FROM public.free_trial_offers o
  WHERE o.is_enabled
    AND NOT EXISTS (SELECT 1 FROM public.free_trial_claims c WHERE c.offer_id = o.id AND c.user_id = p_user_id)
    AND NOT EXISTS (SELECT 1 FROM public.free_trial_devices d WHERE d.offer_id = o.id AND d.device_hash = ANY(p_devices))
    -- A free offer never replaces a running package, nor revives more files than it covers.
    AND NOT EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.user_id = p_user_id
                    AND s.subscription_plan_id IS NOT NULL AND s.status = 'active' AND s.expires_at > NOW())
    AND (SELECT COUNT(*) FROM public.browser_profiles bp WHERE bp.user_id = p_user_id AND bp.deleted_at IS NULL) <= o.profile_limit
  ORDER BY o.created_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.claim_free_trial(p_user_id UUID, p_offer_id UUID, p_devices TEXT[])
RETURNS TABLE(success BOOLEAN, message TEXT, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  offer public.free_trial_offers;
  until_at TIMESTAMPTZ;
  sub_id UUID;
  claim UUID;
BEGIN
  IF COALESCE(array_length(p_devices, 1), 0) = 0 THEN
    RETURN QUERY SELECT FALSE, 'DEVICE_REQUIRED'::TEXT, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  -- Same row lock as plan purchases, so the two cannot interleave.
  PERFORM 1 FROM public.users u WHERE u.id = p_user_id AND COALESCE(u.status, 'active') = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'ACCOUNT_UNAVAILABLE'::TEXT, NULL::TIMESTAMPTZ; RETURN; END IF;
  SELECT * INTO offer FROM public.free_trial_offers o WHERE o.id = p_offer_id AND o.is_enabled;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'OFFER_UNAVAILABLE'::TEXT, NULL::TIMESTAMPTZ; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.free_trial_claims c WHERE c.offer_id = offer.id AND c.user_id = p_user_id) THEN
    RETURN QUERY SELECT FALSE, 'ALREADY_CLAIMED'::TEXT, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.user_id = p_user_id
             AND s.subscription_plan_id IS NOT NULL AND s.status = 'active' AND s.expires_at > NOW()) THEN
    RETURN QUERY SELECT FALSE, 'HAS_ACTIVE_PLAN'::TEXT, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF (SELECT COUNT(*) FROM public.browser_profiles bp WHERE bp.user_id = p_user_id AND bp.deleted_at IS NULL) > offer.profile_limit THEN
    RETURN QUERY SELECT FALSE, 'TOO_MANY_PROFILES'::TEXT, NULL::TIMESTAMPTZ; RETURN;
  END IF;

  until_at := NOW() + make_interval(hours => offer.duration_hours);
  -- The block is a savepoint: if the phone was already used, nothing is kept.
  BEGIN
    INSERT INTO public.subscriptions(user_id, product_id, subscription_plan_id, status, duration_type, started_at, expires_at, auto_renew, will_renew)
      VALUES (p_user_id, NULL, offer.plan_id, 'active', 'custom', NOW(), until_at, FALSE, FALSE)
      RETURNING id INTO sub_id;
    INSERT INTO public.free_trial_claims(offer_id, user_id, subscription_id, expires_at)
      VALUES (offer.id, p_user_id, sub_id, until_at) RETURNING id INTO claim;
    INSERT INTO public.free_trial_devices(offer_id, device_hash, claim_id)
      SELECT offer.id, d, claim FROM (SELECT DISTINCT unnest(p_devices) AS d) x;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT FALSE, 'DEVICE_USED'::TEXT, NULL::TIMESTAMPTZ; RETURN;
  END;
  RETURN QUERY SELECT TRUE, 'ACTIVATED'::TEXT, until_at;
END; $$;

-- A claim "converted" when the account later bought a paid package.
CREATE OR REPLACE FUNCTION public.free_trial_stats()
RETURNS TABLE(id UUID, name VARCHAR, description VARCHAR, duration_hours INTEGER, profile_limit INTEGER,
              is_enabled BOOLEAN, created_at TIMESTAMPTZ, claims BIGINT, running BIGINT,
              last_day BIGINT, last_week BIGINT, converted BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.name, o.description, o.duration_hours, o.profile_limit, o.is_enabled, o.created_at,
    COUNT(c.id),
    COUNT(c.id) FILTER (WHERE s.status = 'active' AND s.expires_at > NOW()),
    COUNT(c.id) FILTER (WHERE c.claimed_at > NOW() - INTERVAL '1 day'),
    COUNT(c.id) FILTER (WHERE c.claimed_at > NOW() - INTERVAL '7 days'),
    COUNT(c.id) FILTER (WHERE EXISTS (
      SELECT 1 FROM public.subscriptions p JOIN public.subscription_plans sp ON sp.id = p.subscription_plan_id
      WHERE p.user_id = c.user_id AND sp.price > 0 AND p.created_at > c.claimed_at))
  FROM public.free_trial_offers o
  LEFT JOIN public.free_trial_claims c ON c.offer_id = o.id
  LEFT JOIN public.subscriptions s ON s.id = c.subscription_id
  GROUP BY o.id
  ORDER BY o.created_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.free_trial_claimants(p_offer_id UUID, p_limit INTEGER, p_offset INTEGER)
RETURNS TABLE(user_id UUID, email VARCHAR, full_name VARCHAR, claimed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
              running BOOLEAN, profiles BIGINT, converted BOOLEAN, total BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.user_id, u.email::VARCHAR, u.full_name::VARCHAR, c.claimed_at, c.expires_at,
    COALESCE(s.status = 'active' AND s.expires_at > NOW(), FALSE),
    (SELECT COUNT(*) FROM public.browser_profiles bp WHERE bp.user_id = c.user_id AND bp.deleted_at IS NULL),
    EXISTS (SELECT 1 FROM public.subscriptions p JOIN public.subscription_plans sp ON sp.id = p.subscription_plan_id
            WHERE p.user_id = c.user_id AND sp.price > 0 AND p.created_at > c.claimed_at),
    COUNT(*) OVER ()
  FROM public.free_trial_claims c
  LEFT JOIN public.users u ON u.id = c.user_id
  LEFT JOIN public.subscriptions s ON s.id = c.subscription_id
  WHERE c.offer_id = p_offer_id
  ORDER BY c.claimed_at DESC
  LIMIT p_limit OFFSET p_offset;
$$;

DO $$
DECLARE fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('keep_trial_plan_hidden', 'save_free_trial_offer', 'delete_free_trial_offer',
                        'available_free_trials', 'claim_free_trial', 'free_trial_stats', 'free_trial_claimants')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.signature);
  END LOOP;
END $$;
