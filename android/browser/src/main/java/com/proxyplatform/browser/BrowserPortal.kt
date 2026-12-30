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
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
private val Canvas: Color @Composable get() = MaterialTheme.colorScheme.surfaceVariant
private val Primary: Color @Composable get() = MaterialTheme.colorScheme.primary
private val Secondary: Color @Composable get() = MaterialTheme.colorScheme.secondary
private val Line: Color @Composable get() = MaterialTheme.colorScheme.outlineVariant

private enum class PortalPage { AUTH, HOME, EDIT, ACCOUNT, WALLET, REFERRALS, PACKAGES }

class BrowserHomeActivity : ComponentActivity() {
    private var profileCleanupResult: ((Boolean) -> Unit)? = null
    private var pendingAutoSyncProfileId by mutableStateOf<String?>(null)
    private var lastOpenedProfileId: String? = null
    private var versionCheckNonce by mutableStateOf(0)

    private val cleanupLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        profileCleanupResult?.invoke(result.resultCode == android.app.Activity.RESULT_OK)
        profileCleanupResult = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AppSecurityGuard.hardenWindow(this)
        AppSecurityGuard.verifyRuntime(this)
        AppVersionGate.loadCachedBlock(this)
        AppLanguage.load(this)
        enableEdgeToEdge()
        intent.getStringExtra(EXTRA_SYNC_PROFILE_ID)?.takeIf(String::isNotBlank)?.let {
            pendingAutoSyncProfileId = it
        }
        setContent {
            BrowserTheme("light") {
                androidx.compose.runtime.CompositionLocalProvider(LocalLayoutDirection provides AppLanguage.current.direction) {
                    val scope = rememberCoroutineScope()
                    var versionChecking by remember { mutableStateOf(false) }

                    LaunchedEffect(versionCheckNonce) {
                        if (!AppSecurityGuard.compromised) {
                            versionChecking = true
                            val blocked = withContext(Dispatchers.IO) {
                                AppVersionGate.checkNow(this@BrowserHomeActivity)
                            }
                            versionChecking = false
                            if (blocked != null) {
                                BrowserEngineLauncher.stopEngine(this@BrowserHomeActivity) {}
                            }
                        }
                    }

                    Surface(Modifier.fillMaxSize(), color = Canvas) {
                    Column(Modifier.safeDrawingPadding()) {
                    LanguageBar { AppLanguage.select(this@BrowserHomeActivity, it) }
                    Box(Modifier.weight(1f)) {
                    val blockedUpdate = AppVersionGate.requiredUpdate
                    when {
                        AppSecurityGuard.compromised -> SecurityBlockedScreen()
                        blockedUpdate != null -> ForceUpdateScreen(
                            info = blockedUpdate,
                            checking = versionChecking,
                            onRetry = {
                                if (!versionChecking) {
                                    versionChecking = true
                                    scope.launch {
                                        withContext(Dispatchers.IO) {
                                            AppVersionGate.checkNow(this@BrowserHomeActivity)
                                        }
                                        versionChecking = false
                                    }
                                }
                            },
                        )
                        else -> BrowserPortalApp(
                        pendingAutoSyncProfileId = pendingAutoSyncProfileId,
                        onConsumeAutoSync = { pendingAutoSyncProfileId = null },
                        onStopEngine = { afterStop ->
                            BrowserEngineLauncher.stopEngine(this@BrowserHomeActivity, afterStop)
                        },
                        onOpen = { profile -> openProfile(profile) },
                        onClearProfileData = { profileId, completion ->
                            val intent = Intent(this@BrowserHomeActivity, BrowserCleanupActivity::class.java).apply {
                                putExtra(EXTRA_PROFILE_ID, profileId)
                            }
                            profileCleanupResult = completion
                            BrowserEngineLauncher.launch(this@BrowserHomeActivity, intent, onFailure = {
                                profileCleanupResult?.invoke(false)
                                profileCleanupResult = null
                                android.widget.Toast.makeText(this@BrowserHomeActivity, it, android.widget.Toast.LENGTH_LONG).show()
                            }, onLaunch = { cleanupLauncher.launch(intent) })
                        },
                    )
                    }
                    }
                    }
                    }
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
        AppSecurityGuard.verifyRuntime(this)
        AppVersionGate.loadCachedBlock(this)
        versionCheckNonce++
        val recentlyOpened = lastOpenedProfileId
        if (!recentlyOpened.isNullOrBlank()) {
            lastOpenedProfileId = null
            pendingAutoSyncProfileId = recentlyOpened
        }
    }

    private fun openProfile(profile: BrowserProfile) {
        if (!AppSecurityGuard.verifyRuntime(this) || AppVersionGate.requiredUpdate != null) return
        val direct = profile.proxyId == "direct"
        val language = if (profile.languageMode == "custom") {
            BrowserEnvironment.normalizeAcceptLanguages(profile.language) ?: "en-US"
        } else {
            BrowserEnvironment.proxyAcceptLanguages(profile.detectedCountryCode)
        }
        val timeZone = if (direct) BrowserEnvironment.DEFAULT_TIME_ZONE else BrowserEnvironment.proxyTimeZone(profile.detectedTimeZone)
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
            putExtra("kun.browser.detected_ip", profile.detectedIp)
            putExtra("kun.browser.profile_name", profile.name)
            putExtra("kun.browser.profile_id", profile.id)
            putExtra(EXTRA_TRACKER_BLOCKING, profile.trackerBlockingEnabled)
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
    var referralCode by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var proxies by remember { mutableStateOf<List<AccountProxy>>(emptyList()) }
    var proxiesLoading by remember { mutableStateOf(false) }
    var cloudSyncing by remember { mutableStateOf(false) }
    var syncingProfileId by remember { mutableStateOf<String?>(null) }
    val uploadingIds = remember { mutableStateListOf<String>() }
    var launchOverlayMessage by remember { mutableStateOf<String?>(null) }
    var profileStore by remember { mutableStateOf<BrowserProfileStore?>(null) }
    val profiles = remember { mutableStateListOf<BrowserProfile>() }
    var editing by remember { mutableStateOf<BrowserProfile?>(null) }
    var showEditor by remember { mutableStateOf(false) }
    var details by remember { mutableStateOf<BrowserProfile?>(null) }
    var deleteTarget by remember { mutableStateOf<BrowserProfile?>(null) }
    var logoutConfirmation by remember { mutableStateOf(false) }
    var subscriptionOverview by remember { mutableStateOf<SubscriptionOverview?>(null) }
    var subscriptionLoading by remember { mutableStateOf(false) }
    var access by remember { mutableStateOf(api.cachedAccess()) }
    var shareTarget by remember { mutableStateOf<BrowserProfile?>(null) }
    var shareEmail by remember { mutableStateOf("") }
    var shareError by remember { mutableStateOf<String?>(null) }
    var sharing by remember { mutableStateOf(false) }

    fun replaceProfilesUi(items: List<BrowserProfile>) {
        profiles.clear()
        profiles.addAll(items)
    }

    fun loadAccountData() {
        val owner = api.email
        val store = BrowserProfileStore(context, owner)
        val local = runCatching { store.load() }
        if (local.isFailure) {
            notice = tr("تعذّر قراءة الملفات المحفوظة أو فك تشفيرها. لم نحذفها أو نستبدلها؛ أعد المحاولة.")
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
            access = api.cachedAccess()
            cloudResult.onSuccess { synced ->
                replaceProfilesUi(synced)
                notice = if (BrowserCloudSync.lastReceiveFailures > 0) {
                    tr("تعذّر استلام {0} من الملفات المُشاركة معك الآن؛ ستُعاد المحاولة عند التحديث.", BrowserCloudSync.lastReceiveFailures)
                } else if (BrowserCloudSync.lastReceived > 0) {
                    tr("وصلك {0} ملف مُشارك وأصبح ملكك بالكامل.", BrowserCloudSync.lastReceived)
                } else if (synced.any { it.needsCloudDownload }) {
                    tr("تمت استعادة {0} ملفًا من حسابك. ستُحمَّل الكوكيز تلقائيًا عند فتح أي ملف.", synced.size)
                } else {
                    null
                }
            }.onFailure {
                notice = tr("تعذرت المزامنة السحابية الآن؛ تُعرض ملفاتك المحلية ويمكنك إعادة المحاولة.")
            }
            cloudSyncing = false

            val proxyResult = runCatching { withContext(Dispatchers.IO) { api.loadProxies() } }
            if (!api.isSignedIn || api.email != owner) return@launch
            proxies = proxyResult.getOrDefault(emptyList())
            if (proxyResult.isFailure && notice == null) {
                notice = tr("تعذر تحميل بروكسيات الحساب الآن؛ تستطيع إضافة بروكسي يدويًا.")
            }
            proxiesLoading = false
            subscriptionLoading = true
            val subscriptionResult = runCatching { withContext(Dispatchers.IO) { api.loadSubscriptionOverview() } }
            if (!api.isSignedIn || api.email != owner) return@launch
            subscriptionResult.onSuccess { subscriptionOverview = it }
                .onFailure { if (notice == null) notice = tr("تعذر تحديث الباقات وحدّ الملفات المسموح به.") }
            subscriptionLoading = false
        }
    }

    fun syncAllNow() {
        val store = profileStore ?: return
        if (cloudSyncing || syncingProfileId != null || uploadingIds.isNotEmpty()) return
        val owner = api.email
        cloudSyncing = true
        notice = tr("جارٍ مزامنة جميع الملفات والكوكيز والبصمات مع السحابة…")
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) { BrowserCloudSync.syncAllProfiles(context, api, store) }
                }
                if (!api.isSignedIn || api.email != owner) return@launch
                cloudSyncing = false
                access = api.cachedAccess()
                result.onSuccess { summary ->
                    replaceProfilesUi(summary.profiles)
                    notice = when {
                        summary.errorCount > 0 -> tr("اكتملت المزامنة مع {0} أخطاء (رفع {1}، تحميل {2}).", summary.errorCount, summary.uploadedCount, summary.downloadedCount)
                        summary.downloadedCount > 0 || summary.uploadedCount > 0 ->
                            tr("تمت المزامنة السحابية بنجاح (تم رفع {0} وتحميل {1}).", summary.uploadedCount, summary.downloadedCount)
                        else -> tr("جميع ملفاتك وكوكيزك وبصماتك محدّثة بالكامل على السحابة.")
                    }
                }.onFailure {
                    notice = it.message ?: tr("تعذرت المزامنة السحابية. تحقق من الاتصال وحاول مجددًا.")
                }
            }
        }
    }

    fun syncSingleProfileNow(profile: BrowserProfile) {
        val store = profileStore ?: return
        if (cloudSyncing || syncingProfileId != null || profile.id in uploadingIds) return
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
                    notice = "${profile.name}: ${it.message ?: tr("تعذرت مزامنة هذا الملف.")}"
                }
            }
        }
    }

    fun openProfileWithCloudRestore(profile: BrowserProfile) {
        access = api.cachedAccess()
        if (access.isLocked()) {
            page = PortalPage.PACKAGES
            return
        }
        val store = profileStore ?: run {
            onOpen(profile)
            return
        }
        val dir = BrowserCloudSync.profileDirectory(context, profile.id)
        val hasLocalState = java.io.File(dir, "cookies.sqlite").exists() || java.io.File(dir, "privacy-identity-v2.properties").exists()
        val needsRestore = profile.needsCloudDownload || (profile.stateRevision > 0L && !hasLocalState)
        val needsAutoProbe = profile.proxyId != "direct" &&
            (profile.detectedTimeZone.isBlank() ||
                (profile.resolvedFingerprint.normalizedWebrtcMode == "public" && profile.detectedIp.isBlank())) &&
            profile.host.isNotBlank() &&
            profile.port in 1..65535
        if (!needsRestore && !needsAutoProbe && !api.isSignedIn) {
            onOpen(profile)
            return
        }
        val owner = api.email
        launchOverlayMessage = if (needsRestore) {
            tr("جارٍ استعادة الكوكيز والبيانات والبصمة لملف «{0}» من السحابة…", profile.name)
        } else if (!needsAutoProbe) {
            tr("جارٍ التحقق من أحدث نسخة سحابية لملف «{0}»…", profile.name)
        } else {
            tr("جارٍ فحص البروكسي ومطابقة المنطقة الزمنية واللغة لملف «{0}» تلقائيًا…", profile.name)
        }
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) {
                        var ready = if (api.isSignedIn) {
                            BrowserCloudSync.prepareProfileForLaunch(context, api, store, profile)
                        } else {
                            profile
                        }
                        if (ready.proxyId != "direct" &&
                            (ready.detectedTimeZone.isBlank() ||
                                (ready.resolvedFingerprint.normalizedWebrtcMode == "public" && ready.detectedIp.isBlank())) &&
                            ready.host.isNotBlank() && ready.port in 1..65535
                        ) {
                            val geo = ProxyGeoProbe.detect(ready)
                            ready = ready.copy(
                                detectedCountry = geo.country,
                                detectedCountryCode = geo.countryCode,
                                detectedLocale = BrowserEnvironment.proxyAcceptLanguages(geo.countryCode),
                                detectedTimeZone = geo.timeZone,
                                detectedLatitude = geo.latitude.toString(),
                                detectedLongitude = geo.longitude.toString(),
                                detectedIp = geo.ip,
                                updatedAt = System.currentTimeMillis(),
                            )
                            store.save(ready)
                            runCatching { api.upsertBrowserProfile(ready) }
                        }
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
                    notice = if (needsRestore || !needsAutoProbe) {
                        tr("تعذرت استعادة النسخة السحابية لملف {0}: {1}.", profile.name, it.message ?: tr("خطأ في الاتصال"))
                    } else {
                        tr("تعذّر فحص البروكسي قبل الفتح لملف {0}: {1}.", profile.name, it.message ?: tr("تحقق من البروكسي لمنع فتح الملف بتوقيت UTC"))
                    }
                }
            }
        }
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
        uploadingIds.add(target.id)
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) {
                        BrowserCloudSync.uploadProfileState(context, api, store, target, force = false)
                    }
                }
                uploadingIds.remove(target.id)
                if (!api.isSignedIn || api.email != owner) return@launch
                result.onSuccess { (_, uploaded) ->
                    replaceProfilesUi(store.load())
                    if (uploaded) {
                        notice = tr("تم حفظ ومزامنة كوكيز وبيانات «{0}» إلى السحابة تلقائيًا.", target.name)
                    }
                }.onFailure {
                    notice = tr("تم حفظ «{0}» محليًا؛ تعذر الرفع السحابي التلقائي ({1}).", target.name, it.message ?: tr("تحقق من الإنترنت"))
                }
            }
        }
    }

    fun shareNow(profile: BrowserProfile) {
        val store = profileStore ?: return
        if (sharing || cloudSyncing || syncingProfileId != null || uploadingIds.isNotEmpty()) {
            shareError = tr("انتظر انتهاء المزامنة ثم أعد المحاولة.")
            return
        }
        val owner = api.email
        val recipient = shareEmail.trim()
        sharing = true
        shareError = null
        onStopEngine {
            scope.launch {
                val result = runCatching {
                    withContext(Dispatchers.IO) { BrowserCloudSync.shareProfile(context, api, store, profile, recipient) }
                }
                sharing = false
                if (!api.isSignedIn || api.email != owner) return@launch
                result.onSuccess {
                    replaceProfilesUi(store.load())
                    shareTarget = null
                    notice = tr("تم إرسال «{0}» إلى {1}.", profile.name, recipient)
                }.onFailure { shareError = it.message ?: tr("تعذر إرسال الملف.") }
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
                referralCode = referralCode,
                onReferralCode = { referralCode = it; error = null },
                onSubmit = {
                    if (busy) return@AuthPortal
                    error = null
                    if (email.isBlank() || password.isBlank() || (isRegister && fullName.isBlank())) {
                        error = tr("أكمل الحقول المطلوبة أولًا.")
                    } else if (isRegister && password.length < 8) {
                        error = tr("كلمة المرور يجب أن تكون 8 أحرف على الأقل.")
                    } else {
                        busy = true
                        scope.launch {
                            val result = runCatching {
                                withContext(Dispatchers.IO) {
                                    if (isRegister) api.signUp(fullName, email, password, referralCode) else api.signIn(email, password)
                                }
                            }
                            busy = false
                            result.onSuccess {
                                error = null
                                page = PortalPage.HOME
                                password = ""
                                referralCode = ""
                            }.onFailure { error = it.message ?: tr("تعذر تسجيل الدخول. تحقق من اتصالك وحاول مجددًا.") }
                        }
                    }
                },
            )
            PortalPage.HOME -> BrowserDashboard(
                email = api.email,
                profiles = profiles,
                loadingProxies = proxiesLoading,
                cloudSyncing = cloudSyncing,
                activePlanName = subscriptionOverview?.activePlan?.name,
                profileLimit = subscriptionOverview?.activePlan?.profileLimit ?: 0,
                subscriptionLoading = subscriptionLoading,
                onPackages = { page = PortalPage.PACKAGES },
                syncingProfileId = syncingProfileId,
                uploadingIds = uploadingIds,
                notice = notice,
                onCreate = {
                    val plan = subscriptionOverview?.activePlan
                    when {
                        subscriptionLoading -> notice = tr("جارٍ تحديث بيانات باقتك. حاول مجددًا بعد لحظات.")
                        plan == null -> page = PortalPage.PACKAGES
                        profiles.size >= plan.profileLimit -> { notice = tr("وصلت إلى حد {0} ملف في باقتك الحالية.", plan.profileLimit); page = PortalPage.PACKAGES }
                        else -> { error = null; editing = null; showEditor = true; page = PortalPage.EDIT }
                    }
                },
                onDetails = { details = it },
                onEdit = { error = null; editing = it; showEditor = true; page = PortalPage.EDIT },
                onDelete = { deleteTarget = it },
                onOpen = { openProfileWithCloudRestore(it) },
                onSyncProfile = { syncSingleProfileNow(it) },
                onSyncAll = { syncAllNow() },
                onLogout = { logoutConfirmation = true },
                onReloadProxies = { loadAccountData() },
                onOpenAccount = { page = PortalPage.ACCOUNT },
                locked = access.isLocked(),
                deleteDate = access.deleteDate,
                onShare = { shareTarget = it; shareEmail = ""; shareError = null },
            )
            PortalPage.ACCOUNT -> AccountScreen(
                api = api, email = api.email, onBack = { page = PortalPage.HOME },
                onWallet = { page = PortalPage.WALLET },
                onReferrals = { page = PortalPage.REFERRALS }, onLogout = { logoutConfirmation = true },
            )
            PortalPage.WALLET -> WalletScreen(api = api, onBack = { page = PortalPage.ACCOUNT })
            PortalPage.REFERRALS -> ReferralScreen(api = api, onBack = { page = PortalPage.ACCOUNT })
            PortalPage.PACKAGES -> SubscriptionPackagesScreen(
                api = api,
                current = subscriptionOverview,
                onBack = { page = PortalPage.HOME },
                // Reload so suspended profiles unlock right after paying.
                onPurchased = { subscriptionOverview = it; subscriptionLoading = false; profileStore = null },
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
                                        ?: throw IllegalStateException(tr("تعذّر فتح تخزين الملفات؛ عد إلى القائمة وأعد المحاولة."))
                                    if (editing == null) {
                                        // New files are never written locally until the server confirms an active package and quota.
                                        val cloudSaved = api.upsertBrowserProfile(profile)
                                        store.save(cloudSaved) to true
                                    } else {
                                        store.save(profile)
                                        val cloudSaved = runCatching { api.upsertBrowserProfile(profile) }
                                        if (cloudSaved.isSuccess) {
                                            store.save(cloudSaved.getOrThrow()) to true
                                        } else {
                                            store.load() to false
                                        }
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
                                    tr("تم حفظ الملف وبصمته ومزامنتهما سحابيًا مع حسابك.")
                                } else {
                                    tr("تم حفظ الملف محليًا؛ ستتم مزامنته تلقائيًا عند توفر الاتصال.")
                                }
                            }.onFailure { error = it.message ?: tr("تعذر حفظ الملف.") }
                        }
                    }
                },
            )
        }
    }

    launchOverlayMessage?.let { message ->
        AlertDialog(
            onDismissRequest = { },
            title = { Text(tr("استعادة سحابية")) },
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
        title = { Text(tr("تسجيل الخروج؟")) },
        text = { Text(tr("ملفاتك وكوكيزك وبصماتك المتزامنة محفوظة في حسابك السحابي، ويمكنك استعادتها عند الدخول من أي هاتف.")) },
        confirmButton = {
            TextButton(onClick = {
                api.signOut(); access = AccountAccess(); profileStore = null; profiles.clear(); proxies = emptyList(); subscriptionOverview = null; subscriptionLoading = false
                error = null; notice = null; page = PortalPage.AUTH; isRegister = false; logoutConfirmation = false
            }) { Text(tr("تسجيل الخروج")) }
        },
        dismissButton = { TextButton(onClick = { logoutConfirmation = false }) { Text(tr("إلغاء")) } },
    )

    details?.let { profile ->
        val fp = profile.resolvedFingerprint
        AlertDialog(
            onDismissRequest = { details = null },
            title = { Text(profile.name, fontWeight = FontWeight.Bold) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (profile.groupName.isNotBlank()) {
                        Text(tr("المجموعة: {0}", tr(profile.groupName)), fontWeight = FontWeight.SemiBold, color = Primary)
                    }
                    Text(tr("الاتصال: {0}", if (profile.proxyId == "direct") tr("مباشر بدون بروكسي") else "${profile.protocol.uppercase()} • ${profile.host}:${profile.port}"))
                    Text(tr("لغة الويب: {0}", if (profile.languageMode == "auto") BrowserEnvironment.proxyAcceptLanguages(profile.detectedCountryCode) else BrowserEnvironment.normalizeAcceptLanguages(profile.language) ?: "en-US"))
                    Text(tr("منطقة وقت صفحات الويب: {0}", if (profile.proxyId == "direct") BrowserEnvironment.DEFAULT_TIME_ZONE else BrowserEnvironment.proxyTimeZone(profile.detectedTimeZone)))
                    Text(tr("الموقع: {0}", when (profile.locationMode) { "custom" -> tr("مخصص ({0}, {1})", profile.latitude, profile.longitude); "off" -> tr("غير محدد"); else -> if (profile.proxyId == "direct") tr("الموقع مغلق") else tr("تلقائي حسب عنوان خروج البروكسي") }))
                    Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Column(Modifier.fillMaxWidth().padding(11.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(tr("البصمة المقفلة سحابيًا"), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge, color = Ink)
                            Text(tr("الجهاز: {0}", fp.deviceLabel.ifBlank { BrowserIdentity.labelFor(fp.vendor, fp.renderer) }), style = MaterialTheme.typography.bodySmall)
                            Text("WebGL: ${fp.vendor} · ${fp.renderer}", style = MaterialTheme.typography.bodySmall, color = Muted)
                            Text(tr("الشاشة: {0}×{1} ({2}x) · {3}", fp.width, fp.height, fp.pixelRatio, fp.platform), style = MaterialTheme.typography.bodySmall, color = Muted)
                            Text(
                                tr("نوع الشبكة: {0}", when (fp.normalizedNetworkType) { "cellular" -> tr("شريحة موبايل (4G/5G)"); "wifi" -> tr("واي فاي (Wi-Fi)"); else -> tr("تلقائي (حسب الهاتف)") }),
                                style = MaterialTheme.typography.bodySmall, color = Muted,
                            )
                            Text(tr("بصمة البذرة: {0}…", fp.seed.take(16)), style = MaterialTheme.typography.bodySmall, color = Muted)
                            Text(fp.userAgent, style = MaterialTheme.typography.labelSmall, color = Muted)
                        }
                    }
                    Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)) {
                        Column(Modifier.fillMaxWidth().padding(11.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(tr("حالة المزامنة السحابية"), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge, color = Ink)
                            Text(
                                if (profile.stateRevision > 0L) {
                                    tr("النسخة السحابية: v{0} · {1}", profile.stateRevision, BrowserCloudSync.formatBytes(profile.stateSizeBytes))
                                } else {
                                    tr("الإعدادات والبصمة متزامنة؛ لم تُرفع كوكيز بعد.")
                                },
                                style = MaterialTheme.typography.bodySmall,
                            )
                            if (profile.lastDeviceName.isNotBlank()) {
                                Text(tr("آخر جهاز مزامن: {0}", profile.lastDeviceName), style = MaterialTheme.typography.bodySmall, color = Muted)
                            }
                        }
                    }
                    if (profile.notes.isNotBlank()) {
                        Text(tr("ملاحظات: {0}", profile.notes), style = MaterialTheme.typography.bodySmall, color = Muted)
                    }
                    Text(tr("كلمات مرور البروكسي وملفات الكوكيز تُشفَّر عند التخزين والمزامنة."), style = MaterialTheme.typography.bodySmall, color = Muted)
                }
            },
            confirmButton = { TextButton(onClick = { details = null }) { Text(tr("إغلاق")) } },
        )
    }

    shareTarget?.let { profile ->
        AlertDialog(
            onDismissRequest = { if (!sharing) shareTarget = null },
            title = { Text(tr("مشاركة الملف «{0}»", profile.name)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(tr("سينتقل الملف بكوكيزه وبصمته وبروكسيه إلى الحساب الآخر، ويُحذف من حسابك. لا يمكنك التراجع."), style = MaterialTheme.typography.bodyMedium)
                    OutlinedTextField(
                        value = shareEmail, onValueChange = { shareEmail = it; shareError = null }, enabled = !sharing,
                        modifier = Modifier.fillMaxWidth(), singleLine = true,
                        label = { Text(tr("البريد الإلكتروني للمستلم")) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), shape = RoundedCornerShape(16.dp),
                    )
                    shareError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                }
            },
            confirmButton = {
                TextButton(onClick = { shareNow(profile) }, enabled = !sharing && shareEmail.contains('@')) {
                    Text(if (sharing) tr("جارٍ الإرسال…") else tr("إرسال"))
                }
            },
            dismissButton = { TextButton(onClick = { shareTarget = null }, enabled = !sharing) { Text(tr("إلغاء")) } },
        )
    }

    deleteTarget?.let { profile ->
        AlertDialog(
            onDismissRequest = { if (!busy) deleteTarget = null },
            title = { Text(tr("حذف ملف التصفح؟")) },
            text = { Text(tr("سيُحذف الملف والكوكيز والبصمة من هذا الجهاز ومن السحابة نهائيًا. لا يمكن التراجع عن ذلك.")) },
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
                                    notice = tr("تم حذف الملف وبياناته من الجهاز والسحابة.")
                                }.onFailure {
                                    deleteTarget = null
                                    notice = tr("مُسحت بيانات التصفح لكن تعذّر حذف إعداد الملف؛ أعد محاولة حذفه.")
                                }
                            } else {
                                busy = false; deleteTarget = null
                                notice = tr("تعذّر تأكيد مسح بيانات الملف. أبقينا إعداداته كي تتمكن من إعادة المحاولة.")
                            }
                        }
                    }
                }, enabled = !busy) { Text(if (busy) tr("جارٍ الحذف…") else tr("حذف")) }
            },
            dismissButton = { TextButton(onClick = { deleteTarget = null }, enabled = !busy) { Text(tr("إلغاء")) } },
        )
    }
}

