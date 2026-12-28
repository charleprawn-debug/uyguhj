# Proxy Platform

Proxy Platform is a proxy marketplace with two Android clients and a TypeScript/Express API backed by Supabase:

- **`android/app`** — the KUN Proxy client: account registration/login, provider-driven marketplace with wallet purchases, saved proxy profiles, a device-wide `VpnService` transport backed by sing-box (`libbox.aar`), an advanced system-proxy mode via embedded Wireless ADB, and optional proxy-matched Mock GPS, timezone, and language.
- **`android/browser`** — KUN Browser, a separate GeckoView-based profile browser: isolated per-profile cookies/storage, per-profile proxy with fail-closed routing, fingerprint coherence guards, and end-to-end encrypted cloud sync of profile state (the server stores only ciphertext for state archives, proxy credentials, and the browser library; see [`docs/PROFESSIONAL_BROWSER_HARDENING.md`](docs/PROFESSIONAL_BROWSER_HARDENING.md)).
- **`backend`** — the Express API (auth, marketplace, wallet, admin, browser-profile sync) deployed on Render at `https://uyguhj.onrender.com`, with the Supabase schema and migrations in `database/`.

## Implemented client flow

The Android client now includes registration, login, persisted session state, logout, a provider-driven marketplace, active saved proxies, profile, email verification status, and subscription reads. The marketplace intentionally shows only **بروكسياتي** and **شراء بروكسي**; it does not display the legacy `proxy_products` database catalog. It never receives the Supabase service-role key. It uses `BuildConfig.API_BASE_URL` and sends the user access token to the backend.

## Backend deployment (Render)

The production API runs on Render at `https://uyguhj.onrender.com` (root directory `/backend`, built from `backend/Dockerfile`). To reproduce it, create a Render web service from this repository with root directory `backend` and set these environment variables:

```env
NODE_ENV=production
PORT=3000
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
JWT_SECRET=long-random-secret
JWT_REFRESH_SECRET=different-long-random-secret
ENCRYPTION_KEY=long-random-secret
CORS_ORIGINS=https://your-allowed-web-origin.example
RATE_LIMIT_WINDOW_MS=900000
RATE_LIMIT_MAX_REQUESTS=100
LOG_LEVEL=info
ADMIN_EMAILS=owner@example.com
```

Do not put `SUPABASE_SERVICE_ROLE_KEY`, JWT secrets, or `ENCRYPTION_KEY` into Android or GitHub source. `ENCRYPTION_KEY` now only protects legacy (v1) sync data and remaining server-side fields; browser cloud sync is end-to-end encrypted on-device and the server cannot decrypt it. Do not set `ENCRYPTION_ALGORITHM=aes-256-cbc` — the default authenticated `aes-256-gcm` is required for new server-side encryption. Verify the API with:

```bash
curl -fsS https://uyguhj.onrender.com/livez
curl -fsS https://uyguhj.onrender.com/readyz
curl -fsS https://uyguhj.onrender.com/api/v1/products
```

## Android build against Render

Both modules default to `https://uyguhj.onrender.com/api/v1`; override with `-PAPI_BASE_URL=...` or the `API_BASE_URL` repository variable in CI:

```bash
cd android
./gradlew :app:assembleDebug :browser:assembleDebug
```

Release builds are minified and resource-shrunk (R8) and are signed only when signing values are supplied from outside the repository (`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` environment variables, or the matching `RELEASE_*` Gradle properties). Without them, `assembleRelease` produces unsigned APKs and configuration still succeeds; a partial signing configuration is a hard error. Keystores and signing properties are gitignored and must never be committed.

CI (`.github/workflows/build.yml`, `browser.yml`) runs lint, unit tests, and debug + release assembly for both modules; the Render API smoke test is an independent signal and does not gate Android builds. Publishing is done by the manually dispatched `.github/workflows/android-release.yml`: it builds release APKs and creates a GitHub Release **only** when the signing secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) are configured; otherwise it uploads clearly labeled unsigned artifacts and publishes nothing. Debug APKs are never published as releases.

## Local backend

```bash
cd backend
cp .env.example .env
npm ci
npm run lint
npm run type-check
npm test
npm run build
npm run dev
```

