-- Referral program: every account gets an invite code; the inviter earns 10% of
-- each verified wallet top-up made by the people who registered with that code.
-- Referral earnings are a separate balance that can only leave the platform
-- through a withdrawal request reviewed by an admin. Safe to run more than once.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS referral_code VARCHAR(16),
  ADD COLUMN IF NOT EXISTS referred_by UUID REFERENCES public.users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON public.users(referral_code);
CREATE INDEX IF NOT EXISTS idx_users_referred_by ON public.users(referred_by);

CREATE OR REPLACE FUNCTION public.generate_referral_code()
RETURNS VARCHAR LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE code VARCHAR(16);
BEGIN
  LOOP
    code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users WHERE referral_code = code);
  END LOOP;
  RETURN code;
END; $$;

-- The inviter is fixed at registration and the code never changes afterwards,
-- even for callers that are allowed to update their own users row.
CREATE OR REPLACE FUNCTION public.guard_user_referral()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.referral_code := public.generate_referral_code();
    IF NEW.referred_by = NEW.id THEN NEW.referred_by := NULL; END IF;
  ELSE
    IF OLD.referral_code IS NOT NULL THEN NEW.referral_code := OLD.referral_code; END IF;
    -- Only clearing is allowed (ON DELETE SET NULL when the inviter is removed).
    IF NEW.referred_by IS NOT NULL THEN NEW.referred_by := OLD.referred_by; END IF;
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS users_referral_guard ON public.users;
CREATE TRIGGER users_referral_guard
BEFORE INSERT OR UPDATE OF referral_code, referred_by ON public.users
FOR EACH ROW EXECUTE FUNCTION public.guard_user_referral();

