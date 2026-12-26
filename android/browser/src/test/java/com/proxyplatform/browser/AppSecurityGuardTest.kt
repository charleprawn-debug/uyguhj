package com.proxyplatform.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppSecurityGuardTest {
    @Test
    fun obfuscatedStringsDecodeToExpectedIndicators() {
        assertEquals("/proc/self/status", ObfuscatedStrings.PROC_SELF_STATUS)
        assertEquals("/proc/self/maps", ObfuscatedStrings.PROC_SELF_MAPS)
        assertEquals("com.proxyplatform.browser", ObfuscatedStrings.EXPECTED_PACKAGE)
        assertTrue(ObfuscatedStrings.HOOK_TOKENS.contains("frida"))
        assertTrue(ObfuscatedStrings.HOOK_TOKENS.contains("xposed"))
    }

    @Test
    fun tracerPidDetectsAttachedDebugger() {
        val clean = "Name:\tbrowser\nPid:\t1234\nTracerPid:\t0\n"
        val traced = "Name:\tbrowser\nPid:\t1234\nTracerPid:\t4321\n"
        assertFalse(SecurityInspectors.hasTracerPid(clean))
        assertTrue(SecurityInspectors.hasTracerPid(traced))
    }

    @Test
    fun mapsInspectorDetectsInstrumentationLibraries() {
        val cleanMaps = "7f890000-7f8a0000 r-xp 00000000 /system/lib64/libc.so\n"
        val fridaMaps = "7f890000-7f8a0000 r-xp 00000000 /data/local/tmp/re.frida.server/frida-agent-64.so\n"
        val lsposedMaps = "7f890000-7f8a0000 r-xp 00000000 /data/adb/lspd/liblsposed.so\n"
        assertFalse(SecurityInspectors.hasInstrumentationInMaps(cleanMaps))
        assertTrue(SecurityInspectors.hasInstrumentationInMaps(fridaMaps))
        assertTrue(SecurityInspectors.hasInstrumentationInMaps(lsposedMaps))
    }

    @Test
    fun tcpInspectorDetectsDefaultFridaListeningPort() {
        val cleanTcp = "  sl  local_address rem_address   st\n   0: 0100007F:1F90 00000000:0000 0A\n"
        val fridaTcp = "  sl  local_address rem_address   st\n   0: 00000000:69A2 00000000:0000 0A\n"
        assertFalse(SecurityInspectors.hasFridaListeningPort(cleanTcp))
        assertTrue(SecurityInspectors.hasFridaListeningPort(fridaTcp))
    }

    @Test
    fun signingCertificateComparisonNormalizesColonsAndCase() {
        val expected = "AA:BB:CC:DD:EE:FF:00:11"
        assertTrue(SecurityInspectors.isSignatureMatching(listOf("aabbccddeeff0011"), expected))
        assertFalse(SecurityInspectors.isSignatureMatching(listOf("1122334455667788"), expected))
        assertTrue(SecurityInspectors.isSignatureMatching(listOf("1122334455667788"), ""))
    }
}
