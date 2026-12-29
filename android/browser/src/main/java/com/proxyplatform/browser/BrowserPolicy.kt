package com.proxyplatform.browser

import java.net.IDN
import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale

/** Pure policy shared by the address bar, popup handler, and disk isolation. */
internal object BrowserPolicy {
    private val scheme = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")

    // Characters Gecko accepts after the host but java.net.URI rejects: ad and
    // tracking links often carry them, e.g. "subid25={subid25}" or a lone "%".
    private val strictUriIllegal = Regex("""%(?![0-9A-Fa-f]{2})|[{}|^`"<>\[\]]""")

    /** Percent-encodes those characters in the path, query and fragment only; the host stays strict. */
    fun encodeForParsing(address: String): String {
        val authorityStart = address.indexOf("//").takeIf { it >= 0 }?.plus(2) ?: return address
        val end = address.indexOfAny(charArrayOf('/', '?', '#'), authorityStart)
        if (end < 0) return address
        val rest = strictUriIllegal.replace(address.substring(end)) { "%%%02X".format(Locale.ROOT, it.value[0].code) }
        // Only one "#" may start the fragment.
        val fragment = rest.indexOf('#')
        val safeRest = if (fragment < 0) rest else
            rest.substring(0, fragment + 1) + rest.substring(fragment + 1).replace("#", "%23")
        return address.substring(0, end) + safeRest
    }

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
            val uri = URI(encodeForParsing(candidate))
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

    /**
     * Safe display/storage name for a download. The server controls
     * Content-Disposition and the URL, so path separators, control characters,
     * leading dots, and oversized names must never reach the filesystem.
     */
    fun downloadFileName(url: String, contentDisposition: String?, mimeType: String?): String {
        val fromHeader = contentDisposition?.let { header ->
            Regex("""filename\*\s*=\s*UTF-8''([^;]+)""", RegexOption.IGNORE_CASE)
                .find(header)?.groupValues?.get(1)?.let { runCatching {
                    java.net.URLDecoder.decode(it.trim().trim('"'), "UTF-8")
                }.getOrNull() }
                ?: Regex("""filename\s*=\s*"?([^";]+)"?""", RegexOption.IGNORE_CASE)
                    .find(header)?.groupValues?.get(1)
        }
        val fromUrl = runCatching {
            URI(url).path?.substringAfterLast('/')?.takeIf(String::isNotBlank)?.let {
                runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrDefault(it)
            }
        }.getOrNull()
        // A bare URL path segment without an extension (e.g. /get) is an
        // endpoint name, not a file name; fall back to download + MIME ext.
        val fromUrlName = fromUrl?.takeIf { '.' in it }
        var name = sanitizeFileName(fromHeader ?: fromUrlName ?: "download")
        if ('.' !in name) {
            val extension = when (mimeType?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)) {
                "application/pdf" -> "pdf"
                "image/jpeg" -> "jpg"
                "image/png" -> "png"
                "image/gif" -> "gif"
                "image/webp" -> "webp"
                "audio/mpeg" -> "mp3"
                "video/mp4" -> "mp4"
                "application/zip" -> "zip"
                "text/plain" -> "txt"
                "text/html" -> "html"
                else -> null
            }
            if (extension != null) name = "$name.$extension"
        }
        return name
    }

    fun sanitizeFileName(raw: String): String {
        val cleaned = raw.substringAfterLast('/').substringAfterLast('\\')
            .filter { !it.isISOControl() && it !in "<>:\"/\\|?*" }
            .trim().trim('.').trim()
        if (cleaned.isBlank()) return "download"
        if (cleaned.length <= 120) return cleaned
        val dot = cleaned.lastIndexOf('.')
        val extensionLength = cleaned.length - dot
        return if (dot > 0 && extensionLength in 2..11) {
            cleaned.take(120 - extensionLength) + cleaned.substring(dot)
        } else cleaned.take(120)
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
