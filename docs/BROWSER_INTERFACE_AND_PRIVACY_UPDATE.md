# Browser interface and privacy update

> The identity and library-storage sections below describe version 0.2.0.
> For current native identity, encryption and isolation behavior, see
> [version 0.3.0](BROWSER_NATIVE_PRIVACY_AND_ISOLATION.md).

## Interface

- The address bar now has 4 dp vertical margins instead of 12 dp and a 48 dp
  minimum row instead of 56 dp. System status-bar insets and touch targets remain.
- The bottom navigation dock is rendered only on the start page, and not while
  editing the address. Web pages use the reclaimed height.
- During browsing, tabs and menu are available in the top bar. Home, back and
  forward are also available in the menu; Android Back retains its existing action.
- Sheets open expanded; menu navigation uses one compact row so primary page
  actions remain accessible without first expanding the sheet.
- Snackbar placement follows the dock visibility. Returning home stops the page
  and clears stale loading/security state before showing the start page.

## WebRTC: real transport policy, not simulation

`BrowserNetworkPolicy` emits native Gecko preferences. HTTP and SOCKS proxies
cannot be assumed to carry arbitrary UDP/STUN traffic. Therefore profile, VPN,
advanced, missing and unrecognized modes disable WebRTC and HTTP/3. Direct mode
retains native WebRTC, disables host candidates and enables host obfuscation.
Public STUN/TURN addresses can still expose the public connection in direct mode.
The connection sheet explains this distinction and the effect on calling sites.

No fake `RTCPeerConnection`, ICE candidates, IP addresses or successful calls are
manufactured. Proxied WebRTC calls deliberately remain unavailable. Supporting
them safely requires a separately designed and tested TURN-only transport, not a
cosmetic JavaScript patch.

Speculative connections, DNS prefetch, prediction, prefetch and direct proxy
failover are disabled. These preferences are defense in depth, not a substitute
for packet-capture tests against the actual Gecko build and proxy infrastructure.

## Identity version 2

The old UA included a synthetic per-profile build suffix. It unnecessarily
distinguished profiles and was not conventional Firefox Android syntax. Version 2
uses the standard Android/mobile/rv/Gecko/Firefox form, without model or build
tokens. Its major version matches the pinned GeckoView dependency, enforced by a
contract test. Different profiles intentionally share a UA.

Migration validates the existing v1 seed and UA, retains the seed and selected
device/rendering values, writes and synchronizes v2 identity state, and preserves
v1 for rollback. Cookies, bookmarks, profile directories and site storage are not
deleted. A site may notice the UA change and request reauthentication. Invalid
identity state fails closed instead of silently assigning a new identity.

The content-script protocol remains version 1; it is independent of persisted
identity versions. Its initialization retries are bounded. Native environment
messages are accepted from the extension background only; content scripts no
longer receive native messaging permission.

## Isolation scope and honest limitations

Existing per-profile disk directories, context IDs, partitioned cookies and
engine-process restart on profile changes remain in place. The existing seeded
rendering protections and native canvas protection remain enabled.

This does not turn Gecko into Chromium, create separate physical devices or
guarantee undetectability. Page scripts, workers, CSS media queries, fonts,
graphics capabilities, TLS and engine behavior can still reveal inconsistencies.
Do not interpret synthetic screen/GPU values as real hardware isolation. Profile
isolation separates browser data, not Android's application UID or the device OS.

## Verification

- JVM tests cover v1-to-v2 migration, corruption rejection, stable profile seeds,
  conventional UAs and network policy in every launch mode.
- JavaScript contract tests cover initialization, permission reduction, retry
  exhaustion, UA/dependency alignment and existing rendering/geolocation behavior.
- Android instrumentation tests cover home/result toolbar behavior, editing,
  tab/menu actions and the actual Gecko startup/restoration flow.
- Real-device testing is still needed for orientation, keyboard resizing,
  profile-to-profile cookie separation, direct/proxied DNS and UDP packet capture.
  Unit tests alone cannot establish leak resistance or visual correctness.
