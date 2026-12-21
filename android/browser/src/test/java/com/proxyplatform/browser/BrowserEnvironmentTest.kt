package com.proxyplatform.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserEnvironmentTest {
    @Test
    fun acceptsAndCanonicalizesLanguageLists() {
        assertEquals("en-CA,en-US", BrowserEnvironment.normalizeAcceptLanguages(" en-ca, en-us "))
        assertEquals("ar-SA", BrowserEnvironment.normalizeAcceptLanguages("ar-sa"))
    }

    @Test
    fun rejectsMalformedOrOversizedLanguageLists() {
        assertNull(BrowserEnvironment.normalizeAcceptLanguages("en-US,not a tag"))
        assertNull(BrowserEnvironment.normalizeAcceptLanguages("en-US,fr-FR,de-DE,es-ES,it-IT,pt-BR,ja-JP"))
        assertNull(BrowserEnvironment.normalizeAcceptLanguages(""))
    }

    @Test
    fun proxyLanguageListUsesExitCountryAndNeverAddsTheDeviceLocale() {
        val canadaLanguages = BrowserEnvironment.proxyAcceptLanguages("ca")
        assertEquals("en-CA,en-US", canadaLanguages)
        assertFalse("ar-SY" in canadaLanguages)
        assertEquals("en-US", BrowserEnvironment.proxyAcceptLanguages("unknown"))
    }

    @Test
    fun requestedLocalesPreservesOnlyConfiguredTags() {
        assertEquals(listOf("en-CA", "en-US"), BrowserEnvironment.requestedLocales("en-CA,en-US").toList())
        assertEquals(listOf("en-US"), BrowserEnvironment.requestedLocales("malformed tag").toList())
    }

    @Test
    fun acceptsIanaTimeZonesAndUtc() {
        assertEquals("America/Toronto", BrowserEnvironment.normalizeTimeZone(" America/Toronto "))
        assertEquals("UTC", BrowserEnvironment.normalizeTimeZone("UTC"))
    }

    @Test
    fun rejectsUnknownOrMalformedTimeZonesInsteadOfFallingBackToGmt() {
        assertNull(BrowserEnvironment.normalizeTimeZone("America/NotARealCity"))
        assertNull(BrowserEnvironment.normalizeTimeZone("America/\nToronto"))
        assertNull(BrowserEnvironment.normalizeTimeZone(""))
    }

    @Test
    fun proxyTimeZoneUsesOnlyValidatedProxyZoneAndFallsBackToUtc() {
        assertEquals("America/Toronto", BrowserEnvironment.proxyTimeZone("America/Toronto"))
        assertEquals("UTC", BrowserEnvironment.proxyTimeZone("not/a-zone"))
        assertEquals("UTC", BrowserEnvironment.proxyTimeZone(""))
    }

    @Test
    fun fingerprintingOverridesDisableSyntheticGpuPdfBuildIdAndNetInfoTargets() {
        val tokens = BrowserEnvironment.FINGERPRINTING_PROTECTION_OVERRIDES.split(',')
        assertTrue("-WebGLRenderCapability" in tokens)
        assertTrue("-WebGLRenderInfo" in tokens)
        assertTrue("-WebGLSanitize" in tokens)
        assertTrue("-CanvasRandomization" in tokens)
        assertTrue("-CanvasImageExtractionPrompt" in tokens)
        assertTrue("-PdfjsSpoof" in tokens)
        assertTrue("-NavigatorBuildID" in tokens)
        assertTrue("-NetworkConnection" in tokens)
        assertEquals("20181001000000", BrowserEnvironment.GECKO_BUILD_ID)
    }

    @Test
    fun coherenceAcceptsResolvedProxyEnvironment() {
        assertEquals(
            emptyList<String>(),
            BrowserEnvironment.coherenceIssues("ar-SA,en-US", "Asia/Riyadh", "resolved", "24.71", "46.67"),
        )
        assertEquals(
            emptyList<String>(),
            BrowserEnvironment.coherenceIssues("en-US", "UTC", "off", "", ""),
        )
    }

    @Test
    fun coherenceRejectsSyntheticLocationWithoutCoordinates() {
        assertTrue(
            "coordinates" in BrowserEnvironment.coherenceIssues("en-US", "Europe/London", "resolved", "", ""),
        )
        assertTrue(
            "coordinates" in BrowserEnvironment.coherenceIssues("en-US", "Europe/London", "custom", "91", "0"),
        )
        assertTrue(
            "coordinates" in BrowserEnvironment.coherenceIssues("en-US", "Europe/London", "custom", "10", ""),
        )
        assertTrue(
            "locationMode" in BrowserEnvironment.coherenceIssues("en-US", "Europe/London", "gps", "", ""),
        )
        assertTrue(
            "timeZone" in BrowserEnvironment.coherenceIssues("en-US", "Not/AZone", "off", "", ""),
        )
        assertTrue(
            "language" in BrowserEnvironment.coherenceIssues("not a tag", "UTC", "off", "", ""),
        )
    }

    @Test
    fun ipv4ValidationRejectsLeadingZerosAndOverflow() {
        assertTrue(BrowserEnvironment.isValidIpv4("203.0.113.7"))
        assertFalse(BrowserEnvironment.isValidIpv4("203.0.113.256"))
        assertFalse(BrowserEnvironment.isValidIpv4("203.0.113.07"))
        assertFalse(BrowserEnvironment.isValidIpv4("203.0.113"))
        assertFalse(BrowserEnvironment.isValidIpv4(""))
        assertFalse(BrowserEnvironment.isValidIpv4("example.com"))
    }
}
