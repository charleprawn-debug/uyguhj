package com.proxyplatform.browser

import java.nio.file.Files
import org.json.JSONObject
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

    @Test fun everyPresetAndGeneratedFingerprintIsCoherent() {
        for (preset in BrowserIdentity.presets) {
            val fp = BrowserIdentity.createFingerprint("p-${preset.id}", devicePresetId = preset.id)
            assertTrue(preset.id, fp.isCoherent)
            assertEquals(emptyList<String>(), fp.coherenceIssues)
        }
        repeat(200) { index ->
            assertTrue(BrowserIdentity.createFingerprint("auto-$index").isCoherent)
            assertTrue(
                BrowserIdentity.derive("auto-$index").toProfileFingerprint().isCoherent,
            )
        }
    }

    @Test fun incoherentCombinationsAreRejected() {
        val base = BrowserIdentity.createFingerprint("coherent", devicePresetId = "pixel-8")
        val incoherent = listOf(
            base.copy(vendor = "Qualcomm"),                       // GPU vendor/renderer mismatch
            base.copy(renderer = "Adreno (TM) 740"),              // GPU from another device
            base.copy(width = 360, height = 780),                 // screen from another device
            base.copy(pixelRatio = 3.0),                          // DPR from another device
            base.copy(hardwareConcurrency = 4),                   // core count mismatch
            base.copy(platform = "Win32"),                        // platform/UA mismatch
            base.copy(userAgent = base.userAgent.replace("Android 14", "Android 12")),
            base.copy(userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36"),
            base.copy(userAgent = base.userAgent.replace("rv:157.0", "rv:999.0")
                .replace("Gecko/157.0", "Gecko/999.0").replace("Firefox/157.0", "Firefox/999.0")),
            base.copy(devicePresetId = "galaxy-s22"),             // preset id vs cohort mismatch
            base.copy(seed = "not-a-seed"),
            base.copy(networkType = "ethernet"),
            base.copy(webrtcMode = "open"),
        )
        for (fp in incoherent) {
            assertFalse(fp.toString(), fp.isCoherent)
            assertTrue(fp.coherenceIssues.isNotEmpty())
        }
    }

    @Test(expected = IllegalStateException::class)
    fun lockedIncoherentFingerprintFailsClosedInsteadOfRendering() {
        val base = BrowserIdentity.createFingerprint("locked", devicePresetId = "pixel-7")
        BrowserIdentity.fromProfile("locked", base.copy(renderer = "Adreno (TM) 740"))
    }

    @Test fun olderEngineUserAgentIsNormalizedWithoutRotatingDevice() {
        val base = BrowserIdentity.createFingerprint("upgrade", devicePresetId = "pixel-7")
        val old = base.copy(
            userAgent = base.userAgent.replace("157.0", "128.0"),
        )
        assertTrue(old.isCoherent)
        val identity = BrowserIdentity.fromProfile("upgrade", old)
        assertEquals(base.userAgent, identity.userAgent)
        assertEquals(base.seed, identity.seed)
        assertEquals(base.renderer, identity.renderer)
    }

    @Test fun highProtectionNoIsolationRoundTripsAndDefaultsOff() {
        val fp = BrowserIdentity.createFingerprint("no-iso", highProtectionNoIsolation = true)
        assertTrue(fp.highProtectionNoIsolation)
        assertEquals(fp, ProfileFingerprint.fromJson(fp.toJson()))
        // Legacy JSON without the field (old clients/cloud rows) means isolation on.
        val legacy = fp.toJson().apply { remove("highProtectionNoIsolation") }
        assertEquals(false, ProfileFingerprint.fromJson(legacy)?.highProtectionNoIsolation)
        assertEquals(false, BrowserIdentity.createFingerprint("iso").highProtectionNoIsolation)
    }

    @Test fun noIsolationIncoherentFingerprintDoesNotBlockLaunch() {
        val base = BrowserIdentity.createFingerprint("no-iso-locked", devicePresetId = "pixel-7")
        val incoherent = base.copy(renderer = "Adreno (TM) 740", highProtectionNoIsolation = true)
        assertFalse(incoherent.isCoherent)
        // Real phone values render in this mode, so identity resolution must not fail closed.
        assertEquals(base.seed, BrowserIdentity.fromProfile("no-iso-locked", incoherent).seed)
    }

    @Test fun windowsFingerprintObjectRoundTripsUntouched() {
        // Opaque Windows-client object nested in the synced fingerprint JSON:
        // Android must preserve it verbatim through fromJson/toJson, through
        // regeneration (createFingerprint) and identity resolution
        // (toProfileFingerprint), without interpreting it.
        val windows = JSONObject()
            .put("version", 1)
            .put("seed", "b".repeat(64))
            .put("userAgent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:157.0) Gecko/20100101 Firefox/157.0")
            .put("screen", JSONObject().put("width", 1920).put("height", 1080))
            .put("fonts", org.json.JSONArray(listOf("Segoe UI", "Arial")))
        val base = BrowserIdentity.createFingerprint("win-shared", devicePresetId = "pixel-8")
        val shared = base.copy(windowsJson = windows.toString())
        assertTrue(shared.isCoherent) // windows object does not affect Android coherence

        val json = shared.toJson()
        assertEquals("b".repeat(64), json.getJSONObject("windows").getString("seed"))
        assertEquals(1920, json.getJSONObject("windows").getJSONObject("screen").getInt("width"))
        assertEquals("Arial", json.getJSONObject("windows").getJSONArray("fonts").getString(1))

        val restored = ProfileFingerprint.fromJson(json)!!
        // Semantic round-trip (key order in raw text may normalize).
        assertEquals(
            windows.getString("userAgent"),
            JSONObject(restored.windowsJson).getString("userAgent"),
        )
        assertEquals(restored, ProfileFingerprint.fromJson(restored.toJson()))
        assertEquals(base.seed, restored.seed)
        assertTrue(restored.isLocked)

        // Regeneration / resolution keep the windows object.
        val regenerated = BrowserIdentity.createFingerprint(
            "win-shared", randomizeSeed = true, windowsJson = restored.windowsJson,
        )
        assertEquals(restored.windowsJson, regenerated.windowsJson)
        val resolved = BrowserIdentity.fromProfile("win-shared", restored)
            .toProfileFingerprint(windowsJson = restored.windowsJson)
        assertEquals(restored.windowsJson, resolved.windowsJson)

        // Windows-only fingerprint (profile created on Windows): fromJson must
        // not drop it, or the next Android sync would erase it from the cloud.
        val windowsOnly = ProfileFingerprint.fromJson(JSONObject().put("windows", windows))
        assertTrue(windowsOnly != null)
        assertEquals(
            "b".repeat(64),
            windowsOnly!!.toJson().getJSONObject("windows").getString("seed"),
        )

        // Absent / non-object windows values stay absent; no key is emitted.
        assertEquals("", ProfileFingerprint.fromJson(base.toJson())!!.windowsJson)
        assertFalse(base.toJson().has("windows"))
        val nonObject = base.toJson().put("windows", "not-an-object")
        assertEquals("", ProfileFingerprint.fromJson(nonObject)!!.windowsJson)
    }

    @Test fun desktopUserAgentKeepsEngineVersion() {
        val identity = BrowserIdentity.derive("desktop")
        assertEquals(
            "Mozilla/5.0 (X11; Linux x86_64; rv:157.0) Gecko/20100101 Firefox/157.0",
            BrowserIdentity.desktopUserAgent(identity),
        )
    }
}
