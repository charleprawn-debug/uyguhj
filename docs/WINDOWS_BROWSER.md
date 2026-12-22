# privA for Windows — design, protection model and limits

The Windows client (`windows/`, Electron/Chromium), displayed as
**privA**, is a sibling of the Android GeckoView browser
(`android/browser`, still KUN Browser on Android). It shares the account, the
profile records, the fingerprint seed and the E2E sync key; it does not share
the engine, so some guarantees differ. This document states what is actually
implemented and what is explicitly **not** claimed. The same client is
also packaged for Linux x64 (AppImage + deb); Linux-specific packaging,
sandbox and keyring behaviour is in
[`LINUX_BROWSER.md`](LINUX_BROWSER.md), and this document's protection
model applies there unchanged.

## Accounts, profiles and sync

- API base `https://uyguhj.onrender.com/api/v1`: `POST /auth/login`,
  `POST /auth/register` (then login, as on Android), `POST /auth/refresh`
  (one retry on 401, then a clear Arabic "sign in again"),
  `GET /me/proxies`, `GET/PUT/DELETE /me/browser-profiles[/:id]`, and
  `GET/PUT /me/browser-profiles/:id/state?platform=windows`.
- The E2E sync key is derived on-device from the password
  (`lib/crypto.deriveKey(password, email)`, same contract as Android
  `SyncCrypto`). Proxy credentials are E2E-encrypted with AAD
  `proxy-credential:<id>`, the library envelope with AAD `library:<id>`
  (`{"e2e":"v2","data":...}`), and Windows state with AAD
  `profile-state:<id>`. The server stores ciphertext only.
- Windows state upload body: `platform: "windows"`,
  `format: "windows-state-v2-e2e"`, `payloadBase64` (ciphertext of the
  `lib/state.packState` bundle), `checksumSha256` **over the ciphertext**,
  `uncompressedSizeBytes`, `cookieCount`, `deviceName`, plus the library
  envelope. Download verifies the checksum before decrypting and importing;
  any mismatch fails closed with no partial import.
- **Prerequisite:** database migration 12 + the backend deploy that accepts
  `platform=windows` / `windows-state-v2-e2e` must be live before Windows
  state sync can work. Profile/library sync uses the existing endpoints.
- State is uploaded on window close and on manual sync, skipped when the
  plaintext pack checksum is unchanged, and downloaded before first tab load
  when the server revision is newer. Library changes also upload (debounced)
  with the profile record while browsing.
- Merge rule for profile records: newer `updatedAt` wins, tombstones
  (`deletedIds`) are honoured, a cloud fingerprint without a Windows part
  never erases a locally generated one, and undecryptable cloud data is
  reported instead of being overwritten.

### What state contains — and what it does not

Exported: session cookies (`session.cookies.get({})`) and the library
(bookmarks, history, downloads records, open tabs, per-profile settings).

**Not exported: `localStorage` and IndexedDB.** There is no reliable,
complete way to snapshot them per origin from Electron's session API, so we
do not claim it. Sites that keep auth only in `localStorage`/IndexedDB may
require signing in again on another device. Locally, Chromium still persists
them inside the profile partition until site data is cleared.

## Local storage and secrets

Under Electron `userData`:

- `data.json` — settings, per-account profiles **without** proxy
  credentials, libraries, remembered site permissions, sync metadata,
  download records.
- `secrets.bin` — access/refresh tokens, the E2E sync key and proxy
  credentials, encrypted with Electron `safeStorage` (DPAPI on Windows).
- Chromium profile partitions `persist:profile-<id>` hold cookies/storage;
  private tabs use a separate in-memory partition per window.

