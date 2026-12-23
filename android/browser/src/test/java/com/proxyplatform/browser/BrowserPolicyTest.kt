package com.proxyplatform.browser

import org.junit.Assert.*
import org.junit.Test

class BrowserPolicyTest {
    @Test fun normalizesSchemeCaseAndBareDomains() {
        assertEquals("https://mail.google.com/mail/u/0/", BrowserPolicy.webAddress(" HTTPS://mail.google.com/mail/u/0/ "))
        assertEquals("https://example.com/a?b=1#c", BrowserPolicy.webAddress("example.com/a?b=1#c"))
        assertEquals("https://example.com", BrowserPolicy.webAddress("//example.com"))
    }

    @Test fun preservesEscapedQueriesAndFragments() {
        val uri = "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmail.google.com#login"
        assertEquals(uri, BrowserPolicy.webAddress(uri))
        assertEquals("https://https/search", BrowserPolicy.webAddress("https://https/search"))
    }

    @Test fun searchesTextIncludingDotsAndUnicode() {
        assertEquals("https://www.google.com/search?q=version%201.2", BrowserPolicy.webAddress("version 1.2"))
        assertEquals("https://www.google.com/search?q=gmail", BrowserPolicy.webAddress("gmail"))
        assertTrue(BrowserPolicy.webAddress("بحث بريد")!!.startsWith("https://www.google.com/search?q=%"))
    }

    @Test fun acceptsIdnAndLocalAddresses() {
        assertEquals("https://xn--bcher-kva.de/", BrowserPolicy.webAddress("bücher.de/"))
        assertEquals("https://localhost:8443/a", BrowserPolicy.webAddress("localhost:8443/a"))
        assertEquals("https://[::1]:8443/", BrowserPolicy.webAddress("https://[::1]:8443/"))
    }

    @Test fun rejectsExecutableAndLocalFileSchemes() {
        listOf("javascript:alert(1)", "file:///data/secret", "content://secret", "intent://app",
            "data:text/html,hello", "about:config", "ftp://example.com").forEach {
            assertNull(it, BrowserPolicy.webAddress(it))
            assertFalse(it, BrowserPolicy.allowsNavigation(it))
        }
    }

    @Test fun rejectsCredentialsMalformedHostsPortsAndControlCharacters() {
        listOf("", "https://", "https://user:password@example.com", "https://example.com:65536",
            "https://example.com:0", "https://example.com\n.evil.test").forEach {
            assertNull(it, BrowserPolicy.webAddress(it))
        }
    }

    @Test fun permitsOnlyWebNavigationAndBlankPopups() {
        assertTrue(BrowserPolicy.allowsNavigation("about:blank"))
        assertTrue(BrowserPolicy.allowsNavigation("https://accounts.google.com"))
        assertTrue(BrowserPolicy.allowsNavigation("HTTP://example.com"))
        assertFalse(BrowserPolicy.allowsNavigation("example.com"))
        assertTrue(BrowserPolicy.allowsNavigation("about:blank#section"))
    }

    @Test fun navigationValidatorAcceptsRealWebUrls() {
        listOf(
            "https://example.com/?ids[]=1&ids[]=2",
            "https://example.com/search?q=a|b",
            "https://sub_domain.example.com/path",
            "https://user@example.com/account",
            "https://example.com/path#frag|ment",
            "blob:https://example.com/1234",
        ).forEach { assertTrue(it, BrowserPolicy.allowsNavigation(it)) }
        listOf(
            "https://", "https://example.com:99999", "https://exa mple.com",
            "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi",
            "intent://x#Intent;end", "market://details?id=com.example",
        ).forEach { assertFalse(it, BrowserPolicy.allowsNavigation(it)) }
    }

    @Test fun sanitizeStripsCredentialsForStorage() {
        assertEquals(
            "https://example.com/account",
            BrowserPolicy.sanitizeForStorage("https://user:secret@example.com/account"),
        )
        assertEquals(
            "https://example.com/a?b=1",
            BrowserPolicy.sanitizeForStorage("https://example.com/a?b=1"),
        )
    }

