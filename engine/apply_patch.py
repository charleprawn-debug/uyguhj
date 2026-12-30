#!/usr/bin/env python3
"""Adds a fail-closed loopback UDP relay to Gecko 157's WebRTC sockets.

When KUN_UDP_RELAY=<port> is set, every UDP datagram ICE sends from a content
process goes to 127.0.0.1:<port>, prefixed with the RFC 1928 UDP header naming
the real destination, and only datagrams coming back from that port are
accepted. Nothing is ever sent directly. Without the variable Gecko is unchanged.

Usage: apply_patch.py <firefox source dir>
"""
import pathlib
import sys

root = pathlib.Path(sys.argv[1])


def edit(path, old, new):
    file = root / path
    text = file.read_text()
    count = text.count(old)
    if count != 1:
        sys.exit(f"{path}: expected exactly one match, found {count}: {old[:80]!r}")
    file.write_text(text.replace(old, new))


PARENT = "dom/network/UDPSocketParent.cpp"

edit("dom/network/UDPSocketParent.h", "  nsCOMPtr<nsISocketFilter> mFilter;\n",
     "  nsCOMPtr<nsISocketFilter> mFilter;\n"
     "  // Non-zero when WebRTC datagrams must go through the loopback relay.\n"
     "  uint16_t mKunRelayPort = 0;\n")

edit(PARENT, "NS_IMPL_ISUPPORTS(UDPSocketParent, nsIUDPSocketListener)\n",
     """NS_IMPL_ISUPPORTS(UDPSocketParent, nsIUDPSocketListener)

static uint16_t KunRelayPort() {
  const char* value = getenv("KUN_UDP_RELAY");
  int port = value ? atoi(value) : 0;
  return port > 0 && port < 65536 ? static_cast<uint16_t>(port) : 0;
}

static NetAddr KunLoopback(uint16_t aPort) {
  PRNetAddr prAddr;
  memset(&prAddr, 0, sizeof(prAddr));
  PR_StringToNetAddr("127.0.0.1", &prAddr);
  prAddr.inet.port = PR_htons(aPort);
  return NetAddr(&prAddr);
}

// The address ICE believes this socket has. It must never be loopback:
// nICEr refuses to pair a loopback local candidate with a non-loopback
// remote one, so reporting the real 127.0.0.1 bind address (which the
// default-address lookup socket does, poisoning local address selection)
// silently prevents every ICE check. A documentation-range placeholder
// keeps pairing working without revealing the real LAN address; the
// srflx candidate carries the proxy exit address sites should see.
static nsCString KunVirtualAddr(const nsCString& aRequested) {
  if (aRequested.IsEmpty() || aRequested.EqualsLiteral("0.0.0.0") ||
      aRequested.Find("127.") == 0) {
    return nsCString("192.0.2.1");
  }
  return aRequested;
}
""")

# Only the WebRTC sockets carry a STUN filter; other UDP users are untouched.
edit(PARENT, "  nsresult rv;\n\n  UDPSOCKET_LOG(\n      (\"%s: [this=%p] %s:%u addressReuse",
     "  nsresult rv;\n\n  mKunRelayPort = mFilter ? KunRelayPort() : 0;\n\n"
     "  UDPSOCKET_LOG(\n      (\"%s: [this=%p] %s:%u addressReuse")

edit(PARENT, "  if (aHost.IsEmpty()) {\n    rv = sock->Init(",
     """  if (mKunRelayPort) {
    if (aHost.FindChar(':') >= 0) {
      return NS_ERROR_FAILURE;  // IPv4 only
    }
    NetAddr local = KunLoopback(aPort);
    rv = sock->InitWithAddress(&local, mPrincipal, aAddressReuse,
                               /* optional_argc = */ 1);
  } else if (aHost.IsEmpty()) {
    rv = sock->Init(""")