If `safeStorage` encryption is unavailable, secrets are kept **in memory
only**: nothing secret is written to disk in plaintext, the portal shows a
warning, and the user signs in again on every launch. Proxy passwords are
never sent to the renderer (the editor shows "saved, leave blank to keep")
and never logged. Signing out drops tokens and the sync key but keeps proxy
credentials encrypted on-device (as Android's per-account store does), so
local-only profiles survive sign-out.

## Fingerprints

- Creating a profile on Windows generates the Android fingerprint **and** the
  Windows fingerprint from the same seed
  (`seedFromProfileId(id)`), merged with `buildFingerprintPayload`. The
  Windows Chrome version comes from `process.versions.chrome`.
- Opening an Android-created profile without a Windows part generates it from
  the existing seed, preserves Android fields and the seed, and uploads the
  merged payload at first sync.
- No silent rotation: the fingerprint is locked. Only the explicit
  "generate new Windows fingerprint" button (with confirmation) replaces the
  Windows part, using a fresh Windows seed; Android part and shared seed are
  untouched. Choosing a Windows preset alone changes nothing until that
  button is pressed (for new profiles the preset applies at creation).
- Isolation mode applies the Windows fingerprint via CDP
  (`Page.addScriptToEvaluateOnNewDocument` for the injection script in every
  frame, `Emulation.setTimezoneOverride`, `Emulation.setLocaleOverride`,
  `Emulation.setGeolocationOverride`, `Network.setUserAgentOverride` with
  Client Hints metadata, and `Emulation.setDeviceMetricsOverride` for screen
  size/DPR). Accept-Language is set on the session and per request.

### «حماية عالية بدون عزل» (high protection, no isolation)

Real device values are shown (UA, cores, dimensions, canvas, WebGL) with no
spoofing and no noise, and no device-metrics override. Everything else the
user chose still applies: proxy routing, language, timezone, location,
WebRTC policy, network type, leak prevention, and per-profile cookie/storage
isolation. It is a deliberate trade: fewer modified-browser signals, more
real-device identifiability.

### Known fingerprint limits (explicit)

- **Workers / Service Workers:** `addScriptToEvaluateOnNewDocument` does not
  run in worker scopes. Worker-visible values (UA, language, hardware
  concurrency, WebGL in OffscreenCanvas) may differ from the injected page
  values. Timezone/locale/UA overrides are engine-level and do apply more
  broadly, but full worker coherence is **not** claimed.
- **Client Hints:** `Network.setUserAgentOverride` metadata covers the main
  `Sec-CH-UA*` headers and `navigator.userAgentData` for the top frame;
  high-entropy hints requested by sites are answered by Chromium from that
  metadata, but any field the fingerprint library does not provide falls back
  to the real Chromium value.
- Device-metrics override pins the layout viewport to the fingerprint screen
  size; on a smaller window the page can feel zoomed/clipped. That is the
  cost of screen coherence and is why it only applies in isolation mode.
- Canvas/WebGL/audio noise, fonts and similar surfaces depend on
  `lib/inject.buildInjectionScript(env)`; this client passes the resolved
  environment and fails closed if the script cannot be built.
- Attaching the CDP debugger to every tab means DevTools cannot attach to
  those tabs at the same time. This is intentional (injection reliability),
  not a bug.
- No fingerprint makes a proxy IP anonymous; IP reputation, account
  behaviour and TLS/JA3-style signals are outside this client's control.
  Chromium's TLS stack differs from Firefox/Gecko on Android.
- The desktop/mobile toggle changes the UA and device metrics only; the
  injected Windows identity stays in place, so mobile mode is a viewing
  convenience, not a coherent Android identity. The library's
  `desktopMode`, `theme` and `searchEngine` fields are shared with Android
  by design (one library format), so toggling them on one platform is
  visible on the other after sync.

## Network protection

- Before a proxy profile opens, a throwaway in-memory session with the
  profile's own proxy rules requests `https://ipwho.is/` (fallback
  `https://ipapi.co/json/`) **through the proxy only**. Failure, missing
  timezone/coordinates, incoherent language/timezone/location, or a public
  WebRTC mode without a verified exit IP all fail closed: Arabic error, no
  browsing window. Detected country/timezone/coordinates/IP are saved and
  synced.
- Direct (no-proxy) profiles skip the geo probe — probing would reveal the
  real IP to the geo service. Auto language becomes `en-US`, auto timezone
  `UTC`, auto location off. The UI says plainly that the real IP is visible
  to sites; no leak-protection claim is made for direct mode.
- Sessions use `setProxy` with `lib/profile.proxyRulesForSession` rules and
  `<-loopback>` bypass only; there is no direct fallback when the proxy dies
  mid-session (requests fail instead). HTTP proxy auth is answered from the
  profile credentials via the `login` event (max two attempts). Chromium
  cannot do SOCKS5 username/password auth, so an authenticated SOCKS5
  profile instead gets a per-session local forwarder
  (`windows/src/lib/socksForwarder.js`): Chromium talks no-auth SOCKS5 to
  `127.0.0.1:<ephemeral>` (loopback only) and the forwarder performs
  RFC 1929 auth to the upstream, forwarding destination domains verbatim
  (remote DNS). `resolveProxy` is verified against the forwarder address
  and the upstream by a real CONNECT through it before the window opens
  (the geo probe itself verifies it during the pre-launch check); any
  upstream failure closes the connection — never a direct fallback. The
  forwarder is closed when the profile window closes or the proxy is
  reconfigured. Its UDP ASSOCIATE is explicitly rejected (no UDP leak;
  WebRTC media over authenticated SOCKS5 therefore fails closed, like
  over HTTP), and BIND is rejected too.