    @Test fun externalLinkClassification() {
        assertEquals(BrowserPolicy.ExternalKind.DIAL,
            BrowserPolicy.classifyExternal("tel:+963900000000")?.kind)
        assertEquals(BrowserPolicy.ExternalKind.SEND_TO,
            BrowserPolicy.classifyExternal("mailto:a@example.com")?.kind)
        assertEquals(BrowserPolicy.ExternalKind.GEO,
            BrowserPolicy.classifyExternal("geo:33.5,36.3")?.kind)
        val market = BrowserPolicy.classifyExternal("market://details?id=com.example.app")
        assertEquals(BrowserPolicy.ExternalKind.MARKET, market?.kind)
        assertEquals(
            "https://play.google.com/store/apps/details?id=com.example.app",
            market?.fallbackUrl,
        )
        val intent = BrowserPolicy.classifyExternal(
            "intent://scan/#Intent;scheme=zxing;package=com.example.scan;" +
                "S.browser_fallback_url=https%3A%2F%2Fexample.com%2Fget;end",
        )
        assertEquals(BrowserPolicy.ExternalKind.APP_INTENT, intent?.kind)
        assertEquals("zxing://scan/", intent?.uri)
        assertEquals("https://example.com/get", intent?.fallbackUrl)
        assertEquals("com.example.scan", intent?.packageName)
        listOf("file:///etc/passwd", "content://secret", "javascript:alert(1)",
            "data:text/html,hi", "view-source:https://example.com", "about:config",
            "intent://x#Intent;scheme=file;end",
        ).forEach { assertNull(it, BrowserPolicy.classifyExternal(it)) }
    }

    @Test fun profileKeysAreStableDistinctAndPathSafe() {
        val key = BrowserPolicy.profileKey("../../profile-A")
        assertTrue(Regex("[a-f0-9]{64}").matches(key))
        assertEquals(key, BrowserPolicy.profileKey("../../profile-A"))
        assertNotEquals(key, BrowserPolicy.profileKey("profile-A"))
        assertNotEquals(key, BrowserPolicy.profileKey("../../profile-B"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsEmptyProfileIds() { BrowserPolicy.profileKey(" ") }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsOversizedProfileIds() { BrowserPolicy.profileKey("x".repeat(257)) }

    @Test fun downloadNamesPreferContentDispositionAndSanitizePaths() {
        assertEquals(
            "report.pdf",
            BrowserPolicy.downloadFileName(
                "https://example.com/download?id=1",
                "attachment; filename=\"report.pdf\"",
                "application/pdf",
            ),
        )
        assertEquals(
            "تقرير.pdf",
            BrowserPolicy.downloadFileName(
                "https://example.com/x",
                "attachment; filename*=UTF-8''%D8%AA%D9%82%D8%B1%D9%8A%D8%B1.pdf",
                "application/pdf",
            ),
        )
        assertEquals(
            "passwd",
            BrowserPolicy.downloadFileName(
                "https://example.com/../../etc/passwd",
                "attachment; filename=\"../../etc/passwd\"",
                null,
            ),
        )
        assertEquals("download", BrowserPolicy.sanitizeFileName("..."))
        assertEquals("ab.txt", BrowserPolicy.sanitizeFileName("a:b.txt"))
        assertTrue(BrowserPolicy.sanitizeFileName("x".repeat(300) + ".pdf").length <= 120)
        assertTrue(BrowserPolicy.sanitizeFileName("x".repeat(300) + ".pdf").endsWith(".pdf"))
    }

    @Test fun downloadNamesFallBackToUrlAndMimeExtension() {
        assertEquals(
            "photo.jpg",
            BrowserPolicy.downloadFileName("https://cdn.example.com/photo.jpg?token=secret", null, "image/jpeg"),
        )
        assertEquals(
            "download.pdf",
            BrowserPolicy.downloadFileName("https://example.com/get", null, "application/pdf"),
        )
        assertEquals(
            "download",
            BrowserPolicy.downloadFileName("https://example.com/", null, "application/octet-stream"),
        )
    }
}
