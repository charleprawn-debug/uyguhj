package com.proxyplatform.browser

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.io.File

/**
 * A standard-launch-mode result activity: singleTask browser activities cannot
 * reliably deliver deletion results across tasks. Only launched after engine death.
 */
class BrowserCleanupActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            BrowserTheme("light") {
                BackHandler { /* Do not report success/cancellation halfway through deletion. */ }
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Column(Modifier.fillMaxSize().safeDrawingPadding(), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(18.dp, Alignment.CenterVertically)) {
                        CircularProgressIndicator()
                        Text("جارٍ مسح بيانات الملف…")
                    }
                }
            }
        }
        val profileId = intent.getStringExtra(EXTRA_PROFILE_ID).orEmpty()
        Thread {
            val result = runCatching {
                val key = BrowserPolicy.profileKey(profileId)
                val directory = File(noBackupFilesDir, "browser-profiles/$key")
                check(!directory.exists() || directory.deleteRecursively())
                check(getSharedPreferences("kun_browser_$key", 0).edit().clear().commit())
                BrowserLibraryKeys.delete(profileId)
            }
            runOnUiThread {
                setResult(if (result.isSuccess) RESULT_OK else RESULT_CANCELED)
                finish()
            }
        }.start()
    }
}
