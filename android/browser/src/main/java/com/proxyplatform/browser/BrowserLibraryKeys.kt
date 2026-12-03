package com.proxyplatform.browser

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** Distinct non-exportable key per profile; never use a profile ID as key material. */
internal object BrowserLibraryKeys {
    private fun alias(profileId: String) = "kun-browser-library-v2-${BrowserPolicy.profileKey(profileId)}"

    @Synchronized fun get(profileId: String): SecretKey {
        val alias = alias(profileId)
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build())
            generateKey()
        }
    }

    /** Call only after profile data was removed, never while an engine is using it. */
    @Synchronized fun delete(profileId: String) {
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            deleteEntry(alias(profileId))
        }
    }
}
