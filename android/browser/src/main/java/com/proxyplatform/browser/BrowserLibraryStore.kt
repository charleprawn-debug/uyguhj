package com.proxyplatform.browser

import android.util.AtomicFile
import java.io.File

/** AtomicFile retains a recoverable previous version until the replacement is fully committed. */
internal class BrowserLibraryStore(directory: File, private val profileId: String) {
    private val file = AtomicFile(File(directory, "browser-library-v1.json"))

    @Synchronized fun load(): BrowserLibrary? {
        if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) return null
        require(file.baseFile.length() <= 12_000_000) { "Saved browser data is too large" }
        return BrowserLibraryCodec.decode(profileId, file.openRead().bufferedReader(Charsets.UTF_8).use { it.readText() })
    }

    @Synchronized fun save(state: BrowserLibrary) {
        val data = BrowserLibraryCodec.encode(profileId, state).toByteArray(Charsets.UTF_8)
        val output = file.startWrite()
        try {
            output.write(data)
            file.finishWrite(output)
        } catch (failure: Exception) {
            file.failWrite(output)
            throw failure
        }
    }
}
