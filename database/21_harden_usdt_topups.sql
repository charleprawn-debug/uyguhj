-- Prevent the same provider transaction from being attached to more than one request.
-- The application also checks before updating; this unique index closes the race window.
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_topups_method_provider_reference
  ON public.wallet_topup_requests(method_code, lower(provider_reference))
  WHERE provider_reference IS NOT NULL;