### Admin dashboard

Open `/admin` on the deployed server to access the protected dashboard. Set `ADMIN_EMAILS` to a comma-separated allowlist before registering the owner account; only those accounts receive the `admin` role. The dashboard provides overview metrics, users, and plan creation.

The minimum required values are `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `JWT_SECRET`, and `ENCRYPTION_KEY`. Generate secrets locally with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Database

Run `database/01_schema.sql`, the corrected `database/02_seed_data.sql`, then migrations `03` through `13` in numeric order, followed by `database/14_platform_settings.sql`, `database/15_usdt_bep20_only.sql`, and `database/16_subscription_profile_limits.sql`, in the Supabase SQL editor. Apply the migrations before deploying the matching backend. Then run `database/17_lock_down_money_functions.sql`, `database/18_referrals.sql` and `database/19_profile_transfer_and_retention.sql`. Migration `19` enables sharing a profile with another account and the retention rule: when a package ends the account's profiles are suspended, and after 30 days they are permanently erased unless the user subscribes again (accounts that had already expired get 30 days from the moment the migration is applied). Until it is applied, both features stay off. `database/20_free_trials.sql` adds admin-managed free offers (**العروض المجانية** in `/admin`), each activatable once per account and once per phone. Migrations `14` and `15` add server-only platform settings (API secrets are encrypted by the backend) and disable all deposit methods except USDT BEP20; USDT remains disabled until configured under `/admin` → **المتغيرات**. Set the API Syria base URL, API key, and receiving BEP20 address there. Note: API Syria's detailed docs require an account login, so this repository's USDT lookup parameter and response-field mapping must be confirmed against your account's API docs before enabling real deposits. The verifier fails closed unless a matching transaction reference, amount, destination, explicit network, explicit successful status, and recent timestamp are returned; do not activate deposits until that API contract has been validated. Migration `16` adds each subscription package's active browser-profile limit, charges the wallet atomically when a plan is purchased, and enforces the active-plan/quota rule in the database as well as the Android UI. Set each package's name, price, duration, and maximum active files from `/admin` → **خطط الاشتراك**. Wallet top-ups are auditable and use an atomic balance-credit function with a unique method/reference constraint. The schema uses Supabase Auth's `auth.users` table and requires Supabase rather than plain PostgreSQL.

## VPN transport

The Android client includes a device-wide `VpnService` path backed by the official Sing-box `libbox.aar` runtime. It consumes a generated `Config.json` with DoH, strict routing, and auto routing. The transport audit is documented in [`docs/NETWORK_SECURITY_AUDIT.md`](docs/NETWORK_SECURITY_AUDIT.md). Multiplexing is enabled only for Sing-box outbounds that support it; Sing-box rejects Mux on SOCKS and HTTP. Android's system VPN indicator remains OS-controlled. The bundled `libbox.aar` is arm64-v8a; physical-device validation is still required before any production release, and signed release APKs require the owner's keystore (see the release process above and [`docs/PROFESSIONAL_BROWSER_HARDENING.md`](docs/PROFESSIONAL_BROWSER_HARDENING.md)).

## Saved local proxy profiles and connection safety

Android proxy profiles are stored in a private on-device SQLite database. Each username and password is encrypted using AES-256-GCM with a non-exportable Android Keystore key. Profiles are not sent to the API and can be selected in either VPN or advanced mode. The advanced-mode stop flow restores prior Android proxy settings, explicitly switches Android to its direct (`:0`) state when no prior proxy existed, verifies the result, and then closes the local tunnel. Before either connection mode starts, the app checks that the upstream proxy TCP endpoint is reachable so an unavailable proxy does not silently capture device traffic.

## Proxy-matched Mock GPS

The Android app includes an optional, user-controlled Mock Location mode. Automatic mode fetches the proxy exit location through a loopback inbound on the active sing-box instance, so upstream SOCKS5 authentication is reused; manual mode accepts latitude/longitude values only within the valid geographic ranges. The mock point is continuously republished every two seconds to GPS, network (where supported), the Android fused provider, and Google Play Services' `FusedLocationProviderClient`; enabling FLP mock mode clears its cached real fixes so Maps clients using FLP can receive the proxy point. Automatic proxy GeoIP coordinates are refreshed every 15 minutes, and the UI shows the coordinates successfully applied to FLP. On stop, the app turns FLP mock mode off to clear the mock cache, and a persisted recovery marker lets the next app launch retry cleanup after an abrupt process exit. Before a connection starts with Mock Location enabled, the app checks Android's mock-location AppOp and blocks startup with a clear next step if the user has not selected **Proxy Platform** under Developer options → Select mock location app. After returning from Developer options, the app verifies the selection; provider, FLP, and GeoIP failures are reported to the UI instead of silently marking Mock Location active. To appear in Android's picker, the app declares `ACCESS_MOCK_LOCATION`, a signature-only marker that ordinary apps cannot receive; actual use remains gated by the user's selection/AppOp. Because Google's FLP mock API requires an Android location permission, the app asks for **approximate location only** when this feature is used; its code does not read the device's real location, and it does not request precise location. This feature does not change hardware GPS or bypass mock-location detection, and some apps may reject mock locations. Android does not expose a public intent for opening the internal app-picker preference directly, so the app opens Developer options and explains the exact item to select.

## Optional proxy-matched language and timezone (advanced mode)

Advanced mode has an opt-in **“تعديل المنطقة الزمنية بما يناسب البروكسي”** setting. When enabled, the app queries the selected proxy's exit via the existing `ipwho.is` request through the local sing-box inbound, which handles the selected upstream protocol and authentication, then applies the returned IANA timezone through Android's alarm-manager shell command. The phone language is not changed. Before changing settings, it stores a private recovery snapshot; on disconnect or recovery it restores the original timezone and automatic-timezone setting, while preserving values that the user changed independently during the session. The setting is off by default and does not affect VPN mode.

Advanced mode also offers **“تعديل لغة الهاتف بما يناسب البروكسي”**. When enabled, the app derives a locale from the proxy exit country and applies the Android system locale through the embedded Wireless ADB shell. It saves the complete original locale list, verifies the applied locale, and restores the original list when the advanced session stops or is recovered after an interrupted session. This option is off by default, requires Wireless debugging, and may cause Android applications to recreate their interfaces.

## GeckoView fingerprinting protection

KUN Browser enables GeckoView's built-in fingerprinting protections for regular and private tabs, together with baseline protection. Each profile's validated IANA timezone, detected through the configured proxy, is passed as `TZ` in that Gecko runtime's configuration environment. Gecko can then use its native date/time APIs for that profile zone instead of a page-injected Date/Intl patch. If proxy timezone detection is unavailable or invalid, the browser uses UTC rather than reading Android's timezone. This does not modify Android's system timezone.

For proxy profiles, the browser derives its automatic language from the proxy exit country and uses `en-US` as a fixed fallback. GeckoView normally appends Android's process locale to its requested locales; during runtime initialization KUN temporarily scopes that process locale list to the selected profile languages, then immediately restores it. The device/system language setting is not changed. Gecko receives the profile list through runtime locales and `intl.accept_languages`; custom profile languages remain user-controlled. The timezone value and language are only as accurate as the proxy/IP geolocation result. This profile matching does not make a proxy IP anonymous or prevent every possible browser fingerprint.

The browser keeps GeckoView's native Android User-Agent and platform values rather than substituting a hand-written Firefox version. It does not fabricate `navigator.deviceMemory` or force a chosen core count; unsupported values remain unsupported, while Gecko applies its own protection to fingerprinting-sensitive APIs. Canvas readback protection is delegated to Gecko instead of adding custom pixel mutations. KUN Browser does not inject jitter into DOM client rectangles because changing layout measurements can break page rendering and interaction. Fingerprinting protection may affect site compatibility; this build does not add a per-site bypass control.

Marketplace proxy checkout uses `database/06_market_proxy_purchases.sql` and the server-side EZ Proxy integration. Apply this migration in Supabase before enabling checkout, then set `EZ_PROXY_API_BASE_URL`, `EZ_PROXY_API_TOKEN`, and `EZ_PROXY_TIMEOUT_MS` in the server environment. The provider token is never stored in the repository or sent to Android. Checkout verifies the provider plan and location, reserves the user's wallet balance atomically, provisions the proxy with an idempotency key, stores encrypted credentials, and refunds the wallet automatically if provisioning fails.

Wireless ADB pairing supports both six-digit code entry in the app and a notification action with inline reply. On Android 13 and later, the notification permission is requested only when the user asks to display the pairing notification; if denied or notifications are disabled, manual code entry remains available. Android exposes a public action for Developer options but not a portable public intent for the individual Wireless debugging toggle, so the app opens Developer options and the user selects Wireless debugging there. No floating overlay or draw-over-other-apps permission is used.

## WebRTC and UDP in normal VPN mode

The normal Android `VpnService` mode routes both IPv4 and IPv6 into the sing-box TUN and uses the selected proxy as its final outbound. With SOCKS5, sing-box can send UDP through the upstream SOCKS5 UDP relay; before starting this mode, the app verifies that the server accepts an authenticated `UDP ASSOCIATE` request. If it does not, the app refuses to start rather than claiming WebRTC UDP is proxied. This handshake confirms relay availability, but a provider can still filter particular UDP destinations. HTTP CONNECT proxies do not carry arbitrary UDP, so WebRTC UDP requires a SOCKS5 profile that supports UDP. Advanced mode remains an Android system HTTP proxy and does not capture WebRTC/UDP traffic.

## Windows browser client

- **`windows/`** — privA for Windows (Electron/Chromium): the Windows
  client for the same account, browser profiles and E2E sync as
  `android/browser` (KUN Browser on Android), with isolated
  per-profile sessions, per-profile HTTP/SOCKS5 proxy (authenticated SOCKS5
  via a per-session loopback forwarder) with fail-closed pre-launch geo checks, locked Windows + Android fingerprints generated from
  one seed, an Arabic RTL portal/browser UI, and end-to-end encrypted sync of
  profiles, libraries and Windows cookie state (`platform=windows`,
  `windows-state-v2-e2e`). Design, protection model and explicit limits
  (unsigned builds/SmartScreen, Workers/Client Hints, no
  localStorage/IndexedDB state export) are in
  [`docs/WINDOWS_BROWSER.md`](docs/WINDOWS_BROWSER.md); build and packaging
  steps are in [`windows/README.md`](windows/README.md).

```powershell
cd windows
npm ci        # exact locked dependencies
npm test
npm start     # run locally
npm run dist  # NSIS installer + portable .exe (x64) in windows/dist
```

CI (`.github/workflows/windows.yml`) builds the installer and portable
executable on `windows-latest` and uploads them with `SHA256SUMS.txt` as a
workflow artifact; it publishes no release. Builds are unsigned, so
SmartScreen warns on first run. **Before Windows state sync can work,
database migration 12 and the matching backend deploy must be applied** on
Supabase/Render; profile and library sync use the existing API.

### Linux (same client, AppImage + deb)

The same `windows/` Electron client is packaged for Linux x64 — same
account, profiles, Windows fingerprint identity and E2E sync; no separate
Linux codebase. Packaging, sandbox/keyring behaviour and limits are in
[`docs/LINUX_BROWSER.md`](docs/LINUX_BROWSER.md).

```bash
cd windows
npm ci
npm test
npm run dist:linux  # privA-<version>-linux-x64.AppImage + .deb in windows/dist
```

Install the deb on Zorin/Ubuntu/Debian with
`sudo apt install ./privA-<version>-linux-x64.deb`, or run the AppImage
after `chmod +x privA-<version>-linux-x64.AppImage`. Builds are unsigned
(verify `SHA256SUMS.txt`); the Chromium sandbox stays enabled by default
(the AppImage may need a manual `--no-sandbox` only on systems that
restrict user namespaces — prefer the deb there), and secrets require a
working system keyring (GNOME Keyring/KWallet via `safeStorage`). CI
(`.github/workflows/linux.yml`) builds both packages on `ubuntu-latest`
and uploads them with `SHA256SUMS.txt` as the `priva-linux-x64` artifact;
it publishes no release.
