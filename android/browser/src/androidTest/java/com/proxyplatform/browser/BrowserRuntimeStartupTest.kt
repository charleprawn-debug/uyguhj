package com.proxyplatform.browser

import android.content.Intent
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Runs the production engine process and privacy startup barrier, not a Compose fixture. */
@RunWith(AndroidJUnit4::class)
class BrowserRuntimeStartupTest {
    private fun waitForBrowser(device: UiDevice, selector: BySelector, timeout: Long): Boolean {
        val deadline = android.os.SystemClock.elapsedRealtime() + timeout
        while (android.os.SystemClock.elapsedRealtime() < deadline) {
            // Headless CI may show an unrelated launcher ANR during Gecko's first
            // GPU initialization. Never dismiss an ANR belonging to KUN Browser.
            if (device.hasObject(By.text("Quickstep isn't responding"))) {
                device.findObject(By.text("Close app"))?.click()
            }
            if (device.wait(Until.hasObject(selector), 1_000)) return true
        }
        return false
    }

    @Test fun realProfileStartsWithPrivacyAndLoadsHttpsPage() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        val screenshots = File(context.getExternalFilesDir(null), "ui-screenshots").apply { mkdirs() }
        val launch = Intent(context, BrowserActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            putExtra("kun.browser.proxy_mode", "direct")
            putExtra(EXTRA_PROFILE_ID, "instrumented-real-engine")
            putExtra("kun.browser.profile_name", "اختبار المحرك الحقيقي")
            putExtra("kun.browser.location_mode", "off")
        }
        try {
            // Do not reuse a runtime left by another instrumentation test/profile.
            val launchFailed = java.util.concurrent.atomic.AtomicBoolean(false)
            val started = ActivityScenario.launch<BrowserHomeActivity>(
                Intent(context, BrowserHomeActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            ).use { portal ->
                portal.onActivity { activity ->
                    BrowserEngineLauncher.launch(activity, Intent(launch), onFailure = { launchFailed.set(true) })
                }
                waitForBrowser(device, By.text("ماذا تريد أن تفتح؟"), 60_000)
            }
            device.takeScreenshot(File(screenshots, "engine-startup.png"))
            val details = device.findObjects(By.textContains("تعذّر")).joinToString(" | ") { it.text.orEmpty() }
            assertTrue("Production profile did not become ready: $details", started)
            assertTrue("Initial engine process restart failed", !launchFailed.get())
            val address = device.findObject(By.clazz("android.widget.EditText"))
            address.click()
            address.text = "https://example.com/"
            device.wait(Until.findObject(By.desc("فتح العنوان أو البحث")), 5_000).click()
            val loaded = waitForBrowser(device, By.textContains("Example Domain"), 60_000)
            device.takeScreenshot(File(screenshots, "engine-https.png"))
            assertTrue("The real Gecko profile did not load the HTTPS test page", loaded)
            assertTrue("Home-only controls still consume page space",
                !device.hasObject(By.desc("أدوات الصفحة الرئيسية")))
            assertTrue("Top tab switcher is missing while browsing",
                device.hasObject(By.descContains("التبويبات المفتوحة:")))
            device.findObject(By.desc("قائمة المتصفح")).click()
            val savePage = device.wait(Until.findObject(By.text("حفظ هذه الصفحة")), 10_000)
            device.takeScreenshot(File(screenshots, "engine-menu.png"))
            assertTrue("Expanded page menu must expose the bookmark action", savePage != null)
            savePage.click()
            ActivityScenario.launch<BrowserHomeActivity>(
                Intent(context, BrowserHomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            ).use { portal ->
                val restartFailed = java.util.concurrent.atomic.AtomicBoolean(false)
                portal.onActivity { activity ->
                    BrowserEngineLauncher.launch(activity, Intent(launch), onFailure = {
                        restartFailed.set(true)
                    })
                }
                val restored = waitForBrowser(device, By.textContains("Example Domain"), 60_000)
                device.takeScreenshot(File(screenshots, "engine-restored.png"))
                assertTrue("Reopening the existing profile did not restore its real HTTPS tab", restored)
                assertTrue("Production engine restart failed", !restartFailed.get())
                device.findObject(By.desc("قائمة المتصفح")).click()
                assertTrue("Bookmark was lost during engine restart",
                    device.wait(Until.hasObject(By.text("إزالة من المحفوظات")), 5_000))
                device.pressBack()
            }
        } finally {
            context.startActivity(Intent(context, BrowserHomeActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            })
        }
    }
}
