package com.proxyplatform.browser

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

internal data class ForceUpdateInfo(
    val minVersionCode: Int,
    val currentVersionCode: Int,
    val updateUrl: String = "",
    val message: String = "",
    val appDisabled: Boolean = false,
)

/** Pure JVM-testable version-policy parser and validator. */
internal object AppVersionPolicy {
    const val CLIENT_PLATFORM = "android-browser"

    fun isVersionSupported(currentVersionCode: Int, minVersionCode: Int): Boolean =
        minVersionCode <= 1 || currentVersionCode >= minVersionCode

    fun isSafeUpdateUrl(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.length > 1000) return false
        return runCatching {
            val uri = URI(trimmed)
            uri.scheme.equals("https", ignoreCase = true) &&
                !uri.host.isNullOrBlank() &&
                uri.userInfo == null
        }.getOrDefault(false)
    }

    fun parsePolicyResponse(json: JSONObject, currentVersionCode: Int): ForceUpdateInfo? {
        val data = json.optJSONObject("data") ?: return null
        val minCode = data.optInt("minVersionCode", 1)
        val flagged = data.optBoolean("updateRequired", false)
        val appDisabled = data.optBoolean("appDisabled", data.optBoolean("maintenanceEnabled", false))
        if (!appDisabled && !flagged && isVersionSupported(currentVersionCode, minCode)) return null
        val effectiveMin = if (minCode > currentVersionCode) minCode else currentVersionCode + 1
        val rawUrl = data.optString("updateUrl").trim()
        return ForceUpdateInfo(
            minVersionCode = effectiveMin,
            currentVersionCode = currentVersionCode,
            updateUrl = if (isSafeUpdateUrl(rawUrl)) rawUrl else "",
            message = if (appDisabled) data.optString("maintenanceMessage").trim().ifBlank { data.optString("message").trim() } else data.optString("message").trim(),
            appDisabled = appDisabled,
        )
    }

    fun parseError426(json: JSONObject, currentVersionCode: Int): ForceUpdateInfo? {
        val error = json.optJSONObject("error") ?: return null
        val code = error.optString("code")
        val minCode = error.optInt("minVersionCode", currentVersionCode + 1)
        if (code != "APP_UPDATE_REQUIRED" && minCode <= currentVersionCode) return null
        val effectiveMin = if (minCode > currentVersionCode) minCode else currentVersionCode + 1
        val rawUrl = error.optString("updateUrl").trim()
        return ForceUpdateInfo(
            minVersionCode = effectiveMin,
            currentVersionCode = currentVersionCode,
            updateUrl = if (isSafeUpdateUrl(rawUrl)) rawUrl else "",
            message = error.optString("message").trim(),
        )
    }

    fun parseError503(json: JSONObject, currentVersionCode: Int): ForceUpdateInfo? {
        val error = json.optJSONObject("error") ?: return null
        if (error.optString("code") != "APP_DISABLED") return null
        return ForceUpdateInfo(
            minVersionCode = currentVersionCode + 1,
            currentVersionCode = currentVersionCode,
            message = error.optString("message").trim(),
            appDisabled = true,
        )
    }
}

/**
 * Coordinates admin-controlled minimum versionCode enforcement on the Android browser.
 * Once a version is rejected by the server (either via startup check or HTTP 426 on any
 * API request), the block is persisted locally so offline launch cannot bypass it.
 */
internal object AppVersionGate {
    const val CLIENT_PLATFORM = AppVersionPolicy.CLIENT_PLATFORM
    private const val PREFS_NAME = "kun_browser_version_gate"
    private const val KEY_MIN_VERSION = "required_min_version_code"
    private const val KEY_UPDATE_URL = "required_update_url"
    private const val KEY_UPDATE_MESSAGE = "required_update_message"
    private const val KEY_APP_DISABLED = "app_disabled"

    var requiredUpdate by mutableStateOf<ForceUpdateInfo?>(null)
        private set

