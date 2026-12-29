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

    @Test fun permitsTrackingLinksWithCharactersGeckoAccepts() {
        val link = "https://r.example.net/o/out?it=5&ua=Mozilla%2F5.0%20(Android)&subid25={subid25}"
        assertTrue(BrowserPolicy.allowsNavigation(link))
        assertEquals(link.replace("{", "%7B").replace("}", "%7D"), BrowserPolicy.webAddress(link))
        assertEquals("https://example.com/a%5B1%5D?q=a%7Cb&p=100%25#x%23y",
            BrowserPolicy.webAddress("https://example.com/a[1]?q=a|b&p=100%#x#y"))
        assertTrue(BrowserLibrary.safePage(link))
        assertFalse(BrowserPolicy.allowsNavigation("https://exa{mple}.com/"))
    }

    @Test fun permitsOnlyWebNavigationAndBlankPopups() {
        assertTrue(BrowserPolicy.allowsNavigation("about:blank"))
        assertTrue(BrowserPolicy.allowsNavigation("https://accounts.google.com"))
        assertTrue(BrowserPolicy.allowsNavigation("HTTP://example.com"))
        assertFalse(BrowserPolicy.allowsNavigation("example.com"))
        assertFalse(BrowserPolicy.allowsNavigation("about:blank#evil"))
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
