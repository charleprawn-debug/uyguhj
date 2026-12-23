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

    /**
     * Lenient validator for URIs Gecko itself produced (link clicks,
     * redirects, form posts). The strict address-bar parser above rejects
     * legitimate web URLs (`?a[]=1`, `|` in queries, userinfo, underscore
     * hosts), which silently killed ordinary link navigation. Here we only
     * check scheme, a non-blank host, a sane port, and no controls/spaces.
     */
    fun allowsNavigation(uri: String): Boolean {
        if (uri.isEmpty() || uri.length > 16384 || uri.any { it.isISOControl() || it == ' ' }) return false
        val normalized = uri.lowercase(Locale.ROOT)
        if (normalized == "about:blank" || normalized.startsWith("about:blank#")) return true
        if (normalized.startsWith("blob:https://") || normalized.startsWith("blob:http://")) return true
        val rest = when {
            normalized.startsWith("https://") -> uri.substring(8)
            normalized.startsWith("http://") -> uri.substring(7)
            else -> return false
        }
        val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#')
        if (authority.isBlank()) return false
        val hostPort = authority.substringAfterLast('@')
        if (hostPort.isBlank()) return false
        val portText = if (hostPort.startsWith("[")) {
            val close = hostPort.indexOf(']')
            if (close <= 1) return false
            hostPort.substring(close + 1).removePrefix(":").takeIf { hostPort.length > close + 1 }
        } else {
            hostPort.substringAfterLast(':', "").takeIf { ':' in hostPort }
        }
        if (portText != null && (portText.isEmpty() || portText.any { !it.isDigit() } ||
                portText.toIntOrNull() !in 1..65535)) return false
        val host = if (hostPort.startsWith("[")) hostPort.substringBefore(']') + "]"
            else hostPort.substringBefore(':')
        return host.isNotBlank()
    }

    /** Strip userinfo so credentials never reach display, history, or sync. */
    fun sanitizeForStorage(uri: String): String {
        val schemeEnd = uri.indexOf("://")
        if (schemeEnd < 0) return uri
        val rest = uri.substring(schemeEnd + 3)
        val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#')
        if ('@' !in authority) return uri
        val tail = rest.removePrefix(authority)
        return uri.substring(0, schemeEnd + 3) + authority.substringAfterLast('@') + tail
    }

    enum class ExternalKind { DIAL, SEND_TO, GEO, MARKET, APP_INTENT }

    data class ExternalLink(
        val kind: ExternalKind,
        val uri: String,
        val fallbackUrl: String? = null,
        val packageName: String? = null,
        val appScheme: String? = null,
    )

    /**
     * Classify a non-web link the user tapped. Returns null for anything we
     * must never hand to another app (file:, content:, javascript:, data:,
     * view-source:, about:*). intent:// is decomposed here; the caller
     * strips component/selector/extras and only ever fires ACTION_VIEW.
     */
    fun classifyExternal(uri: String): ExternalLink? {
        if (uri.isEmpty() || uri.length > 16384 || uri.any { it.isISOControl() }) return null
        val lower = uri.lowercase(Locale.ROOT)
        return when {
            lower.startsWith("tel:") && uri.length > 4 -> ExternalLink(ExternalKind.DIAL, uri)
            lower.startsWith("mailto:") && uri.length > 7 -> ExternalLink(ExternalKind.SEND_TO, uri)
            lower.startsWith("sms:") || lower.startsWith("smsto:") -> ExternalLink(ExternalKind.SEND_TO, uri)
            lower.startsWith("geo:") && uri.length > 4 -> ExternalLink(ExternalKind.GEO, uri)
            lower.startsWith("market://") -> {
                val id = Regex("[?&]id=([^&#]+)").find(uri)?.groupValues?.get(1)
                    ?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrNull() }
                val fallback = id?.takeIf { Regex("[A-Za-z0-9_.]+").matches(it) }
                    ?.let { "https://play.google.com/store/apps/details?id=$it" }
                ExternalLink(ExternalKind.MARKET, uri, fallbackUrl = fallback,
                    packageName = "com.android.vending")
            }
            lower.startsWith("intent://") -> parseIntentLink(uri)
            else -> null
        }
    }

    private fun parseIntentLink(uri: String): ExternalLink? {
        val fragment = uri.substringAfter("#Intent;", "")
        if (fragment.isEmpty()) return null
        var scheme: String? = null
        var pkg: String? = null
        var fallback: String? = null
        for (part in fragment.split(';')) {
            when {
                part.startsWith("scheme=") -> scheme = part.removePrefix("scheme=")
                part.startsWith("package=") -> pkg = part.removePrefix("package=")
                part.startsWith("S.browser_fallback_url=") -> fallback =
                    runCatching {
                        java.net.URLDecoder.decode(part.removePrefix("S.browser_fallback_url="), "UTF-8")
                    }.getOrNull()
            }
        }
        val safeScheme = scheme?.lowercase(Locale.ROOT)
            ?.takeIf { Regex("[a-z][a-z0-9+.-]*").matches(it) && it !in setOf("file", "content", "javascript", "data", "intent") }
        val safeFallback = fallback?.takeIf { allowsNavigation(it) && !it.lowercase(Locale.ROOT).startsWith("blob:") }
        if (safeScheme == null && safeFallback == null) return null
        val body = uri.removePrefix("intent://").substringBefore("#Intent;")
        val appUri = safeScheme?.let { "$it://$body" }
        return ExternalLink(
            ExternalKind.APP_INTENT,
            appUri ?: uri,
            fallbackUrl = safeFallback,
            packageName = pkg?.takeIf { Regex("[A-Za-z0-9_.]+").matches(it) },
            appScheme = safeScheme,
        )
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
