-- Plans define how many active browser profiles an account may keep.
ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS profile_limit INTEGER NOT NULL DEFAULT 1 CHECK (profile_limit > 0);

CREATE INDEX IF NOT EXISTS idx_browser_profiles_user_active_quota
  ON public.browser_profiles(user_id) WHERE deleted_at IS NULL;

-- Lock the user row so concurrent profile creates and plan purchases serialize.
CREATE OR REPLACE FUNCTION public.enforce_browser_profile_subscription_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  allowed_count INTEGER;
  used_count INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM public.users WHERE id = NEW.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVE_SUBSCRIPTION_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  -- Upserts run their INSERT trigger before PostgreSQL resolves ON CONFLICT.
  -- Existing profiles remain editable even after expiry; a new ID or a
  -- resurrection must have a current package and available quota.
  IF EXISTS (
    SELECT 1 FROM public.browser_profiles bp
    WHERE bp.user_id = NEW.user_id
      AND bp.profile_id = NEW.profile_id
      AND bp.deleted_at IS NULL
  ) THEN
    RETURN NEW;
  END IF;

  SELECT sp.profile_limit INTO allowed_count
  FROM public.subscriptions s
  JOIN public.subscription_plans sp ON sp.id = s.subscription_plan_id
  WHERE s.user_id = NEW.user_id
    AND s.status = 'active'
    AND s.expires_at > NOW()
  ORDER BY s.started_at DESC, s.created_at DESC
  LIMIT 1;

  IF allowed_count IS NULL THEN
    RAISE EXCEPTION 'ACTIVE_SUBSCRIPTION_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*)::INTEGER INTO used_count
  FROM public.browser_profiles bp
  WHERE bp.user_id = NEW.user_id
    AND bp.deleted_at IS NULL
    AND bp.profile_id <> NEW.profile_id;

  IF used_count >= allowed_count THEN
    RAISE EXCEPTION 'PROFILE_LIMIT_REACHED:%', allowed_count USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS browser_profiles_subscription_quota ON public.browser_profiles;
CREATE TRIGGER browser_profiles_subscription_quota
BEFORE INSERT OR UPDATE OF deleted_at ON public.browser_profiles
FOR EACH ROW EXECUTE FUNCTION public.enforce_browser_profile_subscription_limit();

-- A plan purchase is atomic: validate entitlement and profile count, lock balance,
-- replace the previous active package, debit the wallet and create the new term.
CREATE OR REPLACE FUNCTION public.purchase_subscription_plan(p_user_id UUID, p_plan_id UUID)
RETURNS TABLE(success BOOLEAN, message TEXT, subscription_id UUID, new_balance NUMERIC)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  plan public.subscription_plans;
  wallet public.wallets;
  sub_id UUID;
  active_profiles INTEGER;
BEGIN
  PERFORM 1 FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'User not found'::TEXT, NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  SELECT * INTO plan FROM public.subscription_plans WHERE id = p_plan_id AND is_active = TRUE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'Subscription plan not found'::TEXT, NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  SELECT COUNT(*)::INTEGER INTO active_profiles
  FROM public.browser_profiles WHERE user_id = p_user_id AND deleted_at IS NULL;
  IF active_profiles > plan.profile_limit THEN
    RETURN QUERY SELECT FALSE, 'Delete profiles until your active count fits the selected plan'::TEXT, NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  INSERT INTO public.wallets(user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO wallet FROM public.wallets WHERE user_id = p_user_id FOR UPDATE;
  IF wallet.balance < plan.price THEN
    RETURN QUERY SELECT FALSE, 'Insufficient wallet balance'::TEXT, NULL::UUID, wallet.balance;
    RETURN;
  END IF;

  UPDATE public.subscriptions
  SET status = 'cancelled', will_renew = FALSE, auto_renew = FALSE, updated_at = NOW()
  WHERE user_id = p_user_id AND subscription_plan_id IS NOT NULL
    AND status = 'active' AND expires_at > NOW();

  INSERT INTO public.subscriptions(user_id, product_id, subscription_plan_id, status, duration_type, started_at, expires_at, auto_renew, will_renew)
  VALUES (p_user_id, NULL, p_plan_id, 'active', 'custom', NOW(), NOW() + make_interval(days => plan.duration_days), FALSE, FALSE)
  RETURNING id INTO sub_id;

  UPDATE public.wallets SET balance = balance - plan.price, updated_at = NOW()
  WHERE id = wallet.id RETURNING balance INTO wallet.balance;
  INSERT INTO public.wallet_transactions(user_id, amount, balance_after, transaction_type, description, reference_id)
  VALUES (p_user_id, -plan.price, wallet.balance, 'plan_purchase', 'Subscription plan purchase', sub_id);

  RETURN QUERY SELECT TRUE, 'Subscription plan activated'::TEXT, sub_id, wallet.balance;
END;
$$;