# The child insists on the address it asked for; only the port is real.
# Wildcard/loopback requests get the virtual address instead (see above).
edit(PARENT, "  uint16_t port;\n  if (NS_FAILED(localAddr->GetPort(&port))) {\n    FireInternalError(__LINE__);\n    return IPC_OK();\n  }\n",
     "  uint16_t port;\n  if (NS_FAILED(localAddr->GetPort(&port))) {\n    FireInternalError(__LINE__);\n    return IPC_OK();\n  }\n\n"
     "  if (mKunRelayPort) {\n    addr = KunVirtualAddr(aAddressInfo.addr());\n  }\n")

# connect() is only used to learn the default local address. In relay mode
# it must not connect the loopback-bound socket to the outside, and the
# address it reports back must be the virtual one, not 127.0.0.1.
edit(PARENT, """  UDPSOCKET_LOG(("%s: %s:%u", __FUNCTION__, aAddressInfo.addr().get(),
                 aAddressInfo.port()));
  if (NS_FAILED(
          ConnectInternal(aSocket, aAddressInfo.addr(), aAddressInfo.port()))) {
""", """  UDPSOCKET_LOG(("%s: %s:%u", __FUNCTION__, aAddressInfo.addr().get(),
                 aAddressInfo.port()));
  if (mKunRelayPort) {
    SendConnectResponse(
        aReturnThread,
        UDPAddressInfo(KunVirtualAddr(mAddress.addr()), mAddress.port()));
    return;
  }
  if (NS_FAILED(
          ConnectInternal(aSocket, aAddressInfo.addr(), aAddressInfo.port()))) {
""")

edit(PARENT, """    case UDPSocketAddr::TNetAddr: {
      const NetAddr& addr(aAddr.get_NetAddr());
      rv = mSocket->SendWithAddress(&addr, aData.Elements(), aData.Length(),
                                    &count);
""", """    case UDPSocketAddr::TNetAddr: {
      const NetAddr& addr(aAddr.get_NetAddr());
      if (mKunRelayPort) {
        // RFC 1928 UDP header: RSV RSV FRAG ATYP DST.ADDR DST.PORT
        nsTArray<uint8_t> framed;
        framed.AppendElements("\\0\\0\\0", 3);
        uint16_t netPort;
        if (addr.raw.family == AF_INET) {
          framed.AppendElement(1);
          framed.AppendElements(
              reinterpret_cast<const uint8_t*>(&addr.inet.ip), 4);
          netPort = addr.inet.port;
        } else if (addr.raw.family == AF_INET6) {
          framed.AppendElement(4);
          framed.AppendElements(addr.inet6.ip.u8, 16);
          netPort = addr.inet6.port;
        } else {
          return;
        }
        framed.AppendElements(reinterpret_cast<const uint8_t*>(&netPort), 2);
        framed.AppendElements(aData);
        NetAddr relay = KunLoopback(mKunRelayPort);
        rv = mSocket->SendWithAddress(&relay, framed.Elements(),
                                      framed.Length(), &count);
        break;
      }
      rv = mSocket->SendWithAddress(&addr, aData.Elements(), aData.Length(),
                                    &count);
""")

edit(PARENT, """  const char* buffer = data.get();
  uint32_t len = data.Length();
""", """  const char* buffer = data.get();
  uint32_t len = data.Length();

  NetAddr relayedFrom;
  if (mKunRelayPort) {
    NetAddr sender;
    fromAddr->GetNetAddr(&sender);
    const uint8_t* raw = reinterpret_cast<const uint8_t*>(buffer);
    // Fail closed: only the relay may talk to this socket.
    if (sender.raw.family != AF_INET || !sender.IsLoopbackAddr() ||
        port != mKunRelayPort || len < 10 || raw[2] != 0) {
      return NS_OK;
    }
    PRNetAddr prAddr;
    memset(&prAddr, 0, sizeof(prAddr));
    uint32_t header;
    if (raw[3] == 1) {
      header = 10;
      prAddr.inet.family = PR_AF_INET;
      memcpy(&prAddr.inet.ip, raw + 4, 4);
      memcpy(&prAddr.inet.port, raw + 8, 2);
    } else if (raw[3] == 4 && len >= 22) {
      header = 22;
      prAddr.ipv6.family = PR_AF_INET6;
      memcpy(&prAddr.ipv6.ip, raw + 4, 16);
      memcpy(&prAddr.ipv6.port, raw + 20, 2);
    } else {
      return NS_OK;
    }
    char text[64];
    if (PR_NetAddrToString(&prAddr, text, sizeof(text)) != PR_SUCCESS) {
      return NS_OK;
    }
    ip.Assign(text);
    port = PR_ntohs(raw[3] == 1 ? prAddr.inet.port : prAddr.ipv6.port);
    relayedFrom = NetAddr(&prAddr);
    buffer += header;
    len -= header;
  }
""")

