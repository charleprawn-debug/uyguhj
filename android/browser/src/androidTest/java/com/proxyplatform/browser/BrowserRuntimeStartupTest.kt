package com.proxyplatform.browser

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Runs the production engine process and privacy startup barrier, not a Compose fixture. */
@RunWith(AndroidJUnit4::class)
class BrowserRuntimeStartupTest {
    @Test fun realProfileStartsWithPrivacyAndLoadsHttpsPage() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        val screenshots = File(context.getExternalFilesDir(null), "ui-screenshots").apply { mkdirs() }
        context.startActivity(Intent(context, BrowserActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            putExtra("kun.browser.proxy_mode", "direct")
            putExtra(EXTRA_PROFILE_ID, "instrumented-real-engine")
            putExtra("kun.browser.profile_name", "اختبار المحرك الحقيقي")
            putExtra("kun.browser.location_mode", "off")
        })
        try {
            val started = device.wait(Until.hasObject(By.text("تصفّح بطريقتك.")), 45_000)
            device.takeScreenshot(File(screenshots, "engine-startup.png"))
            val details = device.findObjects(By.textContains("تعذّر")).joinToString(" | ") { it.text.orEmpty() }
            assertTrue("Production profile did not become ready: $details", started)
            val address = device.findObject(By.clazz("android.widget.EditText"))
            address.click()
            address.text = "https://example.com/"
            device.wait(Until.findObject(By.desc("فتح العنوان أو البحث")), 5_000).click()
            val loaded = device.wait(Until.hasObject(By.textContains("Example Domain")), 60_000)
            device.takeScreenshot(File(screenshots, "engine-https.png"))
            assertTrue("The real Gecko profile did not load the HTTPS test page", loaded)
        } finally {
            context.startActivity(Intent(context, BrowserHomeActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            })
        }
    }
}
