package com.proxyplatform.browser

import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

/**
 * Crypto for sharing a profile. The sender re-encrypts the profile with a
 * random one-time key and seals that key with the recipient's RSA public key,
 * so neither password leaves its device and the server sees only ciphertext.
 * Pure JVM so it can be unit-tested off-device.
 */
internal object TransferCrypto {
    private const val TRANSFORMATION = "RSA/ECB/OAEPWithSHA-256AndMGF1Padding"
    private const val RSA_BITS = 3072
    private val oaep = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)

    fun generateKeyPair(): KeyPair = KeyPairGenerator.getInstance("RSA").run {
        initialize(RSA_BITS)
        generateKeyPair()
    }

    fun newOneTimeKey(): ByteArray = ByteArray(32).also { SecureRandom().nextBytes(it) }

    fun privateKey(pkcs8: ByteArray): PrivateKey =
        KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(pkcs8))

    fun wrap(publicKeyBase64: String, key: ByteArray): String {
        val publicKey = KeyFactory.getInstance("RSA")
            .generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(publicKeyBase64)))
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, publicKey, oaep)
        return Base64.getEncoder().encodeToString(cipher.doFinal(key))
    }

    fun unwrap(privateKey: PrivateKey, wrapped: String): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, privateKey, oaep)
        return cipher.doFinal(Base64.getDecoder().decode(wrapped))
    }

    /** Moves a credential from one key to another; blank stays blank, legacy plaintext gets sealed. */
    fun resealCredential(value: String, from: ByteArray, to: ByteArray, aad: String): String {
        val plain = if (SyncCrypto.isEncryptedString(value)) SyncCrypto.decryptString(from, value, aad) else value
        return if (plain.isEmpty()) "" else SyncCrypto.encryptString(to, plain, aad)
    }

    fun resealBytes(value: ByteArray, from: ByteArray, to: ByteArray, aad: String): ByteArray =
        SyncCrypto.encryptBytes(to, SyncCrypto.decryptBytes(from, value, aad), aad)
}
