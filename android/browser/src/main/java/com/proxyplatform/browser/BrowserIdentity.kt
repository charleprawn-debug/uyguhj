package com.proxyplatform.browser

import java.io.File
import java.security.MessageDigest
import java.util.Properties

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
) {
    val appVersion: String get() = userAgent.removePrefix("Mozilla/")
    val firefoxAppVersion: String get() = "5.0 (${userAgent.substringAfter('(').substringBefore(';')})"
    val platform: String get() = "Linux armv8l"

    companion object {
        const val VERSION = 2
        // Must match the pinned GeckoView dependency; never claim a different engine.
        private const val GECKO_MAJOR = 157

        private data class Device(
            val android: Int, val model: String, val build: String,
            val vendor: String, val renderer: String,
            val width: Int, val height: Int, val ratio: Double,
        )

        private val devices = listOf(
            Device(13, "Pixel 7", "TQ3A.230805.001", "ARM", "Mali-G710", 412, 915, 2.625),
            Device(14, "Pixel 8", "UP1A.231005.007", "ARM", "Mali-G715", 412, 915, 2.625),
            Device(13, "SM-S918B", "TP1A.220624.014", "Qualcomm", "Adreno (TM) 740", 384, 824, 3.75),
            Device(12, "SM-S901B", "SP1A.210812.016", "Samsung", "Samsung Xclipse 920", 360, 780, 3.0),
            Device(13, "CPH2449", "TP1A.220905.001", "Qualcomm", "Adreno (TM) 740", 412, 919, 3.5),
            Device(12, "Pixel 6", "SQ3A.220705.003", "ARM", "Mali-G78", 412, 915, 2.625),
        )

        fun derive(profileId: String): BrowserIdentity {
            require(profileId.isNotBlank() && profileId.length <= 256)
            val seed = digest("kun/privacy/v1/$profileId")
            val device = devices[seed.take(8).toLong(16).rem(devices.size).toInt()]
            return BrowserIdentity(
                seed,
                // A UA is a compatibility identifier, not a per-profile tracking ID.
                // Use Firefox Android syntax; do not claim Chromium or expose model/build.
                "Mozilla/5.0 (Android ${device.android}; Mobile; rv:$GECKO_MAJOR.0) Gecko/$GECKO_MAJOR.0 Firefox/$GECKO_MAJOR.0",
                device.vendor, device.renderer, device.width, device.height, device.ratio,
            )
        }

        /** Commit before starting Gecko. Missing/corrupt state must never trigger random rotation. */
        fun load(directory: File, profileId: String): BrowserIdentity {
            val identity = derive(profileId)
            val file = File(directory, "privacy-identity-v2.properties")
            if (file.exists()) {
                val saved = Properties().apply { file.inputStream().use { load(it) } }
                check(saved.getProperty("version") == VERSION.toString() &&
                    saved.getProperty("seed") == identity.seed &&
                    saved.getProperty("userAgent") == identity.userAgent) {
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
            val device = devices[seed.take(8).toLong(16).rem(devices.size).toInt()]
            val build = "${device.build}.${digest("ua/$seed").take(16)}"
            return "Mozilla/5.0 (Android ${device.android}; Mobile; ${device.model} Build/$build; rv:157.0) Gecko/157.0 Firefox/157.0"
        }

        private fun digest(value: String): String =
            MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}
