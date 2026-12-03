package com.proxyplatform.browser

import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Versioned, authenticated envelope. The profile is authenticated, not just encrypted. */
internal class BrowserLibraryEncryption(private val key: SecretKey, profileId: String) {
    private val aad = "kun/browser-library/v2/${BrowserPolicy.profileKey(profileId)}"
        .toByteArray(Charsets.UTF_8)

    fun encrypt(plaintext: ByteArray): ByteArray {
        require(plaintext.size <= MAX_PLAINTEXT) { "Saved browser data is too large" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        // Android Keystore must generate the encryption IV itself.
        cipher.init(Cipher.ENCRYPT_MODE, key, SecureRandom())
        require(cipher.iv.size == IV_BYTES)
        cipher.updateAAD(aad)
        return MAGIC + cipher.iv + cipher.doFinal(plaintext)
    }

    fun decrypt(envelope: ByteArray): ByteArray {
        require(envelope.size in (MAGIC.size + IV_BYTES + TAG_BYTES)..MAX_ENVELOPE) {
            "Invalid encrypted browser data size"
        }
        require(envelope.copyOfRange(0, MAGIC.size).contentEquals(MAGIC)) {
            "Unsupported browser data format"
        }
        val iv = envelope.copyOfRange(MAGIC.size, MAGIC.size + IV_BYTES)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        return cipher.doFinal(envelope, MAGIC.size + IV_BYTES, envelope.size - MAGIC.size - IV_BYTES)
    }

    companion object {
        const val MAX_PLAINTEXT = 12_000_000
        const val MAX_ENVELOPE = MAX_PLAINTEXT + 8 + 12 + 16
        private const val IV_BYTES = 12
        private const val TAG_BYTES = 16
        private val MAGIC = byteArrayOf(75, 85, 78, 76, 73, 66, 50, 0) // KUNLIB2\0
    }
}
