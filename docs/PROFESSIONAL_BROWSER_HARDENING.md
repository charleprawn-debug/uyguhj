# Professional Browser Hardening

This document records what changed on the `feat/professional-browser-hardening`
branch, what the project owner still has to do, and the honest limits of the
result. It is the reference for the release process and for GeckoView updates.

## What changed

### 1. End-to-end encrypted cloud sync (protocol v2)

Previously the server encrypted browser profile state (cookies,
localStorage, IndexedDB, permissions, identity, library) with a server-held
key — default `aes-256-cbc`, unauthenticated — so anyone with the database
plus `ENCRYPTION_KEY` could decrypt every user's sessions.

Now encryption happens on the device before upload:

- The sync key is derived on-device from the account password with
  PBKDF2-HMAC-SHA256 (600,000 iterations; salt is SHA-256 of
  `kun-browser-sync-v2:` + normalized email, so the same account derives the
  same key on every device). The key and password are never sent to the
  server for sync purposes.
- State archives, proxy credentials, and the browser library are encrypted
  with AES-256-GCM (fresh random 12-byte IV per value, AAD binding each
  ciphertext to its purpose/profile) and marked `e2e:v2:` /
  format `gecko-zip-v2-e2e`.
- The server is a dumb opaque store for these values: it stores and returns
  them byte-identical and cannot decrypt them. Checksums are over the
  ciphertext. Unknown state formats are rejected instead of guessed.
- Remaining server-side encryption (legacy data and server-owned fields)
  defaults to authenticated `aes-256-gcm`.

Migration / compatibility:

- Legacy v1 data (server-encrypted) is still readable by the server for old
  clients and is upgraded to v2 when a current client next syncs. Legacy
  support is deprecated and should be removed once old clients are gone.
- Because the sync key derives from the account password, **changing the
  account password changes the key**: previously synced v2 data can no
  longer be decrypted until the user signs in again with the new password
  and re-syncs from a device that still holds the local profile state.
  There is no server-side recovery — that is the point of E2E, and it must
  be communicated to users before they rely on sync as a backup.
- Users upgrading may need to sign in again once so the client can derive
  the sync key from the password.

What E2E does **not** cover: profile metadata remains plaintext to the
server — profile name, group, notes, tags, proxy host/port/protocol,
fingerprint JSON, cookie counts, sizes, revisions, timestamps, and device
names. The server also necessarily sees account identity and sync timing.
Do not market sync as hiding metadata.

### 2. Fingerprint coherence and everyday UX

- Coherence guards: profile identity values are validated as one coherent
  device story (IP-derived locale/timezone/geolocation must agree before
  launch; incoherent combinations are rejected rather than patched over),
  and page/iframe/worker-visible behavior is kept consistent. The guiding
  principle is consistency over hiding: fewer, native-mechanism adjustments
  instead of broad JavaScript spoofing.
- Everyday browser completeness in `android/browser`: find-in-page,
  desktop-mode toggle, context menu, downloads with progress and deletion,
  per-site permission prompts with remembered decisions (including media
  and Android runtime permissions), web notifications, and related UI
  polish with RTL/Arabic correctness.

### 3. Release engineering

- Both Android modules build release APKs with R8 minification and resource
  shrinking. Library consumer rules (GeckoView, Compose, OkHttp, sing-box
  libbox, Play Services) are relied on as shipped; app `proguard-rules.pro`
  files contain only targeted additions (Bouncy Castle / Conscrypt provider
  entry points for the embedded ADB client, crash-stack attributes).
- Signing is supplied entirely from outside the repository:
  `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
  `ANDROID_KEY_PASSWORD` environment variables, or the matching
  `RELEASE_STORE_FILE` / `RELEASE_STORE_PASSWORD` / `RELEASE_KEY_ALIAS` /
  `RELEASE_KEY_PASSWORD` Gradle properties. No keystore or password is
  committed; keystore files and signing properties are gitignored.
  - No signing values: `assembleRelease` still configures and builds
    unsigned APKs (local R8 verification).
  - Partial signing values: configuration fails with the missing names.
  - Signing values present but keystore file missing: configuration fails.
- `.github/workflows/android-release.yml` (manual dispatch) builds
  `assembleRelease` for both modules, writes `SHA256SUMS.txt`, and creates a
  GitHub Release **only** when the signing secrets are configured
  (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` — names only; values live in
  repository secrets). Without them it uploads clearly labeled
  `*-UNSIGNED-not-for-distribution.apk` artifacts and publishes nothing.
  Debug APKs are never published as releases.
