-- Wallet and subscription functions are SECURITY DEFINER and take the user id as
-- an argument, so only the backend (service_role) may call them. By default
-- PostgreSQL/Supabase let anon and authenticated execute them over PostgREST.
-- Safe to run more than once.
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'ensure_wallet', 'purchase_plan', 'purchase_subscription_plan',
        'approve_wallet_topup', 'reserve_proxy_purchase',
        'refund_proxy_purchase', 'renew_subscription'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.signature);
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions', fn.signature);
  END LOOP;
END $$;