- WebRTC mapping: `proxy` → `disable_non_proxied_udp`; `disabled` →
  `disable_non_proxied_udp` plus the injected RTC block from the environment
  script; `public` → `default_public_interface_only` (no host/LAN
  candidates). HTTP proxies cannot carry arbitrary UDP, so `proxy` mode over
  HTTP effectively blocks WebRTC media paths that need UDP; unauthenticated
  SOCKS5 UDP support depends on the provider, and authenticated SOCKS5
  (local forwarder) rejects UDP ASSOCIATE explicitly. This is stated in
  the editor.
- Navigation policy: `window.open` becomes a tab (private stays private);
  `file:`, `javascript:`, `chrome:`, `devtools:` and similar schemes are
  blocked from web content at navigation and request level; `mailto:`/`tel:`
  require an explicit confirmation before leaving the app. Certificate
  errors block the page with an Arabic error page and **no bypass**.
- Site permissions (geolocation, notifications, camera/mic, clipboard,
  display capture, …) prompt in Arabic per profile and are remembered per
  profile+origin when the user opts in. Geolocation is denied outright when
  location is off, and otherwise returns the profile coordinates, never the
  device's. Notifications use the standard Notification API gated by that
  permission. Some permissions (external apps, idle detection, window
  management, keyboard lock) are always denied.
- Portal/chrome renderers run with `contextIsolation`, `sandbox`, no Node,
  a strict CSP and no external resources; IPC is a narrow named bridge with
  sender checks and input validation in the main process. Web pages get no
  preload at all.

## Browser features

Multiple + private tabs, tab restore (non-private), Google search by default
(DuckDuckGo/Brave selectable per profile), back/forward/reload/stop/home,
find in page, bookmarks/history/downloads panels (progress, open, show in
folder, delete record/file), context menu for links/images/text/selection
(open tab/private tab, copy, save via the profile session, search selection),
copy link / share by email, desktop/mobile UA toggle, light/dark/system
themes, Arabic error pages with retry, and standard shortcuts
(Ctrl+T/W/Tab/1–9/L/R/F/D/H/J, F5, Alt+arrows, Ctrl +/−/0 zoom).
Downloads land in `Downloads/privA/<profile name>/` with sanitized,
de-duplicated file names; private-tab downloads are not recorded in the
library.

## Packaging and signing

electron-builder produces an NSIS installer (per-user, selectable directory)
and a portable `.exe`, x64 only (`privA-<version>-win-x64-Setup.exe` /
`privA-<version>-win-x64-Portable.exe`, executable `privA.exe`, shortcut
name `privA`).

### Name and upgrade compatibility

The displayed name is **privA**; the following deliberately keep their
pre-rename values so an existing installation upgrades without losing
local profiles:

- **appId stays `com.proxyplatform.uyguhj.windows`** (also the Windows
  AppUserModelId set in `main.js`). NSIS derives the uninstall/upgrade
  identity from the appId, so keeping it makes the new installer upgrade
  the existing install in place — same install registration, shortcuts
  (renamed to `privA`) and taskbar pin — instead of creating a second,
  side-by-side installation with empty data.
- **userData stays where the data already is.** Pre-rename builds called
  `app.setName('KUN Browser')`, so Electron put `userData` in
  `%APPDATA%\KUN Browser`. `main.js` now sets the name to `privA` but,
  before the single-instance lock and any session access, checks for
  `%APPDATA%\KUN Browser\data.json`; if present it pins
  `app.setPath('userData', …)` to that legacy folder. That preserves
  `data.json`, `secrets.bin`, all `persist:profile-<id>` Chromium
  partitions and the `Local State`/os_crypt key needed to decrypt
  `secrets.bin` via DPAPI. Fresh installs (no legacy `data.json`) use
  the default `%APPDATA%\privA`.
- **Downloads** move to `Downloads/privA/<profile name>/` for new
  downloads; previously downloaded files remain in
  `Downloads/KUN Browser/` and their records still open them by path.
- **Sync-protocol strings are not renamed.** `kun-browser-sync-v2`
  (E2E key-derivation salt prefix) and `kun/privacy/v1` (fingerprint
  seed derivation) are the shared protocol with the Android client;
  changing either would make existing cloud data undecryptable and
  change every profile's fingerprint identity. Internal, non-displayed
  identifiers (the `window.kun` preload bridge, `kunHelpers`/`kunBase`/
  `kunIsolation` injection functions) likewise stay as they are.
Builds are **unsigned**: expect SmartScreen warnings until a code-signing
certificate is wired into CI. See `windows/README.md` for build/CI steps and
the icon copy step.
