package com.proxyplatform.browser

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppVersionGateTest {
    @Test
    fun versionComparisonAllowsEqualOrNewerAndBlocksOlder() {
        assertTrue(AppVersionPolicy.isVersionSupported(currentVersionCode = 6, minVersionCode = 1))
        assertTrue(AppVersionPolicy.isVersionSupported(currentVersionCode = 6, minVersionCode = 6))
        assertTrue(AppVersionPolicy.isVersionSupported(currentVersionCode = 8, minVersionCode = 6))
        assertFalse(AppVersionPolicy.isVersionSupported(currentVersionCode = 5, minVersionCode = 6))
    }

    @Test
    fun updateUrlValidationRequiresCleanHttps() {
        assertTrue(AppVersionPolicy.isSafeUpdateUrl("https://downloads.example.com/priva-v7.apk"))
        assertFalse(AppVersionPolicy.isSafeUpdateUrl("http://downloads.example.com/priva-v7.apk"))
        assertFalse(AppVersionPolicy.isSafeUpdateUrl("javascript:alert(1)"))
        assertFalse(AppVersionPolicy.isSafeUpdateUrl("https://user:pass@downloads.example.com/app.apk"))
        assertFalse(AppVersionPolicy.isSafeUpdateUrl(""))
    }

    @Test
    fun parsePolicyResponseBlocksWhenMinVersionExceedsCurrent() {
        val json = JSONObject(
            """
            {
              "data": {
                "platform": "android-browser",
                "minVersionCode": 7,
                "updateUrl": "https://downloads.example.com/priva-v7.apk",
                "message": "تحديث إجباري",
                "updateRequired": true
              }
            }
            """.trimIndent(),
        )
        val blocked = AppVersionPolicy.parsePolicyResponse(json, currentVersionCode = 6)
        assertNotNull(blocked)
        assertEquals(7, blocked!!.minVersionCode)
        assertEquals(6, blocked.currentVersionCode)
        assertEquals("https://downloads.example.com/priva-v7.apk", blocked.updateUrl)
        assertEquals("تحديث إجباري", blocked.message)

        val allowedJson = JSONObject(
            """
            {
              "data": {
                "platform": "android-browser",
                "minVersionCode": 6,
                "updateUrl": "",
                "message": "",
                "updateRequired": false
              }
            }
            """.trimIndent(),
        )
        assertNull(AppVersionPolicy.parsePolicyResponse(allowedJson, currentVersionCode = 6))
    }

    @Test
    fun parseError426ExtractsUpdateInfoAndSanitizesUnsafeUrl() {
        val json = JSONObject(
            """
            {
              "error": {
                "code": "APP_UPDATE_REQUIRED",
                "minVersionCode": 9,
                "updateUrl": "http://insecure.example.com/app.apk",
                "message": "يرجى التحديث"
              }
            }
            """.trimIndent(),
        )
        val info = AppVersionPolicy.parseError426(json, currentVersionCode = 6)
        assertNotNull(info)
        assertEquals(9, info!!.minVersionCode)
        assertEquals("", info.updateUrl)
        assertEquals("يرجى التحديث", info.message)
    }

    @Test
    fun parsePolicyResponseBlocksWithMaintenanceReason() {
        val json = JSONObject(
            """
            {"data":{"minVersionCode":1,"appDisabled":true,"maintenanceMessage":"صيانة مجدولة","updateRequired":false}}
            """.trimIndent(),
        )
        val info = AppVersionPolicy.parsePolicyResponse(json, currentVersionCode = 6)
        assertNotNull(info)
        assertTrue(info!!.appDisabled)
        assertEquals("صيانة مجدولة", info.message)
        assertEquals(7, info.minVersionCode)
    }

    @Test
    fun parseError503RecognizesOnlyAppDisabled() {
        val json = JSONObject("""{"error":{"code":"APP_DISABLED","message":"متوقف مؤقتًا"}}""")
        val info = AppVersionPolicy.parseError503(json, currentVersionCode = 6)
        assertNotNull(info)
        assertTrue(info!!.appDisabled)
        assertEquals("متوقف مؤقتًا", info.message)
        assertNull(AppVersionPolicy.parseError503(JSONObject("""{"error":{"code":"OTHER"}}"""), 6))
    }
}