- CI gates (`build.yml`, `browser.yml`) run lint, unit tests, and debug +
  release assembly. The Render API smoke test is an independent signal and
  no longer gates Android builds.
- KUN Browser version bumped to 0.4.0 (versionCode 6).

### 4. Cleanup

- Deleted stale full copies of `MainActivity.kt` and `KUNScreens.kt` that
  were sitting in `android/app/src/test` (they contained no tests).
- README updated to reality: Render deployment, implemented VPN transport,
  the browser module, E2E sync, and the release process.
- God files (`BrowserPortal.kt`, `BrowserActivity.kt`, app
  `MainActivity.kt`) were **not** split in this branch: no extraction was
  purely mechanical enough to be safe without on-device compile/test
  verification. Split them incrementally behind the existing test suite.

## GeckoView update cadence and process

The browser engine is the security boundary; an old GeckoView means known,
patched-upstream vulnerabilities and a stale fingerprint.

1. Track Mozilla's GeckoView release channel used by
   `android/browser/build.gradle.kts` (`org.mozilla.geckoview:geckoview`).
   Review for a new version at least monthly, and immediately for
   security releases.
2. Bump the version, run `browser.yml` gates (privacy JS contract tests,
   lint, unit tests, debug + release assembly) and the emulator interface
   tests, then validate on a physical device: profile isolation, proxy
   fail-closed behavior, WebRTC/DNS leak checks, sync round-trip.
3. Ship through the signed release workflow above. Never ship a browser
   build whose GeckoView is more than one major version behind the current
   stable channel without a documented reason.
4. There is currently **no in-app auto-update mechanism**; users only get
   engine fixes when they install a new APK. Adding a signed update channel
   (or store distribution) is a product decision the owner still has to
   make — until then, release cadence is the only mitigation.

## Remaining owner actions

1. **Provision the production signing keystore** and add the four
   `ANDROID_KEYSTORE_*` / `ANDROID_KEY_*` repository secrets named above.
   Back the keystore up offline; losing it means users cannot upgrade in
   place. Until this is done, no signed release can be published.
2. **Render environment**: if `ENCRYPTION_ALGORITHM=aes-256-cbc` is set on
   Render, remove it so server-side encryption uses the authenticated
   `aes-256-gcm` default. Keep `ENCRYPTION_KEY` while any legacy v1 sync
   data exists; it is no longer able to decrypt v2 sync data.
3. **Build and device validation**: this branch was prepared without a
   Java/Android SDK in the authoring environment. Run the full CI gates,
   then validate signed release APKs on physical devices (VPN tunnel,
   browser isolation, leak checks, sync migration from v1, password-change
   re-login flow) before distributing.
4. **Independent audit**: E2E sync, fingerprint coherence, and fail-closed
   routing have automated tests but no independent security review. Get one
   before making privacy claims to paying users.
5. Decide the update-distribution channel (see GeckoView section) and the
   legacy v1 sync removal date.

## Honest limits

- **No undetectability guarantee.** Fingerprinting and inspection tools
  evolve continuously; the goal of this work is internal consistency and
  absence of modification artifacts, not invisibility. Any claim stronger
  than that would be false.
- Profile metadata and fingerprint JSON are plaintext to the server (see
  E2E section). Sync timing and account identity are visible to the server.
- Password-derived sync keys mean password change or loss has real data
  consequences (see migration notes). There is no recovery backdoor.
- Anti-detect behavior depends on proxy quality and IP reputation, which
  this code cannot control.
- Release APKs are only as trustworthy as the owner's keystore custody and
  CI secret hygiene.
