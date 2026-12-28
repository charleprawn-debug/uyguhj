package com.proxyplatform.browser

import android.annotation.SuppressLint
import android.content.Context
import android.media.MediaDrm
import android.provider.Settings
import java.util.UUID

/**
 * Hashed identifiers of this phone, sent only to the free-offer endpoints so an
 * offer cannot be repeated with new accounts. ANDROID_ID survives reinstalling
 * the app; the Widevine id usually also survives a factory reset.
 */
internal object DeviceIdentity {
    private val WIDEVINE = UUID(-0x121074568629b532L, -0x5c37d8232ae2de13L)

    @SuppressLint("HardwareIds")
    fun hashes(context: Context): List<String> {
        val androidId = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        val widevine = runCatching {
            val drm = MediaDrm(WIDEVINE)
            try {
                drm.getPropertyByteArray(MediaDrm.PROPERTY_DEVICE_UNIQUE_ID)
                    .joinToString("") { "%02x".format(it) }
            } finally {
                @Suppress("DEPRECATION")
                drm.release()
            }
        }.getOrNull()
        return listOfNotNull(
            androidId?.takeIf(String::isNotBlank)?.let { "android-id:$it" },
            widevine?.takeIf { it.any { digit -> digit != '0' } }?.let { "widevine:$it" },
        ).map { SyncCrypto.sha256Hex("priva-free-offer:$it".toByteArray(Charsets.UTF_8)) }
    }
}
