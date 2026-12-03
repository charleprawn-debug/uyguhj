package com.proxyplatform.browser

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BrowserLibraryStoreTest {
    private val root get() = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
    private fun folder() = File(root, "library-test-${UUID.randomUUID()}").apply { mkdirs() }
    private fun profile() = "library-test-${UUID.randomUUID()}"

    @Test fun keystoreRoundTripAndLegacyMigrationPreserveData() {
        val directory = folder()
        val id = profile()
        try {
            val state = BrowserLibrary().visit("https://private.example/entry", "private title", 1)
                .bookmark("https://private.example/entry", "saved", 2)
            File(directory, "browser-library-v1.json").writeText(BrowserLibraryCodec.encode(id, state))
            assertEquals(state, BrowserLibraryStore(directory, id).load())
            assertEquals(state, BrowserLibraryStore(directory, id).load())
            assertFalse(File(directory, "browser-library-v1.json").exists())
            val stored = File(directory, "browser-library-v2.enc").readBytes()
            assertFalse(stored.toString(Charsets.ISO_8859_1).contains("private.example"))
        } finally { directory.deleteRecursively() }
    }

    @Test fun movingEncryptedDataToAnotherProfileIsRejected() {
        val a = folder()
        val b = folder()
        try {
            BrowserLibraryStore(a, profile()).save(BrowserLibrary())
            File(a, "browser-library-v2.enc").copyTo(File(b, "browser-library-v2.enc"))
            assertThrows(Exception::class.java) { BrowserLibraryStore(b, profile()).load() }
        } finally { a.deleteRecursively(); b.deleteRecursively() }
    }

    @Test fun corruptEncryptedDataNeverFallsBackToPlaintext() {
        val directory = folder()
        val id = profile()
        try {
            val state = BrowserLibrary()
            BrowserLibraryStore(directory, id).save(state)
            File(directory, "browser-library-v1.json").writeText(BrowserLibraryCodec.encode(id, state))
            val file = File(directory, "browser-library-v2.enc")
            val bytes = file.readBytes()
            bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
            file.writeBytes(bytes)
            assertThrows(Exception::class.java) { BrowserLibraryStore(directory, id).load() }
            assertArrayEquals(bytes, file.readBytes())
        } finally { directory.deleteRecursively() }
    }

    @Test fun legacyDataFromAnotherProfileCannotBeMigrated() {
        val directory = folder()
        try {
            val legacy = File(directory, "browser-library-v1.json")
            legacy.writeText(BrowserLibraryCodec.encode(profile(), BrowserLibrary()))
            assertThrows(Exception::class.java) { BrowserLibraryStore(directory, profile()).load() }
            assertTrue(legacy.exists())
            assertFalse(File(directory, "browser-library-v2.enc").exists())
        } finally { directory.deleteRecursively() }
    }
}
