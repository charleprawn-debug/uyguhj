package com.proxyplatform.browser

import javax.crypto.KeyGenerator
import org.junit.Assert.*
import org.junit.Test

class BrowserLibraryEncryptionTest {
    private fun key() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    @Test fun roundTripUsesRandomIvAndDoesNotExposePlaintext() {
        val cipher = BrowserLibraryEncryption(key(), "profile-a")
        val text = """{"history":["https://private.example/secret"]}""".toByteArray()
        val first = cipher.encrypt(text)
        val second = cipher.encrypt(text)
        assertArrayEquals(text, cipher.decrypt(first))
        assertArrayEquals(text, cipher.decrypt(second))
        assertFalse(first.contentEquals(second))
        assertFalse(first.toString(Charsets.ISO_8859_1).contains("private.example"))
    }

    @Test fun profileBindingRejectsFileTransplantEvenWithTheSameKey() {
        val key = key()
        val encrypted = BrowserLibraryEncryption(key, "a").encrypt("private".toByteArray())
        assertThrows(Exception::class.java) { BrowserLibraryEncryption(key, "b").decrypt(encrypted) }
    }

    @Test fun differentProfileKeysCannotDecryptEachOther() {
        val encrypted = BrowserLibraryEncryption(key(), "a").encrypt("private".toByteArray())
        assertThrows(Exception::class.java) { BrowserLibraryEncryption(key(), "a").decrypt(encrypted) }
    }

    @Test fun tamperedCiphertextAndIvFailAuthentication() {
        val cipher = BrowserLibraryEncryption(key(), "a")
        val encrypted = cipher.encrypt("private".toByteArray())
        for (offset in listOf(8, encrypted.lastIndex)) {
            val altered = encrypted.copyOf()
            altered[offset] = (altered[offset].toInt() xor 1).toByte()
            assertThrows(Exception::class.java) { cipher.decrypt(altered) }
        }
    }

    @Test fun truncatedAndUnknownFormatsAreRejected() {
        val cipher = BrowserLibraryEncryption(key(), "a")
        val encrypted = cipher.encrypt("private".toByteArray())
        assertThrows(IllegalArgumentException::class.java) { cipher.decrypt(encrypted.copyOf(15)) }
        encrypted[0] = 0
        assertThrows(IllegalArgumentException::class.java) { cipher.decrypt(encrypted) }
    }

    @Test fun oversizedInputsAreRejectedBeforeDecryption() {
        val cipher = BrowserLibraryEncryption(key(), "a")
        assertThrows(IllegalArgumentException::class.java) {
            cipher.encrypt(ByteArray(BrowserLibraryEncryption.MAX_PLAINTEXT + 1))
        }
        assertThrows(IllegalArgumentException::class.java) {
            cipher.decrypt(ByteArray(BrowserLibraryEncryption.MAX_ENVELOPE + 1))
        }
    }
}
