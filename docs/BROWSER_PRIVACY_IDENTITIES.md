# Per-profile privacy identities (v1 historical design)

> Current builds use [native fingerprint protection and encrypted profile libraries](BROWSER_NATIVE_PRIVACY_AND_ISOLATION.md);
> the synthetic values described here are no longer applied to web browsing.

> Superseded for new builds by [the interface and privacy update](BROWSER_INTERFACE_AND_PRIVACY_UPDATE.md).
> Identity v2 retains the v1 seed/device selection, but removes the unique UA
> build suffix and validates/migrates saved v1 state. The document below records
> the original implementation; its unique-UA and frozen-v1-UA claims no longer
> describe current behavior. Different profiles now intentionally share a
> conventional Firefox Android UA. The engine and real-device limitations below
> still apply.

## What the existing Canvas protection actually is

`BrowserActivity.applyLaunchConfig()` enables GeckoView fingerprinting protection
and passes `BrowserEnvironment.FINGERPRINTING_PROTECTION_OVERRIDES`, whose value
is `+CanvasRandomization`, to the normal, private, and baseline protections.
There is no custom Canvas hook to extend in this revision. That native protection
is retained, unchanged. Its seed/lifetime are managed by Gecko, not by the new
JavaScript seed. We have not proved that its output is invariant across app
restarts or origins.

The former `assets/kun-profile/profile.js` only overrode geolocation using an
asynchronous native message followed by an inline script, in the top frame.

## Identity persistence

`BrowserIdentity.derive()` uses domain-separated SHA-256 over the profile ID.
The v1 catalog selects a coherent Android model, OS version, mobile GPU family,
CSS screen dimensions and pixel ratio. A separately derived synthetic build
suffix distinguishes User-Agent strings without putting the raw profile ID in
them. This is a syntactically valid custom Firefox/Gecko mobile UA, **not a claim
that stock Firefox normally advertises this model/build format**.

The version, seed and UA are committed to `privacy-identity-v1.properties` in
the app-private, hashed profile directory before starting Gecko. On subsequent
starts they must match v1 derivation; corrupt or mismatched state blocks startup
instead of silently rotating the identity. The v1 derivation/catalog are frozen
by a golden test. Any future catalog/version change needs explicit migration.
Site-data clearing does not intentionally remove this application-owned file;
deleting the profile removes it along with the profile directory.

Distinct seeds do not imply every individual value differs: GPU strings and
screen sizes are intentionally drawn from a finite catalog and can coincide.
UA suffixes have 64 bits; collisions are very unlikely, not mathematically
impossible. The ID-derived seed is stable, not a secret or an access credential.

## Native identity and startup barrier

Gecko receives `general.useragent.override`, `general.appversion.override`, and
`general.platform.override` in its runtime config. Each session, including
unopened popup sessions, also gets the UA override through GeckoSessionSettings.
This targets HTTP headers as well as page properties, rather than changing
only `navigator.userAgent`.

The built-in extension's background requests immutable configuration once.
It dynamically registers the configured content script for HTTP(S) documents
at `document_start`, with `allFrames` and `matchAboutBlank`. GeckoView explicitly
allows the extension in private browsing before the native delegate is attached.
Native navigation stays disabled and no tab is created until the background
acknowledges successful registration. Failed installation/registration times
out after 15 seconds with an error; it never deliberately falls back to
unprotected browsing. Reopening the profile retries initialization.

`profile.js` uses Gecko's `wrappedJSObject` and `exportFunction` to install
page-realm getters and closures directly. It does not append an inline script
or use eval, so page inline-script CSP is not the injection mechanism.
The seed remains in extension scope, not a window property. The background and
native bridge do not send proxy/account credentials to content scripts.

This is a **startup registration barrier**, not proof that every individual
property override succeeded in every realm. It is not a watchdog for an
extension process that crashes after startup.

## Supported API transformations

- `Navigator.prototype`: matching UA, appVersion, platform.
- `Screen.prototype` and window DPR: configured portrait dimensions, swapped
  in landscape; matching available dimensions and 24-bit depth.
- Both WebGL context prototypes: return the catalog debug vendor/renderer
  only when Gecko returns a non-null value. Unsupported/disabled extensions,
  invalid receiver exceptions, context-loss behavior and other parameters
  are not intentionally replaced.
- `readPixels`: for valid, in-bounds RGBA/UNSIGNED_BYTE CPU reads, modify only
  the red channel's lowest bit using seed and framebuffer coordinates.
  Output is stable across reads and subregions, without a mutable RNG.
  WebGL2 destination offsets are respected. Alpha is untouched.
  Packed/float formats, PBO paths and nondefault WebGL2 pack layouts are
  deliberately skipped rather than incorrectly treated as RGBA byte arrays.
  Incomplete framebuffers and lost contexts are skipped. This is not a full
  reimplementation of WebGL validation; uncommon driver/format errors still
  require device testing. No `getError()` call consumes the site's GL error queue.
