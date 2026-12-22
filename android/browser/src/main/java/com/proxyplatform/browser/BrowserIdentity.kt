package com.proxyplatform.browser

import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.Properties
import java.util.UUID

/**
 * Cloud-portable, locked device fingerprint attached to a BrowserProfile.
 * Persisting the exact identity in the cloud guarantees every phone renders the
 * exact same User-Agent, WebGL GPU, screen metrics, and seed for that profile.
 */
internal data class ProfileFingerprint(
    val version: Int = BrowserIdentity.VERSION,
    val seed: String = "",
    val devicePresetId: String = "auto",
    val deviceLabel: String = "",
    val userAgent: String = "",
    val vendor: String = "",
    val renderer: String = "",
    val width: Int = 0,
    val height: Int = 0,
    val pixelRatio: Double = 0.0,
    val platform: String = "Linux armv8l",
    val hardwareConcurrency: Int = 8,
    val networkType: String = "cellular",
    val webrtcMode: String = "proxy",
    /**
     * «حماية عالية بدون عزل»: protection (proxy fail-closed, DNS/WebRTC policy,
     * language/timezone/location, per-profile data) stays on, but no fingerprint
     * spoofing/noise is applied, so sites see the real phone. Stored inside the
     * fingerprint JSON so it syncs through the existing opaque JSONB column;
     * old clients/backends ignore the unknown field, absent means false.
     */
    val highProtectionNoIsolation: Boolean = false,
    /**
     * Opaque Windows-client fingerprint object (the "windows" key of the
     * synced fingerprint JSON), preserved verbatim so an Android save/sync
     * never strips the Windows identity from a shared profile. Android does
     * not interpret it. Stored as raw JSON text, not JSONObject, so data-class
     * equals/hashCode stay value-based; re-parsed in [toJson]. Empty = absent.
     */
    val windowsJson: String = "",
) {
    val isLocked: Boolean
        get() = seed.matches(Regex("[0-9a-f]{64}")) &&
            userAgent.startsWith("Mozilla/5.0 (Android ") &&
            vendor.isNotBlank() &&
            renderer.isNotBlank() &&
            width in 240..1440 &&
            height in 320..3200 &&
            pixelRatio in 1.0..5.0

    val normalizedHardwareConcurrency: Int
        get() = hardwareConcurrency.takeIf { it in 2..16 } ?: 8

    val normalizedNetworkType: String
        get() = networkType.lowercase().takeIf { it in setOf("cellular", "wifi", "auto") } ?: "cellular"

    val normalizedWebrtcMode: String
        get() = webrtcMode.lowercase().takeIf { it in setOf("proxy", "disabled", "public") } ?: "proxy"

    /** Structural + cohort coherence issues; empty means a plausible real-device identity. */
    val coherenceIssues: List<String> get() = BrowserIdentity.validate(this)
    val isCoherent: Boolean get() = coherenceIssues.isEmpty()

    fun toJson(): JSONObject {
        val json = JSONObject()
        // Re-emit the opaque Windows object untouched (parsed, never edited).
        // A corrupt stored value is dropped rather than breaking Android sync.
        if (windowsJson.isNotBlank()) {
            runCatching { JSONObject(windowsJson) }.getOrNull()?.let { json.put("windows", it) }
        }
        return json
            .put("version", version)
            .put("seed", seed)
            .put("devicePresetId", devicePresetId)
            .put("deviceLabel", deviceLabel)
            .put("userAgent", userAgent)
            .put("vendor", vendor)
            .put("renderer", renderer)
            .put("width", width)
            .put("height", height)
            .put("pixelRatio", pixelRatio)
            .put("platform", platform)
            .put("hardwareConcurrency", normalizedHardwareConcurrency)
            .put("networkType", normalizedNetworkType)
            .put("webrtcMode", normalizedWebrtcMode)
            .put("highProtectionNoIsolation", highProtectionNoIsolation)
    }

    companion object {
        fun fromJson(json: JSONObject?): ProfileFingerprint? {
            if (json == null || json.length() == 0) return null
            val fp = ProfileFingerprint(
                version = json.optInt("version", BrowserIdentity.VERSION),
                seed = json.optString("seed"),
                devicePresetId = json.optString("devicePresetId", "auto").ifBlank { "auto" },
                deviceLabel = json.optString("deviceLabel"),
                userAgent = json.optString("userAgent"),
                vendor = json.optString("vendor"),
                renderer = json.optString("renderer"),
                width = json.optInt("width", 0),
                height = json.optInt("height", 0),
                pixelRatio = json.optDouble("pixelRatio", 0.0).takeIf { it.isFinite() } ?: 0.0,
                platform = json.optString("platform", "Linux armv8l").ifBlank { "Linux armv8l" },
                hardwareConcurrency = json.optInt("hardwareConcurrency", 8).takeIf { it in 2..16 } ?: 8,
                networkType = json.optString("networkType", "cellular").lowercase()
                    .takeIf { it in setOf("cellular", "wifi", "auto") } ?: "cellular",
                webrtcMode = json.optString("webrtcMode", "proxy").lowercase()
                    .takeIf { it in setOf("proxy", "disabled", "public") } ?: "proxy",
                highProtectionNoIsolation = json.optBoolean("highProtectionNoIsolation", false),
                // Raw text of the opaque Windows object; only a JSON object is
                // preserved (a non-object "windows" value is ignored).
                windowsJson = json.optJSONObject("windows")?.toString().orEmpty(),
            )
            // A windows-only fingerprint (profile created on Windows, no Android
            // identity yet) must survive too, or the next Android sync would
            // erase the Windows identity from the cloud row.
            return fp.takeIf {
                it.isLocked || it.devicePresetId != "auto" || it.seed.isNotBlank() ||
                    it.highProtectionNoIsolation || it.windowsJson.isNotBlank()
            }
        }
    }
}

