package com.proxyplatform.browser

import java.net.IDN
import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale

/** Pure policy shared by the address bar, popup handler, and disk isolation. */
internal object BrowserPolicy {
    private val scheme = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")

    fun profileKey(profileId: String): String {
        require(profileId.isNotBlank() && profileId.length <= 256) { "Invalid profile ID" }
        return MessageDigest.getInstance("SHA-256").digest(profileId.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }

    fun webAddress(raw: String, searchEngine: String = "google"): String? {
        val value = raw.trim()
        if (value.isEmpty() || value.any { it.isISOControl() }) return null
        val lower = value.lowercase(Locale.ROOT)
        if (scheme.containsMatchIn(value) && !lower.startsWith("http:") && !lower.startsWith("https:")) {
            // host:port is an address, but javascript:, file:, intent:, etc. are not.
            if (!Regex("^[^/\\s:]+:\\d+(?:/.*)?$").matches(value)) return null
        }
        val candidate = when {
            lower.startsWith("https://") -> "https://" + value.substring(8)
            lower.startsWith("http://") -> "http://" + value.substring(7)
            value.startsWith("//") -> "https:$value"
            value.any(Char::isWhitespace) -> return search(value, searchEngine)
            value.substringBefore('/').let { '.' in it || ':' in it || it == "localhost" } -> "https://$value"
            else -> return search(value, searchEngine)
        }
        return runCatching {
            val uri = URI(candidate)
            val authority = uri.rawAuthority ?: return null
            if ('@' in authority || authority.isBlank()) return null
            // IDN conversion permits international domains without changing query escaping.
            val asciiAuthority = if (authority.startsWith("[")) authority else {
                val host = authority.substringBefore(':')
                IDN.toASCII(host) + authority.removePrefix(host)
            }
            val suffix = uri.rawPath.orEmpty() +
                (uri.rawQuery?.let { "?$it" } ?: "") +
                (uri.rawFragment?.let { "#$it" } ?: "")
            val parsed = URI("${uri.scheme}://$asciiAuthority$suffix")
            if (parsed.host.isNullOrBlank() || parsed.port !in -1..65535 || parsed.port == 0) return null
            parsed.toASCIIString()
        }.getOrNull()
    }

    fun allowsNavigation(uri: String): Boolean {
        val normalized = uri.lowercase(Locale.ROOT)
        return normalized == "about:blank" ||
            (normalized.startsWith("https://") || normalized.startsWith("http://")) &&
            webAddress(uri) != null
    }

    private fun search(value: String, engine: String): String {
        val base = when (engine) {
            "duckduckgo" -> "https://duckduckgo.com/?q="
            "brave" -> "https://search.brave.com/search?q="
            else -> "https://www.google.com/search?q="
        }
        return base + URLEncoder.encode(value, "UTF-8").replace("+", "%20")
    }
}
