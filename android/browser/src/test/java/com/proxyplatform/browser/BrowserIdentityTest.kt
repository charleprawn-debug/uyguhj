package com.proxyplatform.browser

import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserIdentityTest {
    @Test fun versionTwoKeepsTheLegacySeedWithoutIdentifyingBuildSuffix() {
        val identity = BrowserIdentity.derive("profile-default")
        assertEquals("42f60f743df0bc9a3a1d64c8fc0564be4c0934eecbc63d6b42aeb248d6d3c719", identity.seed)
        assertEquals(
            "Mozilla/5.0 (Android 13; Mobile; rv:157.0) Gecko/157.0 Firefox/157.0",
            identity.userAgent,
        )
    }

    @Test fun stableAcrossCallsAndRestarts() {
        val directory = Files.createTempDirectory("kun-identity").toFile()
        try {
            val first = BrowserIdentity.load(directory, "profile-a")
            assertEquals(first, BrowserIdentity.derive("profile-a"))
            assertEquals(first, BrowserIdentity.load(directory, "profile-a"))
            assertTrue(directory.resolve("privacy-identity-v2.properties").isFile)
        } finally { directory.deleteRecursively() }
    }

    @Test fun independentProfilesHaveDifferentSeedsButShareStandardUserAgents() {
        val identities = (0 until 1000).map { BrowserIdentity.derive("profile-$it") }
        assertEquals(1000, identities.map { it.seed }.toSet().size)
        assertTrue(identities.map { it.userAgent }.toSet().size in 1..3)
        assertTrue(identities.none { "Build/" in it.userAgent || it.seed in it.userAgent })
        assertTrue(identities.map { it.renderer }.toSet().size > 1)
        assertNotEquals(BrowserIdentity.derive("A"), BrowserIdentity.derive("a"))
    }

    @Test fun validCoherentMobileIdentity() {
        for (id in listOf("profile-default", "أ", "special/../profile")) {
            val identity = BrowserIdentity.derive(id)
            assertTrue(identity.seed.matches(Regex("[0-9a-f]{64}")))
            assertTrue(identity.userAgent.startsWith("Mozilla/5.0 (Android "))
            assertTrue(identity.userAgent.endsWith("rv:157.0) Gecko/157.0 Firefox/157.0"))
            assertEquals(identity.userAgent.removePrefix("Mozilla/"), identity.appVersion)
            assertEquals("Linux armv8l", identity.platform)
            assertFalse(identity.userAgent.any { it == '\n' || it == '\r' })
            assertTrue(identity.width < identity.height)
            assertTrue(identity.pixelRatio in 2.0..4.0)
        }
    }

    @Test fun identityIsNotRotatedByClearingGeckoSiteData() {
        val directory = Files.createTempDirectory("kun-identity").toFile()
        try {
            val identity = BrowserIdentity.load(directory, "persistent")
            directory.resolve("cache").mkdirs()
            directory.resolve("cache").deleteRecursively()
            assertEquals(identity, BrowserIdentity.load(directory, "persistent"))
        } finally { directory.deleteRecursively() }
    }

    @Test(expected = IllegalStateException::class)
    fun corruptedIdentityFailsClosedInsteadOfRotating() {
        val directory = Files.createTempDirectory("kun-identity").toFile()
        try {
            BrowserIdentity.load(directory, "persistent")
            directory.resolve("privacy-identity-v2.properties").writeText("version=2\nseed=corrupt")
            BrowserIdentity.load(directory, "persistent")
        } finally { directory.deleteRecursively() }
    }

    @Test(expected = IllegalStateException::class)
    fun identityCannotBeReusedForAnotherProfile() {
        val directory = Files.createTempDirectory("kun-identity").toFile()
        try {
            BrowserIdentity.load(directory, "a")
            BrowserIdentity.load(directory, "b")
        } finally { directory.deleteRecursively() }
    }

    @Test(expected = IllegalArgumentException::class)
    fun invalidProfileIsRejected() { BrowserIdentity.derive("") }

    @Test fun legacyIdentityMigratesWithoutLosingSeedOrSiteData() {
        val directory = Files.createTempDirectory("kun-migrate").toFile()
        try {
            val legacy = directory.resolve("privacy-identity-v1.properties")
            legacy.writeText(
                "version=1\nseed=42f60f743df0bc9a3a1d64c8fc0564be4c0934eecbc63d6b42aeb248d6d3c719\n" +
                    "userAgent=Mozilla/5.0 (Android 13; Mobile; SM-S918B Build/TP1A.220624.014.30576c0c5790b921; rv:157.0) Gecko/157.0 Firefox/157.0\n",
            )
            directory.resolve("cookies.sqlite").writeText("site data sentinel")
            val identity = BrowserIdentity.load(directory, "profile-default")
            assertEquals(BrowserIdentity.derive("profile-default"), identity)
            assertEquals(identity, BrowserIdentity.load(directory, "profile-default"))
            assertEquals("site data sentinel", directory.resolve("cookies.sqlite").readText())
            assertTrue(legacy.exists())
        } finally { directory.deleteRecursively() }
    }

    @Test(expected = IllegalStateException::class)
    fun corruptedLegacyStateCannotBeMigrated() {
        val directory = Files.createTempDirectory("kun-corrupt-migrate").toFile()
        try {
            directory.resolve("privacy-identity-v1.properties").writeText("version=1\nseed=corrupt")
            BrowserIdentity.load(directory, "profile-default")
        } finally { directory.deleteRecursively() }
    }

    @Test fun cloudLockedFingerprintSurvivesJsonRoundTripAndAppliesIdentically() {
        val directory = Files.createTempDirectory("kun-cloud-fp").toFile()
        try {
            val fp = BrowserIdentity.createFingerprint("cloud-prof-1", devicePresetId = "galaxy-s23-ultra", randomizeSeed = true)
            assertTrue(fp.isLocked)
            val restored = ProfileFingerprint.fromJson(fp.toJson())
            assertEquals(fp, restored)
            val loaded = BrowserIdentity.load(directory, "cloud-prof-1", restored)
            assertEquals(fp.seed, loaded.seed)
            assertEquals(fp.userAgent, loaded.userAgent)
            assertEquals(fp.vendor, loaded.vendor)
            assertEquals(fp.renderer, loaded.renderer)
            assertEquals(loaded, BrowserIdentity.load(directory, "cloud-prof-1", restored))
        } finally { directory.deleteRecursively() }
    }
}
