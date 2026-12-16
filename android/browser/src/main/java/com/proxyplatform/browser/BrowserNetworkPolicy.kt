package com.proxyplatform.browser

/**
 * Native engine policy, not simulated ICE candidates. Keep WebRTC APIs exposed
 * like a standard Android browser while forcing ICE through the configured proxy
 * and blocking host/LAN IP leaks in proxy modes.
 * Keep this pure so every launch mode can be covered without an Android device.
 */
internal object BrowserNetworkPolicy {
    /** Clear persisted settings before applying this launch's selected transport. */
    fun resetProxyPreferences(): List<String> = listOf(
        "network.proxy.http: \"\"",
        "network.proxy.http_port: 0",
        "network.proxy.ssl: \"\"",
        "network.proxy.ssl_port: 0",
        "network.proxy.socks: \"\"",
        "network.proxy.socks_port: 0",
        "network.proxy.autoconfig_url: \"\"",
        "network.proxy.share_proxy_settings: false",
    )

    fun proxyPreferences(selected: List<String>): List<String> =
        (resetProxyPreferences() + selected).associateBy { it.substringBefore(':') }.values.toList()

    fun preferences(mode: String, webrtcMode: String = "proxy"): Map<String, Boolean> {
        val direct = mode == "direct"
        val normalizedWebrtc = webrtcMode.lowercase().takeIf { it in setOf("proxy", "disabled", "public") } ?: "proxy"
        val webrtcEnabled = normalizedWebrtc != "disabled"
        // Always keep proxy_only locked in proxy modes so direct UDP STUN never leaks the real ISP IP;
        // in "public" (proxy-matched) mode, profile.js surfaces the verified proxy exit IP safely.
        val webrtcProxyOnly = when {
            normalizedWebrtc == "disabled" -> true
            else -> !direct
        }
        return linkedMapOf(
            "media.peerconnection.enabled" to webrtcEnabled,
            "media.peerconnection.ice.proxy_only" to webrtcProxyOnly,
            "media.peerconnection.ice.proxy_only_if_behind_proxy" to webrtcProxyOnly,
            "media.peerconnection.ice.no_host" to true,
            "media.peerconnection.ice.default_address_only" to true,
            "media.peerconnection.ice.obfuscate_host_addresses" to true,
            "network.proxy.failover_direct" to false,
            // Prevent channels with a bypass flag from silently ignoring the proxy.
            "network.proxy.allow_bypass" to direct,
            // Modern Gecko uses a separate SOCKS5 pref; the old name is for SOCKS4.
            "network.proxy.socks5_remote_dns" to true,
            "network.proxy.socks_remote_dns" to true,
            "network.predictor.enabled" to false,
            "network.dns.disablePrefetch" to true,
            "network.dns.disablePrefetchFromHTTPS" to true,
            "network.dns.disableIPv6" to !direct,
            "network.prefetch-next" to false,
            "browser.urlbar.speculativeConnect.enabled" to false,
            "dom.battery.enabled" to false,
            // Avoid QUIC/UDP paths in modes whose transport is a TCP proxy unless UDP/public WebRTC is enabled.
            "network.http.http3.enable" to (direct || normalizedWebrtc == "public"),
        )
    }
}
