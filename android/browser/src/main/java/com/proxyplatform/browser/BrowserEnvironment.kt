package com.proxyplatform.browser

import java.time.ZoneId
import java.util.Locale

/** Validates profile values before they are passed to Gecko or a content script. */
internal object BrowserEnvironment {
    const val DEFAULT_TIME_ZONE = "UTC"
    // Matches the pinned GeckoView 157.0.20260924084938 build in browser/build.gradle.kts.
    const val GECKO_BUILD_ID = "20260924084938"
    // Disable Gecko FPP targets that inject "Mali-G51, or similar", force constant/blank
    // WebGL/Canvas output, expose desktop PDF plugins, freeze buildID, or hide NetworkInfo.
    // Per-profile GPU strings and deterministic Canvas/WebGL noise are applied per profile.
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

    private const val MAX_LANGUAGE_TAGS = 6
    private const val MAX_TIME_ZONE_LENGTH = 64
}
