package com.proxyplatform.browser

import org.json.JSONArray
import org.json.JSONObject

/** Engine state (back stack, scroll position, form text) of one open tab. */
internal data class SavedTabState(val url: String, val state: String)

internal object TabStates {
    private const val MAX_STATE_CHARS = 200_000

    fun encode(tabs: List<SavedTabState>): String = JSONArray().apply {
        tabs.take(BrowserLibrary.TAB_LIMIT)
            .filter { it.state.length <= MAX_STATE_CHARS }
            .forEach { put(JSONObject().put("url", it.url).put("state", it.state)) }
    }.toString()

    fun decode(json: String): List<SavedTabState> {
        val rows = JSONArray(json)
        return (0 until minOf(rows.length(), BrowserLibrary.TAB_LIMIT)).map {
            val row = rows.getJSONObject(it)
            SavedTabState(row.getString("url"), row.getString("state"))
        }
    }
}
