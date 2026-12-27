package com.proxyplatform.browser

/** Pure guards that keep one device from wiping the logins saved by another. */
internal object SyncRules {
    /**
     * A device may overwrite the cloud copy only if it actually holds the
     * current one. A new phone, or one that is behind, must download first.
     */
    fun mayUpload(cloudRevision: Long, localRevision: Long, hasLocalCookies: Boolean): Boolean =
        cloudRevision <= 0L || (hasLocalCookies && localRevision >= cloudRevision)

    /** An archive with no files must never replace cookies this device still has. */
    fun mayReplaceLocal(cloudFileCount: Int, hasLocalCookies: Boolean): Boolean =
        cloudFileCount > 0 || !hasLocalCookies
}
