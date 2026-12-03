# Native fingerprint protection and profile isolation — 0.3.0

This supersedes the synthetic rendering/UA behavior described in previous browser
privacy documents. It is a measurable privacy improvement, not an undetectability
claim or an OS-level security boundary.

## Native identity, less custom fingerprint surface

- Removed JavaScript replacements for Navigator, Screen, DPR, WebGL readback/GPU
  names, AudioBuffer and oscillator detune. Repeated data access is no longer
  perturbed by custom seeded code.
- Removed session and runtime UA/appVersion/platform overrides. HTTP requests,
  documents, iframes and workers use Gecko's own supported identity behavior.
- No profile seed, synthetic hardware catalog values or UA are sent to the
  content extension. Legacy v1/v2 identity files remain validated for rollback;
  their derived values are not applied to browsing.
- Existing native Gecko fingerprinting protection, private-mode protection,
  baseline protection and canvas randomization remain enabled. This does not
  enable full Resist Fingerprinting or claim all fonts/sensors/TLS are normalized.
- The content script now implements only the selected location policy. Customized
  location/language/timezone can still distinguish users; they are not claimed to
  conceal a device. Geolocation remains permission-denied on the native side.

Native values may change when the engine/device updates; identities are not
promised to be unique, frozen or equal to another browser family. Worker/native
coherence must be checked against actual engine builds, not assumed from JS mocks.

## Authenticated per-profile library encryption

The history, bookmarks and saved-tab library now uses `browser-library-v2.enc`:

- AES-256-GCM with a fresh provider-generated 96-bit IV and a 128-bit tag.
- A separate Android Keystore key per profile, non-exportable through the API.
  Hardware backing is device-dependent and is not promised.
- Additional authenticated data binds the envelope to the hashed profile ID.
  Copying ciphertext between profiles fails even if a key were accidentally reused.
- Versioned envelope and bounded reads; authentication/format errors fail closed.
- Atomic file replacement; legacy JSON is profile-validated and encrypted before
  it is removed. Invalid encrypted state never falls back to stale plaintext.
- Full profile deletion removes its library key only after deleting profile data.

This encrypts the app's library, NOT all of Gecko's cookie/cache/IndexedDB files.
Those remain in Android's application-private per-profile directories and depend
on OS storage protection. Rooted/compromised Android and a running process that
can use its Keystore keys are outside this protection. Deleting plaintext cannot
guarantee forensic erasure from flash storage or historical device backups.

The legacy profile-wide proxy credential encryption is unchanged. The
unauthenticated local SOCKS bridge is not fixed by this change; localhost is not
an isolation boundary against other apps on the device.

## Session and callback isolation

Existing profile directories, context IDs, partitioned third-party cookies and
engine-process replacement between profiles are retained without changing
context IDs (which would log users out).

Callbacks from a closed, cleared or foreign-profile tab cannot update page state,
append visits, open popups or authorize storage requests. Pending permission
dialogs are dismissed when the app becomes inactive. These checks supplement,
not replace, Gecko's origin storage and sandboxing.

## Verification

- JVM tests: encryption randomization, wrong-key/profile binding, tampering,
  truncation and size limits, plus existing identity/network/library policies.
- JS tests: no synthetic native API replacements, no configuration seed/hardware
  leakage, preservation of native protection and fail-closed location/startup.
- Android Keystore/store tests: actual encryption and legacy migration, profile
  transplant rejection, corruption rejection and no fallback to plaintext.
- Real Gecko origin probe on loopback: profiles A → B → A, checking cookies,
  localStorage, IndexedDB, CacheStorage and ServiceWorker separation, plus
  sessionStorage disposal on process restart.
- The probe compares request/document/worker UA, worker platform/language and
  iframe screen/DPR values, and checks CSS viewport coherence.

The loopback server exists only in instrumentation code. These tests do not prove
DNS/UDP leak resistance, cryptographic independence of TLS fingerprints, all
partitioning scenarios, or security parity with audited mainstream browsers.
