# Bounded proxy leak hardening

Proxy modes explicitly disable Gecko channel proxy bypass and direct failover.
Both SOCKS remote-DNS preferences are set: current Gecko uses
`network.proxy.socks5_remote_dns` for SOCKS5 and `socks_remote_dns` for SOCKS4.
HTTP, HTTPS, SOCKS and PAC settings are reset before applying the selected
transport, preventing settings from an older transport surviving a profile edit.
Explicit direct mode remains a deliberate opt-out, not an automatic fallback.
Existing WebRTC/HTTP3 suppression and DNS/speculative-prefetch restrictions remain.

The Android regression test uses two loopback servers: a recording HTTP proxy
and an origin trap. A positive control must reach the selected proxy without
touching the origin. After stopping the proxy, a second navigation must produce
a native connection error without any direct request reaching the origin.
It uses the real Gecko engine and does not access the public network.

This is an HTTP proxy-outage/loopback regression test, not packet-capture proof
covering DNS, IPv6, UDP, every Gecko background service, authentication failures,
or all embedded libraries. DNS to resolve the *upstream proxy hostname* itself
can still use Android's resolver; prefer an IP endpoint if that lookup matters.
The local SOCKS bridge remains unauthenticated and is not secured against other
apps on the device by this change. No device-wide VPN kill switch is claimed.