-- Accounts that existed before this migration get a code too.
DO $$
DECLARE row_id UUID;
BEGIN
  FOR row_id IN SELECT id FROM public.users WHERE referral_code IS NULL LOOP
    UPDATE public.users SET referral_code = public.generate_referral_code() WHERE id = row_id;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS public.referral_accounts (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  total_earned NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_withdrawn NUMERIC(12,2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.referral_earnings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  referred_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  topup_request_id UUID NOT NULL UNIQUE,
  base_amount NUMERIC(12,2) NOT NULL,
  rate NUMERIC(5,4) NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_referral_earnings_referrer ON public.referral_earnings(referrer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.withdrawal_methods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(80) NOT NULL,
  network VARCHAR(30) NOT NULL DEFAULT '',
  instructions VARCHAR(500) NOT NULL DEFAULT '',
  min_amount NUMERIC(12,2) NOT NULL DEFAULT 1 CHECK (min_amount > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.referral_withdrawals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  method_id UUID REFERENCES public.withdrawal_methods(id) ON DELETE SET NULL,
  -- Copied so history stays readable after an admin edits or deletes a method.
  method_name VARCHAR(80) NOT NULL,
  network VARCHAR(30) NOT NULL DEFAULT '',
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  address VARCHAR(200) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  admin_note VARCHAR(1000),
  client_request_id UUID NOT NULL,
  reviewed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, client_request_id)
);
CREATE INDEX IF NOT EXISTS idx_referral_withdrawals_user ON public.referral_withdrawals(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referral_withdrawals_status ON public.referral_withdrawals(status, created_at DESC);

-- Server-only tables: row level security with no policies.
ALTER TABLE public.referral_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_earnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_withdrawals ENABLE ROW LEVEL SECURITY;

-- Fires for every way a top-up becomes verified (automatic, webhook or admin),
-- inside the same transaction that credits the payer's wallet.
CREATE OR REPLACE FUNCTION public.credit_referral_commission()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  inviter UUID;
  commission_rate CONSTANT NUMERIC := 0.10;
  commission NUMERIC(12,2);
BEGIN
  IF NEW.status <> 'verified' OR OLD.status = 'verified' THEN RETURN NEW; END IF;
  SELECT referred_by INTO inviter FROM public.users WHERE id = NEW.user_id;
  commission := trunc(NEW.expected_usd * commission_rate, 2);
  IF inviter IS NULL OR commission <= 0 THEN RETURN NEW; END IF;

  INSERT INTO public.referral_earnings(referrer_id, referred_id, topup_request_id, base_amount, rate, amount)
    VALUES (inviter, NEW.user_id, NEW.id, NEW.expected_usd, commission_rate, commission)
    ON CONFLICT (topup_request_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;

  INSERT INTO public.referral_accounts AS a (user_id, balance, total_earned)
    VALUES (inviter, commission, commission)
    ON CONFLICT (user_id) DO UPDATE
      SET balance = a.balance + EXCLUDED.balance,
          total_earned = a.total_earned + EXCLUDED.total_earned,
          updated_at = NOW();
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS wallet_topup_referral_commission ON public.wallet_topup_requests;
CREATE TRIGGER wallet_topup_referral_commission
AFTER UPDATE OF status ON public.wallet_topup_requests
FOR EACH ROW EXECUTE FUNCTION public.credit_referral_commission();

-- Deducts the balance and records the request in one transaction.
CREATE OR REPLACE FUNCTION public.create_referral_withdrawal(
  p_user_id UUID, p_method_id UUID, p_amount NUMERIC, p_address TEXT, p_client_request_id UUID
)
RETURNS TABLE(success BOOLEAN, message TEXT, request_id UUID, new_balance NUMERIC)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  account public.referral_accounts;
  method public.withdrawal_methods;
  existing UUID;
  created UUID;
BEGIN
  INSERT INTO public.referral_accounts(user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  -- The row lock serialises concurrent requests from the same account.
  SELECT * INTO account FROM public.referral_accounts WHERE user_id = p_user_id FOR UPDATE;

  SELECT id INTO existing FROM public.referral_withdrawals
    WHERE user_id = p_user_id AND client_request_id = p_client_request_id;
  IF existing IS NOT NULL THEN
    RETURN QUERY SELECT TRUE, 'ALREADY_CREATED'::TEXT, existing, account.balance; RETURN;
  END IF;

  SELECT * INTO method FROM public.withdrawal_methods WHERE id = p_method_id AND is_active = TRUE;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'METHOD_UNAVAILABLE'::TEXT, NULL::UUID, account.balance; RETURN; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RETURN QUERY SELECT FALSE, 'INVALID_AMOUNT'::TEXT, NULL::UUID, account.balance; RETURN;
  END IF;
  IF p_amount < method.min_amount THEN
    RETURN QUERY SELECT FALSE, 'BELOW_MINIMUM'::TEXT, NULL::UUID, account.balance; RETURN;
  END IF;
  IF p_amount > account.balance THEN
    RETURN QUERY SELECT FALSE, 'INSUFFICIENT_BALANCE'::TEXT, NULL::UUID, account.balance; RETURN;
  END IF;

  UPDATE public.referral_accounts SET balance = balance - p_amount, updated_at = NOW()
    WHERE user_id = p_user_id RETURNING * INTO account;
  INSERT INTO public.referral_withdrawals(user_id, method_id, method_name, network, amount, address, client_request_id)
    VALUES (p_user_id, method.id, method.name, method.network, p_amount, p_address, p_client_request_id)
    RETURNING id INTO created;
  RETURN QUERY SELECT TRUE, 'CREATED'::TEXT, created, account.balance;
END; $$;

-- A request is decided exactly once; rejecting it returns the money.
CREATE OR REPLACE FUNCTION public.review_referral_withdrawal(
  p_request_id UUID, p_admin_id UUID, p_approve BOOLEAN, p_note TEXT DEFAULT NULL
)
RETURNS TABLE(success BOOLEAN, message TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE request_row public.referral_withdrawals;
BEGIN
  SELECT * INTO request_row FROM public.referral_withdrawals WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'NOT_FOUND'::TEXT; RETURN; END IF;
  IF request_row.status <> 'pending' THEN RETURN QUERY SELECT FALSE, 'ALREADY_REVIEWED'::TEXT; RETURN; END IF;

  UPDATE public.referral_accounts
    SET balance = balance + CASE WHEN p_approve THEN 0 ELSE request_row.amount END,
        total_withdrawn = total_withdrawn + CASE WHEN p_approve THEN request_row.amount ELSE 0 END,
        updated_at = NOW()
    WHERE user_id = request_row.user_id;
  UPDATE public.referral_withdrawals
    SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        admin_note = p_note, reviewed_by = p_admin_id, reviewed_at = NOW()
    WHERE id = request_row.id;
  RETURN QUERY SELECT TRUE, 'REVIEWED'::TEXT;
END; $$;

DO $$
DECLARE fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('generate_referral_code', 'guard_user_referral', 'credit_referral_commission',
                        'create_referral_withdrawal', 'review_referral_withdrawal')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.signature);
  END LOOP;
END $$;
