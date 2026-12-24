package com.proxyplatform.browser

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BrowserLibraryTest {
    private val a = "https://example.com/a"
    private val b = "https://example.com/b"

    @Test fun visitsAreRecentFirstAndUpdateInsteadOfDuplicating() {
        val state = BrowserLibrary().visit(a, "First", 10).visit(b, "Second", 20).visit(a, "Updated", 30)
        assertEquals(listOf(a, b), state.history.map { it.url })
        assertEquals("Updated", state.history.first().title)
        assertEquals(30, state.history.first().time)
    }

    @Test fun historyHasDeterministicOldestEviction() {
        var state = BrowserLibrary()
        repeat(550) { state = state.visit("https://example.com/$it", "Page $it", it.toLong()) }
        assertEquals(500, state.history.size)
        assertEquals("https://example.com/549", state.history.first().url)
        assertEquals("https://example.com/50", state.history.last().url)
    }

    @Test fun disablingHistoryDoesNotEraseExistingHistoryOrRecordNewVisits() {
        val state = BrowserLibrary().visit(a, "First", 1).copy(rememberHistory = false)
        assertEquals(state, state.visit(b, "Second", 2))
    }

    @Test fun bookmarksAreIdempotentAndKeepTitles() {
        val state = BrowserLibrary().bookmark(a, "One", 1).bookmark(a, "Renamed", 2)
        assertEquals(1, state.bookmarks.size)
        assertEquals("Renamed", state.bookmarks.first().title)
    }

    @Test fun rejectsExecutableCredentialBearingAndLocalUrls() {
        for (url in listOf("javascript:alert(1)", "file:///secret", "https://u:p@example.com/",
            "intent://test", "about:config", "https://example.com/\n")) {
            assertEquals(emptyList<BrowserPage>(), BrowserLibrary().visit(url, "x", 1).history)
            assertEquals(emptyList<BrowserPage>(), BrowserLibrary().bookmark(url, "x", 1).bookmarks)
        }
    }

    @Test fun titlesHaveBoundedLength() {
        assertEquals(300, BrowserLibrary().visit(a, "x".repeat(1000), 1).history.first().title.length)
    }

    @Test fun snapshotNeverSavesPrivateUrlsOrTitles() {
        val snapshot = BrowserLibrary().captureSession(listOf(
            BrowserLiveTab("normal", a, "Normal", false),
            BrowserLiveTab("private", "https://private.example/", "Secret title", true),
        ), "private")
        val encoded = BrowserLibraryCodec.encode("profile-a", snapshot)
        assertEquals(listOf(BrowserSavedTab(a, "Normal")), snapshot.tabs)
        assertFalse(encoded.contains("private.example"))
        assertFalse(encoded.contains("Secret title"))
    }

    @Test fun snapshotPreservesSelectedNormalTabAfterPrivateTabsAreRemoved() {
        val state = BrowserLibrary().captureSession(listOf(
            BrowserLiveTab("a", a, "A", false),
            BrowserLiveTab("private", b, "private", true),
            BrowserLiveTab("b", b, "B", false),
        ), "b")
        assertEquals(1, state.selectedTab)
    }

    @Test fun allPrivateSessionProducesNoPersistedTabs() {
        assertTrue(BrowserLibrary().captureSession(listOf(BrowserLiveTab("p", a, "Private", true)), "p").tabs.isEmpty())
    }

    @Test fun restoreOffErasesSnapshotWithoutClosingLiveTabs() {
        val live = listOf(BrowserLiveTab("a", a, "A", false))
        assertTrue(BrowserLibrary(restoreTabs = false).captureSession(live, "a").tabs.isEmpty())
        assertEquals(1, live.size)
    }

    @Test fun snapshotBoundsTabCountAndKeepsBlankHomeTabs() {
        val live = (0 until 30).map { BrowserLiveTab("$it", "", "Home", false) }
        val state = BrowserLibrary().captureSession(live, "29")
        assertEquals(24, state.tabs.size)
        assertEquals("about:blank", state.tabs.first().url)
    }

    @Test fun roundTripPreservesUnicodeMetadataSettingsAndSession() {
        val original = BrowserLibrary(
            bookmarks = listOf(BrowserPage(a, "مقال عربي", 8)),
            history = listOf(BrowserPage(b, "عنوان", 9)),
            tabs = listOf(BrowserSavedTab(a, "تبويب"), BrowserSavedTab("about:blank")),
            selectedTab = 1, theme = "light", searchEngine = "brave",
            rememberHistory = false,
        )
        assertEquals(original, BrowserLibraryCodec.decode("أ", BrowserLibraryCodec.encode("أ", original)))
    }

    @Test(expected = IllegalArgumentException::class)
    fun anotherProfilesLibraryIsRejected() {
        BrowserLibraryCodec.decode("b", BrowserLibraryCodec.encode("a", BrowserLibrary()))
    }

    @Test(expected = IllegalArgumentException::class)
    fun futureVersionIsNotSilentlyOverwritten() {
        val json = JSONObject(BrowserLibraryCodec.encode("a", BrowserLibrary())).put("version", 99)
        BrowserLibraryCodec.decode("a", json.toString())
    }

    @Test fun invalidStoredPreferencesFallBackToSafeDefaults() {
        val json = JSONObject(BrowserLibraryCodec.encode("a", BrowserLibrary()))
            .put("theme", "injected").put("searchEngine", "https://attacker/")
            .put("selectedTab", -999)
        val state = BrowserLibraryCodec.decode("a", json.toString())
        assertEquals("system", state.theme)
        assertEquals("google", state.searchEngine)
        assertEquals(0, state.selectedTab)
    }

    @Test fun storedPrivateAndUnsafeTabRecordsCannotBeRestored() {
        val json = JSONObject(BrowserLibraryCodec.encode("a", BrowserLibrary()))
        val tabs = json.getJSONArray("tabs")
        tabs.put(JSONObject().put("url", a).put("private", true))
        tabs.put(JSONObject().put("url", "file:///secret"))
        tabs.put(JSONObject().put("url", b))
        assertEquals(listOf(b), BrowserLibraryCodec.decode("a", json.toString()).tabs.map { it.url })
    }

    @Test fun migrationOfUntitledLegacyEntriesDoesNotInventVisitTimes() {
        val original = BrowserLibrary(bookmarks = listOf(BrowserPage(a)), history = listOf(BrowserPage(b)))
        val restored = BrowserLibraryCodec.decode("a", BrowserLibraryCodec.encode("a", original))
        assertEquals(0L, restored.history.first().time)
        assertEquals("", restored.bookmarks.first().title)
    }

    @Test fun googleIsTheDefaultSearchEngine() {
        assertEquals("google", BrowserLibrary().searchEngine)
        assertEquals("https://www.google.com/search?q=hello%20world", BrowserLibrary().address("hello world"))
        // An explicitly saved choice is respected, not silently overridden.
        val saved = BrowserLibraryCodec.decode(
            "a", BrowserLibraryCodec.encode("a", BrowserLibrary(searchEngine = "duckduckgo")),
        )
        assertEquals("duckduckgo", saved.searchEngine)
    }

    @Test fun searchEngineOnlyChangesTextSearchesNotExplicitUrls() {
        for ((engine, prefix) in listOf("google" to "https://www.google.com/search?q=",
            "duckduckgo" to "https://duckduckgo.com/?q=", "brave" to "https://search.brave.com/search?q=")) {
            val state = BrowserLibrary(searchEngine = engine)
            assertEquals(prefix + "hello%20world", state.address("hello world"))
            assertEquals("https://www.google.com/search?q=keep", state.address("www.google.com/search?q=keep"))
            assertEquals(a, state.address(a))
            assertNull(state.address("javascript:alert(1)"))
        }
    }

    @Test fun selectedIndexIsClampedWhenPersistedTabWasRemoved() {
        val json = JSONObject(BrowserLibraryCodec.encode("a", BrowserLibrary(tabs = listOf(BrowserSavedTab(a)))))
            .put("selectedTab", 999)
        assertEquals(0, BrowserLibraryCodec.decode("a", json.toString()).selectedTab)
    }

    @Test fun downloadsAndDesktopModeRoundTrip() {
        val original = BrowserLibrary(
            desktopMode = true,
            downloads = listOf(
                BrowserDownload("report.pdf", "content://media/external/downloads/42", a, "application/pdf", 1234, 99),
            ),
        )
        assertEquals(original, BrowserLibraryCodec.decode("p", BrowserLibraryCodec.encode("p", original)))
    }

    @Test fun legacyLibraryWithoutDownloadsOrDesktopModeStillDecodes() {
        val json = JSONObject(BrowserLibraryCodec.encode("p", BrowserLibrary()))
        json.remove("downloads"); json.remove("desktopMode")
        val decoded = BrowserLibraryCodec.decode("p", json.toString())
        assertEquals(emptyList<BrowserDownload>(), decoded.downloads)
        assertFalse(decoded.desktopMode)
    }

    @Test fun storedDownloadsWithUnsafeUrisAreDropped() {
        val json = JSONObject(BrowserLibraryCodec.encode("p", BrowserLibrary()))
        val rows = json.getJSONArray("downloads")
        rows.put(JSONObject().put("name", "x").put("uri", "javascript:alert(1)"))
        rows.put(JSONObject().put("name", "../evil").put("uri", "content://media/external/downloads/1"))
        val decoded = BrowserLibraryCodec.decode("p", json.toString())
        assertEquals(1, decoded.downloads.size)
        assertEquals("evil", decoded.downloads.first().name)
    }

    @Test fun downloadListIsBoundedAndDeduplicatedByUri() {
        var state = BrowserLibrary()
        repeat(250) { index ->
            state = state.addDownload(BrowserDownload("f$index", "content://media/$index"))
        }
        assertEquals(BrowserLibrary.DOWNLOAD_LIMIT, state.downloads.size)
        state = state.addDownload(BrowserDownload("again", "content://media/249"))
        assertEquals(BrowserLibrary.DOWNLOAD_LIMIT, state.downloads.size)
        assertEquals("again", state.downloads.first().name)
        assertEquals(BrowserLibrary.DOWNLOAD_LIMIT - 1, state.removeDownload("content://media/249").downloads.size)
    }
}
