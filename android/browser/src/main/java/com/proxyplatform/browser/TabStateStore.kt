package com.proxyplatform.browser

import android.util.AtomicFile
import java.io.File

/**
 * Tab states may contain typed text, so they are encrypted like the library.
 * Device-local: this file is not part of the cloud sync archive.
 */
internal class TabStateStore(directory: File, private val profileId: String) {
    private val file = AtomicFile(File(directory, "tab-states-v1.enc"))
    private val encryption by lazy {
        BrowserLibraryEncryption(BrowserLibraryKeys.get(profileId), profileId)
    }

    /** Losing tab state only means reloading by address, so failures are not fatal. */
    @Synchronized fun load(): List<SavedTabState> = runCatching {
        TabStates.decode(encryption.decrypt(file.readFully()).toString(Charsets.UTF_8))
    }.getOrDefault(emptyList())

    @Synchronized fun save(tabs: List<SavedTabState>) {
        if (tabs.isEmpty()) {
            file.delete()
            return
        }
        val data = encryption.encrypt(TabStates.encode(tabs).toByteArray(Charsets.UTF_8))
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