    private val checkClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    fun loadCachedBlock(context: Context): ForceUpdateInfo? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val cachedMin = prefs.getInt(KEY_MIN_VERSION, 0)
        if (cachedMin <= BuildConfig.VERSION_CODE) {
            if (cachedMin > 0) {
                prefs.edit().clear().apply()
            }
            return null
        }
        val info = ForceUpdateInfo(
            minVersionCode = cachedMin,
            currentVersionCode = BuildConfig.VERSION_CODE,
            updateUrl = prefs.getString(KEY_UPDATE_URL, "").orEmpty(),
            message = prefs.getString(KEY_UPDATE_MESSAGE, "").orEmpty(),
            appDisabled = prefs.getBoolean(KEY_APP_DISABLED, false),
        )
        requiredUpdate = info
        return info
    }

    fun persistBlock(context: Context, info: ForceUpdateInfo) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putInt(KEY_MIN_VERSION, info.minVersionCode)
            .putString(KEY_UPDATE_URL, info.updateUrl)
            .putString(KEY_UPDATE_MESSAGE, info.message)
            .putBoolean(KEY_APP_DISABLED, info.appDisabled)
            .apply()
        requiredUpdate = info
    }

    fun clearBlock(context: Context) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().clear().apply()
        requiredUpdate = null
    }

    fun recordServerRejection(context: Context, errorJson: JSONObject): ForceUpdateInfo {
        val parsed = AppVersionPolicy.parseError426(errorJson, BuildConfig.VERSION_CODE)
            ?: ForceUpdateInfo(
                minVersionCode = BuildConfig.VERSION_CODE + 1,
                currentVersionCode = BuildConfig.VERSION_CODE,
                message = errorJson.optJSONObject("error")?.optString("message").orEmpty(),
            )
        persistBlock(context, parsed)
        return parsed
    }

    fun recordAppDisabled(context: Context, errorJson: JSONObject): ForceUpdateInfo {
        val parsed = AppVersionPolicy.parseError503(errorJson, BuildConfig.VERSION_CODE)
            ?: ForceUpdateInfo(BuildConfig.VERSION_CODE + 1, BuildConfig.VERSION_CODE, message = errorJson.optJSONObject("error")?.optString("message").orEmpty(), appDisabled = true)
        persistBlock(context, parsed)
        return parsed
    }

    fun checkNow(context: Context): ForceUpdateInfo? {
        val url = BuildConfig.API_BASE_URL.trimEnd('/') +
            "/app/android-browser/version?versionCode=${BuildConfig.VERSION_CODE}"
        val req = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("X-Client-Platform", CLIENT_PLATFORM)
            .header("X-App-Version-Code", BuildConfig.VERSION_CODE.toString())
            .header("X-App-Version-Name", BuildConfig.VERSION_NAME)
            .get()
            .build()
        return runCatching {
            checkClient.newCall(req).execute().use { response ->
                val raw = response.body?.string().orEmpty()
                val json = if (raw.isBlank()) JSONObject() else runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
                when {
                    response.code == 426 -> recordServerRejection(context, json)
                    response.code == 503 -> recordAppDisabled(context, json)
                    response.isSuccessful -> {
                        val blocked = AppVersionPolicy.parsePolicyResponse(json, BuildConfig.VERSION_CODE)
                        if (blocked != null) {
                            persistBlock(context, blocked)
                            blocked
                        } else {
                            clearBlock(context)
                            null
                        }
                    }
                    else -> loadCachedBlock(context)
                }
            }
        }.getOrElse { loadCachedBlock(context) }
    }
}

@Composable
internal fun ForceUpdateScreen(
    info: ForceUpdateInfo,
    checking: Boolean,
    onRetry: () -> Unit,
) {
    BackHandler(enabled = true) { /* Prevent bypassing the mandatory update gate. */ }
    val context = LocalContext.current
    val primary = MaterialTheme.colorScheme.primary
    val ink = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val line = MaterialTheme.colorScheme.outlineVariant
    val message = info.message.ifBlank {
        tr("هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.")
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            border = BorderStroke(1.dp, line),
        ) {
            Column(
                modifier = Modifier.padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Surface(
                    modifier = Modifier.size(64.dp),
                    shape = RoundedCornerShape(18.dp),
                    color = primary.copy(alpha = 0.12f),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Filled.Lock,
                            contentDescription = null,
                            tint = primary,
                            modifier = Modifier.size(32.dp),
                        )
                    }
                }
                Text(
                    text = if (info.appDisabled) tr("التطبيق متوقف مؤقتًا") else tr("يلزم تحديث المتصفح"),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = ink,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = muted,
                    textAlign = TextAlign.Center,
                )
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = tr("إصدارك الحالي: {0} (رقم {1})", BuildConfig.VERSION_NAME, info.currentVersionCode),
                            style = MaterialTheme.typography.bodySmall,
                            color = muted,
                        )
                        Text(
                            text = tr("الحد الأدنى المطلوب: رقم {0}", info.minVersionCode),
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.SemiBold,
                            color = ink,
                        )
                    }
                }
                Spacer(Modifier.height(4.dp))
                if (!info.appDisabled && AppVersionPolicy.isSafeUpdateUrl(info.updateUrl)) {
                    Button(
                        onClick = {
                            runCatching {
                                context.startActivity(
                                    Intent(Intent.ACTION_VIEW, Uri.parse(info.updateUrl))
                                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                                )
                            }
                        },
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                        shape = RoundedCornerShape(14.dp),
                    ) {
                        Text(tr("تحديث التطبيق"), fontWeight = FontWeight.Bold)
                    }
                }
                OutlinedButton(
                    onClick = onRetry,
                    enabled = !checking,
                    modifier = Modifier.fillMaxWidth().height(46.dp),
                    shape = RoundedCornerShape(14.dp),
                ) {
                    if (checking) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.size(8.dp))
                        Text(tr("التحقق مجددًا"))
                    }
                }
            }
        }
    }
}

@Composable
internal fun SecurityBlockedScreen() {
    BackHandler(enabled = true) { /* Non-dismissible security block. */ }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                modifier = Modifier.padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.Lock,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.error,
                    modifier = Modifier.size(40.dp),
                )
                Text(
                    text = tr("تعذّر التحقق من سلامة بيئة التشغيل"),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = tr("لأسباب أمنية، لا يمكن تشغيل هذا التطبيق في بيئة معدّلة أو غير موثوقة."),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}
