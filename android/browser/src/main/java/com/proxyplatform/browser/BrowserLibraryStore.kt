package com.proxyplatform.browser

import android.util.AtomicFile
import java.io.File

/** Authenticated per-profile encryption, atomic replacement and validated legacy migration. */
internal class BrowserLibraryStore(directory: File, private val profileId: String) {
    private val file = AtomicFile(File(directory, "browser-library-v2.enc"))
    private val legacy = AtomicFile(File(directory, "browser-library-v1.json"))
    private val encryption by lazy {
        BrowserLibraryEncryption(BrowserLibraryKeys.get(profileId), profileId)
    }

    @Synchronized fun load(): BrowserLibrary? {
        if (exists(file)) {
            // An invalid current file must NEVER fall back to stale plaintext.
            val bytes = encryption.decrypt(readBounded(file, BrowserLibraryEncryption.MAX_ENVELOPE))
            val state = BrowserLibraryCodec.decode(profileId, bytes.toString(Charsets.UTF_8))
            legacy.delete()
            return state
        }
        if (!exists(legacy)) return null
        val state = BrowserLibraryCodec.decode(profileId,
            readBounded(legacy, BrowserLibraryEncryption.MAX_PLAINTEXT).toString(Charsets.UTF_8))
        save(state) // Delete plaintext only after successful encryption and atomic commit.
        return state
    }

    private fun exists(source: AtomicFile): Boolean =
        source.baseFile.exists() || File(source.baseFile.path + ".bak").exists()

    private fun readBounded(source: AtomicFile, limit: Int): ByteArray =
        source.openRead().use { input ->
            val buffer = java.io.ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                require(buffer.size() + count <= limit) { "Saved browser data is too large" }
                buffer.write(chunk, 0, count)
            }
            buffer.toByteArray()
        }

    @Synchronized fun save(state: BrowserLibrary) {
        val data = encryption.encrypt(BrowserLibraryCodec.encode(profileId, state).toByteArray(Charsets.UTF_8))
        val output = file.startWrite()
        try {
            output.write(data)
            file.finishWrite(output)
        } catch (failure: Exception) {
            file.failWrite(output)
            throw failure
        }
        legacy.delete()
    }
}
