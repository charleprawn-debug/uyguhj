package com.proxyplatform.browser

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.BackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val Ink: Color @Composable get() = MaterialTheme.colorScheme.onSurface
private val Muted: Color @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
private val Canvas: Color @Composable get() = MaterialTheme.colorScheme.background
private val Primary: Color @Composable get() = MaterialTheme.colorScheme.primary
private val Secondary: Color @Composable get() = MaterialTheme.colorScheme.secondary
private val Line: Color @Composable get() = MaterialTheme.colorScheme.outlineVariant

private enum class PortalPage { AUTH, HOME, EDIT }

class BrowserHomeActivity : ComponentActivity() {
    private var profileCleanupResult: ((Boolean) -> Unit)? = null
    private var pendingAutoSyncProfileId by mutableStateOf<String?>(null)
    private var lastOpenedProfileId: String? = null

    private val cleanupLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        profileCleanupResult?.invoke(result.resultCode == android.app.Activity.RESULT_OK)
        profileCleanupResult = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        intent.getStringExtra(EXTRA_SYNC_PROFILE_ID)?.takeIf(String::isNotBlank)?.let {
            pendingAutoSyncProfileId = it
        }
        setContent {
            BrowserTheme("dark") {
                androidx.compose.runtime.CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    BrowserPortalApp(
                        pendingAutoSyncProfileId = pendingAutoSyncProfileId,
                        onConsumeAutoSync = { pendingAutoSyncProfileId = null },
                        onStopEngine = { afterStop ->
                            BrowserEngineLauncher.stopEngine(this, afterStop)
                        },
                        onOpen = { profile -> openProfile(profile) },
                        onClearProfileData = { profileId, completion ->
                            val intent = Intent(this, BrowserCleanupActivity::class.java).apply {
                                putExtra(EXTRA_PROFILE_ID, profileId)
                            }
                            profileCleanupResult = completion
                            BrowserEngineLauncher.launch(this, intent, onFailure = {
                                profileCleanupResult?.invoke(false)
                                profileCleanupResult = null
                                android.widget.Toast.makeText(this, it, android.widget.Toast.LENGTH_LONG).show()
                            }, onLaunch = { cleanupLauncher.launch(intent) })
                        },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        intent.getStringExtra(EXTRA_SYNC_PROFILE_ID)?.takeIf(String::isNotBlank)?.let {
            lastOpenedProfileId = null
            pendingAutoSyncProfileId = it
        }
    }

    override fun onResume() {
        super.onResume()
        val recentlyOpened = lastOpenedProfileId
        if (!recentlyOpened.isNullOrBlank()) {
            lastOpenedProfileId = null
            pendingAutoSyncProfileId = recentlyOpened
        }
    }

    private fun openProfile(profile: BrowserProfile) {
        val direct = profile.proxyId == "direct"
        val language = if (profile.languageMode == "custom") {
            BrowserEnvironment.normalizeAcceptLanguages(profile.language) ?: "en-US"
        } else {
            BrowserEnvironment.proxyAcceptLanguages(profile.detectedCountryCode)
        }
        val timeZone = when {
            direct -> BrowserEnvironment.DEFAULT_TIME_ZONE
            profile.timeZoneMode == "custom" && profile.timeZone.isNotBlank() -> BrowserEnvironment.proxyTimeZone(profile.timeZone)
            else -> BrowserEnvironment.proxyTimeZone(profile.detectedTimeZone)
        }
        val locationMode = when {
            direct && profile.locationMode == "auto" -> "off"
            profile.locationMode == "off" -> "off"
            profile.locationMode == "custom" -> "custom"
            profile.detectedLatitude.isNotBlank() && profile.detectedLongitude.isNotBlank() -> "resolved"
            else -> "auto"
        }
        val latitude = if (profile.locationMode == "custom") profile.latitude else profile.detectedLatitude
        val longitude = if (profile.locationMode == "custom") profile.longitude else profile.detectedLongitude
        val intent = Intent(this, BrowserActivity::class.java).apply {
            putExtra("kun.browser.proxy_mode", if (direct) "direct" else "profile")
            putExtra("kun.browser.proxy_protocol", profile.protocol)
            putExtra("kun.browser.proxy_host", profile.host)
            putExtra("kun.browser.local_port", profile.port)
            putExtra("kun.browser.proxy_username", profile.username)
            putExtra("kun.browser.proxy_password", profile.password)
            putExtra("kun.browser.language", language)
            putExtra("kun.browser.time_zone", timeZone)
            putExtra("kun.browser.location_mode", locationMode)
            putExtra("kun.browser.latitude", latitude)
            putExtra("kun.browser.longitude", longitude)
            putExtra("kun.browser.profile_name", profile.name)
            putExtra("kun.browser.profile_id", profile.id)
            putExtra("kun.browser.proxy_udp_supported", profile.udpSupported)
            putExtra(EXTRA_FINGERPRINT_JSON, profile.resolvedFingerprint.toJson().toString())
        }
        lastOpenedProfileId = profile.id
        launchEngine(intent)
    }

    private fun launchEngine(intent: Intent) {
        BrowserEngineLauncher.launch(this, intent, onFailure = { message ->
            lastOpenedProfileId = null
            android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show()
        })
    }
}

@Composable
private fun BrowserPortalApp(
    pendingAutoSyncProfileId: String?,
    onConsumeAutoSync: () -> Unit,
    onStopEngine: (() -> Unit) -> Unit,
    onOpen: (BrowserProfile) -> Unit,
    onClearProfileData: (String, (Boolean) -> Unit) -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val api = remember { BrowserApi(context) }
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf(if (api.isSignedIn) PortalPage.HOME else PortalPage.AUTH) }
    var isRegister by remember { mutableStateOf(false) }
    var fullName by remember { mutableStateOf("") }
    var email by remember { mutableStateOf(api.email) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var proxies by remember { mutableStateOf<List<AccountProxy>>(emptyList()) }
    var proxiesLoading by remember { mutableStateOf(false) }
    var cloudSyncing by remember { mutableStateOf(false) }
    var syncingProfileId by remember { mutableStateOf<String?>(null) }
    var launchOverlayMessage by remember { mutableStateOf<String?>(null) }
    var profileStore by remember { mutableStateOf<BrowserProfileStore?>(null) }
    val profiles = remember { mutableStateListOf<BrowserProfile>() }
    var editing by remember { mutableStateOf<BrowserProfile?>(null) }
    var showEditor by remember { mutableStateOf(false) }
    var details by remember { mutableStateOf<BrowserProfile?>(null) }
    var shareTarget by remember { mutableStateOf<BrowserProfile?>(null) }
    var shareRecipientEmail by remember { mutableStateOf("") }
    var shareTransferMode by remember { mutableStateOf(false) }
    var shareBusy by remember { mutableStateOf(false) }
    var shareError by remember { mutableStateOf<String?>(null) }
    var deleteTarget by remember { mutableStateOf<BrowserProfile?>(null) }
    var logoutConfirmation by remember { mutableStateOf(false) }

    fun replaceProfilesUi(items: List<BrowserProfile>) {
        profiles.clear()
        profiles.addAll(items)
    }

    fun loadAccountData() {
        val owner = api.email
        val store = BrowserProfileStore(context, owner)
        val local = runCatching { store.load() }
        if (local.isFailure) {
            notice = "تعذّر قراءة الملفات المحفوظة أو فك تشفيرها. لم نحذفها أو نستبدلها؛ أعد المحاولة."
            profileStore = null
            return
        }
        profileStore = store
        replaceProfilesUi(local.getOrThrow())
        proxiesLoading = true
        cloudSyncing = true
        scope.launch {
            val cloudResult = runCatching {
                withContext(Dispatchers.IO) { BrowserCloudSync.syncAccountProfiles(context, api, store) }
            }
            if (!api.isSignedIn || api.email != owner) return@launch
            cloudResult.onSuccess { synced ->
                replaceProfilesUi(synced)
                notice = if (synced.any { it.needsCloudDownload }) {
                    "تمت استعادة ${synced.size} ملفًا من حسابك. ستُحمَّل الكوكيز تلقائيًا عند فتح أي ملف."
                } else {
                    null
                }
            }.onFailure {
                notice = "تعذرت المزامنة السحابية الآن؛ تُعرض ملفاتك المحلية ويمكنك إعادة المحاولة."
            }
            cloudSyncing = false

            val proxyResult = runCatching { withContext(Dispatchers.IO) { api.loadProxies() } }
            if (!api.isSignedIn || api.email != owner) return@launch
            proxies = proxyResult.getOrDefault(emptyList())
            if (proxyResult.isFailure && notice == null) {
                notice = "تعذر تحميل بروكسيات الحساب الآن؛ تستطيع إضافة بروكسي يدويًا."
            }
            proxiesLoading = false
        }
    }

    fun syncAllNow() {
        val store = profileStore ?: return
        if (cloudSyncing || syncingProfileId != null) return
        val owner = api.email
        cloudSyncing = true
        notice = "جارٍ مزامنة جميع الملفات والكوكيز والبصمات مع السحابة…"
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) { BrowserCloudSync.syncAllProfiles(context, api, store) }
                }
                if (!api.isSignedIn || api.email != owner) return@launch
                cloudSyncing = false
                result.onSuccess { summary ->
                    replaceProfilesUi(summary.profiles)
                    notice = when {
                        summary.errorCount > 0 -> "اكتملت المزامنة مع ${summary.errorCount} أخطاء (رفع ${summary.uploadedCount}، تحميل ${summary.downloadedCount})."
                        summary.downloadedCount > 0 || summary.uploadedCount > 0 ->
                            "تمت المزامنة السحابية بنجاح (تم رفع ${summary.uploadedCount} وتحميل ${summary.downloadedCount})."
                        else -> "جميع ملفاتك وكوكيزك وبصماتك محدّثة بالكامل على السحابة."
                    }
                }.onFailure {
                    notice = it.message ?: "تعذرت المزامنة السحابية. تحقق من الاتصال وحاول مجددًا."
                }
            }
        }
    }

    fun syncSingleProfileNow(profile: BrowserProfile) {
        val store = profileStore ?: return
        if (cloudSyncing || syncingProfileId != null) return
        val owner = api.email
        syncingProfileId = profile.id
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) { BrowserCloudSync.syncSingleProfile(context, api, store, profile) }
                }
                if (!api.isSignedIn || api.email != owner) return@launch
                syncingProfileId = null
                result.onSuccess { (_, message) ->
                    replaceProfilesUi(store.load())
                    notice = "${profile.name}: $message"
                }.onFailure {
                    notice = "${profile.name}: ${it.message ?: "تعذرت مزامنة هذا الملف."}"
                }
            }
        }
    }

    fun openProfileWithCloudRestore(profile: BrowserProfile) {
        val store = profileStore ?: run {
            onOpen(profile)
            return
        }
        val dir = BrowserCloudSync.profileDirectory(context, profile.id)
        val hasLocalState = java.io.File(dir, "cookies.sqlite").exists() || java.io.File(dir, "privacy-identity-v2.properties").exists()
        val needsRestore = profile.needsCloudDownload || (profile.stateRevision > 0L && !hasLocalState)
        val needsAutoGeoSync = profile.proxyId != "direct" &&
            profile.host.isNotBlank() &&
            profile.port in 1..65535 &&
            (profile.timeZoneMode == "auto" || profile.languageMode == "auto" || profile.locationMode == "auto")
        val needsUdpCheck = profile.proxyId != "direct" &&
            profile.protocol == "socks5" &&
            profile.host.isNotBlank() &&
            profile.port in 1..65535
        if (!needsRestore && !needsAutoGeoSync && !needsUdpCheck) {
            onOpen(profile)
            return
        }
        val owner = api.email
        launchOverlayMessage = if (needsRestore) {
            "جارٍ استعادة الكوكيز والبيانات ومزامنة البروكسي لملف «${profile.name}»…"
        } else {
            "جارٍ فحص البروكسي ودعم UDP ومزامنة المنطقة الزمنية لملف «${profile.name}»…"
        }
        val proceed: () -> Unit = {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) {
                        var ready = if (needsRestore) {
                            BrowserCloudSync.prepareProfileForLaunch(context, api, store, profile)
                        } else {
                            profile
                        }
                        var changed = false
                        if (needsAutoGeoSync) {
                            val liveGeo = runCatching {
                                ProxyGeoProbe.detect(ready, connectTimeoutMs = 5_000, readTimeoutMs = 6_000)
                            }.getOrNull()
                            if (liveGeo != null) {
                                ready = ready.copy(
                                    detectedCountry = liveGeo.country,
                                    detectedCountryCode = liveGeo.countryCode,
                                    detectedLocale = liveGeo.suggestedLanguage,
                                    detectedTimeZone = liveGeo.timeZone,
                                    detectedLatitude = liveGeo.latitude.toString(),
                                    detectedLongitude = liveGeo.longitude.toString(),
                                )
                                changed = true
                            }
                        }
                        if (needsUdpCheck) {
                            val udpOk = runCatching {
                                ProxyUdpProbe.supportsUdp(ready, timeoutMs = 3_500)
                            }.getOrDefault(false)
                            if (ready.udpSupported != udpOk) {
                                ready = ready.copy(udpSupported = udpOk)
                                changed = true
                            }
                        }
                        if (changed) store.save(ready)
                        ready
                    }
                }
                if (!api.isSignedIn || api.email != owner) {
                    launchOverlayMessage = null
                    return@launch
                }
                launchOverlayMessage = null
                result.onSuccess { readyProfile ->
                    replaceProfilesUi(store.load())
                    onOpen(readyProfile)
                }.onFailure {
                    notice = "تعذرت استعادة النسخة السحابية لملف ${profile.name}: ${it.message ?: "خطأ في الاتصال"}."
                }
            }
        }
        if (needsRestore) onStopEngine(proceed) else proceed()
    }

    LaunchedEffect(api.isSignedIn, page) {
        if (api.isSignedIn && page == PortalPage.HOME && profileStore == null) loadAccountData()
    }

    // Automatically upload updated cookies, storage, and tabs when returning from a browser session.
    LaunchedEffect(pendingAutoSyncProfileId, profileStore, api.isSignedIn) {
        val targetId = pendingAutoSyncProfileId ?: return@LaunchedEffect
        val store = profileStore ?: return@LaunchedEffect
        if (!api.isSignedIn) {
            onConsumeAutoSync()
            return@LaunchedEffect
        }
        onConsumeAutoSync()
        val target = profiles.firstOrNull { it.id == targetId } ?: return@LaunchedEffect
        val owner = api.email
        syncingProfileId = target.id
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) {
                        try {
                            BrowserCloudSync.uploadProfileState(context, api, store, target, force = false)
                        } catch (_: Exception) {
                            Thread.sleep(1_500L)
                            BrowserCloudSync.uploadProfileState(context, api, store, target, force = false)
                        }
                    }
                }
                if (!api.isSignedIn || api.email != owner) return@launch
                syncingProfileId = null
                result.onSuccess { (updated, uploaded) ->
                    replaceProfilesUi(store.load())
                    if (uploaded) {
                        val sizeLabel = BrowserCloudSync.formatBytes(updated.stateSizeBytes)
                        notice = "تم ضغط ومزامنة «${target.name}» إلى السحابة تلقائيًا ($sizeLabel)."
                    }
                }.onFailure {
                    notice = "تم حفظ «${target.name}» محليًا؛ تعذر الرفع السحابي التلقائي (${it.message ?: "تحقق من الإنترنت"})."
                }
            }
        }
    }

    Surface(Modifier.fillMaxSize().safeDrawingPadding(), color = Canvas) {
        when (page) {
            PortalPage.AUTH -> AuthPortal(
                register = isRegister,
                fullName = fullName,
                email = email,
                password = password,
                busy = busy,
                error = error,
                onName = { fullName = it },
                onEmail = { email = it; error = null },
                onPassword = { password = it; error = null },
                onToggle = { isRegister = it; error = null },
                onSubmit = {
                    if (busy) return@AuthPortal
                    error = null
                    if (email.isBlank() || password.isBlank() || (isRegister && fullName.isBlank())) {
                        error = "أكمل الحقول المطلوبة أولًا."
                    } else if (isRegister && password.length < 8) {
                        error = "كلمة المرور يجب أن تكون 8 أحرف على الأقل."
                    } else {
                        busy = true
                        scope.launch {
                            val result = runCatching {
                                withContext(Dispatchers.IO) {
                                    if (isRegister) api.signUp(fullName, email, password) else api.signIn(email, password)
                                }
                            }
                            busy = false
                            result.onSuccess {
                                error = null
                                page = PortalPage.HOME
                                password = ""
                            }.onFailure { error = it.message ?: "تعذر تسجيل الدخول. تحقق من اتصالك وحاول مجددًا." }
                        }
                    }
                },
            )
            PortalPage.HOME -> BrowserDashboard(
                email = api.email,
                profiles = profiles,
                loadingProxies = proxiesLoading,
                cloudSyncing = cloudSyncing,
                syncingProfileId = syncingProfileId,
                notice = notice,
                onCreate = { error = null; editing = null; showEditor = true; page = PortalPage.EDIT },
                onDetails = { details = it },
                onEdit = { error = null; editing = it; showEditor = true; page = PortalPage.EDIT },
                onDelete = { deleteTarget = it },
                onOpen = { openProfileWithCloudRestore(it) },
                onSyncProfile = { syncSingleProfileNow(it) },
                onSyncAll = { syncAllNow() },
                onLogout = { logoutConfirmation = true },
                onReloadProxies = { loadAccountData() },
            )
            PortalPage.EDIT -> BrowserProfileEditor(
                initial = editing,
                accountProxies = proxies,
                proxiesLoading = proxiesLoading,
                saveError = error,
                saving = busy,
                onCancel = { showEditor = false; page = PortalPage.HOME },
                onSave = { profile ->
                    if (!busy) {
                        busy = true
                        scope.launch {
                            val result = runCatching {
                                withContext(Dispatchers.IO) {
                                    val store = profileStore
                                        ?: throw IllegalStateException("تعذّر فتح تخزين الملفات؛ عد إلى القائمة وأعد المحاولة.")
                                    store.save(profile)
                                    val cloudSaved = runCatching { api.upsertBrowserProfile(profile) }
                                    if (cloudSaved.isSuccess) {
                                        store.save(cloudSaved.getOrThrow()) to true
                                    } else {
                                        store.load() to false
                                    }
                                }
                            }
                            busy = false
                            result.onSuccess { (updatedList, syncedToCloud) ->
                                error = null
                                replaceProfilesUi(updatedList)
                                showEditor = false
                                editing = null
                                page = PortalPage.HOME
                                notice = if (syncedToCloud) {
                                    "تم حفظ الملف وبصمته ومزامنتهما سحابيًا مع حسابك."
                                } else {
                                    "تم حفظ الملف محليًا؛ ستتم مزامنته تلقائيًا عند توفر الاتصال."
                                }
                            }.onFailure { error = it.message ?: "تعذر حفظ الملف." }
                        }
                    }
                },
            )
        }
    }

    launchOverlayMessage?.let { message ->
        AlertDialog(
            onDismissRequest = { },
            title = { Text("تجهيز الملف") },
            text = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.5.dp)
                    Text(message, style = MaterialTheme.typography.bodyMedium)
                }
            },
            confirmButton = { },
        )
    }

    if (logoutConfirmation) AlertDialog(
        onDismissRequest = { logoutConfirmation = false },
        title = { Text("تسجيل الخروج؟") },
        text = { Text("ملفاتك وكوكيزك وبصماتك المتزامنة محفوظة في حسابك السحابي، ويمكنك استعادتها عند الدخول من أي هاتف.") },
        confirmButton = {
            TextButton(onClick = {
                api.signOut(); profileStore = null; profiles.clear(); proxies = emptyList()
                error = null; notice = null; page = PortalPage.AUTH; isRegister = false; logoutConfirmation = false
            }) { Text("تسجيل الخروج") }
        },
        dismissButton = { TextButton(onClick = { logoutConfirmation = false }) { Text("إلغاء") } },
    )

    details?.let { profile ->
        val fp = profile.resolvedFingerprint
        AlertDialog(
            onDismissRequest = { details = null },
            title = { Text(profile.name, fontWeight = FontWeight.Bold) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (profile.groupName.isNotBlank()) {
                        Text("المجموعة: ${profile.groupName}", fontWeight = FontWeight.SemiBold, color = Primary)
                    }
                    Text("الاتصال: ${if (profile.proxyId == "direct") "مباشر بدون بروكسي" else "${profile.protocol.uppercase()} • ${profile.host}:${profile.port}"}")
                    Text("لغة الويب: ${if (profile.languageMode == "auto") BrowserEnvironment.proxyAcceptLanguages(profile.detectedCountryCode) else BrowserEnvironment.normalizeAcceptLanguages(profile.language) ?: "en-US"}")
                    Text("منطقة وقت صفحات الويب: ${if (profile.proxyId == "direct") BrowserEnvironment.DEFAULT_TIME_ZONE else BrowserEnvironment.proxyTimeZone(profile.detectedTimeZone)}")
                    Text("الموقع: ${when (profile.locationMode) { "custom" -> "مخصص (${profile.latitude}, ${profile.longitude})"; "off" -> "غير محدد"; else -> if (profile.proxyId == "direct") "الموقع مغلق" else "تلقائي حسب عنوان خروج البروكسي" }}")
                    Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Column(Modifier.fillMaxWidth().padding(11.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("البصمة المقفلة سحابيًا", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge, color = Ink)
                            Text("الجهاز: ${fp.deviceLabel.ifBlank { BrowserIdentity.labelFor(fp.vendor, fp.renderer) }}", style = MaterialTheme.typography.bodySmall)
                            Text("WebGL: ${fp.vendor} · ${fp.renderer}", style = MaterialTheme.typography.bodySmall, color = Muted)
                            Text("الشاشة: ${fp.width}×${fp.height} (${fp.pixelRatio}x) · ${fp.platform}", style = MaterialTheme.typography.bodySmall, color = Muted)
                            Text(
                                "نوع الشبكة: ${when (fp.normalizedNetworkType) { "cellular" -> "شريحة موبايل (4G/5G)"; "wifi" -> "واي فاي (Wi-Fi)"; else -> "تلقائي (حسب الهاتف)" }}",
                                style = MaterialTheme.typography.bodySmall, color = Muted,
                            )
                            Text("بصمة البذرة: ${fp.seed.take(16)}…", style = MaterialTheme.typography.bodySmall, color = Muted)
                            Text(fp.userAgent, style = MaterialTheme.typography.labelSmall, color = Muted)
                        }
                    }
                    Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)) {
                        Column(Modifier.fillMaxWidth().padding(11.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text("حالة المزامنة السحابية", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge, color = Ink)
                            Text(
                                if (profile.stateRevision > 0L) {
                                    "النسخة السحابية: v${profile.stateRevision} · ${BrowserCloudSync.formatBytes(profile.stateSizeBytes)}"
                                } else {
                                    "الإعدادات والبصمة متزامنة؛ لم تُرفع كوكيز بعد."
                                },
                                style = MaterialTheme.typography.bodySmall,
                            )
                            if (profile.lastDeviceName.isNotBlank()) {
                                Text("آخر جهاز مزامن: ${profile.lastDeviceName}", style = MaterialTheme.typography.bodySmall, color = Muted)
                            }
                        }
                    }
                    if (profile.notes.isNotBlank()) {
                        Text("ملاحظات: ${profile.notes}", style = MaterialTheme.typography.bodySmall, color = Muted)
                    }
                    Text("كلمات مرور البروكسي وملفات الكوكيز تُشفَّر عند التخزين والمزامنة.", style = MaterialTheme.typography.bodySmall, color = Muted)
                }
            },
            confirmButton = { TextButton(onClick = { details = null }) { Text("إغلاق") } },
            dismissButton = {
                TextButton(onClick = {
                    details = null
                    shareRecipientEmail = ""
                    shareTransferMode = false
                    shareError = null
                    shareTarget = profile
                }) { Text("مشاركة / نقل لحساب آخر") }
            },
        )
    }

    shareTarget?.let { profile ->
        AlertDialog(
            onDismissRequest = { if (!shareBusy) shareTarget = null },
            title = { Text("مشاركة الملف «${profile.name}»", fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        "أدخل البريد الإلكتروني لحساب KUN المستلم لإرسال الملف مع البصمة المقفلة والبروكسي والكوكيز.",
                        style = MaterialTheme.typography.bodySmall,
                        color = Muted,
                    )
                    OutlinedTextField(
                        value = shareRecipientEmail,
                        onValueChange = { shareRecipientEmail = it; shareError = null },
                        label = { Text("بريد الحساب المستلم") },
                        placeholder = { Text("example@domain.com") },
                        singleLine = true,
                        enabled = !shareBusy,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = !shareBusy) { shareTransferMode = false },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = !shareTransferMode, onClick = { if (!shareBusy) shareTransferMode = false })
                            Column {
                                Text("إرسال نسخة (مشاركة)", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                                Text("يبقى الملف موجودًا في حسابك وتصل نسخة كاملة للمستلم.", style = MaterialTheme.typography.labelSmall, color = Muted)
                            }
                        }
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = !shareBusy) { shareTransferMode = true },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = shareTransferMode, onClick = { if (!shareBusy) shareTransferMode = true })
                            Column {
                                Text("نقل كامل للحساب الآخر", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                                Text("يُرسل الملف بكل بياناته ثم يُحذف من حسابك بعد تأكيد النقل.", style = MaterialTheme.typography.labelSmall, color = Muted)
                            }
                        }
                    }
                    if (!shareError.isNullOrBlank()) {
                        Text(shareError!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !shareBusy && shareRecipientEmail.trim().contains("@"),
                    onClick = {
                        val recipient = shareRecipientEmail.trim().lowercase()
                        val transfer = shareTransferMode
                        val store = profileStore
                        if (store == null) {
                            shareError = "تعذّر الوصول لتخزين الملفات."
                            return@TextButton
                        }
                        shareBusy = true
                        shareError = null
                        onStopEngine {
                            scope.launch {
                                val result = runCatching {
                                    withContext(Dispatchers.IO) {
                                        // Ensure latest profile metadata & compressed cookies are in the cloud before sharing.
                                        api.upsertBrowserProfile(profile)
                                        runCatching { BrowserCloudSync.uploadProfileState(context, api, store, profile) }
                                        api.shareBrowserProfile(profile.id, recipient, transfer)
                                        if (transfer) {
                                            store.delete(profile.id)
                                        } else {
                                            store.load()
                                        }
                                    }
                                }
                                shareBusy = false
                                result.onSuccess { updatedList ->
                                    replaceProfilesUi(updatedList)
                                    shareTarget = null
                                    notice = if (transfer) {
                                        "تم نقل ملف «${profile.name}» بالكامل إلى $recipient."
                                    } else {
                                        "تم إرسال نسخة كاملة من ملف «${profile.name}» إلى $recipient."
                                    }
                                }.onFailure { err ->
                                    shareError = err.message ?: "تعذّر إرسال الملف إلى الحساب المستلم."
                                }
                            }
                        }
                    },
                ) {
                    Text(if (shareBusy) "جارٍ الإرسال…" else if (shareTransferMode) "نقل الملف" else "إرسال نسخة")
                }
            },
            dismissButton = {
                TextButton(enabled = !shareBusy, onClick = { shareTarget = null }) { Text("إلغاء") }
            },
        )
    }

    deleteTarget?.let { profile ->
        AlertDialog(
            onDismissRequest = { if (!busy) deleteTarget = null },
            title = { Text("حذف ملف التصفح؟") },
            text = { Text("سيُحذف الملف والكوكيز والبصمة من هذا الجهاز ومن السحابة نهائيًا. لا يمكن التراجع عن ذلك.") },
            confirmButton = {
                TextButton(onClick = {
                    if (!busy) {
                        busy = true
                        onClearProfileData(profile.id) { cleared ->
                            if (cleared) scope.launch {
                                val result = runCatching {
                                    withContext(Dispatchers.IO) {
                                        runCatching { api.deleteBrowserProfile(profile.id) }
                                        checkNotNull(profileStore).delete(profile.id)
                                    }
                                }
                                busy = false
                                result.onSuccess {
                                    replaceProfilesUi(it)
                                    deleteTarget = null
                                    notice = "تم حذف الملف وبياناته من الجهاز والسحابة."
                                }.onFailure {
                                    deleteTarget = null
                                    notice = "مُسحت بيانات التصفح لكن تعذّر حذف إعداد الملف؛ أعد محاولة حذفه."
                                }
                            } else {
                                busy = false; deleteTarget = null
                                notice = "تعذّر تأكيد مسح بيانات الملف. أبقينا إعداداته كي تتمكن من إعادة المحاولة."
                            }
                        }
                    }
                }, enabled = !busy) { Text(if (busy) "جارٍ الحذف…" else "حذف") }
            },
            dismissButton = { TextButton(onClick = { deleteTarget = null }, enabled = !busy) { Text("إلغاء") } },
        )
    }
}

