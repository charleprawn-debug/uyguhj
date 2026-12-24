-- The product offers only USDT over BEP20. Keep all legacy methods disabled.
UPDATE public.wallet_topup_methods
SET is_enabled = FALSE, updated_at = NOW()
WHERE code <> 'usdt_bep20';

UPDATE public.wallet_topup_methods
SET name = 'USDT (BEP20)', currency = 'USDT', network = 'BEP20', is_enabled = FALSE, updated_at = NOW()
WHERE code = 'usdt_bep20';
