package com.proxyplatform.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserNetworkPolicyTest {
    @Test fun proxyAndUnknownModesExposeWebRtcWithProxyOnlyIceAndFailClosedQuic() {
        for (mode in listOf("profile", "vpn", "advanced", "", "DIRECT", "invalid")) {
            val prefs = BrowserNetworkPolicy.preferences(mode)
            assertEquals(true, prefs["media.peerconnection.enabled"])
            assertEquals(true, prefs["media.peerconnection.ice.proxy_only"])
            assertEquals(true, prefs["media.peerconnection.ice.proxy_only_if_behind_proxy"])
            assertEquals(true, prefs["media.peerconnection.ice.no_host"])
            assertEquals(true, prefs["media.peerconnection.ice.default_address_only"])
            assertEquals(true, prefs["media.peerconnection.ice.obfuscate_host_addresses"])
            assertEquals(false, prefs["network.http.http3.enable"])
            assertEquals(false, prefs["network.proxy.failover_direct"])
            assertEquals(false, prefs["network.proxy.allow_bypass"])
            assertEquals(true, prefs["network.dns.disableIPv6"])
            assertEquals(false, prefs["dom.battery.enabled"])
        }
    }

    @Test fun socksDnsUsesBothModernAndLegacyExplicitPreferences() {
        for (mode in listOf("profile", "vpn", "advanced", "", "invalid")) {
            val prefs = BrowserNetworkPolicy.preferences(mode)
            assertTrue(prefs.getValue("network.proxy.socks5_remote_dns"))
            assertTrue(prefs.getValue("network.proxy.socks_remote_dns"))
        }
    }

    @Test fun protocolChangesResetPersistedProxyEndpointsAndPac() {
        val resets = BrowserNetworkPolicy.resetProxyPreferences()
        for (protocol in listOf("http", "ssl", "socks")) {
            assertTrue(resets.contains("network.proxy.$protocol: \"\""))
            assertTrue(resets.contains("network.proxy.${protocol}_port: 0"))
        }
        assertTrue(resets.contains("network.proxy.autoconfig_url: \"\""))
        assertTrue(resets.contains("network.proxy.share_proxy_settings: false"))
        assertFalse(resets.any { it.startsWith("network.proxy.type:") })
    }

    @Test fun selectedProxyOverridesResetsWithoutDuplicateYamlKeys() {
        val prefs = BrowserNetworkPolicy.proxyPreferences(listOf(
            "network.proxy.type: 1", "network.proxy.http: \"127.0.0.1\"", "network.proxy.http_port: 8080",
        ))
        assertTrue(prefs.contains("network.proxy.http: \"127.0.0.1\""))
        assertTrue(prefs.contains("network.proxy.http_port: 8080"))
        assertTrue(prefs.contains("network.proxy.socks: \"\""))
        assertEquals(prefs.size, prefs.map { it.substringBefore(':') }.distinct().size)
    }

    @Test fun directModePreservesRealWebRtcWithoutFabricatingCandidates() {
        val prefs = BrowserNetworkPolicy.preferences("direct")
        assertTrue(prefs.getValue("media.peerconnection.enabled"))
        assertFalse(prefs.getValue("media.peerconnection.ice.proxy_only"))
        assertFalse(prefs.getValue("media.peerconnection.ice.proxy_only_if_behind_proxy"))
        assertTrue(prefs.getValue("network.http.http3.enable"))
        assertTrue(prefs.getValue("media.peerconnection.ice.no_host"))
        assertTrue(prefs.getValue("media.peerconnection.ice.obfuscate_host_addresses"))
    }

    @Test fun webrtcModeSupportsDisabledProxyAndPublicUdpPolicies() {
        val disabled = BrowserNetworkPolicy.preferences("profile", "disabled")
        assertEquals(false, disabled["media.peerconnection.enabled"])
        assertEquals(true, disabled["media.peerconnection.ice.proxy_only"])
        assertEquals(true, disabled["media.peerconnection.ice.no_host"])

        val publicMode = BrowserNetworkPolicy.preferences("profile", "public")
        assertEquals(true, publicMode["media.peerconnection.enabled"])
        assertEquals(true, publicMode["media.peerconnection.ice.proxy_only"])
        assertEquals(true, publicMode["media.peerconnection.ice.proxy_only_if_behind_proxy"])
        assertEquals(true, publicMode["media.peerconnection.ice.no_host"])
        assertEquals(true, publicMode["network.http.http3.enable"])

        val proxyMode = BrowserNetworkPolicy.preferences("profile", "proxy")
        assertEquals(true, proxyMode["media.peerconnection.enabled"])
        assertEquals(true, proxyMode["media.peerconnection.ice.proxy_only"])
        assertEquals(true, proxyMode["media.peerconnection.ice.proxy_only_if_behind_proxy"])
        assertEquals(false, proxyMode["network.http.http3.enable"])
    }

    @Test fun speculativeTrafficIsDisabledInEveryMode() {
        for (mode in listOf("direct", "profile", "vpn", "advanced", "")) {
            val prefs = BrowserNetworkPolicy.preferences(mode)
            assertFalse(prefs.getValue("network.predictor.enabled"))
            assertFalse(prefs.getValue("network.prefetch-next"))
            assertFalse(prefs.getValue("browser.urlbar.speculativeConnect.enabled"))
            assertTrue(prefs.getValue("network.dns.disablePrefetch"))
            assertTrue(prefs.getValue("network.dns.disablePrefetchFromHTTPS"))
        }
    }

    @Test fun unknownWebrtcModeFallsBackToProxyOnlyNeverPublic() {
        for (mode in listOf("profile", "vpn", "")) {
            val prefs = BrowserNetworkPolicy.preferences(mode, "totally-open")
            assertEquals(true, prefs["media.peerconnection.ice.proxy_only"])
            assertEquals(false, prefs["network.http.http3.enable"])
            assertEquals(false, prefs["network.proxy.failover_direct"])
            assertEquals(true, prefs["network.proxy.socks5_remote_dns"])
            assertEquals(true, prefs["network.dns.disableIPv6"])
        }
    }

    @Test fun directModeWithDisabledWebrtcStaysDisabledAndProxyOnly() {
        val prefs = BrowserNetworkPolicy.preferences("direct", "disabled")
        assertEquals(false, prefs["media.peerconnection.enabled"])
        assertEquals(true, prefs["media.peerconnection.ice.proxy_only"])
        assertEquals(true, prefs["media.peerconnection.ice.no_host"])
    }
}
