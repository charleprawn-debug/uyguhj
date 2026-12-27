package com.proxyplatform.browser

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncRulesTest {
    @Test fun newOrOutdatedDeviceCannotOverwriteTheCloud() {
        assertFalse(SyncRules.mayUpload(cloudRevision = 3, localRevision = 0, hasLocalCookies = false))
        assertFalse(SyncRules.mayUpload(cloudRevision = 3, localRevision = 3, hasLocalCookies = false))
        assertFalse(SyncRules.mayUpload(cloudRevision = 3, localRevision = 2, hasLocalCookies = true))
    }

    @Test fun upToDateDeviceAndFirstUploadAreAllowed() {
        assertTrue(SyncRules.mayUpload(cloudRevision = 3, localRevision = 3, hasLocalCookies = true))
        assertTrue(SyncRules.mayUpload(cloudRevision = 0, localRevision = 0, hasLocalCookies = false))
    }

    @Test fun emptyCloudCopyNeverReplacesLocalLogins() {
        assertFalse(SyncRules.mayReplaceLocal(cloudFileCount = 0, hasLocalCookies = true))
        assertTrue(SyncRules.mayReplaceLocal(cloudFileCount = 0, hasLocalCookies = false))
        assertTrue(SyncRules.mayReplaceLocal(cloudFileCount = 4, hasLocalCookies = true))
    }
}