edit(PARENT, """    fromAddr->GetNetAddr(&addr);
    UDPSOCKET_LOG(("%s(%s:%d): Filtering incoming packet\"""", """    fromAddr->GetNetAddr(&addr);
    if (mKunRelayPort) {
      addr = relayedFrom;  // the filter must judge the real peer
    }
    UDPSOCKET_LOG(("%s(%s:%d): Filtering incoming packet\"""")

# proxy_only normally forbids UDP altogether. With the relay, UDP is the proxy.
PRSOCK = "dom/media/webrtc/transport/nr_socket_prsock.cpp"
edit(PRSOCK, "  if (config && config->GetForceProxy() && addr->protocol == IPPROTO_UDP) {\n    ABORT(R_REJECTED);\n  }\n",
     """  if (addr->protocol == IPPROTO_UDP) {
    if (getenv("KUN_UDP_RELAY")) {
      // Only the content-process IPC socket goes through the relay. Any other
      // process would send directly, so refuse it.
      if (XRE_IsParentProcess() || XRE_IsSocketProcess()) {
        ABORT(R_REJECTED);
      }
    } else if (config && config->GetForceProxy()) {
      ABORT(R_REJECTED);
    }
  }
""")

edit("dom/media/webrtc/transport/nricectx.cpp",
     "  if (proxy_config_->GetForceProxy()) {\n",
     "  if (proxy_config_->GetForceProxy() && !getenv(\"KUN_UDP_RELAY\")) {\n")

# A hidden host candidate (no_host, as proxy profiles use) is never
# trickle-paired in stock nICEr: pairing is inside the trickle-callback
# branch that hidden candidates skip, so it depends entirely on whether
# StartChecks happens after gathering. Pair initialized candidates even
# when hidden, without telling the page about them. Only the host
# candidate actually pairs; srflx/prflx pairing is a no-op in nICEr.
edit("dom/media/webrtc/transport/third_party/nICEr/src/ice/ice_ctx.cpp",
     """      if (ctx->trickle_cb && cand &&
          !nr_ice_ctx_hide_candidate(ctx, cand)) {
        ctx->trickle_cb(ctx->trickle_cb_arg, ctx, cand->stream, cand->component_id, cand);

        if (nr_ice_ctx_pair_new_trickle_candidates(ctx, cand)) {
          r_log(LOG_ICE,LOG_ERR, "ICE(%s): All could not pair new trickle candidate",ctx->label);
          /* But continue */
        }
      }
""",
     """      if (ctx->trickle_cb && cand &&
          !nr_ice_ctx_hide_candidate(ctx, cand)) {
        ctx->trickle_cb(ctx->trickle_cb_arg, ctx, cand->stream, cand->component_id, cand);
      }
      if (cand && getenv("KUN_UDP_RELAY")) {
        if (nr_ice_ctx_pair_new_trickle_candidates(ctx, cand)) {
          r_log(LOG_ICE,LOG_ERR, "ICE(%s): All could not pair new trickle candidate",ctx->label);
          /* But continue */
        }
      }
""")

print("KUN UDP relay patch applied")
