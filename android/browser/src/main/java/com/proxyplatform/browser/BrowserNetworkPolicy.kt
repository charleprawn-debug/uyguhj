package com.proxyplatform.browser

/**
 * Native engine policy, not simulated ICE candidates. An HTTP/SOCKS proxy is not
 * a general UDP tunnel: fail closed for WebRTC unless direct mode is explicit.
 * Keep this pure so every launch mode can be covered without an Android device.
 */
internal object BrowserNetworkPolicy {
    fun preferences(mode: String): Map<String, Boolean> {
        val direct = mode == "direct"
        return linkedMapOf(
            "media.peerconnection.enabled" to direct,
            "media.peerconnection.ice.proxy_only" to !direct,
            "media.peerconnection.ice.no_host" to true,
            "media.peerconnection.ice.default_address_only" to true,
            "media.peerconnection.ice.obfuscate_host_addresses" to true,
            "network.proxy.failover_direct" to false,
            "network.predictor.enabled" to false,
            "network.dns.disablePrefetch" to true,
            "network.dns.disablePrefetchFromHTTPS" to true,
            "network.prefetch-next" to false,
            "browser.urlbar.speculativeConnect.enabled" to false,
            // Avoid QUIC/UDP paths in modes whose transport is a TCP proxy.
            "network.http.http3.enable" to direct,
        )
    }
}
