package com.proxyplatform.browser

import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileStateArchiveTest {
    @Test fun roundTripsCookiesStorageIdentityAndLibraryAcrossDevices() {
        val deviceA = Files.createTempDirectory("priva-device-a").toFile()
        val deviceB = Files.createTempDirectory("priva-device-b").toFile()
        try {
            val profileId = "prof-cloud-1"
            val dirA = deviceA.resolve("profile").apply { mkdirs() }
            val dirB = deviceB.resolve("profile").apply { mkdirs() }

            // Essential Gecko session files
            dirA.resolve("cookies.sqlite").writeText("sqlite-cookies-v1")
            dirA.resolve("webappsstore.sqlite").writeText("legacy-local-storage")
            dirA.resolve("permissions.sqlite").writeText("site-permissions")
            dirA.resolve("storage/default/https+++app.example.com/ls").mkdirs()
            dirA.resolve("storage/default/https+++app.example.com/ls/data.sqlite").writeText("lsng-token-xyz")
            dirA.resolve("storage/default/https+++app.example.com/idb").mkdirs()
            dirA.resolve("storage/default/https+++app.example.com/idb/db.sqlite").writeText("indexeddb-state")
            BrowserIdentity.load(dirA, profileId)

            // Non-portable / cache files that MUST be excluded
            dirA.resolve("cache/big-blob.bin").apply { parentFile.mkdirs(); writeText("cached-media") }
            dirA.resolve("storage/default/https+++app.example.com/cache").mkdirs()
            dirA.resolve("storage/default/https+++app.example.com/cache/sw.bin").writeText("sw-cache-bloat")
            dirA.resolve("gecko-runtime.yaml").writeText("prefs: {}")
            dirA.resolve("browser-library-v2.enc").writeText("device-a-keystore-ciphertext")
            dirA.resolve("parent.lock").writeText("lock")

            val library = BrowserLibrary(
                bookmarks = listOf(BrowserPage("https://ads.example.com", "Ads Manager", 1700000000000L)),
                history = listOf(BrowserPage("https://app.example.com/dashboard", "Dashboard", 1700000001000L)),
                tabs = listOf(BrowserSavedTab("https://app.example.com/dashboard", "Dashboard")),
                selectedTab = 0,
                theme = "dark",
                searchEngine = "google",
            )

            val packed = ProfileStateArchive.pack(dirA, profileId, library)
            assertTrue(packed.hasCookies)
            assertTrue(packed.bytes.isNotEmpty())
            assertEquals(64, packed.sha256.length)

            val restored = ProfileStateArchive.unpack(dirB, profileId, packed.bytes, packed.sha256)
            assertNotNull(restored.library)
            assertEquals(library, restored.library)
            assertEquals("sqlite-cookies-v1", dirB.resolve("cookies.sqlite").readText())
            assertEquals("legacy-local-storage", dirB.resolve("webappsstore.sqlite").readText())
            assertEquals("site-permissions", dirB.resolve("permissions.sqlite").readText())
            assertEquals("lsng-token-xyz", dirB.resolve("storage/default/https+++app.example.com/ls/data.sqlite").readText())
            assertEquals("indexeddb-state", dirB.resolve("storage/default/https+++app.example.com/idb/db.sqlite").readText())

            // Exact same identity verified on Device B
            val identityB = BrowserIdentity.load(dirB, profileId)
            assertEquals(BrowserIdentity.derive(profileId), identityB)

            // Excluded files and sync metadata must not exist on Device B
            assertFalse(dirB.resolve("cache/big-blob.bin").exists())
            assertFalse(dirB.resolve("storage/default/https+++app.example.com/cache/sw.bin").exists())
            assertFalse(dirB.resolve("gecko-runtime.yaml").exists())
            assertFalse(dirB.resolve("browser-library-v2.enc").exists())
            assertFalse(dirB.resolve("manifest.json").exists())
            assertFalse(dirB.resolve("browser-library-sync.json").exists())
        } finally {
            deviceA.deleteRecursively()
            deviceB.deleteRecursively()
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsTamperedSha256() {
        val dir = Files.createTempDirectory("priva-tamper").toFile()
        try {
            val packed = ProfileStateArchive.pack(dir, "prof-1", BrowserLibrary())
            ProfileStateArchive.unpack(dir, "prof-1", packed.bytes, "0".repeat(64))
        } finally { dir.deleteRecursively() }
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsCrossProfileArchive() {
        val dirA = Files.createTempDirectory("priva-cross-a").toFile()
        val dirB = Files.createTempDirectory("priva-cross-b").toFile()
        try {
            dirA.resolve("cookies.sqlite").writeText("profile-a-cookie")
            val packed = ProfileStateArchive.pack(dirA, "profile-a", BrowserLibrary())
            ProfileStateArchive.unpack(dirB, "profile-b", packed.bytes, packed.sha256)
        } finally {
            dirA.deleteRecursively()
            dirB.deleteRecursively()
        }
    }

    @Test fun compressesLargeSqliteStateLosslesslyAndSkipsVolatileShm() {
        val dirA = Files.createTempDirectory("priva-comp-a").toFile()
        val dirB = Files.createTempDirectory("priva-comp-b").toFile()
        try {
            val payload = "session_cookie_token=abcdef0123456789; path=/; secure;\n".repeat(1500)
            dirA.resolve("cookies.sqlite").writeText(payload)
            dirA.resolve("cookies.sqlite-shm").writeText("volatile-shm-index")
            val packed = ProfileStateArchive.pack(dirA, "prof-compress", BrowserLibrary())
            assertTrue("Best-compression ZIP must shrink repetitive SQLite data significantly", packed.bytes.size < payload.length / 4)
            ProfileStateArchive.unpack(dirB, "prof-compress", packed.bytes, packed.sha256)
            assertEquals(payload, dirB.resolve("cookies.sqlite").readText())
            assertFalse(dirB.resolve("cookies.sqlite-shm").exists())
        } finally {
            dirA.deleteRecursively()
            dirB.deleteRecursively()
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsPathTraversalZipEntries() {
        val dir = Files.createTempDirectory("priva-zipslip").toFile()
        try {
            val out = ByteArrayOutputStream()
            ZipOutputStream(out).use { zip ->
                zip.putNextEntry(ZipEntry("../evil.txt"))
                zip.write("boom".toByteArray())
                zip.closeEntry()
            }
            val bytes = out.toByteArray()
            ProfileStateArchive.unpack(dir, "prof-1", bytes, ProfileStateArchive.sha256Hex(bytes))
        } finally { dir.deleteRecursively() }
    }
}
