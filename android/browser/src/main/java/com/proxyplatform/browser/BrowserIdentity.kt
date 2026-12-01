package com.proxyplatform.browser

import java.io.File
import java.security.MessageDigest
import java.util.Properties

/**
 * Versioned, deterministic profile identity. V1's derivation must not change:
 * introduce a new opt-in version if the device catalog ever needs updating.
 * These are synthetic privacy values, not independent physical devices.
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
    val platform: String get() = "Linux armv8l"

    companion object {
        const val VERSION = 1

        private data class Device(
            val android: Int, val model: String, val build: String,
            val vendor: String, val renderer: String,
            val width: Int, val height: Int, val ratio: Double,
        )

        private val devices = listOf(
            Device(13, "Pixel 7", "TQ3A.230805.001", "ARM", "Mali-G710", 412, 915, 2.625),
            Device(14, "Pixel 8", "UP1A.231005.007", "ARM", "Mali-G715", 412, 915, 2.625),
            Device(13, "SM-S918B", "TP1A.220624.014", "Qualcomm", "Adreno (TM) 740", 384, 824, 3.75),
            Device(12, "SM-S901B", "SP1A.210812.016", "ARM", "ANGLE (Samsung, Xclipse 920, OpenGL ES 3.2)", 360, 780, 3.0),
            Device(13, "CPH2449", "TP1A.220905.001", "Qualcomm", "Adreno (TM) 740", 412, 919, 3.5),
            Device(12, "Pixel 6", "SQ3A.220705.003", "ARM", "Mali-G78", 412, 915, 2.625),
        )

        fun derive(profileId: String): BrowserIdentity {
            require(profileId.isNotBlank() && profileId.length <= 256)
            val seed = digest("kun/privacy/v1/$profileId")
            val device = devices[seed.take(8).toLong(16).rem(devices.size).toInt()]
            // A synthetic build suffix differentiates UAs without exposing the raw profile ID.
            // Firefox/Gecko/rv remain aligned with the pinned GeckoView major version.
            val build = "${device.build}.${digest("ua/$seed").take(16)}"
            return BrowserIdentity(
                seed,
                "Mozilla/5.0 (Android ${device.android}; Mobile; ${device.model} Build/$build; rv:157.0) Gecko/157.0 Firefox/157.0",
                device.vendor, device.renderer, device.width, device.height, device.ratio,
            )
        }

        /** Commit before starting Gecko. Missing/corrupt state must never trigger random rotation. */
        fun load(directory: File, profileId: String): BrowserIdentity {
            val identity = derive(profileId)
            val file = File(directory, "privacy-identity-v1.properties")
            if (file.exists()) {
                val saved = Properties().apply { file.inputStream().use { load(it) } }
                check(saved.getProperty("version") == VERSION.toString() &&
                    saved.getProperty("seed") == identity.seed &&
                    saved.getProperty("userAgent") == identity.userAgent) {
                    "تعذّر التحقق من هوية خصوصية الملف؛ لم يتم تغييرها."
                }
            } else {
                val saved = Properties().apply {
                    setProperty("version", VERSION.toString())
                    setProperty("seed", identity.seed)
                    setProperty("userAgent", identity.userAgent)
                }
                val temporary = File(directory, "privacy-identity-v1.tmp")
                temporary.outputStream().use { saved.store(it, "KUN profile privacy identity v1") }
                check(temporary.renameTo(file)) { "تعذّر حفظ هوية خصوصية الملف." }
            }
            return identity
        }

        private fun digest(value: String): String =
            MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}
