package com.proxyplatform.browser

import java.time.OffsetDateTime

/** Whether the package allows using the profiles, as last reported by the server. */
internal data class AccountAccess(
    val suspended: Boolean = false,
    /** When suspended profiles get erased (ISO-8601), blank if unknown. */
    val deleteAt: String = "",
    /** End of the running package, blank for none or unlimited (admins). */
    val activeUntil: String = "",
) {
    /** Also locks a package that ran out while the phone was offline. */
    fun isLocked(nowMillis: Long = System.currentTimeMillis()): Boolean =
        suspended || (millis(activeUntil)?.let { it <= nowMillis } == true)

    val deleteDate: String get() = if (millis(deleteAt) == null) "" else deleteAt.take(10)

    private fun millis(value: String): Long? =
        runCatching { OffsetDateTime.parse(value).toInstant().toEpochMilli() }.getOrNull()
}

/** A profile someone shared with this account that still has to be re-encrypted. */
internal data class IncomingTransfer(
    val id: String,
    val profileId: String,
    val wrappedKey: String,
    val username: String,
    val password: String,
    val libraryData: String,
    val libraryJson: String,
)
