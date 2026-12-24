package com.proxyplatform.browser

import java.time.ZoneId
import java.util.Locale

/** Validates profile values before they are passed to Gecko or a content script. */
internal object BrowserEnvironment {
    const val DEFAULT_TIME_ZONE = "UTC"
    // Standard frozen navigator.buildID shipped by all release Firefox builds since Firefox 64 (Bug 583181).
    const val GECKO_BUILD_ID = "20181001000000"
    // Kept as an explicit override list in case baseline protection is ever toggled; global FPP stays off
    // so Gecko behaves like authentic release Firefox for Android without injecting "Mali-G51, or similar"
    // in Workers/ServiceWorkers or raising CreepJS Resistance/Blocking flags.
    const val FINGERPRINTING_PROTECTION_OVERRIDES =
        "-WebGLRenderCapability,-WebGLRenderInfo,-WebGLSanitize,-CanvasRandomization,-CanvasImageExtractionPrompt,-PdfjsSpoof,-NavigatorBuildID,-NetworkConnection"

    private val languageTagPattern = Regex("^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$")

    /** Returns a canonical comma-separated BCP 47 list, or null for malformed input. */
    fun normalizeAcceptLanguages(value: String): String? {
        val tags = value.split(',').map(String::trim).filter(String::isNotEmpty)
        if (tags.isEmpty() || tags.size > MAX_LANGUAGE_TAGS) return null

        val normalized = tags.map { tag ->
            if (!languageTagPattern.matches(tag)) return null
            val canonical = Locale.forLanguageTag(tag).toLanguageTag()
            if (canonical == "und") return null
            canonical
        }.distinct()

        return normalized.takeIf { it.isNotEmpty() }?.joinToString(",")
    }

    /** Uses only profile-selected languages; never appends Android's locale implicitly. */
    fun requestedLocales(value: String): Array<String> =
        normalizeAcceptLanguages(value)?.split(',')?.toTypedArray() ?: arrayOf("en-US")

    /** Proxy locale comes from the exit country, never from saved or current device locales. */
    fun proxyAcceptLanguages(countryCode: String): String {
        val primary = when (countryCode.uppercase()) {
            "SY" -> "ar-SY"
            "SA" -> "ar-SA"
            "AE" -> "ar-AE"
            "EG" -> "ar-EG"
            "JO" -> "ar-JO"
            "LB" -> "ar-LB"
            "IQ" -> "ar-IQ"
            "TR" -> "tr-TR"
            "GB" -> "en-GB"
            "US" -> "en-US"
            "CA" -> "en-CA"
            "DE" -> "de-DE"
            "FR" -> "fr-FR"
            "ES" -> "es-ES"
            "IT" -> "it-IT"
            "NL" -> "nl-NL"
            "RU" -> "ru-RU"
            "IN" -> "hi-IN"
            "JP" -> "ja-JP"
            "KR" -> "ko-KR"
            "BR" -> "pt-BR"
            "CN" -> "zh-CN"
            else -> "en-US"
        }
        return listOf(primary, "en-US").distinct().joinToString(",")
    }

    /** Returns a valid IANA/Java zone ID without silently falling back to GMT. */
    fun normalizeTimeZone(value: String): String? {
        val candidate = value.trim()
        if (candidate.isEmpty() || candidate.length > MAX_TIME_ZONE_LENGTH || candidate.any { it.isWhitespace() }) {
            return null
        }
        return runCatching { ZoneId.of(candidate).id }.getOrNull()
    }

    /** Uses only the IANA zone detected through the proxy; never reads Android's default zone. */
    fun proxyTimeZone(detectedTimeZone: String): String =
        normalizeTimeZone(detectedTimeZone) ?: DEFAULT_TIME_ZONE

    fun isValidIpv4(value: String): Boolean {
        val parts = value.trim().split('.')
        return parts.size == 4 && parts.all { part ->
            part.isNotEmpty() && part.length <= 3 && part.all(Char::isDigit) &&
                (part.length == 1 || part.first() != '0') && part.toInt() in 0..255
        }
    }

    /**
     * Structural pre-launch coherence for the profile environment. Language and
     * timezone region may legitimately differ by user choice, so only values
     * that cannot describe one consistent exit are rejected: malformed language
     * or zone, unknown location mode, unpaired/out-of-range coordinates, and a
     * synthetic location without coordinates (which would fall back to the
     * device's real position).
     */
    fun coherenceIssues(
        language: String,
        timeZone: String,
        locationMode: String,
        latitude: String,
        longitude: String,
    ): List<String> {
        val issues = mutableListOf<String>()
        if (normalizeAcceptLanguages(language) == null) issues += "language"
        if (normalizeTimeZone(timeZone) == null) issues += "timeZone"
        if (locationMode !in setOf("auto", "off", "custom", "resolved")) issues += "locationMode"
        val lat = latitude.toDoubleOrNull()
        val lon = longitude.toDoubleOrNull()
        val hasCoordinates = lat != null && lon != null &&
            lat.isFinite() && lon.isFinite() && lat in -90.0..90.0 && lon in -180.0..180.0
        if (locationMode in setOf("custom", "resolved") && !hasCoordinates) issues += "coordinates"
        if ((latitude.isBlank()) != (longitude.isBlank())) issues += "coordinates"
        if (latitude.isNotBlank() && longitude.isNotBlank() && !hasCoordinates) issues += "coordinates"
        return issues.distinct()
    }

    private const val MAX_LANGUAGE_TAGS = 6
    private const val MAX_TIME_ZONE_LENGTH = 64
}
