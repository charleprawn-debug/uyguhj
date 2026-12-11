package com.proxyplatform.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

object SingBoxConfig {
    fun write(
        context: Context,
        protocol: String,
        host: String,
        port: Int,
        username: String,
        password: String,
        localPort: Int = 10808,
    ): File {
        val outbound = JSONObject()
            .put("type", if (protocol == "socks5") "socks" else protocol)
            .put("tag", "proxy")
            .put("server", host)
            .put("server_port", port)
        if (protocol in setOf("vmess", "vless", "trojan", "shadowsocks")) {
            outbound.put("multiplex", JSONObject().put("enabled", true).put("protocol", "smux").put("max_connections", 4))
        }
        if (username.isNotBlank()) {
            outbound.put("username", username)
            outbound.put("password", password)
        }

        val dns = JSONObject()
            .put("type", "https")
            .put("tag", "cloudflare-doh")
            .put("server", "1.1.1.1")
            .put("server_port", 443)
            .put("path", "/dns-query")
            .put("detour", "proxy")

        val config = JSONObject()
            .put("log", JSONObject().put("level", "error"))
            .put("dns", JSONObject()
                .put("servers", JSONArray().put(dns))
                .put("final", "cloudflare-doh")
                .put("strategy", "prefer_ipv4"))
            .put("inbounds", JSONArray().put(JSONObject()
                .put("type", "mixed")
                .put("tag", "mixed-in")
                .put("listen", "127.0.0.1")
                .put("listen_port", localPort)))
            .put("outbounds", JSONArray()
                .put(outbound)
                .put(JSONObject().put("type", "direct").put("tag", "direct")))
            .put("route", JSONObject()
                // This is the Android local-proxy mode, not a TUN. Let the
                // OS route outbound sockets instead of selecting a TUN NIC.
                .put("auto_detect_interface", false)
                .put("final", "proxy"))

        return File(context.filesDir, CONFIG_FILE).also {
            it.parentFile?.mkdirs()
            it.writeText(config.toString(2))
        }
    }

    /**
     * Same outbound/DNS/routing as [write], but the local inbound is a "tun"
     * device instead of a loopback mixed proxy. Used by [ProxyVpnService] —
     * the one-tap, no-Shizuku connection mode. sing-box then reads the TUN
     * file descriptor that Android's VpnService.Builder.establish() hands
     * back through [TunPlatformInterface.openTun].
     */
    fun writeTun(
        context: Context,
        protocol: String,
        host: String,
        port: Int,
        username: String,
        password: String,
        includeMockLocationInbound: Boolean = false,
        mtu: Int = TUN_MTU,
    ): File {
        val effectiveMtu = clampTunMtu(mtu)
        val outbound = JSONObject()
            .put("type", if (protocol == "socks5") "socks" else protocol)
            .put("tag", "proxy")
            .put("server", host)
            .put("server_port", port)
        if (protocol in setOf("vmess", "vless", "trojan", "shadowsocks")) {
            outbound.put("multiplex", JSONObject().put("enabled", true).put("protocol", "smux").put("max_connections", 4))
        }
        if (username.isNotBlank()) {
            outbound.put("username", username)
            outbound.put("password", password)
        }

        val dns = JSONObject()
            .put("type", "https")
            .put("tag", "cloudflare-doh")
            .put("server", "1.1.1.1")
            .put("server_port", 443)
            .put("path", "/dns-query")
            .put("detour", "proxy")

        val tunInbounds = JSONArray()
        // Browser companion traffic uses this local SOCKS endpoint even when
        // Android VPN is active. If the VPN service stops, the listener closes
        // and GeckoView cannot silently fall back to a direct connection.
        tunInbounds.put(JSONObject()
            .put("type", "mixed")
            .put("tag", "browser-proxy-in")
            .put("listen", "127.0.0.1")
            .put("listen_port", ProxyVpnService.BROWSER_PROXY_PORT))
        if (includeMockLocationInbound) {
            tunInbounds.put(JSONObject()
                .put("type", "mixed")
                .put("tag", "mock-location-in")
                .put("listen", "127.0.0.1")
                .put("listen_port", ProxyVpnService.MOCK_LOCATION_PROXY_PORT))
        }
        tunInbounds.put(JSONObject()
            .put("type", "tun")
            .put("tag", "tun-in")
            .put("interface_name", "proxyplatform")
            // Route both address families into Android's VPN. WebRTC can
            // choose IPv6, so omitting this address could leave IPv6 outside the TUN.
            .put("address", JSONArray().put(TUN_ADDRESS).put(TUN_IPV6_ADDRESS))
            .put("mtu", effectiveMtu)
            .put("auto_route", true)
            .put("strict_route", false)
            .put("stack", "gvisor")
            .put("sniff", false))

        val config = JSONObject()
            .put("log", JSONObject().put("level", "error"))
            .put("dns", JSONObject()
                .put("servers", JSONArray().put(dns))
                .put("final", "cloudflare-doh")
                .put("strategy", "prefer_ipv4"))
            .put("inbounds", tunInbounds)
            .put("outbounds", JSONArray()
                .put(outbound)
                .put(JSONObject().put("type", "direct").put("tag", "direct")))
            .put("route", JSONObject()
                // DNS from Android's TUN must be handled by sing-box. Without
                // this rule it can be sent as raw UDP through an HTTP proxy,
                // which cannot carry UDP and leaves every app without DNS.
                .put("rules", JSONArray().put(JSONObject()
                    .put("port", 53)
                    .put("action", "hijack-dns")))
                // sing-box's generic auto_detect_interface is not supported
                // on Android. The VpnService adapter protects sing-box's
                // outbound sockets through autoDetectInterfaceControl instead.
                // Enabling auto-detection here made DNS fail with
                // "no available network interface" on real Android devices.
                .put("auto_detect_interface", false)
                .put("final", "proxy"))

        return File(context.filesDir, TUN_CONFIG_FILE).also {
            it.parentFile?.mkdirs()
            it.writeText(config.toString(2))
        }
    }

    private const val CONFIG_FILE = "Config.json"
    private const val TUN_CONFIG_FILE = "ConfigTun.json"
    const val TUN_ADDRESS = "172.19.0.1/28"
    private const val TUN_IPV6_ADDRESS = "fdfe:dcba:9876::1/126"
    const val TUN_MTU_MIN = 1380
    const val TUN_MTU_MAX = 1400
    const val TUN_MTU = 1392

    /** Clamps any requested TUN MTU into the natural mobile network range [1380, 1400]. */
    fun clampTunMtu(requested: Int): Int =
        if (requested in TUN_MTU_MIN..TUN_MTU_MAX) requested else TUN_MTU

    /**
     * Derives a deterministic, natural mobile MTU (even value in [1380, 1400]) for a profile key
     * so each profile keeps a consistent MTU across reconnects without exposing low tunnel MTUs.
     */
    fun tunMtuForProfile(profileKey: String?): Int {
        val normalized = profileKey?.trim().orEmpty()
        if (normalized.isEmpty()) return TUN_MTU
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("kun/tun-mtu/v1/$normalized".toByteArray(Charsets.UTF_8))
        val bucketCount = ((TUN_MTU_MAX - TUN_MTU_MIN) / 2) + 1
        val unsigned = ((digest[0].toInt() and 0xff) shl 8) or (digest[1].toInt() and 0xff)
        return TUN_MTU_MIN + (unsigned % bucketCount) * 2
    }
}
