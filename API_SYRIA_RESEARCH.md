# API Syria integration notes

Research performed 2026-12-24.

- User-provided API base: https://apisyria.com/api/v1
- Official homepage: https://apisyria.com/ — states the API supports incoming USDT BEP20 transfers and searching by transaction number; API key in request headers; administrators link their own wallet in provider dashboard.
- Official docs link from homepage: https://apisyria.com/api/docs — redirects to https://apisyria.com/auth/login?next=docs when not authenticated, so the exact BEP20 request/response schema is not publicly readable without an API Syria account login.
- Requesting https://apisyria.com/api/v1 unauthenticated returns `{"success":false,"error":"Missing API key."}`.
- Existing repository service `backend/src/services/syriaPayments.ts` uses `GET` to the base URL, `X-Api-Key` header, and query params `resource`, `action=find_tx`, `tx`, plus `gsm` for Syriatel or `account_address` for Sham Cash. Existing result parser expects `success: true`, `data.found: true`, `data.transaction`.
- Implementation uses the same repo convention for USDT (`resource=usdt_bep20`, `action=find_tx`, `tx`, `account_address`) and requires explicit returned tx hash, exact amount, matching destination, BEP20/BSC network, confirmed/success status, plus existing duplicate reference and time checks. This USDT-specific parameter/response shape remains an informed assumption because the provider docs require login; test against the user's API Syria account before activating deposits.
