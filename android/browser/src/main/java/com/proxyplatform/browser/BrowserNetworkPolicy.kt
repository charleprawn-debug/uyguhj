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

    fun preferences(mode: String, udpProxySupported: Boolean = false): Map<String, Boolean> {
        val direct = mode == "direct"
        val prefs = linkedMapOf(
            "media.peerconnection.enabled" to true,
            "media.peerconnection.ice.proxy_only" to !direct,
            "media.peerconnection.ice.proxy_only_if_behind_proxy" to !direct,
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
            "network.prefetch-next" to false,
            "browser.urlbar.speculativeConnect.enabled" to false,
            // Avoid QUIC/UDP bypass in proxy modes (Gecko does not tunnel HTTP/3 over SOCKS5).
            "network.http.http3.enable" to direct,
        )
        if (!direct && udpProxySupported) {
            // Proxy verified to support SOCKS5 UDP ASSOCIATE: enable full proxied ICE (UDP + TCP)
            // while keeping ice.proxy_only=true and ice.no_host=true so real IPs can never leak.
            prefs["media.peerconnection.ice.tcp"] = true
            prefs["media.peerconnection.ice.relay_only"] = false
            prefs["media.peerconnection.ice.loopback"] = false
        }
        return prefs
    }
}
