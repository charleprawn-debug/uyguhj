package com.proxyplatform.browser

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncCryptoTest {
    // Small work factor so the suite stays fast; production uses DEFAULT_ITERATIONS.
    private fun key(password: String = "correct horse battery staple", email: String = "user@example.com") =
        SyncCrypto.deriveKey(password, email, iterations = 1_000)

    @Test fun deriveKeyIsDeterministicAnd256Bit() {
        val first = key()
        val second = key()
        assertEquals(32, first.size)
        assertArrayEquals(first, second)
    }

    @Test fun deriveKeyNormalizesEmailCaseAndWhitespace() {
        assertArrayEquals(key(email = "user@example.com"), key(email = "  User@Example.COM "))
    }

    @Test fun deriveKeyDiffersForDifferentEmailOrPassword() {
        assertFalse(key(email = "a@example.com").contentEquals(key(email = "b@example.com")))
        assertFalse(key(password = "password-one").contentEquals(key(password = "password-two")))
    }

    @Test fun bytesRoundTripWithRandomIv() {
        val key = key()
        val plaintext = "cookies-and-storage".toByteArray(Charsets.UTF_8)
        val first = SyncCrypto.encryptBytes(key, plaintext, aad = "profile-state:p1")
        val second = SyncCrypto.encryptBytes(key, plaintext, aad = "profile-state:p1")
        assertFalse(first.contentEquals(second))
        assertFalse(first.contentEquals(plaintext))
        assertArrayEquals(plaintext, SyncCrypto.decryptBytes(key, first, aad = "profile-state:p1"))
        assertArrayEquals(plaintext, SyncCrypto.decryptBytes(key, second, aad = "profile-state:p1"))
    }

    @Test fun emptyPlaintextRoundTrips() {
        val key = key()
        val encrypted = SyncCrypto.encryptBytes(key, ByteArray(0), aad = "library:p1")
        assertArrayEquals(ByteArray(0), SyncCrypto.decryptBytes(key, encrypted, aad = "library:p1"))
    }

    @Test fun stringRoundTripUsesV2Prefix() {
        val key = key()
        val encrypted = SyncCrypto.encryptString(key, "proxy-secret", aad = "proxy-credential:p1")
        assertTrue(encrypted.startsWith("e2e:v2:"))
        assertTrue(SyncCrypto.isEncryptedString(encrypted))
        assertEquals("proxy-secret", SyncCrypto.decryptString(key, encrypted, aad = "proxy-credential:p1"))
    }

    @Test fun legacyPlaintextIsNotDetectedAsEncrypted() {
        assertFalse(SyncCrypto.isEncryptedString("plain-username"))
        assertFalse(SyncCrypto.isEncryptedString(""))
        assertFalse(SyncCrypto.isEncryptedString("e2e:v1:abc"))
    }

    @Test fun decryptStringRejectsLegacyPlaintext() {
        assertThrows(IllegalStateException::class.java) {
            SyncCrypto.decryptString(key(), "plain-username", aad = "proxy-credential:p1")
        }
    }

    @Test fun wrongKeyFails() {
        val encrypted = SyncCrypto.encryptBytes(key(), "secret".toByteArray(), aad = "library:p1")
        assertThrows(IllegalStateException::class.java) {
            SyncCrypto.decryptBytes(key(password = "wrong password"), encrypted, aad = "library:p1")
        }
    }

    @Test fun aadMismatchFails() {
        val key = key()
        val encrypted = SyncCrypto.encryptString(key, "secret", aad = "proxy-credential:p1")
        // Same key, transplanted to another profile / another purpose: must fail.
        assertThrows(IllegalStateException::class.java) {
            SyncCrypto.decryptString(key, encrypted, aad = "proxy-credential:p2")
        }
        assertThrows(IllegalStateException::class.java) {
            SyncCrypto.decryptString(key, encrypted, aad = "library:p1")
        }
    }

    @Test fun tamperedOrTruncatedCiphertextFails() {
        val key = key()
        val encrypted = SyncCrypto.encryptBytes(key, "secret".toByteArray(), aad = "profile-state:p1")
        val tampered = encrypted.copyOf()
        tampered[tampered.lastIndex] = (tampered[tampered.lastIndex].toInt() xor 1).toByte()
        assertThrows(IllegalStateException::class.java) {
            SyncCrypto.decryptBytes(key, tampered, aad = "profile-state:p1")
        }
        assertThrows(IllegalStateException::class.java) {
            SyncCrypto.decryptBytes(key, encrypted.copyOf(10), aad = "profile-state:p1")
        }
    }

    @Test fun sha256HexMatchesKnownVector() {
        // SHA-256("abc"), FIPS 180-4 example.
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            SyncCrypto.sha256Hex("abc".toByteArray(Charsets.UTF_8)),
        )
    }
}
