package com.proxyplatform.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserNetworkPolicyTest {
    @Test fun proxyAndUnknownModesFailClosedForWebRtcAndQuic() {
        for (mode in listOf("profile", "vpn", "advanced", "", "DIRECT", "invalid")) {
            val prefs = BrowserNetworkPolicy.preferences(mode)
            assertEquals(false, prefs["media.peerconnection.enabled"])
            assertEquals(true, prefs["media.peerconnection.ice.proxy_only"])
            assertEquals(false, prefs["network.http.http3.enable"])
            assertEquals(false, prefs["network.proxy.failover_direct"])
        }
    }

    @Test fun directModePreservesRealWebRtcWithoutFabricatingCandidates() {
        val prefs = BrowserNetworkPolicy.preferences("direct")
        assertTrue(prefs.getValue("media.peerconnection.enabled"))
        assertFalse(prefs.getValue("media.peerconnection.ice.proxy_only"))
        assertTrue(prefs.getValue("network.http.http3.enable"))
        assertTrue(prefs.getValue("media.peerconnection.ice.no_host"))
        assertTrue(prefs.getValue("media.peerconnection.ice.obfuscate_host_addresses"))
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
}
