package com.proxyplatform.browser

import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Client-side end-to-end encryption for cloud sync (protocol v2).
 *
 * The sync key is derived from the account password on-device and never sent
 * to the server, so the server only stores ciphertext for proxy credentials,
 * the browser library, and profile-state archives. Profile metadata (name,
 * proxy host/port, fingerprint, ...) is not covered by this and remains
 * visible to the server.
 *
 * Pure JVM (no Android APIs) so it can be unit-tested off-device. Never log
 * the key, password, or plaintext handled here.
 */
internal object SyncCrypto {
    /** Prefix marking an encrypted string value: `e2e:v2:<base64(iv||ciphertext)>`. */
    const val STRING_PREFIX = "e2e:v2:"

    /** Production PBKDF2 work factor. Tests pass a smaller value via [deriveKey]. */
    const val DEFAULT_ITERATIONS = 600_000

    private const val KEY_BYTES = 32
    private const val IV_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private const val SALT_PREFIX = "kun-browser-sync-v2:"

    private val secureRandom = SecureRandom()

    /**
     * Derives the 256-bit sync key from the account [password] and [email].
     * The salt is SHA-256 of `"kun-browser-sync-v2:" + normalized email`, so
     * the same account derives the same key on every device.
     */
    fun deriveKey(password: String, email: String, iterations: Int = DEFAULT_ITERATIONS): ByteArray {
        require(iterations > 0) { "PBKDF2 iterations must be positive" }
        val salt = MessageDigest.getInstance("SHA-256")
            .digest((SALT_PREFIX + email.trim().lowercase()).toByteArray(Charsets.UTF_8))
        val spec = PBEKeySpec(password.toCharArray(), salt, iterations, KEY_BYTES * 8)
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                .generateSecret(spec)
                .encoded
        } finally {
            spec.clearPassword()
        }
    }

    /** AES-256-GCM encrypt; returns `iv || ciphertext` with a fresh random 12-byte IV. */
    fun encryptBytes(key: ByteArray, plaintext: ByteArray, aad: String): ByteArray {
        val iv = ByteArray(IV_BYTES).also { secureRandom.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, iv))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        return iv + cipher.doFinal(plaintext)
    }

    /**
     * Inverse of [encryptBytes]. Any failure (wrong key/password, mismatched
     * AAD, tampered or truncated data) throws [IllegalStateException] with a
     * user-facing message; no detail about which check failed is exposed.
     */
    fun decryptBytes(key: ByteArray, ivAndCiphertext: ByteArray, aad: String): ByteArray {
        try {
            // At minimum: IV + GCM tag (empty plaintext is allowed).
            require(ivAndCiphertext.size >= IV_BYTES + GCM_TAG_BITS / 8) { "ciphertext too short" }
            val iv = ivAndCiphertext.copyOfRange(0, IV_BYTES)
            val ciphertext = ivAndCiphertext.copyOfRange(IV_BYTES, ivAndCiphertext.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
            return cipher.doFinal(ciphertext)
        } catch (failure: GeneralSecurityException) {
            throw decryptionFailure(failure)
        } catch (failure: IllegalArgumentException) {
            throw decryptionFailure(failure)
        }
    }

    /** Encrypts [value] into the self-describing `e2e:v2:<base64>` string form. */
    fun encryptString(key: ByteArray, value: String, aad: String): String =
        STRING_PREFIX + Base64.getEncoder().encodeToString(
            encryptBytes(key, value.toByteArray(Charsets.UTF_8), aad),
        )

    /** Inverse of [encryptString]; rejects values without the v2 prefix. */
    fun decryptString(key: ByteArray, value: String, aad: String): String {
        if (!isEncryptedString(value)) throw decryptionFailure(null)
        val decoded = try {
            Base64.getDecoder().decode(value.substring(STRING_PREFIX.length))
        } catch (failure: IllegalArgumentException) {
            throw decryptionFailure(failure)
        }
        return decryptBytes(key, decoded, aad).toString(Charsets.UTF_8)
    }

    /** True if [value] is a v2-encrypted string (vs. a legacy plaintext value). */
    fun isEncryptedString(value: String): Boolean = value.startsWith(STRING_PREFIX)

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }

    private fun decryptionFailure(cause: Throwable?): IllegalStateException =
        IllegalStateException(
            tr("تعذّر فك تشفير بيانات المزامنة. قد تكون كلمة المرور مختلفة أو البيانات تالفة."),
            cause,
        )
}
