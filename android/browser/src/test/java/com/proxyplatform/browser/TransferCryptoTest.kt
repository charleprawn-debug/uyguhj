package com.proxyplatform.browser

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class TransferCryptoTest {
    private val sender = ByteArray(32) { 1 }
    private val recipient = ByteArray(32) { 2 }

    @Test fun profileMovesBetweenAccountsWithoutSharingPasswords() {
        val pair = TransferCrypto.generateKeyPair()
        val publicKey = java.util.Base64.getEncoder().encodeToString(pair.public.encoded)
        val oneTime = TransferCrypto.newOneTimeKey()
        val wrapped = TransferCrypto.wrap(publicKey, oneTime)

        val original = SyncCrypto.encryptBytes(sender, "cookies".toByteArray(), "profile-state:p1")
        val inTransit = TransferCrypto.resealBytes(original, sender, oneTime, "profile-state:p1")
        val opened = TransferCrypto.unwrap(TransferCrypto.privateKey(pair.private.encoded), wrapped)
        val claimed = TransferCrypto.resealBytes(inTransit, opened, recipient, "profile-state:p1")

        assertArrayEquals("cookies".toByteArray(), SyncCrypto.decryptBytes(recipient, claimed, "profile-state:p1"))
        assertThrows(IllegalStateException::class.java) { SyncCrypto.decryptBytes(sender, claimed, "profile-state:p1") }
    }

    @Test fun blankCredentialsStayBlankAndLegacyOnesAreSealed() {
        assertEquals("", TransferCrypto.resealCredential("", sender, recipient, "a"))
        val sealed = TransferCrypto.resealCredential("secret", sender, recipient, "a")
        assertEquals("secret", SyncCrypto.decryptString(recipient, sealed, "a"))
    }

    @Test fun packageEndingLocksEvenWithoutANewServerAnswer() {
        val access = AccountAccess(activeUntil = "2027-01-01T00:00:00.123456+00:00")
        assertFalse(access.isLocked(0L))
        assertTrue(access.isLocked(Long.MAX_VALUE))
        assertFalse(AccountAccess().isLocked(Long.MAX_VALUE))
        assertEquals("2027-02-01", AccountAccess(true, "2027-02-01T10:00:00Z").deleteDate)
    }
}