@Composable
internal fun AuthPortal(
    register: Boolean, fullName: String, email: String, password: String, busy: Boolean, error: String?,
    onName: (String) -> Unit, onEmail: (String) -> Unit, onPassword: (String) -> Unit,
    onToggle: (Boolean) -> Unit, onSubmit: () -> Unit,
) {
    var revealPassword by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Canvas, MaterialTheme.colorScheme.primaryContainer, Canvas)))) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 22.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(18.dp))
            Surface(Modifier.size(72.dp), shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                Image(painterResource(R.drawable.priva_icon), contentDescription = null, modifier = Modifier.fillMaxSize())
            }
            Spacer(Modifier.height(10.dp))
            Text(stringResource(R.string.app_name), color = Ink, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold)
            Text("متصفح ملفات معزولة ومزامنة سحابية كاملة", color = Muted, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(26.dp))
            Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(28.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, Line)) {
                Column(Modifier.fillMaxWidth().padding(22.dp), verticalArrangement = Arrangement.spacedBy(13.dp)) {
                    Text(if (register) "إنشاء حساب KUN" else "أهلًا بعودتك", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = Ink)
                    Text("سجّل دخولك لاستعادة جميع ملفاتك وكوكيزك وبصماتك على أي هاتف.", color = Muted, style = MaterialTheme.typography.bodyMedium)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(selected = !register, onClick = { onToggle(false) }, enabled = !busy, label = { Text("تسجيل الدخول") })
                        FilterChip(selected = register, onClick = { onToggle(true) }, enabled = !busy, label = { Text("حساب جديد") })
                    }
                    if (register) OutlinedTextField(value = fullName, onValueChange = onName, enabled = !busy, modifier = Modifier.fillMaxWidth(), label = { Text("الاسم الكامل") }, singleLine = true, shape = RoundedCornerShape(16.dp))
                    OutlinedTextField(value = email, onValueChange = onEmail, enabled = !busy, modifier = Modifier.fillMaxWidth(), label = { Text("البريد الإلكتروني") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), shape = RoundedCornerShape(16.dp))
                    OutlinedTextField(value = password, onValueChange = onPassword, enabled = !busy, modifier = Modifier.fillMaxWidth(), label = { Text("كلمة المرور") }, singleLine = true,
                        visualTransformation = if (revealPassword) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = { TextButton(onClick = { revealPassword = !revealPassword }, enabled = !busy) { Text(if (revealPassword) "إخفاء" else "إظهار") } },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), shape = RoundedCornerShape(16.dp))
                    if (register) Text("ثمانية أحرف على الأقل. سيتم إنشاء الحساب على خادم KUN نفسه.", style = MaterialTheme.typography.bodySmall, color = Muted)
                    if (error != null) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    Button(onClick = onSubmit, enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(15.dp), colors = ButtonDefaults.buttonColors(containerColor = Primary)) {
                        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary, strokeWidth = 2.dp) else Text(if (register) "إنشاء الحساب" else "تسجيل الدخول", fontWeight = FontWeight.Bold)
                    }
                }
            }
            Spacer(Modifier.height(18.dp))
            Text("حسابك يتصل بخدمات KUN عبر اتصال مشفّر.", color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun BrowserDashboard(
    email: String,
    profiles: List<BrowserProfile>,
    loadingProxies: Boolean,
    cloudSyncing: Boolean,
    syncingProfileId: String?,
    notice: String?,
    onCreate: () -> Unit,
    onDetails: (BrowserProfile) -> Unit,
    onEdit: (BrowserProfile) -> Unit,
    onDelete: (BrowserProfile) -> Unit,
    onOpen: (BrowserProfile) -> Unit,
    onSyncProfile: (BrowserProfile) -> Unit,
    onSyncAll: () -> Unit,
    onLogout: () -> Unit,
    onReloadProxies: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var selectedGroup by remember { mutableStateOf("") }
    val groups = remember(profiles.toList()) {
        profiles.map { it.groupName.trim() }.filter(String::isNotBlank).distinct().sorted()
    }
    val filtered = profiles.filter { p ->
        val matchesGroup = selectedGroup.isBlank() || p.groupName.equals(selectedGroup, ignoreCase = true)
        val matchesQuery = query.isBlank() ||
            p.name.contains(query, true) ||
            p.host.contains(query, true) ||
            p.groupName.contains(query, true) ||
            p.notes.contains(query, true)
        matchesGroup && matchesQuery
    }
    val syncedWithStateCount = profiles.count { it.stateRevision > 0L }

    Column(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 16.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("مساحاتك السحابية", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold, color = Ink)
                Text(email, style = MaterialTheme.typography.bodySmall, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            TextButton(onClick = onLogout) { Text("خروج") }
        }
        Spacer(Modifier.height(12.dp))
        Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(24.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
            Column(
                Modifier.fillMaxWidth()
                    .background(Brush.horizontalGradient(listOf(MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.surfaceVariant)))
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("مزامنة سحابية كاملة", color = Ink, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            "${profiles.size} ملف · $syncedWithStateCount بنسخة كوكيز وجلسات محفوظة",
                            color = Muted,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Surface(Modifier.size(46.dp), shape = RoundedCornerShape(15.dp), color = Canvas) {
                        Box(contentAlignment = Alignment.Center) {
                            Text("${profiles.size}", color = Primary, fontWeight = FontWeight.ExtraBold, style = MaterialTheme.typography.titleMedium)
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = onCreate,
                        modifier = Modifier.weight(1.15f).height(46.dp),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Primary),
                    ) {
                        Icon(Icons.Default.Add, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("ملف جديد", fontWeight = FontWeight.Bold)
                    }
                    OutlinedButton(
                        onClick = onSyncAll,
                        enabled = !cloudSyncing && syncingProfileId == null,
                        modifier = Modifier.weight(1f).height(46.dp),
                        shape = RoundedCornerShape(14.dp),
                    ) {
                        if (cloudSyncing) {
                            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                            Spacer(Modifier.width(6.dp))
                            Text("مزامنة…")
                        } else {
                            Icon(Icons.Default.Refresh, null, Modifier.size(17.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("مزامنة الكل")
                        }
                    }
                }
            }
        }
        OutlinedTextField(
            query, { query = it },
            Modifier.fillMaxWidth().padding(top = 10.dp),
            placeholder = { Text("ابحث بالاسم أو المجموعة أو البروكسي") },
            leadingIcon = { Icon(Icons.Default.Search, null) },
            singleLine = true,
            shape = RoundedCornerShape(16.dp),
        )
        if (groups.isNotEmpty()) {
            LazyRow(
                Modifier.fillMaxWidth().padding(top = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                item {
                    FilterChip(
                        selected = selectedGroup.isBlank(),
                        onClick = { selectedGroup = "" },
                        label = { Text("الكل (${profiles.size})") },
                    )
                }
                items(groups) { group ->
                    FilterChip(
                        selected = selectedGroup.equals(group, ignoreCase = true),
                        onClick = { selectedGroup = if (selectedGroup.equals(group, true)) "" else group },
                        label = { Text(group) },
                    )
                }
            }
        }
        if (loadingProxies) {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text("جارٍ تحديث البروكسيات والملفات السحابية…", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        }
        if (notice != null) {
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(notice, Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = onReloadProxies) { Text("تحديث") }
            }
        }
        Spacer(Modifier.height(10.dp))
        if (filtered.isEmpty()) {
            Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(24.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), border = BorderStroke(1.dp, Line)) {
                Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (profiles.isEmpty()) "مساحتك الأولى بانتظارك" else "لا توجد نتائج مطابقة", color = Ink, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                    Text(
                        if (profiles.isEmpty()) "أنشئ ملف تصفح مع بروكسي وبصمة مستقلة، وستُحفظ بياناته وكوكيزه في حسابك السحابي."
                        else "جرّب اسم الملف أو المجموعة أو عنوان البروكسي.",
                        color = Muted, style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        } else {
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(filtered, key = { it.id }) { profile ->
                    ProfileCard(
                        profile = profile,
                        isSyncing = syncingProfileId == profile.id,
                        anyBusy = cloudSyncing || syncingProfileId != null,
                        onDetails = onDetails,
                        onEdit = onEdit,
                        onDelete = onDelete,
                        onOpen = onOpen,
                        onSync = onSyncProfile,
                    )
                }
            }
        }
    }
}

@Composable
private fun ProfileCard(
    profile: BrowserProfile,
    isSyncing: Boolean,
    anyBusy: Boolean,
    onDetails: (BrowserProfile) -> Unit,
    onEdit: (BrowserProfile) -> Unit,
    onDelete: (BrowserProfile) -> Unit,
    onOpen: (BrowserProfile) -> Unit,
    onSync: (BrowserProfile) -> Unit,
) {
    val fp = profile.resolvedFingerprint
    Card(
        Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, Line),
    ) {
        Column(Modifier.fillMaxWidth().padding(15.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Surface(Modifier.size(46.dp), shape = RoundedCornerShape(15.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(profile.name.take(1), color = Primary, fontWeight = FontWeight.ExtraBold, style = MaterialTheme.typography.titleLarge)
                    }
                }
                Spacer(Modifier.width(11.dp))
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(profile.name, color = Ink, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        if (profile.groupName.isNotBlank()) {
                            Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                                Text(profile.groupName, Modifier.padding(horizontal = 7.dp, vertical = 2.dp), style = MaterialTheme.typography.labelSmall, color = Primary, maxLines = 1)
                            }
                        }
                    }
                    Text(
                        if (profile.proxyId == "direct") "مباشر · بدون بروكسي" else "${profile.protocol.uppercase()} · ${profile.host}:${profile.port}",
                        color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                TextButton(onClick = { onDetails(profile) }) { Text("التفاصيل") }
            }
            ProfileInfoPills(profile, fp)
            if (profile.notes.isNotBlank()) {
                Text(profile.notes, color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Button(
                    onClick = { onOpen(profile) },
                    enabled = !anyBusy,
                    modifier = Modifier.weight(1.3f).heightIn(min = 46.dp),
                    shape = RoundedCornerShape(14.dp),
                ) {
                    Text(if (profile.needsCloudDownload) "استعادة وفتح" else "ابدأ التصفح", fontWeight = FontWeight.Bold, maxLines = 1)
                }
                OutlinedButton(
                    onClick = { onSync(profile) },
                    enabled = !anyBusy,
                    modifier = Modifier.heightIn(min = 46.dp),
                    shape = RoundedCornerShape(14.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp),
                ) {
                    if (isSyncing) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(Icons.Default.Refresh, contentDescription = "مزامنة الملف", modifier = Modifier.size(18.dp))
                    }
                }
                OutlinedButton(
                    onClick = { onEdit(profile) },
                    enabled = !anyBusy,
                    modifier = Modifier.heightIn(min = 46.dp),
                    shape = RoundedCornerShape(14.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp),
                ) { Text("تعديل") }
                TextButton(
                    onClick = { onDelete(profile) },
                    enabled = !anyBusy,
                    modifier = Modifier.heightIn(min = 46.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp),
                ) { Text("حذف", color = MaterialTheme.colorScheme.error) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProfileInfoPills(profile: BrowserProfile, fp: ProfileFingerprint) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val syncText = when {
            profile.needsCloudDownload -> "سحابة v${profile.stateRevision} · جاهز للاستعادة"
            profile.stateRevision > 0L -> "متزامن v${profile.stateRevision} · ${BrowserCloudSync.formatBytes(profile.stateSizeBytes)}"
            else -> "سحابي · بلا كوكيز بعد"
        }
        val syncTint = when {
            profile.needsCloudDownload -> MaterialTheme.colorScheme.primaryContainer
            profile.stateRevision > 0L -> Secondary.copy(alpha = 0.16f)
            else -> MaterialTheme.colorScheme.surfaceVariant
        }
        val syncColor = when {
            profile.needsCloudDownload -> Primary
            profile.stateRevision > 0L -> Secondary
            else -> Muted
        }
        Surface(shape = RoundedCornerShape(10.dp), color = syncTint) {
            Row(Modifier.padding(horizontal = 9.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Icon(if (profile.stateRevision > 0L) Icons.Default.Check else Icons.Default.Lock, null, Modifier.size(13.dp), tint = syncColor)
                Text(syncText, style = MaterialTheme.typography.labelSmall, color = syncColor, maxLines = 1)
            }
        }
        InfoPill(fp.deviceLabel.ifBlank { BrowserIdentity.labelFor(fp.vendor, fp.renderer) })
        InfoPill(if (profile.languageMode == "auto") BrowserEnvironment.proxyAcceptLanguages(profile.detectedCountryCode) else BrowserEnvironment.normalizeAcceptLanguages(profile.language) ?: "en-US")
        InfoPill(if (profile.proxyId == "direct") "UTC" else BrowserEnvironment.proxyTimeZone(profile.detectedTimeZone))
    }
}

@Composable
private fun InfoPill(text: String) {
    Surface(shape = RoundedCornerShape(10.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Text(text, Modifier.padding(horizontal = 9.dp, vertical = 5.dp), style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1)
    }
}

@Composable
private fun BrowserProfileEditor(
    initial: BrowserProfile?,
    accountProxies: List<AccountProxy>,
    proxiesLoading: Boolean,
    saveError: String?,
    saving: Boolean,
    onCancel: () -> Unit,
    onSave: (BrowserProfile) -> Unit,
) {
    val profileId = remember(initial?.id) { initial?.id ?: java.util.UUID.randomUUID().toString() }
    var name by remember(initial?.id) { mutableStateOf(initial?.name.orEmpty()) }
    var groupName by remember(initial?.id) { mutableStateOf(initial?.groupName.orEmpty()) }
    var notes by remember(initial?.id) { mutableStateOf(initial?.notes.orEmpty()) }
    var proxyId by remember(initial?.id) { mutableStateOf(initial?.proxyId ?: "manual") }
    var protocol by remember(initial?.id) { mutableStateOf(initial?.protocol ?: "socks5") }
    var host by remember(initial?.id) { mutableStateOf(initial?.host.orEmpty()) }
    var port by remember(initial?.id) { mutableStateOf(initial?.port?.takeIf { it > 0 }?.toString().orEmpty()) }
    var username by remember(initial?.id) { mutableStateOf(initial?.username.orEmpty()) }
    var password by remember(initial?.id) { mutableStateOf(initial?.password.orEmpty()) }
    var languageMode by remember(initial?.id) { mutableStateOf(initial?.languageMode ?: "auto") }
    var language by remember(initial?.id) { mutableStateOf(initial?.language.orEmpty()) }
    var locationMode by remember(initial?.id) {
        mutableStateOf(initial?.let { if (it.proxyId == "direct" && it.locationMode == "auto") "off" else it.locationMode } ?: "auto")
    }
    var latitude by remember(initial?.id) { mutableStateOf(initial?.latitude.orEmpty()) }
    var longitude by remember(initial?.id) { mutableStateOf(initial?.longitude.orEmpty()) }
    var fingerprint by remember(initial?.id) {
        mutableStateOf(initial?.resolvedFingerprint ?: BrowserIdentity.createFingerprint(profileId, "auto", randomizeSeed = false))
    }
    var formError by remember(initial?.id) { mutableStateOf<String?>(null) }
    var detected by remember(initial?.id) {
        mutableStateOf(
            initial?.takeIf { it.detectedTimeZone.isNotBlank() }?.let {
                ProxyGeoInfo(it.detectedCountry, it.detectedCountryCode, it.detectedTimeZone, it.detectedLatitude.toDoubleOrNull() ?: Double.NaN, it.detectedLongitude.toDoubleOrNull() ?: Double.NaN)
            },
        )
    }
    var probing by remember(initial?.id) { mutableStateOf(false) }
    var probeError by remember(initial?.id) { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    var discard by remember { mutableStateOf(false) }
    val dirty = name != initial?.name.orEmpty() ||
        groupName != initial?.groupName.orEmpty() ||
        notes != initial?.notes.orEmpty() ||
        host != initial?.host.orEmpty() ||
        port != initial?.port?.takeIf { it > 0 }?.toString().orEmpty() ||
        username != initial?.username.orEmpty() || password != initial?.password.orEmpty() ||
        proxyId != (initial?.proxyId ?: "manual") || languageMode != (initial?.languageMode ?: "auto") ||
        language != initial?.language.orEmpty() || latitude != initial?.latitude.orEmpty() ||
        longitude != initial?.longitude.orEmpty() || locationMode != (initial?.locationMode ?: "auto") ||
        protocol != (initial?.protocol ?: "socks5") ||
        (initial != null && fingerprint != initial.resolvedFingerprint)
    fun cancel() { if (!saving) { if (dirty) discard = true else onCancel() } }
    BackHandler { cancel() }
    if (discard) AlertDialog(
        onDismissRequest = { discard = false }, title = { Text("تجاهل التغييرات؟") },
        text = { Text("لم تُحفظ تعديلات هذا الملف بعد. هل تريد الرجوع دون حفظها؟") },
        confirmButton = { TextButton(onClick = { discard = false; onCancel() }) { Text("تجاهل والرجوع") } },
        dismissButton = { TextButton(onClick = { discard = false }) { Text("متابعة التعديل") } },
    )

    Column(Modifier.fillMaxSize().imePadding().padding(horizontal = 18.dp, vertical = 10.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = ::cancel, enabled = !saving) { Text("رجوع") }
            Text(if (initial == null) "إنشاء ملف احترافي" else "تعديل الملف", Modifier.weight(1f), textAlign = androidx.compose.ui.text.style.TextAlign.Center, color = Ink, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.width(54.dp))
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 18.dp), verticalArrangement = Arrangement.spacedBy(11.dp)) {
            OutlinedTextField(value = name, onValueChange = { name = it; formError = null }, modifier = Modifier.fillMaxWidth(), label = { Text("اسم الملف") }, placeholder = { Text("مثال: حساب إعلانات 1، متجر أمريكا") }, singleLine = true, shape = RoundedCornerShape(14.dp))
            OutlinedTextField(value = groupName, onValueChange = { groupName = it.take(60) }, modifier = Modifier.fillMaxWidth(), label = { Text("المجموعة (اختياري)") }, placeholder = { Text("مثال: إعلانات، عمل، متجر، شخصي") }, singleLine = true, shape = RoundedCornerShape(14.dp))
            ChoiceRow(listOf("عمل" to "عمل", "إعلانات" to "إعلانات", "متجر" to "متجر", "شخصي" to "شخصي"), groupName) {
                groupName = if (groupName == it) "" else it
            }
            OutlinedTextField(value = notes, onValueChange = { notes = it.take(500) }, modifier = Modifier.fillMaxWidth(), label = { Text("ملاحظات (اختياري)") }, placeholder = { Text("مثال: البريد المرتبط أو ملاحظات الحساب") }, maxLines = 3, shape = RoundedCornerShape(14.dp))

            SectionRule("بصمة الجهاز والمتصفح")
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)),
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, Line),
            ) {
                Column(Modifier.fillMaxWidth().padding(13.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(fingerprint.deviceLabel.ifBlank { BrowserIdentity.labelFor(fingerprint.vendor, fingerprint.renderer) }, color = Ink, fontWeight = FontWeight.Bold)
                    Text("WebGL: ${fingerprint.vendor} · ${fingerprint.renderer}", color = Muted, style = MaterialTheme.typography.bodySmall)
                    Text("الشاشة: ${fingerprint.width}×${fingerprint.height} (${fingerprint.pixelRatio}x) · ${fingerprint.platform}", color = Muted, style = MaterialTheme.typography.bodySmall)
                    Text("بذرة البصمة: ${fingerprint.seed.take(16)}…", color = Muted, style = MaterialTheme.typography.labelSmall)
                }
            }
            if (initial == null) {
                ChoiceRow(
                    listOf("تلقائي" to "auto") + BrowserIdentity.presets.map { it.model to it.id },
                    fingerprint.devicePresetId,
                ) { presetId ->
                    fingerprint = BrowserIdentity.createFingerprint(profileId, presetId, randomizeSeed = false, networkType = fingerprint.normalizedNetworkType)
                }
                OutlinedButton(
                    onClick = { fingerprint = BrowserIdentity.createFingerprint(profileId, fingerprint.devicePresetId, randomizeSeed = true, networkType = fingerprint.normalizedNetworkType) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(13.dp),
                ) {
                    Icon(Icons.Default.Refresh, null, Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("توليد بصمة جديدة ومستقلة")
                }
            } else {
                Text("البصمة مقفلة لهذا الملف وتُزامَن كما هي على كل هاتف لمنع كشف تغيير الجهاز.", style = MaterialTheme.typography.bodySmall, color = Muted)
            }
            SectionRule("نوع اتصال الشبكة (navigator.connection)")
            ChoiceRow(
                listOf("شريحة 4G/5G" to "cellular", "واي فاي (Wi-Fi)" to "wifi", "تلقائي" to "auto"),
                fingerprint.normalizedNetworkType,
            ) { selectedNet ->
                fingerprint = fingerprint.copy(networkType = selectedNet)
            }
            Text("اختر شريحة 4G/5G عند استخدام بروكسي موبايل لمطابقة navigator.connection.type مع شبكة البروكسي.", style = MaterialTheme.typography.bodySmall, color = Muted)

            SectionRule("البروكسي")
            Text("استخدم بروكسي KUN، أدخل بروكسيًا خارجيًا، أو اختر اتصالًا مباشرًا.", color = Muted, style = MaterialTheme.typography.bodySmall)
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                FilterChip(selected = proxyId == "direct", onClick = { proxyId = "direct"; protocol = "direct"; host = ""; port = ""; username = ""; password = ""; detected = null; probeError = null; if (locationMode == "auto") locationMode = "off" }, label = { Text("بدون بروكسي") })
                FilterChip(selected = proxyId == "manual", onClick = { proxyId = "manual"; if (protocol == "direct") protocol = "socks5"; detected = null; probeError = null }, label = { Text("إدخال يدوي") })
                if (proxiesLoading) FilterChip(selected = false, onClick = {}, enabled = false, label = { Text("جارٍ التحميل") })
            }
            if (accountProxies.isNotEmpty()) {
                Text("بروكسيات حسابك", color = Muted, style = MaterialTheme.typography.labelMedium)
                accountProxies.filter { it.status.equals("active", true) }.forEach { item ->
                    FilterChip(
                        selected = proxyId == item.id,
                        onClick = { proxyId = item.id; protocol = item.protocol; host = item.host; port = item.port.toString(); username = item.username; password = item.password; detected = null; probeError = null },
                        label = { Text(item.label.ifBlank { "${item.protocol.uppercase()} • ${item.host}:${item.port}" }, maxLines = 1) },
                    )
                }
            }
            if (proxyId == "direct") {
                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF30271A)), shape = RoundedCornerShape(18.dp)) {
                    Text("سيستخدم المتصفح الإنترنت مباشرةً من الهاتف. لن يمر الاتصال عبر KUN أو بروكسي، وقد يظهر عنوان اتصالك الحقيقي للمواقع.", Modifier.fillMaxWidth().padding(16.dp), color = Color(0xFFFFD18A), style = MaterialTheme.typography.bodySmall)
                }
            } else if (proxyId == "manual") {
                Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    FilterChip(selected = protocol == "socks5", onClick = { protocol = "socks5"; detected = null }, label = { Text("SOCKS5") })
                    FilterChip(selected = protocol == "http", onClick = { protocol = "http"; detected = null }, label = { Text("HTTP") })
                }
                OutlinedTextField(value = host, onValueChange = { host = it.trim(); formError = null; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text("عنوان البروكسي") }, placeholder = { Text("proxy.example.com") }, singleLine = true, shape = RoundedCornerShape(14.dp))
                OutlinedTextField(value = port, onValueChange = { port = it.filter(Char::isDigit).take(5); formError = null; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text("المنفذ") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, shape = RoundedCornerShape(14.dp))
                Text("اترك بيانات الدخول فارغة إذا كان البروكسي لا يتطلب مصادقة.", color = Muted, style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(value = username, onValueChange = { username = it; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text("اسم المستخدم (اختياري)") }, singleLine = true, shape = RoundedCornerShape(16.dp))
                OutlinedTextField(value = password, onValueChange = { password = it; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text("كلمة مرور البروكسي (اختياري)") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), shape = RoundedCornerShape(16.dp))
            }
            if (proxyId != "direct") {
                OutlinedButton(
                    onClick = {
                        val portNumber = port.toIntOrNull()
                        if (host.isBlank() || portNumber == null || portNumber !in 1..65535) {
                            probeError = "أدخل عنوان البروكسي ومنفذًا صالحًا أولًا."
                        } else {
                            probing = true
                            probeError = null
                            val candidate = BrowserProfile(
                                id = "probe", name = name.ifBlank { "فحص" }, proxyId = proxyId, protocol = protocol,
                                host = host.trim(), port = portNumber, username = username, password = password,
                            )
                            scope.launch {
                                val result = runCatching { withContext(Dispatchers.IO) { ProxyGeoProbe.detect(candidate) } }
                                probing = false
                                if (candidate.host != host.trim() || candidate.port != port.toIntOrNull() ||
                                    candidate.protocol != protocol || candidate.proxyId != proxyId ||
                                    candidate.username != username || candidate.password != password
                                ) {
                                    probeError = "تغيّرت إعدادات الاتصال أثناء الفحص. افحص الإعدادات الحالية مجددًا."
                                    return@launch
                                }
                                result.onSuccess { detected = it }.onFailure { probeError = it.message ?: "فشل اتصال البروكسي." }
                            }
                        }
                    },
                    enabled = !probing && !saving,
                    modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(13.dp),
                ) {
                    if (probing) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("فحص البروكسي ومطابقة إعداداته")
                }
                Text("يُرسل الفحص طلب HTTPS إلى ipwho.is عبر البروكسي فقط؛ ستشاهد الخدمة عنوان خروج البروكسي لتقدير البلد والوقت.", style = MaterialTheme.typography.bodySmall, color = Muted)
                detected?.let { geo ->
                    Card(colors = CardDefaults.cardColors(containerColor = Secondary.copy(alpha = .12f)), shape = RoundedCornerShape(18.dp)) {
                        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text("تم اكتشاف خروج البروكسي", color = Secondary, fontWeight = FontWeight.Bold)
                            Text("${geo.country} • ${geo.timeZone} • ${geo.suggestedLanguage}", color = Ink, style = MaterialTheme.typography.bodySmall)
                            Text("إحداثيات تقديرية من موقع IP: ${geo.latitude}, ${geo.longitude}", color = Muted, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                if (probeError != null) Text(probeError.orEmpty(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            SectionRule("اللغة")
            ChoiceRow(listOf("مطابقة البروكسي" to "auto", "مخصص" to "custom"), languageMode) { languageMode = it }
            if (languageMode == "auto") Text(if (proxyId == "direct") "يستخدم المتصفح en-US بدلاً من قراءة لغات الهاتف." else "تُشتق اللغة من بلد خروج البروكسي، مع en-US كخيار ثابت إذا لم تتوفر بيانات البلد.", style = MaterialTheme.typography.bodySmall, color = Muted)
            if (languageMode == "custom") OutlinedTextField(value = language, onValueChange = { language = it }, modifier = Modifier.fillMaxWidth(), label = { Text("رمز اللغة") }, placeholder = { Text("ar-SA أو en-US") }, singleLine = true, shape = RoundedCornerShape(14.dp))
            SectionRule("المنطقة الزمنية")
            Text("يُمرَّر توقيت IANA المكتشف عبر البروكسي إلى بيئة Gecko لكل ملف متصفح؛ إذا لم ينجح الفحص يستخدم UTC.", style = MaterialTheme.typography.bodySmall, color = Muted)
            SectionRule("الموقع")
            ChoiceRow(if (proxyId == "direct") listOf("موقع مخصص" to "custom", "إيقاف" to "off") else listOf("تلقائي عبر IP" to "auto", "موقع مخصص" to "custom", "إيقاف" to "off"), locationMode) { locationMode = it }
            if (locationMode == "auto" && proxyId != "direct") Text("يُستخدم موقع IP التقريبي المكتشف عبر البروكسي. وهو لا يمثل GPS دقيقًا.", style = MaterialTheme.typography.bodySmall, color = Muted)
            if (locationMode == "custom") {
                Text("أدخل إحداثيات يدوية للمواقع التي تطلب الموقع. لا يقرأ المتصفح GPS الحقيقي للهاتف.", style = MaterialTheme.typography.bodySmall, color = Muted)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = latitude, onValueChange = { latitude = it }, modifier = Modifier.weight(1f), label = { Text("خط العرض") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true, shape = RoundedCornerShape(14.dp))
                    OutlinedTextField(value = longitude, onValueChange = { longitude = it }, modifier = Modifier.weight(1f), label = { Text("خط الطول") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true, shape = RoundedCornerShape(14.dp))
                }
            }
            Text("تُشفَّر بيانات البروكسي والبصمة والكوكيز وتُزامَن مع حساب KUN الخاص بك لتبقى متاحة على أي هاتف تسجّل الدخول منه.", color = Muted, style = MaterialTheme.typography.bodySmall)
            if (formError != null || saveError != null) Text(formError ?: saveError.orEmpty(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            Button(
                onClick = {
                    val direct = proxyId == "direct"
                    val portNumber = port.toIntOrNull()
                    formError = when {
                        name.isBlank() -> "اكتب اسمًا للملف."
                        !direct && host.isBlank() -> "أدخل عنوان البروكسي أو اختر الاتصال المباشر."
                        !direct && (portNumber == null || portNumber !in 1..65535) -> "أدخل منفذًا صالحًا بين 1 و65535."
                        languageMode == "custom" && BrowserEnvironment.normalizeAcceptLanguages(language) == null -> "أدخل قائمة لغات صحيحة مثل en-CA,en-US."
                        locationMode == "custom" && (latitude.toDoubleOrNull()?.let { it !in -90.0..90.0 } != false || longitude.toDoubleOrNull()?.let { it !in -180.0..180.0 } != false) -> "أدخل خطي عرض وطول ضمن الحدود الصحيحة."
                        else -> null
                    }
                    if (formError == null) onSave(
                        BrowserProfile(
                            id = profileId,
                            name = name.trim(),
                            proxyId = proxyId,
                            protocol = if (direct) "direct" else protocol,
                            host = if (direct) "" else host.trim(),
                            port = if (direct) 0 else portNumber!!,
                            username = if (direct) "" else username,
                            password = if (direct) "" else password,
                            languageMode = languageMode,
                            language = BrowserEnvironment.normalizeAcceptLanguages(language).orEmpty(),
                            timeZoneMode = "auto",
                            timeZone = detected?.timeZone.orEmpty(),
                            locationMode = if (direct && locationMode == "auto") "off" else locationMode,
                            latitude = latitude.trim(),
                            longitude = longitude.trim(),
                            detectedCountry = detected?.country.orEmpty(),
                            detectedCountryCode = detected?.countryCode.orEmpty(),
                            detectedLocale = detected?.suggestedLanguage.orEmpty(),
                            detectedTimeZone = detected?.timeZone.orEmpty(),
                            detectedLatitude = detected?.latitude?.takeIf { it.isFinite() }?.toString().orEmpty(),
                            detectedLongitude = detected?.longitude?.takeIf { it.isFinite() }?.toString().orEmpty(),
                            groupName = groupName.trim(),
                            notes = notes.trim(),
                            tags = initial?.tags ?: emptyList(),
                            fingerprint = fingerprint,
                            syncVersion = initial?.syncVersion ?: 1L,
                            stateRevision = initial?.stateRevision ?: 0L,
                            localStateRevision = initial?.localStateRevision ?: 0L,
                            stateSha256 = initial?.stateSha256.orEmpty(),
                            stateSizeBytes = initial?.stateSizeBytes ?: 0L,
                            stateCookieCount = initial?.stateCookieCount ?: 0,
                            stateSyncedAt = initial?.stateSyncedAt.orEmpty(),
                            lastDeviceName = initial?.lastDeviceName.orEmpty(),
                            updatedAt = System.currentTimeMillis(),
                        ),
                    )
                },
                enabled = !saving && !probing,
                modifier = Modifier.fillMaxWidth().height(56.dp), shape = RoundedCornerShape(18.dp),
            ) {
                if (saving) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                else Text(if (initial == null) "إنشاء الملف ومزامنته" else "حفظ ومزامنة التغييرات", fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun SectionRule(title: String) {
    Row(Modifier.fillMaxWidth().padding(top = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, color = Ink, fontWeight = FontWeight.Bold)
        Spacer(Modifier.width(8.dp))
        Box(Modifier.weight(1f).height(1.dp).background(Line))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChoiceRow(choices: List<Pair<String, String>>, selected: String, onSelected: (String) -> Unit) {
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        choices.forEach { (label, value) ->
            FilterChip(
                selected = selected == value,
                onClick = { onSelected(value) },
                label = { Text(label, style = MaterialTheme.typography.labelSmall) },
            )
        }
    }
}
