package com.proxyplatform.browser

import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.io.File
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Real origin storage + HTTP/document/worker identity, across engine process restarts. */
@RunWith(AndroidJUnit4::class)
class BrowserProfileIsolationTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val device = UiDevice.getInstance(instrumentation)

    private fun waitForHome(timeout: Long): Boolean {
        val deadline = SystemClock.elapsedRealtime() + timeout
        while (SystemClock.elapsedRealtime() < deadline) {
            // Same headless-launcher workaround as BrowserRuntimeStartupTest.
            // Never dismiss a crash/ANR from the browser under test.
            if (device.hasObject(By.text("Quickstep isn't responding")))
                device.findObject(By.text("Close app"))?.click()
            if (device.wait(Until.hasObject(By.textContains("ماذا تريد أن تفتح؟")), 1_000)) return true
        }
        return false
    }

    private fun leaveTestProfile() {
        // Complete the portal transition before returning to JUnit. An async
        // startActivity here can destroy the NEXT test's ActivityScenario.
        ActivityScenario.launch<BrowserHomeActivity>(Intent(context, BrowserHomeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)).use { }
        instrumentation.waitForIdleSync()
    }

    private fun startProfile(
        id: String,
        httpProxyPort: Int? = null,
        trackerBlockingEnabled: Boolean = false,
    ) {
        val failed = AtomicBoolean(false)
        ActivityScenario.launch<BrowserHomeActivity>(Intent(context, BrowserHomeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)).use { portal ->
            portal.onActivity { activity ->
                val intent = Intent(activity, BrowserActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    putExtra("kun.browser.proxy_mode", if (httpProxyPort == null) "direct" else "profile")
                    if (httpProxyPort != null) {
                        putExtra("kun.browser.proxy_protocol", "http")
                        putExtra("kun.browser.proxy_host", "127.0.0.1")
                        putExtra("kun.browser.local_port", httpProxyPort)
                        // A proxied profile is refused until its exit time zone is known.
                        putExtra("kun.browser.time_zone", "Europe/Berlin")
                    }
                    putExtra(EXTRA_PROFILE_ID, id)
                    putExtra("kun.browser.profile_name", "اختبار عزل محلي")
                    putExtra("kun.browser.location_mode", "off")
                    putExtra(EXTRA_TRACKER_BLOCKING, trackerBlockingEnabled)
                }
                BrowserEngineLauncher.launch(activity, intent, onFailure = { failed.set(true) })
            }
            val started = waitForHome(60_000)
            if (!started) {
                val screenshots = File(context.getExternalFilesDir(null), "ui-screenshots").apply { mkdirs() }
                device.takeScreenshot(File(screenshots, "isolation-startup-$id.png"))
                device.dumpWindowHierarchy(File(screenshots, "isolation-startup-$id.xml"))
            }
            assertTrue("Profile did not start: $id", started)
            assertTrue("Engine process failed to restart", !failed.get())
        }
    }

    private fun navigate(url: String) {
        // A Compose description can address the semantics wrapper, which cannot
        // perform ACTION_SET_TEXT. Select and verify the actual editable node.
        val address = device.wait(Until.findObject(By.clazz("android.widget.EditText")), 10_000)
        assertTrue("Address field is missing", address != null)
        address.click()
        val editable = device.wait(Until.findObject(By.clazz("android.widget.EditText").focused(true)), 5_000)
        assertTrue("Address field did not gain focus", editable != null)
        editable.text = url
        assertTrue("The UI test did not enter the probe URL",
            device.wait(Until.hasObject(By.clazz("android.widget.EditText").text(url)), 5_000))
        val submit = device.wait(Until.findObject(By.desc("فتح العنوان أو البحث")), 10_000)
        assertTrue("Address submit action is missing", submit != null)
        submit.click()
    }

    private fun probe(server: ProbeServer, url: String, expected: String) {
        navigate(url)
        // Gecko's accessibility may merge text/newlines or defer its virtual tree.
        // Wait for the actual page script's same-origin report after ALL assertions.
        val deadline = SystemClock.elapsedRealtime() + 40_000
        while (!server.results.contains(expected) &&
            server.results.none { it.startsWith("KUN_PROBE_FAIL") } &&
            SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100)
        val ok = server.results.contains(expected)
        val screenshots = File(context.getExternalFilesDir(null), "ui-screenshots").apply { mkdirs() }
        device.takeScreenshot(File(screenshots, "$expected.png"))
        val reason = server.results.joinToString()
        assertTrue("Local storage/identity probe failed: $expected $reason", ok)
    }

    @Test fun stoppedHttpProxyDoesNotFallBackToDirectEvenForLoopback() {
        val origin = RecordingHttpServer()
        val proxy = RecordingHttpServer()
        try {
            startProfile("proxy-failure-${UUID.randomUUID()}", proxy.port)
            val target = "http://127.0.0.1:${origin.port}"
            navigate("$target/through-proxy")
            val deadline = SystemClock.elapsedRealtime() + 30_000
            while (proxy.requests.none { it.contains("$target/through-proxy") } &&
                SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100)
            assertTrue("Positive control: Gecko did not use the selected HTTP proxy",
                proxy.requests.any { it.contains("$target/through-proxy") })
            assertTrue("Loopback origin was contacted outside the proxy", origin.requests.isEmpty())
            proxy.close()
            navigate("$target/after-proxy-stopped")
            assertTrue("A stopped proxy must surface a native connection error",
                device.wait(Until.hasObject(By.textContains("رفض خادم البروكسي الاتصال")), 30_000))
            // Allow a delayed direct fallback to reach the trap server, if one exists.
            SystemClock.sleep(2_000)
            assertTrue("Direct connection leaked after proxy stopped: ${origin.requests}", origin.requests.isEmpty())
        } finally {
            proxy.close()
            origin.close()
            leaveTestProfile()
        }
    }

    @Test fun enabledTrackerBlockingInitializesOnTheRealGeckoRuntime() {
        val server = ProbeServer("""<!doctype html><meta charset="utf-8">
            <script>addEventListener('load',()=>fetch('/report?result=KUN_TRACKER_BLOCKING_READY'))</script>""")
        try {
            startProfile("tracker-enabled-${UUID.randomUUID()}", trackerBlockingEnabled = true)
            navigate("http://127.0.0.1:${server.port}/tracker-check")
            assertTrue(
                "The profile with local tracker blocking enabled did not become usable on GeckoView",
                waitForResult(server, "KUN_TRACKER_BLOCKING_READY"),
            )
        } finally {
            server.close()
            leaveTestProfile()
        }
    }

    /** A proxy/origin trap: never forwards traffic or accesses the public network. */
    private class RecordingHttpServer : AutoCloseable {
        private val listener = ServerSocket().apply { bind(InetSocketAddress("127.0.0.1", 0)) }
        private val io = Executors.newCachedThreadPool()
        private val running = AtomicBoolean(true)
        private val clients = ConcurrentHashMap.newKeySet<java.net.Socket>()
        val requests = ConcurrentHashMap.newKeySet<String>()
        val port get() = listener.localPort
        init {
            io.execute {
                while (running.get()) {
                    val client = runCatching { listener.accept() }.getOrNull() ?: break
                    clients.add(client)
                    io.execute {
                        try {
                            client.use {
                                it.soTimeout = 5_000
                                val input = it.getInputStream().bufferedReader()
                                requests.add(input.readLine().orEmpty())
                                var size = 0
                                while (true) {
                                    val header = input.readLine() ?: break
                                    size += header.length
                                    if (header.isEmpty() || size > 32_768) break
                                }
                                val body = "<!doctype html><title>Proxy control</title>Proxied".toByteArray()
                                it.getOutputStream().apply {
                                    write(("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n").toByteArray())
                                    write(body)
                                    flush()
                                }
                            }
                        } finally { clients.remove(client) }
                    }
                }
            }
        }
        override fun close() {
            if (!running.getAndSet(false)) return
            listener.close()
            clients.forEach { runCatching { it.close() } }
            io.shutdown()
        }
    }

    private fun returnHome() {
        device.findObject(By.desc("قائمة المتصفح")).click()
        val home = device.wait(Until.findObject(By.text("الرئيسية")), 10_000)
        assertTrue("Menu home action is missing", home != null)
        home.click()
        assertTrue(waitForHome(10_000))
    }

    @Test fun profileAAndBAreSeparatedAndNativeIdentityIsCoherent() {
        val suffix = UUID.randomUUID().toString()
        val server = ProbeServer(instrumentation.context.assets.open("isolation-probe.html")
            .bufferedReader().use { it.readText() })
        try {
            val origin = "http://127.0.0.1:${server.port}/probe"
            startProfile("isolation-a-$suffix")
            probe(server, "$origin?mode=write&owner=A", "KUN_WRITE_A_OK")
            returnHome() // Persist a blank tab, not a write URL that would run again on restore.
            startProfile("isolation-b-$suffix")
            probe(server, "$origin?mode=read", "KUN_READ_EMPTY_OK")
            probe(server, "$origin?mode=write&owner=B", "KUN_WRITE_B_OK")
            returnHome()
            startProfile("isolation-a-$suffix")
            probe(server, "$origin?mode=read&owner=A", "KUN_READ_A_OK")
        } finally {
            server.close()
            leaveTestProfile()
        }
    }

    @Test fun pageDropdownOpensNativeListAndReturnsTheChoice() {
        val server = ProbeServer("""<!doctype html><meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <select style="position:fixed;inset:0;width:100%;height:100%;font-size:32px"
                onchange="fetch('/report?result=KUN_SELECT_'+this.value)">
              <option value="">State</option>
              <optgroup label="US"><option value="GA">Georgia</option></optgroup>
            </select>
            <script>addEventListener('load',()=>fetch('/report?result=KUN_SELECT_READY'))</script>""")
        try {
            startProfile("select-${UUID.randomUUID()}")
            navigate("http://127.0.0.1:${server.port}/select")
            assertTrue("Dropdown page did not load", waitForResult(server, "KUN_SELECT_READY"))
            SystemClock.sleep(2_000) // First paint: a tap before it reaches no element.
            device.click(device.displayWidth / 2, device.displayHeight / 2)
            val option = device.wait(Until.findObject(By.textContains("Georgia")), 15_000)
            val screenshots = File(context.getExternalFilesDir(null), "ui-screenshots").apply { mkdirs() }
            device.takeScreenshot(File(screenshots, "page-dropdown.png"))
            assertTrue("The page dropdown did not open", option != null)
            option.click()
            assertTrue("The page did not receive the choice", waitForResult(server, "KUN_SELECT_GA"))
        } finally {
            server.close()
            leaveTestProfile()
        }
    }

    private fun waitForResult(server: ProbeServer, expected: String): Boolean {
        val deadline = SystemClock.elapsedRealtime() + 40_000
        while (!server.results.contains(expected) && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100)
        return server.results.contains(expected)
    }

    private class ProbeServer(private val page: String) : AutoCloseable {
        private val listener = ServerSocket().apply { bind(InetSocketAddress("127.0.0.1", 0)) }
        private val io = Executors.newCachedThreadPool()
        private val running = AtomicBoolean(true)
        val results = ConcurrentHashMap.newKeySet<String>()
        val port get() = listener.localPort
        init {
            io.execute {
                while (running.get()) {
                    val socket = runCatching { listener.accept() }.getOrNull() ?: break
                    io.execute {
                        socket.use { client ->
                            client.soTimeout = 10_000
                            val input = client.getInputStream().bufferedReader()
                            val path = input.readLine()?.split(' ')?.getOrNull(1).orEmpty()
                            var ua = ""
                            var bytes = 0
                            while (true) {
                                val header = input.readLine() ?: break
                                bytes += header.length
                                if (header.isEmpty() || bytes > 32_768) break
                                if (header.startsWith("User-Agent:", ignoreCase = true)) ua = header.substringAfter(':').trim()
                            }
                            val body = when (path.substringBefore('?')) {
                                "/report" -> {
                                    Uri.parse("http://localhost$path").getQueryParameter("result")
                                        ?.take(1000)?.let { results.add(it) }
                                    "ok"
                                }
                                "/sw.js" -> "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));"
                                "/frame" -> "<script>parent.postMessage({ua:navigator.userAgent,dpr:devicePixelRatio,width:screen.width},location.origin)</script>"
                                else -> page.replace("__HTTP_UA__", JSONObject.quote(ua).replace("<", "\\u003c"))
                            }.toByteArray(Charsets.UTF_8)
                            val type = if (path == "/sw.js") "application/javascript" else "text/html; charset=utf-8"
                            val header = "HTTP/1.1 200 OK\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                            client.getOutputStream().apply { write(header.toByteArray()); write(body); flush() }
                        }
                    }
                }
            }
        }
        override fun close() {
            running.set(false)
            listener.close()
            io.shutdownNow()
        }
    }
}
