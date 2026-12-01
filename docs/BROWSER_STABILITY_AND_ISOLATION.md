# KUN Browser: stability and profile isolation

## Scope

This update fixes identifiable session/navigation defects and improves data
separation. It is not a claim of security parity with AdsPower, anonymity,
undetectability, a "real" synthetic identity, or successful Gmail authentication.
GeckoView remains a native Firefox engine with its own user agent and web APIs.
The original stability update added no device identity overrides. The later
per-profile synthetic privacy identity update is documented separately in
`BROWSER_PRIVACY_IDENTITIES.md`; it still adds no site-security bypass.

## Fixed defects

- **Fatal popup contract violation:** `onNewSession` returned a session that
  had already been opened and navigated. GeckoView 157 explicitly asserts that
  the returned session is unopened, then opens and loads it internally.
  Popup creation now leaves opening/loading to Gecko. This is a verified code
  defect, not proof that every reported Gmail exit had the same cause.
- **Wrong visible tab:** Compose reused a `GeckoView` without rebinding the
  selected session. Views are now keyed by tab/recovery generation, explicitly
  bound in `update`, and released when removed. Switching, closing, and recovering
  a tab no longer intentionally reuses another tab's view.
- **Address overwritten during typing:** redirects/location updates no longer
  overwrite an actively edited address. Submission clears focus.
- **SOCKS stream data loss:** handshake readers could prefetch application bytes,
  but forwarding switched to raw socket inputs, discarding those bytes.
  Forwarding now uses the same buffered readers. A regression test sends
  application data in the same packet as both CONNECT request and reply.
- **Unbounded local proxy concurrency:** a connection semaphore caps connections
  at 32; established sockets have a five-minute idle read timeout.
- **Unrecoverable content crash:** `onCrash` and `onKill` now stop loading,
  display a recoverable error, and reopen the same session on explicit retry.
- **Address normalization:** scheme case, IDNs, host/port input, escaped queries,
  and text searches are handled consistently; executable/local-file schemes and
  credential-bearing URLs are rejected.
- **Legacy first-party isolation:** replaced with Gecko's modern cookie
  partitioning, avoiding an unnecessarily incompatible SSO configuration.
- **Premature clearing completion:** active-profile data clearing waits for
  `StorageController.clearData(ALL)` rather than treating an unrelated permission
  query and a 600 ms delay as proof of deletion.

## Isolation model

Each profile ID maps to a SHA-256-named directory under app-private
`noBackupFilesDir/browser-profiles/`. Gecko receives that directory through its
`-profile` argument. Disk cache and runtime configuration live in the same
profile directory; browser history/bookmarks use a separately named preferences
file. IDs never become raw filesystem paths.

The engine activity and a non-exported control service run in
`:browser_engine`, separate from the account/profile portal. The portal binds
to the control service, closes the old engine, and waits for Android binder
death before opening the next profile. It does not attempt to shut down and
recreate Gecko in the same process. Rapid duplicate open requests are rejected;
failure to stop an engine times out without opening another profile on top.
Only one profile is open at a time. Switching profiles closes its old tabs.

Normal and private tabs both carry their profile's Gecko context ID. Private
tabs do not write to application history. This does **not** mean private mode
erases bookmarks explicitly saved by the user, or removes server-side records.

Profile deletion from the portal first stops the engine, then removes only the
hashed directory and preferences belonging to the requested profile. In-browser
clearing closes that profile's tabs and asks Gecko to clear its own data.

### Upgrade behavior

New isolated directories do not import the previous shared Gecko profile.
**Users must sign in to sites again after upgrading.** Shared legacy browsing
data is not silently copied to every profile and is not automatically erased.
Android's app-data settings can remove all old data, but also remove account
configuration and other profiles; back up only what is needed before doing so.

## Security defaults

- Safe Browsing, tracking protection, partitioned cookies, GPC and native canvas
  randomization are enabled. The later privacy update adds a versioned custom
  Firefox/Gecko UA per profile; see `BROWSER_PRIVACY_IDENTITIES.md`.
- Remote debugging, debug logging, console output and password saving are off.
- Proxy connection failures do not fall back to direct connections.
- Proxy bypass lists, DNS prefetch, link prefetch, speculative connections and
  separate DNS-over-HTTPS resolution are disabled in the engine configuration.
- WebRTC is disabled in proxied modes to reduce non-proxy network paths.
  Direct mode remains explicitly identified as direct.
- TLS/certificate failures are not bypassed; active mixed content is blocked.
  The lock icon uses Gecko's verified security state, not the URL prefix alone.
- Camera, microphone, device location, local-network and other sensitive
  permissions are denied. Storage-access/persistent-storage requests require
  an explicit site-labelled prompt. Background tabs cannot get that prompt.
- There is no automatic external-app handoff that could silently bypass the
  profile's proxy. Unsupported URI schemes produce an error instead.
- Clearing browsing data asks for confirmation first.

## Limits and required device checks

The app's profiles still share one Android application UID and device. Separate
directories and engine lifetimes are **data separation**, not separate Android
users, per-profile UIDs, a VM boundary, or independent device fingerprints.
The local SOCKS listener is loopback-only but is not a security boundary against
another malicious app on the device. Proxy host resolution and network behavior
must be checked on the actual device/network before claiming zero leakage.

The optional geolocation content script now shares the privacy extension's
document-start registration. It is not a
hardware identity system and is not a substitute for permission enforcement.
No promise is made that websites cannot detect it or that it works on every page.

On a physical device, check at minimum:

1. Open Gmail and its sign-in/popup flows; capture `adb logcat` if any process
   still exits. Google's sign-in policy may reject embedded clients independently
   of app stability; this update does not circumvent that policy.
2. Open several tabs, navigate and search in each, switch repeatedly, close the
   active/background tab, and return from the background.
3. Set cookies, localStorage, IndexedDB, CacheStorage and a service worker in
   profile A. Open B and verify none are available; return to A and verify its
   own data persists. Repeat normal/private and after process/device restart.
4. Clear A, verify its site data and history are gone, then verify B is intact.
5. Test working, failing and incorrect-credential HTTP/SOCKS5 proxies; check
   DNS/WebRTC/IP behavior with a network capture and confirm no direct fallback.
6. Force-stop a content process and verify retry recovers the tab without
   selecting another tab. Rotate/recreate the activity and verify the controller
   and runtime are retained, not recreated in the same process.
7. Verify storage prompts show the requesting sites and are dismissed on tab
   switch/close; confirm sensitive permissions remain denied.

File upload/download UI and arbitrary external-app links are not implemented by
this change. They must not be represented as fully supported.