@Composable
internal fun AuthPortal(
    register: Boolean, fullName: String, email: String, password: String, busy: Boolean, error: String?,
    onName: (String) -> Unit, onEmail: (String) -> Unit, onPassword: (String) -> Unit,
    onToggle: (Boolean) -> Unit, onSubmit: () -> Unit,
    referralCode: String = "", onReferralCode: (String) -> Unit = {},
) {
    var revealPassword by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Canvas, MaterialTheme.colorScheme.primaryContainer, Canvas)))) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 22.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(18.dp))
            Surface(Modifier.size(88.dp), shape = RoundedCornerShape(28.dp), color = MaterialTheme.colorScheme.surface, shadowElevation = 10.dp) {
                Image(painterResource(R.drawable.priva_icon), contentDescription = null, modifier = Modifier.fillMaxSize())
            }
            Spacer(Modifier.height(14.dp))
            Text(stringResource(R.string.app_name), color = Ink, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.ExtraBold)
            Text(tr("متصفح ملفات معزولة ومزامنة سحابية كاملة"), color = Muted, style = MaterialTheme.typography.bodyMedium, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            Spacer(Modifier.height(24.dp))
            Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(28.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, Line), elevation = CardDefaults.cardElevation(defaultElevation = 6.dp)) {
                Column(Modifier.fillMaxWidth().padding(22.dp), verticalArrangement = Arrangement.spacedBy(13.dp)) {
                    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Row(Modifier.fillMaxWidth().padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            AuthTab(tr("تسجيل الدخول"), !register, !busy, Modifier.weight(1f)) { onToggle(false) }
                            AuthTab(tr("حساب جديد"), register, !busy, Modifier.weight(1f)) { onToggle(true) }
                        }
                    }
                    Text(if (register) tr("إنشاء حساب") else tr("أهلًا بعودتك"), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = Ink)
                    Text(tr("سجّل دخولك لاستعادة جميع ملفاتك وكوكيزك وبصماتك على أي هاتف."), color = Muted, style = MaterialTheme.typography.bodyMedium)
                    if (register) OutlinedTextField(value = fullName, onValueChange = onName, enabled = !busy, modifier = Modifier.fillMaxWidth(), label = { Text(tr("الاسم الكامل")) }, singleLine = true, shape = RoundedCornerShape(16.dp))
                    OutlinedTextField(value = email, onValueChange = onEmail, enabled = !busy, modifier = Modifier.fillMaxWidth(), label = { Text(tr("البريد الإلكتروني")) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), shape = RoundedCornerShape(16.dp))
                    OutlinedTextField(value = password, onValueChange = onPassword, enabled = !busy, modifier = Modifier.fillMaxWidth(), label = { Text(tr("كلمة المرور")) }, singleLine = true,
                        visualTransformation = if (revealPassword) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = { TextButton(onClick = { revealPassword = !revealPassword }, enabled = !busy) { Text(if (revealPassword) tr("إخفاء") else tr("إظهار")) } },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), shape = RoundedCornerShape(16.dp))
                    if (register) Text(tr("ثمانية أحرف على الأقل. سيتم إنشاء الحساب على الخادم نفسه."), style = MaterialTheme.typography.bodySmall, color = Muted)
                    if (register) OutlinedTextField(
                        value = referralCode,
                        onValueChange = { typed -> onReferralCode(typed.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }.take(16)) },
                        enabled = !busy, modifier = Modifier.fillMaxWidth(), singleLine = true,
                        label = { Text(tr("كود الإحالة (اختياري)")) },
                        supportingText = { Text(tr("إذا دعاك صديق فأدخل كوده، وإلا اتركه فارغًا.")) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii), shape = RoundedCornerShape(16.dp),
                    )
                    if (error != null) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    Button(onClick = onSubmit, enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(15.dp), colors = ButtonDefaults.buttonColors(containerColor = Primary)) {
                        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary, strokeWidth = 2.dp) else Text(if (register) tr("إنشاء الحساب") else tr("تسجيل الدخول"), fontWeight = FontWeight.Bold)
                    }
                }
            }
            Spacer(Modifier.height(18.dp))
            Text(tr("حسابك يتصل بخدمات التطبيق عبر اتصال مشفّر."), color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun AuthTab(label: String, selected: Boolean, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Surface(
        onClick = onClick, enabled = enabled, modifier = modifier.heightIn(min = 42.dp),
        shape = RoundedCornerShape(13.dp),
        color = if (selected) MaterialTheme.colorScheme.surface else Color.Transparent,
        shadowElevation = if (selected) 2.dp else 0.dp,
    ) {
        Box(Modifier.padding(horizontal = 8.dp, vertical = 10.dp), contentAlignment = Alignment.Center) {
            Text(label, color = if (selected) Primary else Muted, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
private fun BrowserDashboard(
    email: String,
    profiles: List<BrowserProfile>,
    loadingProxies: Boolean,
    cloudSyncing: Boolean,
    activePlanName: String?,
    profileLimit: Int,
    subscriptionLoading: Boolean,
    onPackages: () -> Unit,
    syncingProfileId: String?,
    uploadingIds: List<String>,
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
    onOpenAccount: () -> Unit,
    locked: Boolean = false,
    deleteDate: String = "",
    onShare: (BrowserProfile) -> Unit = {},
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

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "header") {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                PortalAvatar(email, 46.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(tr("مساحاتك السحابية"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.ExtraBold, color = Ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(email, style = MaterialTheme.typography.bodySmall, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                TextButton(onClick = onOpenAccount) { Text(tr("حسابي")) }
                TextButton(onClick = onLogout) { Text(tr("خروج")) }
            }
        }
        item(key = "summary") {
            PortalHero {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(tr("مزامنة سحابية كاملة"), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Text(
                        if (activePlanName != null) "${profiles.size} / $profileLimit" else "${profiles.size}",
                        style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold,
                    )
                }
                if (activePlanName != null && profileLimit > 0) {
                    LinearProgressIndicator(
                        progress = { (profiles.size.toFloat() / profileLimit).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(7.dp),
                        color = Color.White, trackColor = Color.White.copy(alpha = 0.25f),
                    )
                }
                Text(
                    if (activePlanName != null) tr("{0} · {1} / {2} ملف نشط · {3} بنسخة كوكيز وجلسات محفوظة", activePlanName, profiles.size, profileLimit, syncedWithStateCount)
                    else tr("لا توجد باقة نشطة · اختر باقة لإنشاء ملفات · {0} ملفًا متزامنًا", syncedWithStateCount),
                    color = Color.White.copy(alpha = 0.85f),
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = onCreate,
                        enabled = !subscriptionLoading,
                        modifier = Modifier.weight(1.15f).heightIn(min = 48.dp),
                        shape = PortalButtonShape,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color.White, contentColor = PortalBrandDeep,
                            disabledContainerColor = Color.White.copy(alpha = 0.5f), disabledContentColor = PortalBrandDeep,
                        ),
                    ) {
                        Icon(Icons.Default.Add, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(when { subscriptionLoading -> tr("جارٍ التحميل…"); activePlanName == null -> tr("عرض الباقات"); profiles.size >= profileLimit -> tr("زيادة الحد"); else -> tr("ملف جديد") }, fontWeight = FontWeight.Bold)
                    }
                    OutlinedButton(
                        onClick = onSyncAll,
                        enabled = !cloudSyncing && syncingProfileId == null && uploadingIds.isEmpty(),
                        modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                        shape = PortalButtonShape,
                        border = BorderStroke(1.dp, Color.White.copy(alpha = 0.6f)),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White, disabledContentColor = Color.White.copy(alpha = 0.6f)),
                    ) {
                        if (cloudSyncing) {
                            CircularProgressIndicator(Modifier.size(16.dp), color = Color.White, strokeWidth = 2.dp)
                            Spacer(Modifier.width(6.dp))
                            Text(tr("مزامنة…"))
                        } else {
                            Icon(Icons.Default.Refresh, null, Modifier.size(17.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(tr("مزامنة الكل"))
                        }
                    }
                }
            }
        }
        if (locked && profiles.isNotEmpty()) item(key = "suspended") {
            Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.errorContainer) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(tr("انتهت باقتك وملفاتك معلّقة"), color = MaterialTheme.colorScheme.onErrorContainer, fontWeight = FontWeight.Bold)
                    Text(
                        if (deleteDate.isNotBlank()) tr("اشحن رصيدك واشترك قبل {0} وإلا ستُحذف ملفاتك نهائيًا.", deleteDate)
                        else tr("اشحن رصيدك واشترك خلال 30 يومًا وإلا ستُحذف ملفاتك نهائيًا."),
                        color = MaterialTheme.colorScheme.onErrorContainer, style = MaterialTheme.typography.bodySmall,
                    )
                    Button(onClick = onPackages, shape = PortalButtonShape) { Text(tr("عرض الباقات")) }
                }
            }
        }
        item(key = "search") {
            OutlinedTextField(
                query, { query = it },
                Modifier.fillMaxWidth(),
                placeholder = { Text(tr("ابحث بالاسم أو المجموعة أو البروكسي")) },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                singleLine = true,
                shape = RoundedCornerShape(18.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surface,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                    unfocusedBorderColor = Line,
                ),
            )
        }
        if (groups.isNotEmpty()) item(key = "groups") {
            LazyRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    FilterChip(
                        selected = selectedGroup.isBlank(),
                        onClick = { selectedGroup = "" },
                        label = { Text(tr("الكل ({0})", profiles.size)) },
                    )
                }
                items(groups) { group ->
                    FilterChip(
                        selected = selectedGroup.equals(group, ignoreCase = true),
                        onClick = { selectedGroup = if (selectedGroup.equals(group, true)) "" else group },
                        label = { Text(tr(group)) },
                    )
                }
            }
        }
        if (loadingProxies) item(key = "loading") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text(tr("جارٍ تحديث البروكسيات والملفات السحابية…"), color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        }
        if (notice != null) item(key = "notice") {
            Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(notice, Modifier.weight(1f).padding(vertical = 8.dp), color = MaterialTheme.colorScheme.onPrimaryContainer, style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = onReloadProxies) { Text(tr("تحديث")) }
                }
            }
        }
        if (filtered.isEmpty()) item(key = "empty") {
            PortalCard {
                Column(Modifier.fillMaxWidth().padding(vertical = 14.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (profiles.isEmpty()) tr("مساحتك الأولى بانتظارك") else tr("لا توجد نتائج مطابقة"), color = Ink, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                    Text(
                        if (profiles.isEmpty()) tr("أنشئ ملف تصفح مع بروكسي وبصمة مستقلة، وستُحفظ بياناته وكوكيزه في حسابك السحابي.")
                        else tr("جرّب اسم الملف أو المجموعة أو عنوان البروكسي."),
                        color = Muted, style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        items(filtered, key = { it.id }) { profile ->
            ProfileCard(
                profile = profile,
                isSyncing = syncingProfileId == profile.id || profile.id in uploadingIds,
                anyBusy = cloudSyncing || syncingProfileId == profile.id || profile.id in uploadingIds,
                otherSyncRunning = syncingProfileId != null,
                onDetails = onDetails,
                onEdit = onEdit,
                onDelete = onDelete,
                onOpen = onOpen,
                onSync = onSyncProfile,
                locked = locked,
                onShare = onShare,
                onPackages = onPackages,
            )
        }
    }
}

@Composable
private fun ProfileCard(
    profile: BrowserProfile,
    isSyncing: Boolean,
    anyBusy: Boolean,
    otherSyncRunning: Boolean,
    onDetails: (BrowserProfile) -> Unit,
    onEdit: (BrowserProfile) -> Unit,
    onDelete: (BrowserProfile) -> Unit,
    onOpen: (BrowserProfile) -> Unit,
    onSync: (BrowserProfile) -> Unit,
    locked: Boolean = false,
    onShare: (BrowserProfile) -> Unit = {},
    onPackages: () -> Unit = {},
) {
    val fp = profile.resolvedFingerprint
    PortalCard {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            PortalAvatar(profile.name, 50.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(profile.name, color = Ink, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (profile.groupName.isNotBlank()) {
                        Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                            Text(tr(profile.groupName), Modifier.padding(horizontal = 7.dp, vertical = 2.dp), style = MaterialTheme.typography.labelSmall, color = Primary, maxLines = 1)
                        }
                    }
                }
                Text(
                    if (profile.proxyId == "direct") tr("مباشر · بدون بروكسي") else "${profile.protocol.uppercase()} · ${profile.host}:${profile.port}",
                    color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        ProfileInfoPills(profile, fp)
        if (profile.notes.isNotBlank()) {
            Text(profile.notes, color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Button(
            onClick = { if (locked) onPackages() else onOpen(profile) },
            enabled = !anyBusy,
            modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
            shape = PortalButtonShape,
        ) {
            Text(
                when { locked -> tr("معلّق · اشترك للتفعيل"); profile.needsCloudDownload -> tr("استعادة وفتح"); else -> tr("ابدأ التصفح") },
                fontWeight = FontWeight.Bold, maxLines = 1,
            )
        }
        OutlinedButton(
            onClick = { onShare(profile) },
            enabled = !locked && !anyBusy && !otherSyncRunning,
            modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
            shape = PortalButtonShape,
        ) {
            Text(tr("مشاركة الملف"), maxLines = 1)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(Line))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val action = Modifier.weight(1f).heightIn(min = 44.dp)
            val tight = PaddingValues(horizontal = 4.dp)
            TextButton(onClick = { onDetails(profile) }, modifier = action, contentPadding = tight) { Text(tr("التفاصيل"), maxLines = 1) }
            TextButton(onClick = { onSync(profile) }, enabled = !locked && !anyBusy && !otherSyncRunning, modifier = action, contentPadding = tight) {
                if (isSyncing) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                else Icon(Icons.Default.Refresh, contentDescription = tr("مزامنة الملف"), modifier = Modifier.size(20.dp))
            }
            TextButton(onClick = { onEdit(profile) }, enabled = !locked && !anyBusy, modifier = action, contentPadding = tight) { Text(tr("تعديل"), maxLines = 1) }
            TextButton(onClick = { onDelete(profile) }, enabled = !anyBusy, modifier = action, contentPadding = tight) { Text(tr("حذف"), color = MaterialTheme.colorScheme.error, maxLines = 1) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProfileInfoPills(profile: BrowserProfile, fp: ProfileFingerprint) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val syncText = when {
            profile.needsCloudDownload -> tr("سحابة v{0} · جاهز للاستعادة", profile.stateRevision)
            profile.stateRevision > 0L -> tr("متزامن v{0} · {1}", profile.stateRevision, BrowserCloudSync.formatBytes(profile.stateSizeBytes))
            else -> tr("سحابي · بلا كوكيز بعد")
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
        if (profile.highProtectionNoIsolation) InfoPill(tr("حماية عالية بدون عزل"))
        else InfoPill(fp.deviceLabel.ifBlank { BrowserIdentity.labelFor(fp.vendor, fp.renderer) })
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
    var trackerBlockingEnabled by remember(initial?.id) { mutableStateOf(initial?.trackerBlockingEnabled ?: false) }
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
                ProxyGeoInfo(it.detectedCountry, it.detectedCountryCode, it.detectedTimeZone, it.detectedLatitude.toDoubleOrNull() ?: Double.NaN, it.detectedLongitude.toDoubleOrNull() ?: Double.NaN, ip = it.detectedIp)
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
        trackerBlockingEnabled != (initial?.trackerBlockingEnabled ?: false) ||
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
        onDismissRequest = { discard = false }, title = { Text(tr("تجاهل التغييرات؟")) },
        text = { Text(tr("لم تُحفظ تعديلات هذا الملف بعد. هل تريد الرجوع دون حفظها؟")) },
        confirmButton = { TextButton(onClick = { discard = false; onCancel() }) { Text(tr("تجاهل والرجوع")) } },
        dismissButton = { TextButton(onClick = { discard = false }) { Text(tr("متابعة التعديل")) } },
    )

    Column(Modifier.fillMaxSize().imePadding().padding(horizontal = 18.dp, vertical = 10.dp)) {
        PortalTopBar(if (initial == null) tr("إنشاء ملف احترافي") else tr("تعديل الملف"), onBack = ::cancel)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 18.dp), verticalArrangement = Arrangement.spacedBy(11.dp)) {
            OutlinedTextField(value = name, onValueChange = { name = it; formError = null }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("اسم الملف")) }, placeholder = { Text(tr("مثال: حساب إعلانات 1، متجر أمريكا")) }, singleLine = true, shape = RoundedCornerShape(14.dp))
            OutlinedTextField(value = groupName, onValueChange = { groupName = it.take(60) }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("المجموعة (اختياري)")) }, placeholder = { Text(tr("مثال: إعلانات، عمل، متجر، شخصي")) }, singleLine = true, shape = RoundedCornerShape(14.dp))
            ChoiceRow(listOf(tr("عمل") to "عمل", tr("إعلانات") to "إعلانات", tr("متجر") to "متجر", tr("شخصي") to "شخصي"), groupName) {
                groupName = if (groupName == it) "" else it
            }
            OutlinedTextField(value = notes, onValueChange = { notes = it.take(500) }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("ملاحظات (اختياري)")) }, placeholder = { Text(tr("مثال: البريد المرتبط أو ملاحظات الحساب")) }, maxLines = 3, shape = RoundedCornerShape(14.dp))

            SectionRule(tr("حظر المتتبّعات"))
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)),
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, Line),
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(tr("حظر طلبات المتتبّعات"), color = Ink, fontWeight = FontWeight.Bold)
                        Text(
                            tr("يحظر الطلبات المطابقة لملف القواعد المحلي الذي أضفته فقط. لا يزوّر الردود ولا يضيف قوائم أو خوادم أخرى."),
                            color = Muted,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Switch(checked = trackerBlockingEnabled, onCheckedChange = { trackerBlockingEnabled = it })
                }
            }

            SectionRule(tr("حماية عالية بدون عزل"))
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)),
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, Line),
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(tr("حماية عالية بدون عزل"), color = Ink, fontWeight = FontWeight.Bold)
                        Text(
                            tr("تظهر قيم هاتفك الحقيقية فقط (الجهاز والأنوية والأبعاد والكانفس وWebGL) دون أي تعديل. وتبقى كل الحماية والاتصال كما تختارها في هذا الملف: البروكسي والمنطقة واللغة والتوقيت وWebRTC ونوع الشبكة (واي فاي أو 4G/5G) والموقع ومنع التسريب."),
                            color = Muted,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Switch(
                        checked = fingerprint.highProtectionNoIsolation,
                        onCheckedChange = { fingerprint = fingerprint.copy(highProtectionNoIsolation = it) },
                    )
                }
            }
            SectionRule(tr("بصمة الجهاز والمتصفح"))
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)),
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, Line),
            ) {
                Column(Modifier.fillMaxWidth().padding(13.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (fingerprint.highProtectionNoIsolation) {
                        Text(tr("هاتفك الحقيقي"), color = Ink, fontWeight = FontWeight.Bold)
                        Text(tr("لن تُستبدل بصمة الجهاز أو المتصفح؛ تظهر معلومات الهاتف كما هي."), color = Muted, style = MaterialTheme.typography.bodySmall)
                    } else {
                        Text(fingerprint.deviceLabel.ifBlank { BrowserIdentity.labelFor(fingerprint.vendor, fingerprint.renderer) }, color = Ink, fontWeight = FontWeight.Bold)
                        Text("WebGL: ${fingerprint.vendor} · ${fingerprint.renderer}", color = Muted, style = MaterialTheme.typography.bodySmall)
                        Text(tr("الشاشة: {0}×{1} ({2}x) · {3}", fingerprint.width, fingerprint.height, fingerprint.pixelRatio, fingerprint.platform), color = Muted, style = MaterialTheme.typography.bodySmall)
                        Text(tr("بذرة البصمة: {0}…", fingerprint.seed.take(16)), color = Muted, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
            if (initial == null && !fingerprint.highProtectionNoIsolation) {
                ChoiceRow(
                    listOf(tr("تلقائي") to "auto") + BrowserIdentity.presets.map { it.model to it.id },
                    fingerprint.devicePresetId,
                ) { presetId ->
                    fingerprint = BrowserIdentity.createFingerprint(profileId, presetId, randomizeSeed = false, networkType = fingerprint.normalizedNetworkType, webrtcMode = fingerprint.normalizedWebrtcMode, highProtectionNoIsolation = fingerprint.highProtectionNoIsolation, windowsJson = fingerprint.windowsJson)
                }
                OutlinedButton(
                    onClick = { fingerprint = BrowserIdentity.createFingerprint(profileId, fingerprint.devicePresetId, randomizeSeed = true, networkType = fingerprint.normalizedNetworkType, webrtcMode = fingerprint.normalizedWebrtcMode, highProtectionNoIsolation = fingerprint.highProtectionNoIsolation, windowsJson = fingerprint.windowsJson) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(13.dp),
                ) {
                    Icon(Icons.Default.Refresh, null, Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(tr("توليد بصمة جديدة ومستقلة"))
                }
            } else if (initial != null && !fingerprint.highProtectionNoIsolation) {
                Text(tr("البصمة مقفلة لهذا الملف وتُزامَن كما هي على كل هاتف لمنع كشف تغيير الجهاز."), style = MaterialTheme.typography.bodySmall, color = Muted)
            }
            // Network type is a connection choice, not device isolation: it
            // stays visible and applied in no-isolation mode too.
            SectionRule(tr("نوع اتصال الشبكة (navigator.connection)"))
            ChoiceRow(
                listOf(tr("شريحة 4G/5G") to "cellular", tr("واي فاي (Wi-Fi)") to "wifi", tr("تلقائي") to "auto"),
                fingerprint.normalizedNetworkType,
            ) { selectedNet ->
                fingerprint = fingerprint.copy(networkType = selectedNet)
            }
            Text(tr("اختر شريحة 4G/5G عند استخدام بروكسي موبايل لمطابقة navigator.connection.type مع شبكة البروكسي."), style = MaterialTheme.typography.bodySmall, color = Muted)

            SectionRule(tr("سياسة WebRTC"))
            ChoiceRow(
                listOf(tr("عبر البروكسي (آمن)") to "proxy", tr("تمرير طبيعي (UDP/VPN)") to "public", tr("حظر WebRTC") to "disabled"),
                fingerprint.normalizedWebrtcMode,
            ) { selectedWebrtc ->
                fingerprint = fingerprint.copy(webrtcMode = selectedWebrtc)
            }
            Text(
                when (fingerprint.normalizedWebrtcMode) {
                    "disabled" -> tr("يُعطِّل WebRTC بالكامل من محرك Gecko لمنع أي تسريب محتمل.")
                    "public" -> tr("يمرر WebRTC بشكل طبيعي مع إخفاء الـ IP المحلي؛ مناسب عند استخدام VPN أو بروكسي يدعم UDP.")
                    else -> tr("يُبقي WebRTC مفعّلًا مع حصر مرشّحات ICE عبر البروكسي فقط وحجب الـ IP الحقيقي.")
                },
                style = MaterialTheme.typography.bodySmall,
                color = Muted,
            )

            SectionRule(tr("البروكسي"))
            Text(tr("استخدم بروكسي الخدمة، أدخل بروكسيًا خارجيًا، أو اختر اتصالًا مباشرًا."), color = Muted, style = MaterialTheme.typography.bodySmall)
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                FilterChip(selected = proxyId == "direct", onClick = { proxyId = "direct"; protocol = "direct"; host = ""; port = ""; username = ""; password = ""; detected = null; probeError = null; if (locationMode == "auto") locationMode = "off" }, label = { Text(tr("بدون بروكسي")) })
                FilterChip(selected = proxyId == "manual", onClick = { proxyId = "manual"; if (protocol == "direct") protocol = "socks5"; detected = null; probeError = null }, label = { Text(tr("إدخال يدوي")) })
                if (proxiesLoading) FilterChip(selected = false, onClick = {}, enabled = false, label = { Text(tr("جارٍ التحميل")) })
            }
            if (accountProxies.isNotEmpty()) {
                Text(tr("بروكسيات حسابك"), color = Muted, style = MaterialTheme.typography.labelMedium)
                accountProxies.filter { it.status.equals("active", true) }.forEach { item ->
                    FilterChip(
                        selected = proxyId == item.id,
                        onClick = { proxyId = item.id; protocol = item.protocol; host = item.host; port = item.port.toString(); username = item.username; password = item.password; detected = null; probeError = null },
                        label = { Text(item.label.ifBlank { "${item.protocol.uppercase()} • ${item.host}:${item.port}" }, maxLines = 1) },
                    )
                }
            }
            if (proxyId == "direct") {
                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFFFFF4E0)), shape = RoundedCornerShape(18.dp)) {
                    Text(tr("سيستخدم المتصفح الإنترنت مباشرةً من الهاتف. لن يمر الاتصال عبر خادم وسيط أو بروكسي، وقد يظهر عنوان اتصالك الحقيقي للمواقع."), Modifier.fillMaxWidth().padding(16.dp), color = Color(0xFF7A4F00), style = MaterialTheme.typography.bodySmall)
                }
            } else if (proxyId == "manual") {
                Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    FilterChip(selected = protocol == "socks5", onClick = { protocol = "socks5"; detected = null }, label = { Text("SOCKS5") })
                    FilterChip(selected = protocol == "http", onClick = { protocol = "http"; detected = null }, label = { Text("HTTP") })
                }
                OutlinedTextField(value = host, onValueChange = { host = it.trim(); formError = null; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("عنوان البروكسي")) }, placeholder = { Text("proxy.example.com") }, singleLine = true, shape = RoundedCornerShape(14.dp))
                OutlinedTextField(value = port, onValueChange = { port = it.filter(Char::isDigit).take(5); formError = null; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("المنفذ")) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, shape = RoundedCornerShape(14.dp))
                Text(tr("اترك بيانات الدخول فارغة إذا كان البروكسي لا يتطلب مصادقة."), color = Muted, style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(value = username, onValueChange = { username = it; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("اسم المستخدم (اختياري)")) }, singleLine = true, shape = RoundedCornerShape(16.dp))
                OutlinedTextField(value = password, onValueChange = { password = it; detected = null }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("كلمة مرور البروكسي (اختياري)")) }, singleLine = true, visualTransformation = PasswordVisualTransformation(), shape = RoundedCornerShape(16.dp))
            }
            if (proxyId != "direct") {
                OutlinedButton(
                    onClick = {
                        val portNumber = port.toIntOrNull()
                        if (host.isBlank() || portNumber == null || portNumber !in 1..65535) {
                            probeError = tr("أدخل عنوان البروكسي ومنفذًا صالحًا أولًا.")
                        } else {
                            probing = true
                            probeError = null
                            val candidate = BrowserProfile(
                                id = "probe", name = name.ifBlank { tr("فحص") }, proxyId = proxyId, protocol = protocol,
                                host = host.trim(), port = portNumber, username = username, password = password,
                            )
                            scope.launch {
                                val result = runCatching { withContext(Dispatchers.IO) { ProxyGeoProbe.detect(candidate) } }
                                probing = false
                                if (candidate.host != host.trim() || candidate.port != port.toIntOrNull() ||
                                    candidate.protocol != protocol || candidate.proxyId != proxyId ||
                                    candidate.username != username || candidate.password != password
                                ) {
                                    probeError = tr("تغيّرت إعدادات الاتصال أثناء الفحص. افحص الإعدادات الحالية مجددًا.")
                                    return@launch
                                }
                                result.onSuccess { detected = it }.onFailure { probeError = it.message ?: tr("فشل اتصال البروكسي.") }
                            }
                        }
                    },
                    enabled = !probing && !saving,
                    modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(13.dp),
                ) {
                    if (probing) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(tr("فحص البروكسي ومطابقة إعداداته"))
                }
                Text(tr("يُرسل الفحص طلب HTTPS إلى ipwho.is عبر البروكسي فقط؛ ستشاهد الخدمة عنوان خروج البروكسي لتقدير البلد والوقت."), style = MaterialTheme.typography.bodySmall, color = Muted)
                detected?.let { geo ->
                    Card(colors = CardDefaults.cardColors(containerColor = Secondary.copy(alpha = .12f)), shape = RoundedCornerShape(18.dp)) {
                        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                if (geo.ip.isNotBlank()) tr("تم اكتشاف خروج البروكسي ({0})", geo.ip) else tr("تم اكتشاف خروج البروكسي"),
                                color = Secondary,
                                fontWeight = FontWeight.Bold,
                            )
                            Text("${geo.country} • ${geo.timeZone} • ${geo.suggestedLanguage}", color = Ink, style = MaterialTheme.typography.bodySmall)
                            Text(tr("إحداثيات تقديرية من موقع IP: {0}, {1}", geo.latitude, geo.longitude), color = Muted, style = MaterialTheme.typography.bodySmall)
                            Text(
                                if (geo.udpSupported) tr("دعم UDP: متاح (SOCKS5 UDP ASSOCIATE) · مناسب لتمرير WebRTC")
                                else tr("دعم UDP: غير متاح (TCP فقط) · يُنصح بوضع «عبر البروكسي» أو «حظر WebRTC»"),
                                color = if (geo.udpSupported) Secondary else Muted,
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                    }
                }
                if (probeError != null) Text(probeError.orEmpty(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            SectionRule(tr("اللغة"))
            ChoiceRow(listOf(tr("مطابقة البروكسي") to "auto", tr("مخصص") to "custom"), languageMode) { languageMode = it }
            if (languageMode == "auto") Text(if (proxyId == "direct") tr("يستخدم المتصفح en-US بدلاً من قراءة لغات الهاتف.") else tr("تُشتق اللغة من بلد خروج البروكسي، مع en-US كخيار ثابت إذا لم تتوفر بيانات البلد."), style = MaterialTheme.typography.bodySmall, color = Muted)
            if (languageMode == "custom") OutlinedTextField(value = language, onValueChange = { language = it }, modifier = Modifier.fillMaxWidth(), label = { Text(tr("رمز اللغة")) }, placeholder = { Text(tr("ar-SA أو en-US")) }, singleLine = true, shape = RoundedCornerShape(14.dp))
            SectionRule(tr("المنطقة الزمنية"))
            Text(tr("يُمرَّر توقيت IANA المكتشف عبر البروكسي إلى بيئة Gecko لكل ملف متصفح؛ إذا لم ينجح الفحص يستخدم UTC."), style = MaterialTheme.typography.bodySmall, color = Muted)
            SectionRule(tr("الموقع"))
            ChoiceRow(if (proxyId == "direct") listOf(tr("موقع مخصص") to "custom", tr("إيقاف") to "off") else listOf(tr("تلقائي عبر IP") to "auto", tr("موقع مخصص") to "custom", tr("إيقاف") to "off"), locationMode) { locationMode = it }
            if (locationMode == "auto" && proxyId != "direct") Text(tr("يُستخدم موقع IP التقريبي المكتشف عبر البروكسي. وهو لا يمثل GPS دقيقًا."), style = MaterialTheme.typography.bodySmall, color = Muted)
            if (locationMode == "custom") {
                Text(tr("أدخل إحداثيات يدوية للمواقع التي تطلب الموقع. لا يقرأ المتصفح GPS الحقيقي للهاتف."), style = MaterialTheme.typography.bodySmall, color = Muted)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = latitude, onValueChange = { latitude = it }, modifier = Modifier.weight(1f), label = { Text(tr("خط العرض")) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true, shape = RoundedCornerShape(14.dp))
                    OutlinedTextField(value = longitude, onValueChange = { longitude = it }, modifier = Modifier.weight(1f), label = { Text(tr("خط الطول")) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true, shape = RoundedCornerShape(14.dp))
                }
            }
            Text(tr("تُشفَّر بيانات البروكسي والبصمة والكوكيز وتُزامَن مع حسابك لتبقى متاحة على أي هاتف تسجّل الدخول منه."), color = Muted, style = MaterialTheme.typography.bodySmall)
            if (formError != null || saveError != null) Text(formError ?: saveError.orEmpty(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            Button(
                onClick = {
                    val direct = proxyId == "direct"
                    val portNumber = port.toIntOrNull()
                    formError = when {
                        name.isBlank() -> tr("اكتب اسمًا للملف.")
                        !direct && host.isBlank() -> tr("أدخل عنوان البروكسي أو اختر الاتصال المباشر.")
                        !direct && (portNumber == null || portNumber !in 1..65535) -> tr("أدخل منفذًا صالحًا بين 1 و65535.")
                        languageMode == "custom" && BrowserEnvironment.normalizeAcceptLanguages(language) == null -> tr("أدخل قائمة لغات صحيحة مثل en-CA,en-US.")
                        locationMode == "custom" && (latitude.toDoubleOrNull()?.let { it !in -90.0..90.0 } != false || longitude.toDoubleOrNull()?.let { it !in -180.0..180.0 } != false) -> tr("أدخل خطي عرض وطول ضمن الحدود الصحيحة.")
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
                            detectedIp = detected?.ip.orEmpty(),
                            groupName = groupName.trim(),
                            notes = notes.trim(),
                            trackerBlockingEnabled = trackerBlockingEnabled,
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
                else Text(if (initial == null) tr("إنشاء الملف ومزامنته") else tr("حفظ ومزامنة التغييرات"), fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun SectionRule(title: String) {
    Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(4.dp).height(18.dp).background(Primary, RoundedCornerShape(2.dp)))
        Spacer(Modifier.width(8.dp))
        Text(title, color = Ink, fontWeight = FontWeight.ExtraBold)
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