- `AudioBuffer.getChannelData`: quantize finite nonzero samples in [-1, 1]
  with a channel/sample-dependent seeded half-grid bit. Error is at most
  2^-20, output stays in [-1, 1], and repeated reads are idempotent.
  Preserve the native live-array return value rather than returning a copy.
  `copyFromChannel` uses the same backing data. Consequently reading can
  slightly affect later playback; this is a compatibility tradeoff.
- `BaseAudioContext.createOscillator`: a stable offset below 0.001 cent in
  initial detune, applying also to inherited OfflineAudioContext calls.
  A caller can explicitly reset detune; the API is not made immutable.
- Existing custom/off geolocation behavior is retained with exported methods
  and page-owned callback values. Watch cancellation is honored.

## WebRTC and networking

Proxied modes continue to set `media.peerconnection.enabled: false` in Gecko,
and `media.peerconnection.ice.proxy_only: true`; proxy failure does not enable
direct fallback. There is no JavaScript RTCPeerConnection substitute pretending
to enforce network routing.

Only explicit direct mode enables peer connections. Host ICE candidates are
suppressed with `media.peerconnection.ice.no_host: true` and interface selection
is restricted with `media.peerconnection.ice.default_address_only: true`.
Direct mode can still use the device's public network address for STUN/TURN:
it is not anonymous and is not a proxy mode. These preference settings must
be verified by packet capture on the pinned engine/device, not assumed to be
a proof of zero leakage.

## Important limits

This is not security parity with Firefox RFP or Brave Shields. Stable **unique**
values can themselves improve tracking within a profile, and uncommon UA/model
combinations or inconsistent unmodified surfaces can make a browser stand out.
It is a requested separation mechanism, not the anonymity set provided by
standardizing many users to the same fingerprint. No site-security bypass,
undetectability, or successful sign-in is promised.

Content scripts do not patch dedicated/shared/service workers, WebGL
OffscreenCanvas in workers, WebGPU, CSS media-query results, all screen/
orientation/viewport APIs, GPU limits/extensions, or every Audio API/constructor.
Native UA preferences may affect workers, but complete worker coherence has not
been verified. Firefox restricts extension access to some special pages; newly
created blank frames may be observable before content-script execution.
Saved original functions and unsupported readback routes are additional
limitations. The overrides can be detected by hostile page code.

Native Canvas randomization is retained, not replaced or made deterministically
dependent on our new seed. Canvas/WebGL canvas serialization is still governed
by Gecko's own policy. We do not claim the new seed controls those outputs.

## Verification

Local commands:

```sh
node --test android/browser/privacy-tests/*.test.cjs
cd android
bash gradlew :browser:lintDebug :browser:testDebugUnitTest :browser:assembleDebug --no-daemon
```

JavaScript contract tests use Node 22 and mock the page and extension APIs.
They check determinism, receiver/error contracts covered by the mocks, byte
offsets, untouched formats/packing, audio bounds/idempotence/live-array identity,
geolocation, and registration ordering/failure. They **do not run Gecko**.
BrowserIdentity's JUnit tests cover 1,000 sample IDs, persistence, corrupt/
cross-profile state, and the v1 golden identity. The browser workflow runs both
sets and attempts lint and APK assembly.

Required physical-device checks before claiming end-to-end success:

1. Serve a first-inline-script audit page under strict CSP. Check UA HTTP
   headers against navigator values, first page load, reload, redirects,
   popups, same/cross-origin frames, and normal/private tabs.
2. Record A's UA, WebGL byte hashes, AudioBuffer/offline output, screen and DPR.
   Repeat after force-stop/relaunch; compare to B, and then return to A.
   GPU/screen catalog values can repeat; byte/audio output and UA should be
   tested as combined identities, not assumed all individually unique.
3. Probe workers, blank frames, OffscreenCanvas and CSS media queries separately
   to characterize the documented unprotected surfaces.
4. Exercise WebGL1/2 valid/invalid reads, short buffers, subregions, framebuffer
   attachments, destination offsets, packed/float/PBO reads and context loss.
   Check GL error queues before and after; check playback and rendering quality.
5. Capture DNS, UDP, STUN, TURN and TCP traffic on working/failing HTTP and
   SOCKS proxies. Proxied modes must not establish peer connections or fall
   back to the device interface. Direct mode remains explicitly direct.
6. Test slow/failed extension startup and private-mode installation. Confirm
   navigation remains blocked rather than loading before registration.
7. Clear only A's site data and restart it; confirm its identity file remains
   and B's state is untouched. Test deleting A separately.