/**
 * Deterministic per-profile Android device identity applied natively at the Gecko
 * runtime level (HTTP headers, DOM, iframes, and Web Workers stay consistent without
 * JavaScript page-realm overrides). Preserves persisted v1/v2 state without rotation.
 */
internal data class BrowserIdentity(
    val seed: String,
    val userAgent: String,
    val vendor: String,
    val renderer: String,
    val width: Int,
    val height: Int,
    val pixelRatio: Double,
    val hardwareConcurrency: Int = 8,
) {
    val appVersion: String get() = userAgent.removePrefix("Mozilla/")
    val firefoxAppVersion: String get() = "5.0 (${userAgent.substringAfter('(').substringBefore(';')})"
    val platform: String get() = "Linux armv8l"
    val canvasNoiseSeed: Int get() = seed.substring(0, 8).toLong(16).toInt()
    val webglNoiseSeed: Int get() = seed.substring(8, 16).toLong(16).toInt()
    val audioNoiseSeed: Int get() = seed.substring(16, 24).toLong(16).toInt()
    val rectNoiseSeed: Int get() = seed.substring(24, 32).toLong(16).toInt()
    val mediaDeviceSeed: Int get() = seed.substring(32, 40).toLong(16).toInt()

    fun toProfileFingerprint(
        devicePresetId: String = "auto",
        deviceLabel: String = "",
        networkType: String = "cellular",
        webrtcMode: String = "proxy",
        highProtectionNoIsolation: Boolean = false,
        windowsJson: String = "",
    ): ProfileFingerprint =
        ProfileFingerprint(
            version = VERSION,
            seed = seed,
            devicePresetId = devicePresetId,
            deviceLabel = deviceLabel.ifBlank { labelFor(vendor, renderer) },
            userAgent = userAgent,
            vendor = vendor,
            renderer = renderer,
            width = width,
            height = height,
            pixelRatio = pixelRatio,
            platform = platform,
            hardwareConcurrency = hardwareConcurrency,
            networkType = networkType,
            webrtcMode = webrtcMode,
            highProtectionNoIsolation = highProtectionNoIsolation,
            windowsJson = windowsJson,
        )

    companion object {
        const val VERSION = 2
        // Must match the pinned GeckoView dependency; never claim a different engine.
        private const val GECKO_MAJOR = 157

        internal data class DevicePreset(
            val id: String,
            val label: String,
            val android: Int,
            val model: String,
            val build: String,
            val vendor: String,
            val renderer: String,
            val width: Int,
            val height: Int,
            val ratio: Double,
            val cores: Int = 8,
        ) {
            val userAgent: String
                get() = "Mozilla/5.0 (Android $android; Mobile; rv:$GECKO_MAJOR.0) Gecko/$GECKO_MAJOR.0 Firefox/$GECKO_MAJOR.0"
        }

        // Preserve exact ordering of the first 6 entries so existing profileId derivations never shift.
        val presets: List<DevicePreset> = listOf(
            DevicePreset("pixel-7", "Pixel 7 · Android 13", 13, "Pixel 7", "TQ3A.230805.001", "ARM", "Mali-G710", 412, 915, 2.625, 8),
            DevicePreset("pixel-8", "Pixel 8 · Android 14", 14, "Pixel 8", "UP1A.231005.007", "ARM", "Mali-G715", 412, 915, 2.625, 9),
            DevicePreset("galaxy-s23-ultra", "Galaxy S23 Ultra · Android 13", 13, "SM-S918B", "TP1A.220624.014", "Qualcomm", "Adreno (TM) 740", 384, 824, 3.75, 8),
            DevicePreset("galaxy-s22", "Galaxy S22 · Android 12", 12, "SM-S901B", "SP1A.210812.016", "Samsung", "Samsung Xclipse 920", 360, 780, 3.0, 8),
            DevicePreset("oneplus-11", "OnePlus 11 · Android 13", 13, "CPH2449", "TP1A.220905.001", "Qualcomm", "Adreno (TM) 740", 412, 919, 3.5, 8),
            DevicePreset("pixel-6", "Pixel 6 · Android 12", 12, "Pixel 6", "SQ3A.220705.003", "ARM", "Mali-G78", 412, 915, 2.625, 8),
        )

        private val userAgentPattern =
            Regex("""^Mozilla/5\.0 \(Android (\d+); Mobile; rv:(\d+)\.0\) Gecko/(\d+)\.0 Firefox/(\d+)\.0$""")

        /**
         * Reject fingerprint combinations no real device in the preset cohort could
         * produce: UA Android/engine version, platform, GPU vendor/renderer pairing,
         * screen size, device-pixel ratio, and core count must all come from one
         * preset. A locked fingerprint from an older Gecko major is coherent (its
         * UA version is normalized on load); claiming a newer engine than the
         * pinned GeckoView is not.
         */
        fun validate(fingerprint: ProfileFingerprint): List<String> {
            val issues = mutableListOf<String>()
            if (!fingerprint.seed.matches(Regex("[0-9a-f]{64}"))) issues += "seed"
            if (fingerprint.platform != "Linux armv8l") issues += "platform"
            if (fingerprint.networkType.lowercase() !in setOf("cellular", "wifi", "auto")) issues += "networkType"
            if (fingerprint.webrtcMode.lowercase() !in setOf("proxy", "disabled", "public")) issues += "webrtcMode"
            val ua = userAgentPattern.matchEntire(fingerprint.userAgent)
            if (ua == null) {
                issues += "userAgent"
                return issues
            }
            val android = ua.groupValues[1].toInt()
            val rv = ua.groupValues[2].toInt()
            if (ua.groupValues[3].toInt() != rv || ua.groupValues[4].toInt() != rv) issues += "userAgentVersion"
            if (rv !in 100..GECKO_MAJOR) issues += "engineVersion"
            val cohort = presets.filter { preset ->
                preset.android == android &&
                    preset.vendor == fingerprint.vendor &&
                    preset.renderer == fingerprint.renderer &&
                    preset.width == fingerprint.width &&
                    preset.height == fingerprint.height &&
                    preset.ratio == fingerprint.pixelRatio &&
                    preset.cores == fingerprint.hardwareConcurrency
            }
            if (cohort.isEmpty()) issues += "deviceCohort"
            if (fingerprint.devicePresetId != "auto" &&
                cohort.none { it.id == fingerprint.devicePresetId }
            ) issues += "devicePresetId"
            if (fingerprint.width >= fingerprint.height) issues += "screenOrientation"
            val physicalWidth = fingerprint.width * fingerprint.pixelRatio
            val physicalHeight = fingerprint.height * fingerprint.pixelRatio
            if (physicalWidth !in 700.0..1700.0 || physicalHeight !in 1200.0..3700.0) issues += "physicalScreen"
            return issues
        }

        /** Re-stamp a locked UA with the pinned engine version; device cohort is untouched. */
        fun normalizeUserAgentVersion(userAgent: String): String =
            userAgent
                .replace(Regex("""rv:\d+\.0"""), "rv:$GECKO_MAJOR.0")
                .replace(Regex("""Gecko/\d+\.0"""), "Gecko/$GECKO_MAJOR.0")
                .replace(Regex("""Firefox/\d+\.0"""), "Firefox/$GECKO_MAJOR.0")

        /** Desktop-mode UA for the same engine; only used after an explicit user toggle. */
        fun desktopUserAgent(identity: BrowserIdentity): String {
            val rv = userAgentPattern.matchEntire(identity.userAgent)?.groupValues?.get(2)
                ?: GECKO_MAJOR.toString()
            return "Mozilla/5.0 (X11; Linux x86_64; rv:$rv.0) Gecko/20100101 Firefox/$rv.0"
        }

        fun derive(profileId: String): BrowserIdentity {
            require(profileId.isNotBlank() && profileId.length <= 256)
            val seed = digest("kun/privacy/v1/$profileId")
            val device = presets[seed.take(8).toLong(16).rem(presets.size).toInt()]
            return BrowserIdentity(
                seed,
                // A UA is a compatibility identifier, not a per-profile tracking ID.
                // Use Firefox Android syntax; do not claim Chromium or expose model/build.
                device.userAgent,
                device.vendor, device.renderer, device.width, device.height, device.ratio, device.cores,
            )
        }

        /** Resolve a profile's exact identity, preferring its cloud-locked fingerprint when present. */
        fun fromProfile(profileId: String, fingerprint: ProfileFingerprint?): BrowserIdentity {
            if (fingerprint != null && fingerprint.isLocked) {
                // Fail closed rather than render an identity no real device could
                // produce; the portal can regenerate a coherent fingerprint.
                // In no-isolation mode the spoofed identity is never rendered
                // (real phone values show), so incoherence must not block launch.
                check(fingerprint.highProtectionNoIsolation || fingerprint.isCoherent) {
                    "بصمة هذا الملف غير متسقة (${fingerprint.coherenceIssues.joinToString()}). أعد توليدها من إعدادات الملف قبل التصفح."
                }
                return BrowserIdentity(
                    seed = fingerprint.seed,
                    userAgent = normalizeUserAgentVersion(fingerprint.userAgent),
                    vendor = fingerprint.vendor,
                    renderer = fingerprint.renderer,
                    width = fingerprint.width,
                    height = fingerprint.height,
                    pixelRatio = fingerprint.pixelRatio,
                    hardwareConcurrency = fingerprint.normalizedHardwareConcurrency,
                )
            }
            val preset = fingerprint?.devicePresetId?.let { id -> presets.firstOrNull { it.id == id } }
            if (preset != null) {
                val seed = fingerprint.seed.takeIf { it.matches(Regex("[0-9a-f]{64}")) }
                    ?: digest("kun/privacy/v1/$profileId")
                return BrowserIdentity(
                    seed = seed,
                    userAgent = preset.userAgent,
                    vendor = preset.vendor,
                    renderer = preset.renderer,
                    width = preset.width,
                    height = preset.height,
                    pixelRatio = preset.ratio,
                    hardwareConcurrency = preset.cores,
                )
            }
            return derive(profileId)
        }

        /** Build a fresh locked ProfileFingerprint for a new profile or explicit regeneration. */
        fun createFingerprint(
            profileId: String,
            devicePresetId: String = "auto",
            randomizeSeed: Boolean = false,
            networkType: String = "cellular",
            webrtcMode: String = "proxy",
            highProtectionNoIsolation: Boolean = false,
            windowsJson: String = "",
        ): ProfileFingerprint {
            val seedSource = if (randomizeSeed) "kun/privacy/v2/$profileId/${UUID.randomUUID()}" else "kun/privacy/v1/$profileId"
            val seed = digest(seedSource)
            val preset = presets.firstOrNull { it.id == devicePresetId }
                ?: presets[seed.take(8).toLong(16).rem(presets.size).toInt()]
            return ProfileFingerprint(
                version = VERSION,
                seed = seed,
                devicePresetId = if (devicePresetId == "auto") "auto" else preset.id,
                deviceLabel = preset.label,
                userAgent = preset.userAgent,
                vendor = preset.vendor,
                renderer = preset.renderer,
                width = preset.width,
                height = preset.height,
                pixelRatio = preset.ratio,
                platform = "Linux armv8l",
                hardwareConcurrency = preset.cores,
                networkType = networkType,
                webrtcMode = webrtcMode,
                highProtectionNoIsolation = highProtectionNoIsolation,
                windowsJson = windowsJson,
            ).also { created ->
                check(created.isCoherent) { "Generated fingerprint is incoherent: ${created.coherenceIssues}" }
            }
        }

        fun labelFor(vendor: String, renderer: String): String =
            presets.firstOrNull { it.vendor == vendor && it.renderer == renderer }?.label
                ?: "$vendor · $renderer"

        /** Commit before starting Gecko. Missing/corrupt state must never trigger random rotation. */
        fun load(directory: File, profileId: String): BrowserIdentity =
            load(directory, profileId, null)

        /** Commit before starting Gecko using an optional cloud-locked fingerprint. */
        fun load(directory: File, profileId: String, fingerprint: ProfileFingerprint?): BrowserIdentity {
            val identity = fromProfile(profileId, fingerprint)
            val file = File(directory, "privacy-identity-v2.properties")
            if (file.exists()) {
                val saved = Properties().apply { file.inputStream().use { load(it) } }
                check(saved.getProperty("version") == VERSION.toString() &&
                    saved.getProperty("seed") == identity.seed &&
                    // An engine upgrade may re-stamp rv/Gecko/Firefox versions only.
                    normalizeUserAgentVersion(saved.getProperty("userAgent").orEmpty()) == identity.userAgent) {
                    "تعذّر التحقق من هوية خصوصية الملف؛ لم يتم تغييرها."
                }
            } else {
                // Validate legacy state before migrating. Never silently repair corruption
                // or rotate an identity, and leave v1 intact for rollback compatibility.
                val legacyFile = File(directory, "privacy-identity-v1.properties")
                if (legacyFile.exists()) {
                    val saved = Properties().apply { legacyFile.inputStream().use { load(it) } }
                    check(saved.getProperty("version") == "1" &&
                        saved.getProperty("seed") == identity.seed &&
                        saved.getProperty("userAgent") == legacyUserAgent(identity.seed)) {
                        "تعذّر التحقق من هوية خصوصية الملف القديمة؛ لم يتم تغييرها."
                    }
                }
                val saved = Properties().apply {
                    setProperty("version", VERSION.toString())
                    setProperty("seed", identity.seed)
                    setProperty("userAgent", identity.userAgent)
                    setProperty("vendor", identity.vendor)
                    setProperty("renderer", identity.renderer)
                    setProperty("width", identity.width.toString())
                    setProperty("height", identity.height.toString())
                    setProperty("pixelRatio", identity.pixelRatio.toString())
                }
                val temporary = File(directory, "privacy-identity-v2.tmp")
                java.io.FileOutputStream(temporary).use {
                    saved.store(it, "KUN profile privacy identity v2")
                    it.fd.sync()
                }
                check(temporary.renameTo(file)) { "تعذّر حفظ هوية خصوصية الملف." }
            }
            return identity
        }

        private fun legacyUserAgent(seed: String): String {
            val device = presets[seed.take(8).toLong(16).rem(presets.size).toInt()]
            val build = "${device.build}.${digest("ua/$seed").take(16)}"
            return "Mozilla/5.0 (Android ${device.android}; Mobile; ${device.model} Build/$build; rv:157.0) Gecko/157.0 Firefox/157.0"
        }

        private fun digest(value: String): String =
            MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}
