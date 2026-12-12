package com.proxyplatform.browser

import org.json.JSONArray
import org.json.JSONObject

internal data class BrowserPage(val url: String, val title: String = "", val time: Long = 0L)
internal data class BrowserSavedTab(val url: String, val title: String = "", val state: String = "")
internal data class BrowserLiveTab(val id: String, val url: String, val title: String, val privateMode: Boolean, val state: String = "")

/** Profile-local, immutable state; no credentials, private tabs or private history belong here. */
internal data class BrowserLibrary(
    val bookmarks: List<BrowserPage> = emptyList(),
    val history: List<BrowserPage> = emptyList(),
    val tabs: List<BrowserSavedTab> = emptyList(),
    val selectedTab: Int = 0,
    val theme: String = "system",
    val searchEngine: String = "google",
    val restoreTabs: Boolean = true,
    val rememberHistory: Boolean = true,
) {
    fun visit(url: String, title: String, now: Long): BrowserLibrary =
        if (!rememberHistory || !safePage(url)) this else copy(
            history = (listOf(BrowserPage(url, title.take(300), now)) +
                history.filterNot { it.url == url }).take(HISTORY_LIMIT),
        )

    fun bookmark(url: String, title: String, now: Long): BrowserLibrary =
        if (!safePage(url)) this else copy(
            bookmarks = (listOf(BrowserPage(url, title.take(300), now)) +
                bookmarks.filterNot { it.url == url }).take(BOOKMARK_LIMIT),
        )

    fun address(raw: String): String? = BrowserPolicy.webAddress(raw, searchEngine)

    fun captureSession(live: List<BrowserLiveTab>, selectedId: String?): BrowserLibrary {
        val normal = live.filter { !it.privateMode && (safePage(it.url) || it.url.isBlank() || it.url == "about:blank") }
            .take(TAB_LIMIT)
        val selected = normal.indexOfFirst { it.id == selectedId }
        return copy(
            tabs = if (restoreTabs) normal.map {
                BrowserSavedTab(
                    url = it.url.ifBlank { "about:blank" },
                    title = it.title.take(300),
                    state = it.state.take(TAB_STATE_LIMIT),
                )
            } else emptyList(),
            selectedTab = (if (selected >= 0) selected else selectedTab).coerceIn(0, (normal.size - 1).coerceAtLeast(0)),
        )
    }

    companion object {
        const val HISTORY_LIMIT = 500
        const val BOOKMARK_LIMIT = 500
        const val TAB_LIMIT = 24
        const val TAB_STATE_LIMIT = 131_072
        val themes = setOf("system", "dark", "light")
        val engines = setOf("google", "duckduckgo", "brave")
        fun safePage(url: String): Boolean =
            url.length <= 8192 && (url.startsWith("https://") || url.startsWith("http://")) &&
                BrowserPolicy.webAddress(url) == url
    }
}

/** Versioned codec tested on the JVM as well as Android; bounds all persisted lists and strings. */
internal object BrowserLibraryCodec {
    fun encode(profileId: String, state: BrowserLibrary): String {
        require(state.bookmarks.size <= BrowserLibrary.BOOKMARK_LIMIT) { "Bookmark limit exceeded" }
        require(state.history.size <= BrowserLibrary.HISTORY_LIMIT) { "History limit exceeded" }
        fun pages(items: List<BrowserPage>) = JSONArray().apply {
            items.forEach { put(JSONObject().put("url", it.url).put("title", it.title).put("time", it.time)) }
        }
        return JSONObject()
            .put("version", 1).put("profile", BrowserPolicy.profileKey(profileId))
            .put("bookmarks", pages(state.bookmarks.take(BrowserLibrary.BOOKMARK_LIMIT)))
            .put("history", pages(state.history.take(BrowserLibrary.HISTORY_LIMIT)))
            .put("tabs", JSONArray().apply {
                state.tabs.take(BrowserLibrary.TAB_LIMIT).forEach {
                    val obj = JSONObject().put("url", it.url).put("title", it.title)
                    if (it.state.isNotBlank()) obj.put("state", it.state.take(BrowserLibrary.TAB_STATE_LIMIT))
                    put(obj)
                }
            })
            .put("selectedTab", state.selectedTab).put("theme", state.theme)
            .put("searchEngine", state.searchEngine).put("restoreTabs", state.restoreTabs)
            .put("rememberHistory", state.rememberHistory).toString().also {
                require(it.toByteArray(Charsets.UTF_8).size <= 12_000_000) { "Saved browser data is too large" }
            }
    }

    fun decode(profileId: String, raw: String): BrowserLibrary {
        require(raw.length <= 12_000_000) { "Saved browser data is too large" }
        val root = JSONObject(raw)
        require(root.getInt("version") == 1) { "Unsupported saved browser data version" }
        require(root.getString("profile") == BrowserPolicy.profileKey(profileId)) { "Profile data mismatch" }
        fun pages(name: String, limit: Int): List<BrowserPage> {
            val rows = root.optJSONArray(name) ?: JSONArray()
            return (0 until minOf(rows.length(), limit)).mapNotNull { index ->
                val row = rows.optJSONObject(index) ?: return@mapNotNull null
                val url = row.optString("url")
                if (!BrowserLibrary.safePage(url)) null
                else BrowserPage(url, row.optString("title").take(300), row.optLong("time").coerceAtLeast(0))
            }.distinctBy { it.url }.sortedByDescending { it.time }
        }
        val rows = root.optJSONArray("tabs") ?: JSONArray()
        val tabs = (0 until minOf(rows.length(), BrowserLibrary.TAB_LIMIT)).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val url = row.optString("url")
            // Unknown/private records are never restored, even from manually edited state.
            if (row.optBoolean("private", false) || !(BrowserLibrary.safePage(url) || url == "about:blank")) null
            else BrowserSavedTab(url, row.optString("title").take(300), row.optString("state").take(BrowserLibrary.TAB_STATE_LIMIT))
        }
        return BrowserLibrary(
            bookmarks = pages("bookmarks", BrowserLibrary.BOOKMARK_LIMIT),
            history = pages("history", BrowserLibrary.HISTORY_LIMIT),
            tabs = tabs,
            selectedTab = root.optInt("selectedTab").coerceIn(0, (tabs.size - 1).coerceAtLeast(0)),
            theme = root.optString("theme").takeIf { it in BrowserLibrary.themes } ?: "system",
            searchEngine = root.optString("searchEngine").takeIf { it in BrowserLibrary.engines } ?: "google",
            restoreTabs = root.optBoolean("restoreTabs", true),
            rememberHistory = root.optBoolean("rememberHistory", true),
        )
    }
}
