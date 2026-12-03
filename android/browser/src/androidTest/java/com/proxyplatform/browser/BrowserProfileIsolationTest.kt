package com.proxyplatform.browser

import android.content.Intent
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

    private fun startProfile(id: String) {
        val failed = AtomicBoolean(false)
        ActivityScenario.launch<BrowserHomeActivity>(Intent(context, BrowserHomeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)).use { portal ->
            portal.onActivity { activity ->
                val intent = Intent(activity, BrowserActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    putExtra("kun.browser.proxy_mode", "direct")
                    putExtra(EXTRA_PROFILE_ID, id)
                    putExtra("kun.browser.profile_name", "اختبار عزل محلي")
                    putExtra("kun.browser.location_mode", "off")
                }
                BrowserEngineLauncher.launch(activity, intent, onFailure = { failed.set(true) })
            }
            assertTrue("Profile did not start", device.wait(Until.hasObject(By.text("تصفّح بطريقتك.")), 60_000))
            assertTrue("Engine process failed to restart", !failed.get())
        }
    }

    private fun probe(url: String, expected: String) {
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
        val ok = device.wait(Until.hasObject(By.text(expected)), 40_000)
        val screenshots = File(context.getExternalFilesDir(null), "ui-screenshots").apply { mkdirs() }
        device.takeScreenshot(File(screenshots, "$expected.png"))
        val reason = device.findObjects(By.textContains("KUN_PROBE_")).joinToString { it.text.orEmpty() }
        assertTrue("Local storage/identity probe failed: $expected $reason", ok)
    }

    private fun returnHome() {
        device.findObject(By.desc("قائمة المتصفح")).click()
        val home = device.wait(Until.findObject(By.text("الرئيسية")), 10_000)
        assertTrue("Menu home action is missing", home != null)
        home.click()
        assertTrue(device.wait(Until.hasObject(By.text("تصفّح بطريقتك.")), 10_000))
    }

    @Test fun profileAAndBAreSeparatedAndNativeIdentityIsCoherent() {
        val suffix = UUID.randomUUID().toString()
        val server = ProbeServer(instrumentation.context.assets.open("isolation-probe.html")
            .bufferedReader().use { it.readText() })
        try {
            val origin = "http://127.0.0.1:${server.port}/probe"
            startProfile("isolation-a-$suffix")
            probe("$origin?mode=write&owner=A", "KUN_WRITE_A_OK")
            returnHome() // Persist a blank tab, not a write URL that would run again on restore.
            startProfile("isolation-b-$suffix")
            probe("$origin?mode=read", "KUN_READ_EMPTY_OK")
            probe("$origin?mode=write&owner=B", "KUN_WRITE_B_OK")
            returnHome()
            startProfile("isolation-a-$suffix")
            probe("$origin?mode=read&owner=A", "KUN_READ_A_OK")
        } finally {
            server.close()
            context.startActivity(Intent(context, BrowserHomeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
        }
    }

    private class ProbeServer(private val page: String) : AutoCloseable {
        private val listener = ServerSocket().apply { bind(InetSocketAddress("127.0.0.1", 0)) }
        private val io = Executors.newCachedThreadPool()
        private val running = AtomicBoolean(true)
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
