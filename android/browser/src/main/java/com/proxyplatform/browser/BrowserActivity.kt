package com.proxyplatform.browser

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.LocaleList
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.StorageController
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebRequestError
import org.mozilla.geckoview.WebResponse
import org.mozilla.geckoview.WebNotificationDelegate
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.ContentBlocking
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val EXTRA_PROXY_MODE = "kun.browser.proxy_mode"
private const val EXTRA_LOCAL_PORT = "kun.browser.local_port"
private const val EXTRA_LANGUAGE = "kun.browser.language"
private const val EXTRA_TIME_ZONE = "kun.browser.time_zone"
private const val EXTRA_PROXY_PROTOCOL = "kun.browser.proxy_protocol"
private const val EXTRA_PROXY_HOST = "kun.browser.proxy_host"
private const val EXTRA_PROXY_USERNAME = "kun.browser.proxy_username"
private const val EXTRA_PROXY_PASSWORD = "kun.browser.proxy_password"
private const val EXTRA_PROFILE_NAME = "kun.browser.profile_name"
internal const val EXTRA_PROFILE_ID = "kun.browser.profile_id"
internal const val EXTRA_FINGERPRINT_JSON = "kun.browser.fingerprint_json"
internal const val EXTRA_SYNC_PROFILE_ID = "kun.browser.sync_profile_id"
private const val EXTRA_LOCATION_MODE = "kun.browser.location_mode"
private const val EXTRA_LATITUDE = "kun.browser.latitude"
private const val EXTRA_LONGITUDE = "kun.browser.longitude"
private const val EXTRA_DETECTED_IP = "kun.browser.detected_ip"
private const val PROFILE_EXTENSION_URI = "resource://android/assets/kun-profile/"
private const val PROFILE_EXTENSION_ID = "kun-profile-environment@kun.app"
private const val ANDROID_PERMISSION_REQUEST = 4107
private const val CANVAS_EXTRACTION_OVERRIDES = "-CanvasImageExtractionPrompt,-CanvasExtractionBeforeUserInputIsBlocked,-CanvasExtractionFromThirdPartiesIsBlocked"
internal const val ACTION_CLEAR_PROFILE = "com.proxyplatform.browser.action.CLEAR_PROFILE"

internal data class BrowserLaunchConfig(
    val mode: String,
    val localPort: Int,
    val proxyProtocol: String,
    val proxyHost: String,
    val proxyUsername: String,
    val proxyPassword: String,
    val language: String,
    val timeZone: String,
    val profileName: String,
    val profileId: String,
    val locationMode: String,
    val latitude: String,
    val longitude: String,
    val detectedIp: String = "",
    val fingerprintJson: String = "",
) {
    val connectionReady: Boolean
        get() = mode == "direct" ||
            (mode in setOf("vpn", "advanced") && localPort in 1024..65535) ||
            (mode == "profile" && proxyHost.isNotBlank() && localPort in 1..65535 && proxyProtocol in setOf("http", "socks5"))

    fun signature(): String = "$mode|$localPort|$proxyProtocol|$proxyHost|$proxyUsername|$proxyPassword|$language|$timeZone|$profileId|$locationMode|$latitude|$longitude|$detectedIp|$fingerprintJson"

    fun parsedFingerprint(): ProfileFingerprint? =
        fingerprintJson.takeIf(String::isNotBlank)?.let { raw ->
            runCatching { ProfileFingerprint.fromJson(org.json.JSONObject(raw)) }.getOrNull()
        }

    companion object {
        fun from(intent: Intent?): BrowserLaunchConfig = BrowserLaunchConfig(
            mode = intent?.getStringExtra(EXTRA_PROXY_MODE).orEmpty(),
            localPort = intent?.getIntExtra(EXTRA_LOCAL_PORT, 0) ?: 0,
            proxyProtocol = intent?.getStringExtra(EXTRA_PROXY_PROTOCOL).orEmpty().lowercase(),
            proxyHost = intent?.getStringExtra(EXTRA_PROXY_HOST).orEmpty(),
            proxyUsername = intent?.getStringExtra(EXTRA_PROXY_USERNAME).orEmpty(),
            proxyPassword = intent?.getStringExtra(EXTRA_PROXY_PASSWORD).orEmpty(),
            language = BrowserEnvironment.normalizeAcceptLanguages(
                intent?.getStringExtra(EXTRA_LANGUAGE).orEmpty(),
            ) ?: "en-US",
            timeZone = BrowserEnvironment.proxyTimeZone(intent?.getStringExtra(EXTRA_TIME_ZONE).orEmpty()),
            profileName = intent?.getStringExtra(EXTRA_PROFILE_NAME)?.takeIf(String::isNotBlank) ?: "الافتراضي",
            profileId = intent?.getStringExtra(EXTRA_PROFILE_ID)?.takeIf(String::isNotBlank) ?: "profile-default",
            locationMode = intent?.getStringExtra(EXTRA_LOCATION_MODE).orEmpty().ifBlank { "auto" },
            latitude = intent?.getStringExtra(EXTRA_LATITUDE).orEmpty(),
            longitude = intent?.getStringExtra(EXTRA_LONGITUDE).orEmpty(),
            detectedIp = intent?.getStringExtra(EXTRA_DETECTED_IP).orEmpty(),
            fingerprintJson = intent?.getStringExtra(EXTRA_FINGERPRINT_JSON).orEmpty(),
        )
    }
}

internal class BrowserTab(
    val id: String,
    val session: GeckoSession,
    val privateMode: Boolean,
    val profileId: String,
) {
    var title by mutableStateOf(if (privateMode) "تبويب خاص" else "تبويب جديد")
    var uri by mutableStateOf("")
    var loading by mutableStateOf(false)
    var errorMessage by mutableStateOf<String?>(null)
    var canGoBack by mutableStateOf(false)
    var canGoForward by mutableStateOf(false)
    var crashed by mutableStateOf(false)
    var secureConnection by mutableStateOf(false)
    var desktopMode by mutableStateOf(false)
    var errorTitle by mutableStateOf<String?>(null)
    var errorHost by mutableStateOf<String?>(null)
    var viewGeneration by mutableStateOf(0)
    var cancelPermission: (() -> Unit)? = null
    /** A page dialog is cancelled by the same events as a permission dialog. */
    val onPromptCancel: (() -> Unit) -> Unit = { cancelPermission = it }
    var restorePending = false
    var viewReady = false
    var pendingLoadUri: String? = null
    var sessionState: GeckoSession.SessionState? = null
    /** Used instead of the address for the next load, to bring back scroll and history. */
    var restoreFrom: GeckoSession.SessionState? = null
    /** While set, the blank page every new session starts with is ignored. */
    var restoringUri: String? = null
}

/** Long-press target reported by Gecko; URIs are re-validated before any action. */
internal data class BrowserContextMenu(
    val linkUri: String?,
    val srcUri: String?,
    val type: Int,
    val title: String?,
    val altText: String?,
    val privateMode: Boolean,
)

internal data class ActiveDownload(val id: String, val name: String, val receivedBytes: Long, val totalBytes: Long)

internal class BrowserController(private var activity: BrowserActivity) {
    val tabs = mutableStateListOf<BrowserTab>()
    var selectedTabId by mutableStateOf<String?>(null)
        private set
    var activeProfileId by mutableStateOf("profile-default")
        private set
    var activeProfileName by mutableStateOf("الافتراضي")
        private set
    var connectionReady by mutableStateOf(false)
        private set
    var directConnection by mutableStateOf(false)
        private set
    var connectionLabel by mutableStateOf("افتح المتصفح بعد تشغيل الاتصال")
        private set
    var languageLabel by mutableStateOf("en-US")
        private set
    var timeZoneLabel by mutableStateOf(BrowserEnvironment.DEFAULT_TIME_ZONE)
        private set
    var configError by mutableStateOf<String?>(null)
        private set
    var activeIdentity by mutableStateOf<BrowserIdentity?>(null)
        private set
    var activeWebrtcMode by mutableStateOf("proxy")
        private set
    /** «حماية عالية بدون عزل»: no spoofing/noise; real phone values show. */
    var activeNoIsolation by mutableStateOf(false)
        private set
    var library by mutableStateOf(BrowserLibrary(theme = "light"))
        private set
    var storageError by mutableStateOf<String?>(null)
        private set
    var contextMenu by mutableStateOf<BrowserContextMenu?>(null)
        private set
    var transientMessage by mutableStateOf<String?>(null)
        private set
    val activeDownloads = mutableStateListOf<ActiveDownload>()
    private var libraryStore: BrowserLibraryStore? = null
    private var tabStateStore: TabStateStore? = null
    private var foreground = true
    private val storageWriter = Executors.newSingleThreadExecutor()
    private val downloadWriter = Executors.newSingleThreadExecutor()
    private var androidPermissionCallback: GeckoSession.PermissionDelegate.Callback? = null
    private var persistTask: Runnable? = null
    private var suppressPersistence = false

    private var runtime: GeckoRuntime? = null
    private var socks5Bridge: Socks5ProxyBridge? = null
    private var configSignature: String? = null
    private var launchConfig: BrowserLaunchConfig? = null
    private var privacyReady = false
    private var privacyStartupFailed = false
    private var privacyStartupTimeout: Runnable? = null
    private val preferences = activity.getSharedPreferences(
        "kun_browser_" + BrowserPolicy.profileKey(BrowserLaunchConfig.from(activity.intent).profileId), 0,
    )
    private val mainHandler = Handler(Looper.getMainLooper())

    val selectedTab: BrowserTab? get() = tabs.firstOrNull { it.id == selectedTabId }

    init {
        applyLaunchConfig(BrowserLaunchConfig.from(activity.intent))
    }

    fun applyLaunchConfig(config: BrowserLaunchConfig) {
        if (runtime != null && config.signature() == configSignature) return
        if (runtime != null) {
            // Runtime proxy and locale preferences must never be reused for another profile.
            connectionReady = false
            configError = "افتح الملف من لوحة المتصفح لإنشاء جلسة معزولة جديدة."
            return
        }
        closeSessions()
        socks5Bridge?.close()
        socks5Bridge = null
        connectionReady = config.connectionReady
        directConnection = config.mode == "direct"
        connectionLabel = when (config.mode) {
            "vpn" -> "اتصال VPN"
            "advanced" -> "البروكسي المحلي"
            "direct" -> "اتصال مباشر • بدون بروكسي"
            "profile" -> "ملف: ${config.profileName} • ${config.proxyProtocol.uppercase()}"
            else -> "اختر ملفًا لبدء التصفح"
        }
        languageLabel = config.language
        timeZoneLabel = config.timeZone
        if (config.mode in setOf("profile", "direct")) {
            activeProfileId = config.profileId
            activeProfileName = config.profileName
        }
        launchConfig = config
        configSignature = config.signature()
        try {
            // Fail closed on an environment that cannot describe one exit:
            // browsing with a mismatched timezone/location/WebRTC address is
            // worse than not browsing. The portal re-probes/regenerates.
            val environmentIssues = BrowserEnvironment.coherenceIssues(
                config.language, config.timeZone, config.locationMode, config.latitude, config.longitude,
            )
            check(environmentIssues.isEmpty()) {
                "إعدادات لغة/توقيت/موقع هذا الملف غير متسقة. أعد فحص البروكسي من لوحة المتصفح قبل التصفح."
            }
            if (config.mode == "profile" && config.connectionReady) {
                check(config.timeZone != BrowserEnvironment.DEFAULT_TIME_ZONE) {
                    "لم تُكتشف المنطقة الزمنية لخروج البروكسي بعد. أعد فحص البروكسي من لوحة المتصفح؛ لن نفتح الملف بتوقيت UTC."
                }
                val fp = config.parsedFingerprint()
                // No-isolation profiles never render the spoofed identity, so
                // its coherence cannot block launch; environment (language/
                // timezone/location/IP) coherence above still fail-closes.
                check(fp == null || !fp.isLocked || fp.isCoherent || fp.highProtectionNoIsolation) {
                    "بصمة هذا الملف غير متسقة. أعد توليدها من إعدادات الملف قبل التصفح."
                }
                check(fp?.normalizedWebrtcMode != "public" || BrowserEnvironment.isValidIpv4(config.detectedIp)) {
                    "وضع WebRTC العام يحتاج عنوان خروج موثّقًا. أعد فحص البروكسي من لوحة المتصفح قبل التصفح."
                }
            }
            // Load and verify deterministic or cloud-locked per-profile Android identity, then apply it
            // natively through Gecko runtime prefs so HTTP, DOM, iframes, and workers match.
            val identity = BrowserIdentity.load(profileDirectory(config.profileId), config.profileId, config.parsedFingerprint())
            activeIdentity = identity
            activeNoIsolation = config.parsedFingerprint()?.highProtectionNoIsolation == true
            // Always scrub before runtime start: identity overrides only in
            // no-isolation mode (the function removes them), and stale
            // blocking prefs from older builds in every mode, so existing
            // profiles pick up the no-blocking defaults on first launch.
            scrubIdentityOverridePrefs(config.profileId)
            activeWebrtcMode = config.parsedFingerprint()?.normalizedWebrtcMode ?: "proxy"
            libraryStore = BrowserLibraryStore(profileDirectory(config.profileId), config.profileId)
            tabStateStore = TabStateStore(profileDirectory(config.profileId), config.profileId)
            library = libraryStore?.load() ?: BrowserLibrary(
                bookmarks = preferences.getStringSet("bookmarks_${config.profileId}", emptySet()).orEmpty()
                    .filter(BrowserLibrary::safePage).map { BrowserPage(it) },
                history = preferences.getStringSet("history_${config.profileId}", emptySet()).orEmpty()
                    .filter(BrowserLibrary::safePage).map { BrowserPage(it) },
            )
            // White by default: move profiles off the old "system" default once; the
            // user can still pick dark or system afterwards in settings.
            if (!preferences.getBoolean("light_default_applied", false)) {
                if (library.theme == "system") library = library.copy(theme = "light")
                // Mark as applied only once the new value is actually on disk.
                runCatching { libraryStore?.save(library) }.onSuccess {
                    preferences.edit().putBoolean("light_default_applied", true).apply()
                }
            }
            // No page, including popups, may navigate before document_start scripts are registered.
            connectionReady = false
            val socks5BridgePort = if (config.connectionReady && config.mode == "profile" && config.proxyProtocol == "socks5") {
                Socks5ProxyBridge(config.proxyHost, config.localPort, config.proxyUsername, config.proxyPassword)
                    .also { socks5Bridge = it }
                    .start()
            } else 0
            val configFile = writeRuntimeConfig(config, identity, socks5BridgePort)
            val requestedLocales = BrowserEnvironment.requestedLocales(config.language)
            val settings = GeckoRuntimeSettings.Builder()
                .arguments(arrayOf("-profile", profileDirectory(config.profileId).absolutePath))
                .configFilePath(configFile.absolutePath)
                .locales(requestedLocales)
                .globalPrivacyControlEnabled(false)
                .remoteDebuggingEnabled(false)
                .consoleOutput(false)
                .debugLogging(false)
                .contentBlocking(
                    ContentBlocking.Settings.Builder()
                        // No ad/tracker blocking, no Safe Browsing blocking, no cookie
                        // partitioning: pages load exactly as stock Firefox does with
                        // ETP off, so ad/tracker DOM probes stay visible and no
                        // privacy tool is detectable. ETP level NONE also stops
                        // annotate_channels so no block events are ever recorded.
                        .antiTracking(ContentBlocking.AntiTracking.NONE)
                        .safeBrowsing(ContentBlocking.SafeBrowsing.NONE)
                        .cookieBehavior(ContentBlocking.CookieBehavior.ACCEPT_ALL)
                        .cookieBehaviorPrivateMode(ContentBlocking.CookieBehavior.ACCEPT_ALL)
                        .enhancedTrackingProtectionLevel(ContentBlocking.EtpLevel.NONE)
                        .build(),
                )
                .build()
            // Keep global FPP disabled like stock release Firefox for Android:
            // Global FPP injects "Mali-G51, or similar" in ServiceWorker/Worker scopes,
            // breaks CSS device-height queries, and raises Resistance/Blocking flags.
            // True isolation comes from per-profile disk profiles, isolated processes,
            // Total Cookie Protection, and native Gecko runtime prefs.
            settings.setFingerprintingProtection(false)
            settings.setFingerprintingProtectionPrivateBrowsing(false)
            settings.setBaselineFingerprintingProtection(false)
            // Even if a persisted profile/Nimbus re-enables FPP or baseline FPP,
            // canvas extraction must never be blocked or prompt-gated (on Android
            // there is no prompt UI, so extraction silently returns blank and
            // sites report Canvas toDataURL as unsupported). Per-profile canvas
            // isolation comes from the deterministic noise in profile.js.
            settings.setFingerprintingProtectionOverrides(CANVAS_EXTRACTION_OVERRIDES)
            settings.setBaselineFingerprintingProtectionOverrides(CANVAS_EXTRACTION_OVERRIDES)
            runtime = createRuntimeWithProfileLocales(settings, requestedLocales)
            runtime?.setWebNotificationDelegate(object : WebNotificationDelegate {
                override fun onShowNotification(notification: org.mozilla.geckoview.WebNotification) {
                    showWebNotification(notification)
                }
                override fun onCloseNotification(notification: org.mozilla.geckoview.WebNotification) {
                    val manager = activity.getSystemService(android.app.NotificationManager::class.java)
                    manager?.cancel(webNotificationId(notification))
                }
            })
            configError = null
            initializePrivacyEnvironment(config)
        } catch (failure: Exception) {
            socks5Bridge?.close()
            socks5Bridge = null
            configError = failure.message ?: "تعذر تهيئة محرك المتصفح."
            connectionReady = false
        }
    }

    fun retryLaunchConfig() {
        if (runtime != null) {
            activity.startActivity(Intent(activity, BrowserHomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
            activity.finish()
            return
        }
        val config = launchConfig ?: return
        configSignature = null
        applyLaunchConfig(config)
    }

    fun newTab(privateMode: Boolean = false): Boolean {
        val created = createTab(privateMode, activeProfileId, "") != null
        if (created) persistLibrary()
        return created
    }

    private fun createTab(
        privateMode: Boolean,
        profileId: String,
        initialUri: String,
        openImmediately: Boolean = true,
        selectImmediately: Boolean = true,
        restoreLazily: Boolean = false,
    ): BrowserTab? {
        val currentRuntime = runtime ?: return null
        if (!privacyReady || tabs.size >= 24 || profileId != activeProfileId) return null
        val settingsBuilder = GeckoSessionSettings.Builder()
            .usePrivateMode(privateMode)
            // Tracking protection stays off for every session (normal and
            // private): enabling it hides ad/tracker elements and is
            // fingerprintable. The runtime ContentBlocking above is NONE.
            .useTrackingProtection(false)
            .userAgentMode(
                if (library.desktopMode) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP
                else GeckoSessionSettings.USER_AGENT_MODE_MOBILE,
            )
            .viewportMode(
                if (library.desktopMode) GeckoSessionSettings.VIEWPORT_MODE_DESKTOP
                else GeckoSessionSettings.VIEWPORT_MODE_MOBILE,
            )
        // Private mode is not a substitute for a profile's storage context.
        settingsBuilder.contextId(profileId)
        val session = GeckoSession(settingsBuilder.build())
        configureProfileEnvironment(session)
        val tab = BrowserTab(UUID.randomUUID().toString(), session, privateMode, profileId)
        tab.desktopMode = library.desktopMode
        if (tab.desktopMode) applyDesktopUserAgent(session, true)
        tab.uri = initialUri
        tab.restorePending = restoreLazily && initialUri.isNotBlank() && initialUri != "about:blank"
        session.setContentDelegate(object : GeckoSession.ContentDelegate {
            override fun onTitleChange(session: GeckoSession, title: String?) {
                if (!isLiveTab(tab) || tab.restoringUri != null && title.isNullOrBlank()) return
                tab.title = title?.takeIf(String::isNotBlank) ?: if (tab.privateMode) "تبويب خاص" else "تبويب جديد"
                if (!tab.privateMode) {
                    library = library.copy(
                        history = library.history.map { if (it.url == tab.uri) it.copy(title = tab.title.take(300)) else it },
                    )
                    persistLibrary()
                }
            }

            override fun onCloseRequest(session: GeckoSession) {
                if (tabs.any { it.id == tab.id }) closeTab(tab.id)
            }

            override fun onCrash(session: GeckoSession) = markCrashed(tab)
            // Android reclaiming memory is routine: reload quietly instead of reporting an error.
            override fun onKill(session: GeckoSession) = markCrashed(tab, killed = true)

            override fun onContextMenu(
                session: GeckoSession,
                screenX: Int,
                screenY: Int,
                element: GeckoSession.ContentDelegate.ContextElement,
            ) {
                if (!isLiveTab(tab) || tab.id != selectedTabId) return
                val link = element.linkUri?.takeIf { BrowserPolicy.allowsNavigation(it) }
                val src = element.srcUri?.takeIf { BrowserPolicy.allowsNavigation(it) }
                if (link == null && src == null) return
                contextMenu = BrowserContextMenu(link, src, element.type, element.title, element.altText, tab.privateMode)
            }

            override fun onExternalResponse(session: GeckoSession, response: WebResponse) {
                if (!isLiveTab(tab) || !connectionReady) {
                    runCatching { response.body?.close() }
                    return
                }
                promptDownload(tab, response)
            }
        })
        session.setNavigationDelegate(object : GeckoSession.NavigationDelegate {
            override fun onLoadRequest(
                session: GeckoSession,
                request: GeckoSession.NavigationDelegate.LoadRequest,
            ): GeckoResult<AllowOrDeny> {
                if (isLiveTab(tab) && connectionReady && BrowserPolicy.allowsNavigation(request.uri)) {
                    return GeckoResult.fromValue(AllowOrDeny.ALLOW)
                }
                if (request.isDirectNavigation) {
                    tab.loading = false
                    tab.errorTitle = "لم يُفتح الرابط"
                    tab.errorHost = runCatching { Uri.parse(request.uri).host }.getOrNull()
                    tab.errorMessage = "نوع الرابط غير مدعوم أو الاتصال غير جاهز بعد."
                }
                return GeckoResult.fromValue(AllowOrDeny.DENY)
            }
            override fun onLocationChange(
                session: GeckoSession,
                url: String?,
                perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                hasUserGesture: Boolean,
            ) {
                if (!isLiveTab(tab)) return
                if (tab.restoringUri != null) {
                    if (url.isNullOrBlank() || url == "about:blank") return
                    tab.restoringUri = null
                }
                tab.uri = url.orEmpty()
                persistLibrary()
            }

            override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) {
                tab.canGoBack = canGoBack
            }

            override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) {
                tab.canGoForward = canGoForward
            }

            override fun onLoadError(session: GeckoSession, uri: String?, error: WebRequestError): GeckoResult<String>? {
                if (!isLiveTab(tab)) return null
                tab.loading = false
                tab.secureConnection = false
                val destinationHost = runCatching { uri?.let { Uri.parse(it).host } }.getOrNull()
                tab.errorHost = destinationHost
                tab.errorTitle = when (error.code) {
                    WebRequestError.ERROR_SECURITY_SSL, WebRequestError.ERROR_SECURITY_BAD_CERT,
                    WebRequestError.ERROR_BAD_HSTS_CERT -> "اتصال غير آمن"
                    WebRequestError.ERROR_OFFLINE -> "لا يوجد اتصال"
                    WebRequestError.ERROR_UNKNOWN_HOST -> "الموقع غير موجود"
                    else -> "لم نتمكن من تحميل الصفحة"
                }
                tab.errorMessage = socks5Bridge?.failureMessageFor(destinationHost) ?: when (error.code) {
                    WebRequestError.ERROR_UNKNOWN_HOST -> "تعذّر العثور على هذا الموقع. تحقق من كتابة العنوان."
                    WebRequestError.ERROR_UNKNOWN_PROXY_HOST -> "تعذّر العثور على خادم البروكسي. تحقق من إعداد الاتصال في هذا الملف."
                    WebRequestError.ERROR_PROXY_CONNECTION_REFUSED -> "رفض خادم البروكسي الاتصال. تحقق من بيانات البروكسي أو اختر اتصالًا آخر."
                    WebRequestError.ERROR_CONNECTION_REFUSED -> "رفض الموقع الاتصال. قد يكون متوقفًا مؤقتًا؛ حاول لاحقًا."
                    WebRequestError.ERROR_NET_TIMEOUT -> "انتهت مهلة الاتصال. حاول مجددًا أو افحص البروكسي."
                    WebRequestError.ERROR_OFFLINE -> "يبدو أن الجهاز غير متصل بالإنترنت. تحقق من الاتصال ثم أعد المحاولة."
                    WebRequestError.ERROR_NET_INTERRUPT, WebRequestError.ERROR_NET_RESET ->
                        "انقطع الاتصال أثناء التحميل. تحقق من الشبكة أو البروكسي ثم أعد المحاولة."
                    WebRequestError.ERROR_REDIRECT_LOOP -> "أعاد الموقع التوجيه مرات كثيرة ولم نتمكن من فتحه."
                    WebRequestError.ERROR_MALFORMED_URI, WebRequestError.ERROR_UNKNOWN_PROTOCOL ->
                        "هذا العنوان غير صالح أو نوع الرابط غير مدعوم."
                    WebRequestError.ERROR_UNSAFE_CONTENT_TYPE -> "حجبنا هذا المحتوى لأنه غير آمن للعرض."
                    WebRequestError.ERROR_SECURITY_SSL, WebRequestError.ERROR_SECURITY_BAD_CERT,
                    WebRequestError.ERROR_BAD_HSTS_CERT -> "تعذّر التحقق من شهادة أمان الموقع. لم نفتح الصفحة لحمايتك."
                    else -> "تعذّر تحميل الصفحة. تحقق من الإنترنت والبروكسي ثم أعد المحاولة."
                }
                return null
            }

            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                if (!isLiveTab(tab) || !connectionReady) return null
                val safeUri = uri.ifBlank { "about:blank" }
                if (!BrowserPolicy.allowsNavigation(safeUri)) return null
                // Gecko opens and loads this session itself. Returning an open session
                // throws AssertionError in GeckoSession and terminates the app.
                val popupTab = createTab(tab.privateMode, tab.profileId, safeUri, openImmediately = false) ?: return null
                return GeckoResult.fromValue(popupTab.session)
            }
        })
        session.setProgressDelegate(object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) {
                if (!isLiveTab(tab) || tab.restoringUri != null && url == "about:blank") return
                tab.loading = true
                tab.secureConnection = false
                tab.uri = url
                tab.errorMessage = null
                tab.errorTitle = null
                tab.errorHost = null
            }

            override fun onPageStop(session: GeckoSession, success: Boolean) {
                if (!isLiveTab(tab)) return
                tab.loading = false
                if (success) recordVisit(tab.uri, tab.title, tab.privateMode, tab.profileId)
            }

            override fun onSessionStateChange(session: GeckoSession, sessionState: GeckoSession.SessionState) {
                if (!isLiveTab(tab) || tab.restorePending || tab.restoringUri != null) return
                tab.sessionState = sessionState
                if (!tab.privateMode) persistLibrary()
            }

            override fun onSecurityChange(
                session: GeckoSession,
                securityInfo: GeckoSession.ProgressDelegate.SecurityInformation,
            ) {
                if (!isLiveTab(tab)) return
                val loaded = GeckoSession.ProgressDelegate.SecurityInformation.CONTENT_LOADED
                tab.secureConnection = securityInfo.isSecure && !securityInfo.isException &&
                    securityInfo.mixedModeActive != loaded && securityInfo.mixedModePassive != loaded
            }
        })
        session.setPermissionDelegate(object : GeckoSession.PermissionDelegate {
            override fun onContentPermissionRequest(
                session: GeckoSession,
                perm: GeckoSession.PermissionDelegate.ContentPermission,
            ): GeckoResult<Int> = requestPermission(tab, perm)

            override fun onMediaPermissionRequest(
                session: GeckoSession,
                uri: String,
                video: Array<out GeckoSession.PermissionDelegate.MediaSource>?,
                audio: Array<out GeckoSession.PermissionDelegate.MediaSource>?,
                callback: GeckoSession.PermissionDelegate.MediaCallback,
            ) = requestMediaPermission(tab, uri, video, audio, callback)

            override fun onAndroidPermissionsRequest(
                session: GeckoSession,
                permissions: Array<out String>?,
                callback: GeckoSession.PermissionDelegate.Callback,
            ) = requestAndroidPermissions(tab, permissions, callback)
        })
        if (openImmediately) session.open(currentRuntime)
        tabs.add(tab)
        if (openImmediately) {
            if (selectImmediately) selectTab(tab.id) else session.setActive(false)
            if (!restoreLazily && connectionReady && initialUri.isNotBlank() && initialUri != "about:blank") {
                tab.restoringUri = initialUri
                session.loadUri(initialUri)
            }
        } else if (!restoreLazily) {
            tab.uri = initialUri
            selectWhenOpened(tab, openerId = selectedTabId)
        }
        return tab
    }

    /**
     * Gecko opens a popup session only after onNewSession has returned, so it is not open yet here.
     * Wait for it: selecting earlier would open the session ourselves, which Gecko rejects.
     * A user who has switched tabs in the meantime is left where they are.
     */
    private fun selectWhenOpened(tab: BrowserTab, openerId: String?, attemptsLeft: Int = 100) {
        if (tab !in tabs || selectedTabId != openerId) return
        if (tab.session.isOpen) selectTab(tab.id)
        else if (attemptsLeft > 0) {
            mainHandler.postDelayed({ selectWhenOpened(tab, openerId, attemptsLeft - 1) }, 50L)
        }
    }

    fun selectTab(id: String) {
        val next = tabs.firstOrNull { it.id == id && it.profileId == activeProfileId } ?: return
        val old = selectedTab
        if (old?.id != id) old?.cancelPermission?.invoke()
        if (old?.id != id && old?.session?.isOpen == true) old.session.setActive(false)
        selectedTabId = id
        if (!ensureSessionOpen(next)) {
            persistLibrary()
            return
        }
        if (next.session.isOpen) next.session.setActive(true)
        if (next.restorePending && connectionReady) restorePage(next)
        persistLibrary()
    }

    fun onTabViewReady(tab: BrowserTab) {
        if (tab.viewReady && tab.pendingLoadUri == null) return
        if (!isLiveTab(tab)) return
        tab.viewReady = true
        val pending = tab.pendingLoadUri ?: return
        tab.pendingLoadUri = null
        if (connectionReady && ensureSessionOpen(tab)) {
            performLoad(tab, pending)
        }
    }

    private fun restorePage(tab: BrowserTab) {
        tab.restorePending = false
        tab.errorMessage = null
        tab.errorTitle = null
        tab.restoreFrom = tab.sessionState
        loadWhenViewReady(tab, tab.uri)
    }

    private fun performLoad(tab: BrowserTab, target: String) {
        // Gecko reports state with a delay, so a saved one can still end at the blank page.
        // Restoring that under the newer address leaves the tab empty; load the address instead.
        val state = tab.restoreFrom?.takeIf { saved ->
            runCatching { saved[saved.currentIndex].uri == target }.getOrDefault(false)
        }
        tab.restoreFrom = null
        if (state != null) tab.session.restoreState(state) else tab.session.loadUri(target)
    }

    private fun loadWhenViewReady(tab: BrowserTab, target: String) {
        if (!ensureSessionOpen(tab)) return
        tab.restoringUri = target.takeIf { it != "about:blank" }
        if (tab.viewReady || target == "about:blank") {
            tab.pendingLoadUri = null
            performLoad(tab, target)
            return
        }
        // Wait for GeckoView to attach and receive real non-zero layout bounds so CSS
        // Media Queries (device-width/device-height) never evaluate against a 0-height surface.
        tab.pendingLoadUri = target
        mainHandler.postDelayed({
            if (isLiveTab(tab) && tab.pendingLoadUri == target && connectionReady && ensureSessionOpen(tab)) {
                tab.pendingLoadUri = null
                performLoad(tab, target)
            }
        }, 250L)
    }

    fun closeTab(id: String) {
        val index = tabs.indexOfFirst { it.id == id }
        if (index < 0) return
        val closing = tabs[index]
        closing.cancelPermission?.invoke()
        tabs.removeAt(index)
        runCatching { closing.session.close() }
        if (selectedTabId == id) {
            val next = tabs.getOrNull((index - 1).coerceAtLeast(0)) ?: tabs.firstOrNull()
            if (next == null) newTab() else selectTab(next.id)
        }
        persistLibrary()
    }

    fun goToAddress(raw: String) {
        val tab = selectedTab ?: return
        if (!connectionReady) return
        val target = library.address(raw) ?: run {
            tab.errorMessage = "العنوان غير صالح أو نوع الرابط غير مسموح."
            return
        }
        if (!ensureSessionOpen(tab)) return
        if (tab.loading && tab.session.isOpen) tab.session.stop()
        socks5Bridge?.clearFailures()
        tab.errorMessage = null
        tab.uri = target
        tab.restorePending = false
        tab.restoreFrom = null
        loadWhenViewReady(tab, target)
    }

    fun goBack() { selectedTab?.takeIf { it.session.isOpen && it.canGoBack }?.session?.goBack() }
    fun goForward() { selectedTab?.takeIf { it.session.isOpen && it.canGoForward }?.session?.goForward() }
    fun reload() {
        val tab = selectedTab ?: return
        if (!connectionReady) return
        socks5Bridge?.clearFailures()
        val recovering = tab.crashed
        if (!ensureSessionOpen(tab)) return
        tab.errorMessage = null
        if (tab.restorePending) {
            restorePage(tab)
        } else if (recovering) {
            if (BrowserPolicy.allowsNavigation(tab.uri)) tab.session.loadUri(tab.uri)
        } else tab.session.reload()
    }
    fun stop() { selectedTab?.takeIf { it.session.isOpen }?.session?.stop() }
    fun goHome() {
        selectedTab?.let { tab ->
            if (ensureSessionOpen(tab)) {
                tab.session.stop()
                tab.restorePending = false
                tab.restoreFrom = null
                tab.restoringUri = null
                tab.errorMessage = null
                tab.uri = "about:blank"
                tab.title = "تبويب جديد"
                tab.loading = false
                tab.secureConnection = false
                tab.session.loadUri("about:blank")
            }
        }
    }

    fun dismissTransientMessage() { transientMessage = null }
    fun dismissContextMenu() { contextMenu = null }

    /** Open a validated web link in a new tab of the same profile/privacy mode. */
    fun openInNewTab(url: String, privateMode: Boolean = selectedTab?.privateMode ?: false): Boolean {
        if (!connectionReady || !BrowserPolicy.allowsNavigation(url)) return false
        if (tabs.size >= BrowserLibrary.TAB_LIMIT) {
            transientMessage = "الحد الأقصى ${BrowserLibrary.TAB_LIMIT} تبويبًا. أغلق تبويبًا ثم حاول مجددًا."
            return false
        }
        createTab(privateMode, activeProfileId, url) ?: return false
        persistLibrary()
        return true
    }

    fun navigateSelected(url: String) {
        if (BrowserPolicy.allowsNavigation(url)) goToAddress(url)
    }

    // ---- Find in page -----------------------------------------------------
    fun findInPage(query: String, backwards: Boolean, onResult: (current: Int, total: Int, found: Boolean) -> Unit) {
        val tab = selectedTab ?: return
        if (!tab.session.isOpen || query.isEmpty()) {
            onResult(0, 0, false)
            return
        }
        val finder = tab.session.finder
        finder.setDisplayFlags(GeckoSession.FINDER_DISPLAY_HIGHLIGHT_ALL)
        val flags = if (backwards) GeckoSession.FINDER_FIND_BACKWARDS else 0
        finder.find(query, flags).accept({ result ->
            activity.runOnUiThread {
                if (result == null) onResult(0, 0, false)
                else onResult(result.current, result.total, result.found)
            }
        }, {
            activity.runOnUiThread { onResult(0, 0, false) }
        })
    }

    fun clearFind() {
        selectedTab?.takeIf { it.session.isOpen }?.session?.finder?.clear()
    }

    // ---- Desktop mode -----------------------------------------------------
    private fun applyDesktopUserAgent(session: GeckoSession, desktop: Boolean) {
        if (activeNoIsolation) {
            // Real phone UA in mobile mode; Gecko's own desktop UA in desktop
            // mode (setUserAgentMode already applied by the caller).
            session.settings.setUserAgentOverride(null)
            return
        }
        val identity = activeIdentity ?: return
        session.settings.setUserAgentOverride(
            if (desktop) BrowserIdentity.desktopUserAgent(identity) else identity.userAgent,
        )
    }

    fun toggleDesktopMode() {
        val tab = selectedTab ?: return
        tab.desktopMode = !tab.desktopMode
        tab.session.settings.setUserAgentMode(
            if (tab.desktopMode) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP
            else GeckoSessionSettings.USER_AGENT_MODE_MOBILE,
        )
        tab.session.settings.setViewportMode(
            if (tab.desktopMode) GeckoSessionSettings.VIEWPORT_MODE_DESKTOP
            else GeckoSessionSettings.VIEWPORT_MODE_MOBILE,
        )
        applyDesktopUserAgent(tab.session, tab.desktopMode)
        // Persist as this profile's default for new tabs; other open tabs keep theirs.
        library = library.copy(desktopMode = tab.desktopMode)
        persistLibrary(immediate = true)
        transientMessage = if (tab.desktopMode) "وضع سطح المكتب مفعّل لهذا التبويب" else "وضع الهاتف مفعّل لهذا التبويب"
        if (connectionReady && tab.session.isOpen && BrowserPolicy.allowsNavigation(tab.uri) &&
            tab.uri != "about:blank"
        ) tab.session.reload()
    }

    // ---- Downloads --------------------------------------------------------
    private fun promptDownload(tab: BrowserTab, response: WebResponse) {
        val body = response.body
        if (body == null || !BrowserPolicy.allowsNavigation(response.uri)) {
            runCatching { body?.close() }
            transientMessage = "تعذّر تنزيل هذا الملف."
            return
        }
        val headers = response.headers.entries.associate { it.key.lowercase() to it.value }
        val mimeType = headers["content-type"]?.substringBefore(';')?.trim().orEmpty()
        val fileName = BrowserPolicy.downloadFileName(response.uri, headers["content-disposition"], mimeType)
        val totalBytes = headers["content-length"]?.toLongOrNull()?.takeIf { it >= 0 } ?: -1L
        // The response stream stalls while the user decides; extend its budget.
        runCatching { response.setReadTimeoutMillis(180_000L) }
        val sizeLabel = if (totalBytes >= 0) "\nالحجم: ${formatBytes(totalBytes)}" else ""
        var decided = false
        val dialog = android.app.AlertDialog.Builder(activity)
            .setTitle("تنزيل الملف؟")
            .setMessage("$fileName$sizeLabel\nسيُحفظ في مجلد التنزيلات على الجهاز.")
            .setPositiveButton("تنزيل") { _, _ ->
                decided = true
                startDownload(tab, response, fileName, mimeType, totalBytes)
            }
            .setNegativeButton("إلغاء") { _, _ ->
                decided = true
                runCatching { body.close() }
            }
            .setOnDismissListener { if (!decided) runCatching { body.close() } }
            .create()
        dialog.show()
    }

    private fun startDownload(
        tab: BrowserTab,
        response: WebResponse,
        fileName: String,
        mimeType: String,
        totalBytes: Long,
    ) {
        val id = UUID.randomUUID().toString()
        activeDownloads.add(ActiveDownload(id, fileName, 0L, totalBytes))
        transientMessage = "بدأ تنزيل $fileName"
        val privateMode = tab.privateMode
        val sourceUrl = response.uri
        downloadWriter.execute {
            var storedUri: String? = null
            var received = 0L
            var lastPostedBytes = 0L
            val result = runCatching {
                val output = openDownloadOutput(fileName, mimeType).also { storedUri = it.first }.second
                val body = response.body ?: throw IllegalStateException("empty download response body")
                body.use { input ->
                    output.use { out ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            out.write(buffer, 0, count)
                            received += count
                            if (received - lastPostedBytes < 256 * 1024) continue
                            lastPostedBytes = received
                            val snapshot = received
                            mainHandler.post {
                                val index = activeDownloads.indexOfFirst { it.id == id }
                                if (index >= 0) {
                                    activeDownloads[index] = activeDownloads[index].copy(receivedBytes = snapshot)
                                }
                            }
                        }
                    }
                }
                check(storedUri != null) { "no destination" }
            }
            mainHandler.post {
                activeDownloads.removeAll { it.id == id }
                if (result.isSuccess && storedUri != null) {
                    finishDownloadDestination(storedUri!!)
                    if (!privateMode) {
                        library = library.addDownload(
                            BrowserDownload(fileName, storedUri!!, sourceUrl, mimeType, received, System.currentTimeMillis()),
                        )
                        persistLibrary(immediate = true)
                    }
                    transientMessage = "اكتمل تنزيل $fileName"
                } else {
                    storedUri?.let { uri -> downloadWriter.execute { deleteStoredDownload(uri) } }
                    transientMessage = "تعذّر إكمال تنزيل $fileName. تحقق من الاتصال والمساحة."
                }
            }
        }
    }

    /** Returns the stored URI/path plus a stream; MediaStore on API 29+, app downloads dir before. */
    private fun openDownloadOutput(fileName: String, mimeType: String): Pair<String, java.io.OutputStream> {
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            val values = android.content.ContentValues().apply {
                put(android.provider.MediaStore.Downloads.DISPLAY_NAME, fileName)
                if (mimeType.isNotBlank()) put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeType)
                put(android.provider.MediaStore.Downloads.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS)
                put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = activity.contentResolver.insert(
                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values,
            ) ?: error("MediaStore insert failed")
            val stream = activity.contentResolver.openOutputStream(uri) ?: error("MediaStore open failed")
            return uri.toString() to stream
        }
        val directory = activity.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS)
            ?: activity.filesDir
        directory.mkdirs()
        var candidate = File(directory, fileName)
        var suffix = 1
        while (candidate.exists()) {
            val dot = fileName.lastIndexOf('.')
            candidate = File(
                directory,
                if (dot > 0) fileName.take(dot) + " ($suffix)" + fileName.substring(dot) else "$fileName ($suffix)",
            )
            suffix++
        }
        return candidate.absolutePath to java.io.FileOutputStream(candidate)
    }

    private fun finishDownloadDestination(storedUri: String) {
        if (android.os.Build.VERSION.SDK_INT < 29 || !storedUri.startsWith("content://")) return
        runCatching {
            activity.contentResolver.update(
                Uri.parse(storedUri),
                android.content.ContentValues().apply {
                    put(android.provider.MediaStore.Downloads.IS_PENDING, 0)
                },
                null, null,
            )
        }
    }

    private fun deleteStoredDownload(storedUri: String) {
        runCatching {
            if (storedUri.startsWith("content://")) {
                activity.contentResolver.delete(Uri.parse(storedUri), null, null)
            } else {
                File(storedUri).delete()
            }
        }
    }

    fun deleteDownload(download: BrowserDownload) {
        library = library.removeDownload(download.uri)
        persistLibrary(immediate = true)
        downloadWriter.execute { deleteStoredDownload(download.uri) }
        transientMessage = "حُذف ${download.name}"
    }

    fun formatBytes(bytes: Long): String = when {
        bytes < 1024 -> "$bytes بايت"
        bytes < 1024 * 1024 -> "${bytes / 1024} كيلوبايت"
        bytes < 1024L * 1024 * 1024 -> "%.1f ميغابايت".format(bytes / (1024.0 * 1024.0))
        else -> "%.2f غيغابايت".format(bytes / (1024.0 * 1024.0 * 1024.0))
    }

    fun addBookmark(): Boolean {
        val tab = selectedTab ?: return false
        if (!BrowserLibrary.safePage(tab.uri)) return false
        if (library.bookmarks.size >= BrowserLibrary.BOOKMARK_LIMIT && library.bookmarks.none { it.url == tab.uri }) {
            storageError = "وصلت إلى حد 500 صفحة محفوظة. احذف صفحة قبل إضافة المزيد."
            return false
        }
        // Explicit saving is allowed from private tabs; automatic private history/session is not.
        library = library.bookmark(tab.uri, tab.title, System.currentTimeMillis())
        persistLibrary(immediate = true)
        return true
    }

    fun bookmarks(): List<String> = library.bookmarks.map { it.url }

    fun removeBookmark(uri: String) {
        library = library.copy(bookmarks = library.bookmarks.filterNot { it.url == uri })
        persistLibrary(immediate = true)
    }

    fun history(): List<String> = library.history.map { it.url }

    fun clearHistory() {
        library = library.copy(history = emptyList())
        tabs.forEach { it.sessionState = null }
        persistLibrary(immediate = true)
    }

    fun removeHistory(uri: String) {
        library = library.copy(history = library.history.filterNot { it.url == uri })
        persistLibrary(immediate = true)
    }

    private fun recordVisit(uri: String, title: String, privateMode: Boolean, profileId: String) {
        if (privateMode || profileId != activeProfileId) return
        library = library.visit(uri, title, System.currentTimeMillis())
        persistLibrary()
    }

    fun updatePreferences(theme: String = library.theme, engine: String = library.searchEngine,
                          restore: Boolean = library.restoreTabs, history: Boolean = library.rememberHistory) {
        library = library.copy(
            theme = theme.takeIf { it in BrowserLibrary.themes } ?: library.theme,
            searchEngine = engine.takeIf { it in BrowserLibrary.engines } ?: library.searchEngine,
            restoreTabs = restore, rememberHistory = history,
        )
        persistLibrary(immediate = true)
    }

    fun dismissStorageError() { storageError = null }

    fun restoreLibraryPage(page: BrowserPage, bookmark: Boolean) {
        library = if (bookmark) library.copy(bookmarks =
            (library.bookmarks.filterNot { it.url == page.url } + page).sortedByDescending { it.time }.take(BrowserLibrary.BOOKMARK_LIMIT))
        else library.copy(history =
            (library.history.filterNot { it.url == page.url } + page).sortedByDescending { it.time }.take(BrowserLibrary.HISTORY_LIMIT))
        persistLibrary(immediate = true)
    }

    fun openProfileManager(syncToCloud: Boolean = true) {
        persistLibrary(immediate = true)
        val intent = Intent(activity, BrowserHomeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (syncToCloud && activeProfileId.isNotBlank()) {
            intent.putExtra(EXTRA_SYNC_PROFILE_ID, activeProfileId)
        }
        activity.startActivity(intent)
        activity.finish()
    }

    private fun restoreOpenTabs() {
        val saved = library
        suppressPersistence = true
        val states = tabStateStore?.load().orEmpty().toMutableList()
        try {
            if (saved.restoreTabs) saved.tabs.forEach { entry ->
                createTab(false, activeProfileId, entry.url, openImmediately = false, selectImmediately = false, restoreLazily = true)
                    ?.let { tab ->
                        tab.title = entry.title.ifBlank { "تبويب جديد" }
                        val match = states.indexOfFirst { it.url == entry.url }
                        if (match >= 0) {
                            val raw = states.removeAt(match).state
                            tab.sessionState = runCatching { GeckoSession.SessionState.fromString(raw) }.getOrNull()
                        }
                    }
            }
            if (tabs.isEmpty()) newTab()
            else selectTab(tabs[saved.selectedTab.coerceIn(0, tabs.lastIndex)].id)
        } finally { suppressPersistence = false }
        persistLibrary()
    }

    private fun persistLibrary(immediate: Boolean = false) {
        if (!privacyReady || suppressPersistence || storageWriter.isShutdown) return
        val store = libraryStore ?: return
        persistTask?.let { mainHandler.removeCallbacks(it) }
        val save = Runnable {
            val snapshot = library.captureSession(tabs.map {
                BrowserLiveTab(it.id, it.uri, it.title, it.privateMode)
            }, selectedTabId)
            library = snapshot
            val tabStore = tabStateStore
            val tabStates = if (!snapshot.restoreTabs) emptyList() else tabs.filter { !it.privateMode }
                .mapNotNull { tab -> tab.sessionState?.let { SavedTabState(tab.uri, it.toString()) } }
            storageWriter.execute {
                runCatching { tabStore?.save(tabStates) }
                runCatching {
                    store.save(snapshot)
                    // Legacy data is removed only after a successful atomic migration/save.
                    preferences.edit().remove("history_$activeProfileId").remove("bookmarks_$activeProfileId").commit()
                }.onFailure {
                    mainHandler.post { storageError = "تعذّر حفظ آخر التغييرات على الجهاز. تحقق من المساحة المتاحة؛ لم نؤكد حفظها." }
                }
            }
        }
        persistTask = save
        if (immediate) save.run() else mainHandler.postDelayed(save, 350L)
    }

    fun clearBrowsingData(includeBookmarks: Boolean = false) {
        val storage = runtime?.storageController ?: return
        persistTask?.let { mainHandler.removeCallbacks(it) }
        suppressPersistence = true
        closeSessions()
        tabStateStore?.let { store -> storageWriter.execute { runCatching { store.save(emptyList()) } } }
        val contextId = activeProfileId
        connectionReady = false
        // This runtime has its own disk profile; ALL cannot touch another profile.
        storage.clearData(StorageController.ClearFlags.ALL).accept({
            if (!activity.isFinishing && !activity.isDestroyed) {
                preferences.edit().remove("history_$contextId").remove("bookmarks_$contextId").commit()
                library = library.copy(history = emptyList(), tabs = emptyList(),
                    bookmarks = if (includeBookmarks) emptyList() else library.bookmarks)
                suppressPersistence = false
                connectionReady = launchConfig?.connectionReady == true
                newTab()
                persistLibrary(immediate = true)
            }
        }, {
            configError = "تعذّر تأكيد مسح البيانات. أغلق الملف وحاول من لوحة المتصفح."
        })
    }

    private fun profileStorageKey(name: String): String = "${name}_${activeProfileId}"

    fun shutdown() {
        persistLibrary(immediate = true)
        suppressPersistence = true
        mainHandler.removeCallbacksAndMessages(null)
        privacyReady = false
        privacyStartupFailed = true
        closeSessions()
        runCatching { runtime?.shutdown() }
        runtime = null
        socks5Bridge?.close()
        socks5Bridge = null
        androidPermissionCallback?.reject()
        androidPermissionCallback = null
        downloadWriter.shutdownNow()
        storageWriter.shutdown()
        runCatching { storageWriter.awaitTermination(2, TimeUnit.SECONDS) }
        preferences.edit().commit()
    }

    fun attach(activity: BrowserActivity) { this.activity = activity }

    fun setActive(active: Boolean) {
        if (!active) tabs.forEach { it.cancelPermission?.invoke() }
        foreground = active
        selectedTab?.takeIf { it.session.isOpen }?.session?.setActive(active)
        // A tab reclaimed while we were in the background comes back on return.
        if (active) selectedTab?.takeIf { it.restorePending && it.crashed && it.errorMessage == null }
            ?.let { selectTab(it.id) }
        if (!active) persistLibrary(immediate = true)
    }

    private fun isLiveTab(tab: BrowserTab): Boolean =
        privacyReady && tab.profileId == activeProfileId && tabs.any { it === tab }

    private fun markCrashed(tab: BrowserTab, killed: Boolean = false) {
        if (!isLiveTab(tab)) return
        tab.restorePending = tab.uri != "about:blank" && BrowserPolicy.allowsNavigation(tab.uri)
        tab.restoringUri = tab.uri.takeIf { tab.restorePending }
        tab.cancelPermission?.invoke()
        tab.crashed = true
        tab.viewReady = false
        tab.pendingLoadUri = null
        tab.secureConnection = false
        tab.viewGeneration++
        tab.loading = false
        tab.errorMessage = if (killed) null else "توقّف محرك هذا التبويب. اضغط إعادة المحاولة لاستعادته، أو حدّث تطبيق Priva إذا تكررت المشكلة."
        if (killed && foreground && tab.id == selectedTabId) mainHandler.post { selectTab(tab.id) }
    }

    private fun ensureSessionOpen(tab: BrowserTab): Boolean = runCatching {
        if (!tab.session.isOpen) {
            tab.session.open(checkNotNull(runtime))
            tab.crashed = false
            tab.viewReady = false
            tab.viewGeneration++
            tab.session.setActive(tab.id == selectedTabId)
        }
        true
    }.getOrElse {
        markCrashed(tab)
        false
    }

    @androidx.annotation.OptIn(markerClass = [org.mozilla.geckoview.ExperimentalGeckoViewApi::class])
    private fun requestPermission(
        tab: BrowserTab,
        permission: GeckoSession.PermissionDelegate.ContentPermission,
    ): GeckoResult<Int> {
        val deny = GeckoSession.PermissionDelegate.ContentPermission.VALUE_DENY
        val allow = GeckoSession.PermissionDelegate.ContentPermission.VALUE_ALLOW
        if (!isLiveTab(tab) || !connectionReady || tab.id != selectedTabId ||
            activity.isFinishing || activity.isDestroyed
        ) return GeckoResult.fromValue(deny)
        when (permission.permission) {
            GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE ->
                return GeckoResult.fromValue(allow)
            GeckoSession.PermissionDelegate.PERMISSION_GEOLOCATION -> {
                // Real device position is never exposed: profile.js supplies the
                // profile location (or a standard denial) inside the page. A
                // native grant here could only leak the true position.
                transientMessage = "الموقع الحقيقي للجهاز محمي؛ تُستخدم إحداثيات هذا الملف فقط."
                return GeckoResult.fromValue(deny)
            }
        }
        val host = Uri.parse(permission.uri).host.orEmpty().take(150)
        if (host.isBlank()) return GeckoResult.fromValue(deny)
        val thirdPartyHost = permission.thirdPartyOrigin?.let { Uri.parse(it).host }.orEmpty().take(150)
        val (title, message) = when (permission.permission) {
            GeckoSession.PermissionDelegate.PERMISSION_STORAGE_ACCESS ->
                "السماح بالتخزين لهذا الموقع؟" to
                    if (thirdPartyHost.isNotBlank()) "$host يطلب وصول $thirdPartyHost إلى كوكيز تسجيل الدخول داخل هذا الملف فقط."
                    else "$host يطلب الوصول إلى بياناته المحفوظة داخل هذا الملف."
            GeckoSession.PermissionDelegate.PERMISSION_PERSISTENT_STORAGE ->
                "الاحتفاظ ببيانات هذا الموقع؟" to "$host يطلب الاحتفاظ ببياناته على الجهاز داخل هذا الملف."
            GeckoSession.PermissionDelegate.PERMISSION_DESKTOP_NOTIFICATION ->
                "السماح بالإشعارات؟" to "$host يريد إرسال إشعارات إليك من هذا الملف."
            GeckoSession.PermissionDelegate.PERMISSION_XR ->
                "السماح بالواقع الممتد؟" to "$host يطلب استخدام أجهزة الواقع الافتراضي/المعزز."
            GeckoSession.PermissionDelegate.PERMISSION_MEDIA_KEY_SYSTEM_ACCESS ->
                "السماح بتشغيل المحتوى المحمي؟" to "$host يطلب الوصول إلى نظام حماية الوسائط لتشغيل محتوى محمي."
            else -> return GeckoResult.fromValue(deny)
        }
        rememberedPermission(tab, permission.permission, host)?.let { remembered ->
            return GeckoResult.fromValue(if (remembered) allow else deny)
        }
        val result = GeckoResult<Int>()
        var completed = false
        val originAtPrompt = tab.uri
        fun complete(value: Int) {
            if (!completed) {
                completed = true
                tab.cancelPermission = null
                result.complete(value)
            }
        }
        permission.notifyShown()
        showPermissionPrompt(tab, title, message) { granted, remember ->
            val stillValid = isLiveTab(tab) && tab.id == selectedTabId &&
                tab.uri == originAtPrompt && connectionReady
            if (remember && stillValid) rememberPermission(tab, permission.permission, host, granted)
            if (granted && stillValid &&
                permission.permission == GeckoSession.PermissionDelegate.PERMISSION_DESKTOP_NOTIFICATION
            ) requestNotificationAndroidPermission()
            complete(if (granted && stillValid) allow else deny)
        }
        val dismissPrompt = tab.cancelPermission
        tab.cancelPermission = { dismissPrompt?.invoke(); complete(deny) }
        return result
    }

    private fun requestMediaPermission(
        tab: BrowserTab,
        uri: String,
        video: Array<out GeckoSession.PermissionDelegate.MediaSource>?,
        audio: Array<out GeckoSession.PermissionDelegate.MediaSource>?,
        callback: GeckoSession.PermissionDelegate.MediaCallback,
    ) {
        if (!isLiveTab(tab) || !connectionReady || tab.id != selectedTabId ||
            activity.isFinishing || activity.isDestroyed ||
            (video.isNullOrEmpty() && audio.isNullOrEmpty())
        ) {
            callback.reject()
            return
        }
        val host = Uri.parse(uri).host.orEmpty().take(150)
        if (host.isBlank()) {
            callback.reject()
            return
        }
        val wantsCamera = !video.isNullOrEmpty()
        val wantsMic = !audio.isNullOrEmpty()
        val kind = when {
            wantsCamera && wantsMic -> "الكاميرا والميكروفون"
            wantsCamera -> "الكاميرا"
            else -> "الميكروفون"
        }
        val permissionKey = 1000 + (if (wantsCamera) 1 else 0) + (if (wantsMic) 2 else 0)
        rememberedPermission(tab, permissionKey, host)?.let { remembered ->
            if (remembered) callback.grant(video?.firstOrNull(), audio?.firstOrNull()) else callback.reject()
            return
        }
        var completed = false
        val originAtPrompt = tab.uri
        fun finish(granted: Boolean) {
            if (completed) return
            completed = true
            tab.cancelPermission = null
            val stillValid = isLiveTab(tab) && tab.id == selectedTabId &&
                tab.uri == originAtPrompt && connectionReady
            if (granted && stillValid) callback.grant(video?.firstOrNull(), audio?.firstOrNull())
            else callback.reject()
        }
        showPermissionPrompt(
            tab,
            "السماح باستخدام $kind؟",
            "$host يطلب استخدام $kind. لن يُسمح له إلا داخل هذا الملف، ويمكنك إيقافه بإغلاق التبويب.",
        ) { granted, remember ->
            if (remember && isLiveTab(tab) && tab.uri == originAtPrompt) {
                rememberPermission(tab, permissionKey, host, granted)
            }
            finish(granted)
        }
        val dismissPrompt = tab.cancelPermission
        tab.cancelPermission = { dismissPrompt?.invoke(); finish(false) }
    }

    /** Arabic prompt with an optional remember-choice; private tabs never remember. */
    private fun showPermissionPrompt(
        tab: BrowserTab,
        title: String,
        message: String,
        onDecision: (granted: Boolean, remember: Boolean) -> Unit,
    ) {
        tab.cancelPermission?.invoke()
        val rememberBox = android.widget.CheckBox(activity).apply {
            text = "تذكّر اختياري لهذا الموقع في هذا الملف"
            isChecked = false
            visibility = if (tab.privateMode) android.view.View.GONE else android.view.View.VISIBLE
        }
        var decided = false
        fun decide(granted: Boolean) {
            if (decided) return
            decided = true
            tab.cancelPermission = null
            onDecision(granted, rememberBox.isChecked && !tab.privateMode)
        }
        val dialog = android.app.AlertDialog.Builder(activity)
            .setTitle(title)
            .setMessage(message)
            .setView(rememberBox)
            .setPositiveButton("السماح") { _, _ -> decide(true) }
            .setNegativeButton("رفض") { _, _ -> decide(false) }
            .setOnDismissListener { decide(false) }
            .create()
        tab.cancelPermission = { dialog.dismiss(); decide(false) }
        dialog.show()
    }

    private fun permissionPreferenceKey(permission: Int, host: String): String =
        "perm_${permission}_${BrowserPolicy.profileKey(host.lowercase())}"

    private fun rememberedPermission(tab: BrowserTab, permission: Int, host: String): Boolean? {
        if (tab.privateMode) return null
        val key = permissionPreferenceKey(permission, host)
        return if (preferences.contains(key)) preferences.getBoolean(key, false) else null
    }

    private fun rememberPermission(tab: BrowserTab, permission: Int, host: String, granted: Boolean) {
        if (tab.privateMode) return
        preferences.edit().putBoolean(permissionPreferenceKey(permission, host), granted).apply()
    }

    private fun requestAndroidPermissions(
        tab: BrowserTab,
        permissions: Array<out String>?,
        callback: GeckoSession.PermissionDelegate.Callback,
    ) {
        val requested = permissions?.filter { it.isNotBlank() }?.distinct().orEmpty()
        if (!isLiveTab(tab) || requested.isEmpty() || activity.isFinishing || activity.isDestroyed) {
            callback.reject()
            return
        }
        val missing = requested.filter {
            androidx.core.content.ContextCompat.checkSelfPermission(activity, it) !=
                android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            callback.grant()
            return
        }
        androidPermissionCallback?.reject()
        androidPermissionCallback = callback
        activity.requestPermissions(missing.toTypedArray(), ANDROID_PERMISSION_REQUEST)
    }

    fun onAndroidPermissionsResult(requestCode: Int, grantResults: IntArray) {
        if (requestCode != ANDROID_PERMISSION_REQUEST) return
        val callback = androidPermissionCallback ?: return
        androidPermissionCallback = null
        if (grantResults.isNotEmpty() &&
            grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
        ) callback.grant() else callback.reject()
    }

    private fun requestNotificationAndroidPermission() {
        if (android.os.Build.VERSION.SDK_INT < 33) return
        val permission = "android.permission.POST_NOTIFICATIONS"
        if (androidx.core.content.ContextCompat.checkSelfPermission(activity, permission) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            activity.requestPermissions(arrayOf(permission), ANDROID_PERMISSION_REQUEST + 1)
        }
    }

    private fun webNotificationId(notification: org.mozilla.geckoview.WebNotification): Int =
        (notification.source.orEmpty() + "|" + notification.tag).hashCode()

    private fun showWebNotification(notification: org.mozilla.geckoview.WebNotification) {
        // GeckoView 145+: the embedder must report the outcome back to Gecko,
        // show() once the system notification is posted, dismiss() on failure.
        // Skipping this leaves the page's Notification onshow/onclose broken.
        val manager = activity.getSystemService(android.app.NotificationManager::class.java)
        if (manager == null) {
            runCatching { notification.dismiss() }
            return
        }
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            androidx.core.content.ContextCompat.checkSelfPermission(
                activity, "android.permission.POST_NOTIFICATIONS",
            ) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            // Posting would be silently dropped by Android; tell Gecko instead.
            runCatching { notification.dismiss() }
            return
        }
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(
                android.app.NotificationChannel(
                    "kun_web", "إشعارات المواقع", android.app.NotificationManager.IMPORTANCE_DEFAULT,
                ),
            )
        }
        val built = androidx.core.app.NotificationCompat.Builder(activity, "kun_web")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(notification.title?.take(120).orEmpty().ifBlank { "إشعار موقع" })
            .setContentText(notification.text?.take(240).orEmpty())
            .setSubText(notification.source?.let { runCatching { Uri.parse(it).host }.getOrNull() })
            .setAutoCancel(true)
            .build()
        val posted = runCatching {
            manager.notify(webNotificationId(notification), built)
        }.isSuccess
        runCatching { if (posted) notification.show() else notification.dismiss() }
    }

    private fun profileDirectory(profileId: String): File =
        File(activity.noBackupFilesDir, "browser-profiles/${BrowserPolicy.profileKey(profileId)}").apply {
            check(isDirectory || mkdirs()) { "تعذّر إنشاء تخزين الملف المعزول." }
        }

    private fun configureProfileEnvironment(session: GeckoSession) {
        val config = launchConfig ?: return
        session.setPromptDelegate(object : GeckoSession.PromptDelegate {
            override fun onAuthPrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.AuthPrompt,
            ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse>? {
                if (!isLiveTab(tabs.firstOrNull { it.session === session } ?: return null)) return null
                val flags = prompt.authOptions.flags
                val isProxyPrompt = flags and GeckoSession.PromptDelegate.AuthPrompt.AuthOptions.Flags.PROXY != 0
                if (!isProxyPrompt || config.mode != "profile" || config.proxyUsername.isBlank() && config.proxyPassword.isBlank()) return null
                if (flags and GeckoSession.PromptDelegate.AuthPrompt.AuthOptions.Flags.PREVIOUS_FAILED != 0) {
                    return GeckoResult.fromValue(prompt.dismiss())
                }
                val response = if (flags and GeckoSession.PromptDelegate.AuthPrompt.AuthOptions.Flags.ONLY_PASSWORD != 0) {
                    prompt.confirm(config.proxyPassword)
                } else {
                    prompt.confirm(config.proxyUsername, config.proxyPassword)
                }
                return GeckoResult.fromValue(response)
            }

            // Returning null dismisses the prompt: background or stale tabs never open dialogs.
            override fun onChoicePrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.ChoicePrompt) =
                pagePrompt(session) { tab -> BrowserPrompts.choice(activity, prompt, tab.onPromptCancel) }

            override fun onAlertPrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.AlertPrompt) =
                pagePrompt(session) { tab -> BrowserPrompts.alert(activity, prompt, tab.onPromptCancel) }

            override fun onButtonPrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.ButtonPrompt) =
                pagePrompt(session) { tab -> BrowserPrompts.confirm(activity, prompt, tab.onPromptCancel) }

            override fun onTextPrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.TextPrompt) =
                pagePrompt(session) { tab -> BrowserPrompts.text(activity, prompt, tab.onPromptCancel) }

            override fun onDateTimePrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.DateTimePrompt) =
                pagePrompt(session) { tab -> BrowserPrompts.dateTime(activity, prompt, tab.onPromptCancel) }

            override fun onColorPrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.ColorPrompt) =
                pagePrompt(session) { tab -> BrowserPrompts.color(activity, prompt, tab.onPromptCancel) }

            // The system picker backgrounds the browser, so it is not tied to onStop cancellation.
            override fun onFilePrompt(session: GeckoSession, prompt: GeckoSession.PromptDelegate.FilePrompt) =
                pagePrompt(session) { BrowserPrompts.file(activity, prompt) }
        })
    }

    private fun pagePrompt(
        session: GeckoSession,
        show: (BrowserTab) -> GeckoResult<GeckoSession.PromptDelegate.PromptResponse>,
    ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse>? {
        val tab = tabs.firstOrNull { it.session === session } ?: return null
        if (!isLiveTab(tab) || tab.id != selectedTabId || activity.isFinishing) return null
        tab.cancelPermission?.invoke()
        return show(tab)
    }

    // Incoming extension messages are JSONObjects, but JNI callback replies must
    // be GeckoBundle (or primitives). Returning JSONObject strands the JS promise.
    private fun privacyReply(payload: org.json.JSONObject): GeckoResult<Any> =
        GeckoResult.fromValue(org.mozilla.gecko.util.GeckoBundle.fromJSONObject(payload))

    private fun initializePrivacyEnvironment(config: BrowserLaunchConfig) {
        val currentRuntime = checkNotNull(runtime)
        privacyReady = false
        privacyStartupFailed = false
        var startupStage = "install"
        fun stage(value: String) {
            startupStage = value
            android.util.Log.i("KunPrivacy", "startup:$value")
        }
        fun failed() {
            if (privacyReady) return
            privacyStartupFailed = true
            connectionReady = false
            android.util.Log.w("KunPrivacy", "startup-failed:$startupStage")
            configError = "تعذّر تفعيل حماية خصوصية الملف. أعد فتح الملف؛ لم يُسمح بالتصفح دون الحماية. [$startupStage]"
        }
        privacyStartupTimeout = Runnable { failed() }.also { mainHandler.postDelayed(it, 15_000L) }
        val delegate = object : WebExtension.MessageDelegate {
            override fun onMessage(
                nativeApp: String,
                message: Any,
                sender: WebExtension.MessageSender,
            ): GeckoResult<Any>? {
                // Profile configuration/acknowledgments belong to the extension's
                // background only, never a document-bound content-script sender.
                if (nativeApp != "kun.browser" || sender.session != null) return null
                return when ((message as? org.json.JSONObject)?.optString("action")) {
                    "profile-environment" -> {
                        stage("registration")
                        val id = activeIdentity
                        val fp = config.parsedFingerprint()
                        val noIsolation = fp?.highProtectionNoIsolation == true
                        // Network type is a connection/protection choice, not a
                        // device surface: the user's chosen type applies in
                        // no-isolation mode exactly as in isolation mode.
                        val resolvedNet = fp?.normalizedNetworkType
                            ?: if (config.mode == "direct") "auto" else "cellular"
                        privacyReply(
                            org.json.JSONObject()
                                // Content-script protocol is independent of persisted identity migrations.
                                .put("version", 1)
                                .put("locationEnabled", config.mode in setOf("profile", "direct"))
                                .put("locationMode", config.locationMode)
                                .put("latitude", config.latitude.toDoubleOrNull() ?: org.json.JSONObject.NULL)
                                .put("longitude", config.longitude.toDoubleOrNull() ?: org.json.JSONObject.NULL)
                                // Only values profile.js actually consumes; GPU strings are
                                // native prefs and unused seeds never enter the page realm.
                                // Zero seeds install no noise hooks at all, so
                                // canvas/WebGL/audio read back the real phone.
                                .put("canvasNoiseSeed", if (noIsolation) 0 else id?.canvasNoiseSeed ?: 0)
                                .put("webglNoiseSeed", if (noIsolation) 0 else id?.webglNoiseSeed ?: 0)
                                .put("audioNoiseSeed", if (noIsolation) 0 else id?.audioNoiseSeed ?: 0)
                                .put("networkType", resolvedNet)
                                // Per-profile seed for plausible connection
                                // speed values; kept even in no-isolation
                                // mode where the noise seeds above are zero.
                                .put("networkSeed", id?.canvasNoiseSeed ?: 0)
                                .put(
                                    "webrtcPublicIp",
                                    if (config.mode != "direct" && fp?.normalizedWebrtcMode == "public") config.detectedIp else "",
                                ),
                        )
                    }
                    "privacy-startup-error" -> {
                        val payload = message as org.json.JSONObject
                        val source = payload.optString("stage").takeIf { it in setOf("registration", "acknowledgment") } ?: "registration"
                        val reason = payload.optString("reason").takeIf { it in setOf("Error", "TypeError", "ReferenceError", "NotSupportedError") } ?: "Error"
                        stage("$source:$reason")
                        privacyReply(org.json.JSONObject().put("received", true))
                    }
                    "privacy-ready" -> {
                        // Background sends this only after dynamic document_start registration.
                        activity.runOnUiThread {
                            if (!privacyReady && !privacyStartupFailed && runtime === currentRuntime) {
                                privacyStartupTimeout?.let { mainHandler.removeCallbacks(it) }
                                privacyReady = true
                                stage("ready")
                                connectionReady = config.connectionReady
                                configError = null
                                restoreOpenTabs()
                            }
                        }
                        privacyReply(org.json.JSONObject().put("ready", !privacyStartupFailed))
                    }
                    else -> null
                }
            }
        }
        currentRuntime.webExtensionController.ensureBuiltIn(PROFILE_EXTENSION_URI, PROFILE_EXTENSION_ID).accept(
            { extension -> activity.runOnUiThread {
                if (extension == null) {
                    failed()
                } else {
                    stage("private-permission")
                    // Changing private permission can restart the background. Attach to the
                    // returned extension afterwards; its bounded native-startup retry handles it.
                    currentRuntime.webExtensionController.setAllowedInPrivateBrowsing(extension, true).accept(
                        { allowed -> activity.runOnUiThread {
                            if (allowed == null) failed()
                            else {
                                stage("handshake")
                                allowed.setMessageDelegate(delegate, "kun.browser")
                            }
                        } },
                        { _ -> activity.runOnUiThread { failed() } },
                    )
                }
            } },
            { _ -> activity.runOnUiThread { failed() } },
        )
    }

    private fun closeSessions() {
        tabs.toList().forEach {
            it.cancelPermission?.invoke()
            runCatching { it.session.close() }
        }
        tabs.clear()
        selectedTabId = null
    }

    /**
     * Remove identity-override prefs persisted in prefs.js by an earlier
     * isolation-mode run of this same profile, so no-isolation mode really
     * shows the phone. Runs before the runtime starts; other prefs untouched.
     *
     * Also removes ad/tracker-blocking prefs persisted by older builds
     * (tracking tables, ETP, Safe Browsing, cookie partitioning) so existing
     * profiles become unblocked on first launch after this change; the
     * runtime YAML re-applies the disabled values natively on every start.
     */
    private fun scrubIdentityOverridePrefs(profileId: String) {
        val prefsFile = File(profileDirectory(profileId), "prefs.js")
        if (!prefsFile.isFile) return
        val overridePrefs = listOf(
            "general.useragent.override", "general.appversion.override",
            "general.platform.override", "general.oscpu.override",
            "webgl.vendor-string-override", "webgl.renderer-string-override",
            "urlclassifier.trackingTable",
            "urlclassifier.features.cryptomining.blacklistTables",
            "urlclassifier.features.cryptomining.enabled",
            "urlclassifier.features.fingerprinting.blacklistTables",
            "urlclassifier.features.fingerprinting.enabled",
            "urlclassifier.features.socialtracking.annotate.blacklistTables",
            "urlclassifier.features.socialtracking.annotate.enabled",
            "urlclassifier.features.emailtracking.blocklistTables",
            "privacy.trackingprotection.enabled",
            "privacy.trackingprotection.pbmode.enabled",
            "privacy.trackingprotection.annotate_channels",
            "privacy.annotate_channels.strict_list.enabled",
            "privacy.trackingprotection.cryptomining.enabled",
            "privacy.trackingprotection.fingerprinting.enabled",
            "privacy.trackingprotection.socialtracking.enabled",
            "privacy.socialtracking.block_cookies.enabled",
            "privacy.trackingprotection.emailtracking.enabled",
            "privacy.trackingprotection.emailtracking.pbmode.enabled",
            "privacy.purge_trackers.enabled",
            "privacy.bounceTrackingProtection.mode",
            "privacy.query_stripping.enabled",
            "privacy.query_stripping.enabled.pbmode",
            "privacy.query_stripping.allow_list",
            "privacy.query_stripping.strip_list",
            "browser.safebrowsing.malware.enabled",
            "browser.safebrowsing.phishing.enabled",
            "browser.safebrowsing.blockedURIs.enabled",
            "browser.safebrowsing.downloads.enabled",
            "network.cookie.cookieBehavior",
            "network.cookie.cookieBehavior.pbmode",
            "cookiebanners.service.mode",
            "cookiebanners.service.mode.privateBrowsing",
            "cookiebanners.service.detectOnly",
            "cookiebanners.service.enableGlobalRules",
            "cookiebanners.service.enableGlobalRules.subFrames",
            "browser.contentblocking.category",
        )
        runCatching {
            val kept = prefsFile.readLines().filter { line ->
                overridePrefs.none { line.contains("\"$it\"") }
            }
            prefsFile.writeText(kept.joinToString("\n", postfix = "\n"))
        }
    }

    private fun writeRuntimeConfig(config: BrowserLaunchConfig, identity: BrowserIdentity, socks5BridgePort: Int): File {
        val directory = profileDirectory(config.profileId)
        val file = File(directory, "gecko-runtime.yaml")
        val safeLanguage = config.language.filter { it.isLetterOrDigit() || it in "-_, " }.ifBlank { "en-US,en" }
        val proxyPrefs = if (config.mode == "direct") {
            listOf(
                "network.proxy.type: 0",
            )
        } else if (config.connectionReady && config.mode == "profile" && config.proxyProtocol == "http") {
            val host = yamlString(config.proxyHost)
            listOf(
                "network.proxy.type: 1",
                "network.proxy.http: $host",
                "network.proxy.http_port: ${config.localPort}",
                "network.proxy.ssl: $host",
                "network.proxy.ssl_port: ${config.localPort}",
                "network.proxy.share_proxy_settings: true",
            )
        } else if (config.connectionReady && config.mode == "profile" && config.proxyProtocol == "socks5") {
            require(socks5BridgePort in 1..65535) { "تعذّر تشغيل وسيط SOCKS5 المحلي." }
            listOf(
                "network.proxy.type: 1",
                "network.proxy.socks: \"127.0.0.1\"",
                "network.proxy.socks_port: $socks5BridgePort",
                "network.proxy.socks_version: 5",
            )
        } else if (config.connectionReady) {
            listOf(
                "network.proxy.type: 1",
                "network.proxy.socks: \"127.0.0.1\"",
                "network.proxy.socks_port: ${config.localPort}",
                "network.proxy.socks_version: 5",
            )
        } else {
            listOf(
                "network.proxy.type: 1",
                "network.proxy.socks: \"127.0.0.1\"",
                "network.proxy.socks_port: 1",
                "network.proxy.socks_version: 5",
            )
        }
        val safeTimeZone = BrowserEnvironment.proxyTimeZone(config.timeZone)
        val noIsolation = config.parsedFingerprint()?.highProtectionNoIsolation == true
        // Identity-spoofing prefs only in isolation mode. In no-isolation mode
        // they are omitted (and scrubbed from prefs.js) so the real phone UA,
        // platform, GPU, and core count show; language/timezone/proxy below
        // are protection and stay exactly as in isolation mode.
        val identityPrefs = if (noIsolation) listOf(
            // Stock Firefox cap; overwrites any cap persisted by isolation mode.
            "  dom.maxHardwareConcurrency: 16",
        ) else listOf(
            "  general.useragent.override: ${yamlString(identity.userAgent)}",
            "  general.appversion.override: ${yamlString(identity.firefoxAppVersion)}",
            "  general.platform.override: ${yamlString(identity.platform)}",
            "  general.oscpu.override: ${yamlString(identity.platform)}",
            "  webgl.vendor-string-override: ${yamlString(identity.vendor)}",
            "  webgl.renderer-string-override: ${yamlString(identity.renderer)}",
            "  dom.maxHardwareConcurrency: ${identity.hardwareConcurrency}",
        )
        // GeckoView applies this environment map to its runtime; never call Android's TimeZone.setDefault().
        val yaml = (
            listOf(
                "env:",
                "  TZ: ${yamlString(safeTimeZone)}",
                "prefs:",
                // Per-profile native Gecko identity: applied uniformly across HTTP headers,
                // documents, iframes, Dedicated/Shared/Service Workers, and WebGL in C++
                // without JS prototype tampering on window.
                "  privacy.fingerprintingProtection: false",
                "  privacy.fingerprintingProtection.pbmode: false",
                "  privacy.baselineFingerprintingProtection: false",
                "  privacy.resistFingerprinting: false",
                "  privacy.fingerprintingProtection.overrides: ${yamlString(CANVAS_EXTRACTION_OVERRIDES)}",
                "  privacy.baselineFingerprintingProtection.overrides: ${yamlString(CANVAS_EXTRACTION_OVERRIDES)}",
                "  webgl.enable-debug-renderer-info: true",
                "  intl.accept_languages: ${yamlString(safeLanguage)}",
                // Match standard release Firefox for Android defaults: no Sec-GPC header, no desktop PDF
                // plugin list, frozen release buildID (20181001000000), and native Network Information API.
                "  privacy.globalprivacycontrol.enabled: false",
                "  privacy.globalprivacycontrol.pbmode.enabled: false",
                "  privacy.globalprivacycontrol.functionality.enabled: false",
                "  pdfjs.disabled: true",
                "  general.buildID.override: ${yamlString(BrowserEnvironment.GECKO_BUILD_ID)}",
                "  dom.netinfo.enabled: true",
                // Modern cookie partitioning replaces legacy FPI, which breaks SSO.
                "  privacy.firstparty.isolate: false",
                // No ad/tracker/Safe-Browsing blocking at all (mirrors the
                // ContentBlocking.NONE runtime settings above, and overrides
                // any blocking prefs persisted by older profiles in prefs.js).
                // Empty tracking tables = nothing is ever blocked; cookie
                // behavior 0 = ACCEPT_ALL (first-party and third-party).
                "  urlclassifier.trackingTable: \"\"",
                "  urlclassifier.features.cryptomining.blacklistTables: \"\"",
                "  urlclassifier.features.cryptomining.enabled: false",
                "  urlclassifier.features.fingerprinting.blacklistTables: \"\"",
                "  urlclassifier.features.fingerprinting.enabled: false",
                "  urlclassifier.features.socialtracking.annotate.blacklistTables: \"\"",
                "  urlclassifier.features.socialtracking.annotate.enabled: false",
                "  urlclassifier.features.emailtracking.blocklistTables: \"\"",
                "  privacy.trackingprotection.enabled: false",
                "  privacy.trackingprotection.pbmode.enabled: false",
                "  privacy.trackingprotection.annotate_channels: false",
                "  privacy.annotate_channels.strict_list.enabled: false",
                "  privacy.trackingprotection.cryptomining.enabled: false",
                "  privacy.trackingprotection.fingerprinting.enabled: false",
                "  privacy.trackingprotection.socialtracking.enabled: false",
                "  privacy.socialtracking.block_cookies.enabled: false",
                "  privacy.trackingprotection.emailtracking.enabled: false",
                "  privacy.trackingprotection.emailtracking.pbmode.enabled: false",
                "  privacy.purge_trackers.enabled: false",
                "  privacy.bounceTrackingProtection.mode: 0",
                "  privacy.query_stripping.enabled: false",
                "  privacy.query_stripping.enabled.pbmode: false",
                "  browser.safebrowsing.malware.enabled: false",
                "  browser.safebrowsing.phishing.enabled: false",
                "  browser.safebrowsing.blockedURIs.enabled: false",
                "  browser.safebrowsing.downloads.enabled: false",
                "  network.cookie.cookieBehavior: 0",
                "  network.cookie.cookieBehavior.pbmode: 0",
                "  cookiebanners.service.mode: 0",
                "  cookiebanners.service.mode.privateBrowsing: 0",
                "  browser.cache.disk.parent_directory: ${yamlString(File(directory, "cache").absolutePath)}",
                "  network.proxy.no_proxies_on: \"\"",
                "  network.proxy.allow_hijacking_localhost: true",
                "  network.http.speculative-parallel-limit: 0",
                "  network.trr.mode: 5",
                "  security.mixed_content.block_active_content: true",
                "  signon.rememberSignons: false",
            ) + identityPrefs + BrowserNetworkPolicy.proxyPreferences(proxyPrefs).map { "  $it" } +
                BrowserNetworkPolicy.preferences(
                    config.mode,
                    config.parsedFingerprint()?.normalizedWebrtcMode ?: "proxy",
                ).map { (name, value) -> "  $name: $value" }
        ).joinToString("\n", postfix = "\n")
        file.writeText(yaml)
        return file
    }

    /**
     * GeckoView appends LocaleList.getDefault() to requested locales when it computes
     * Accept-Language. Scope that process default to this profile while Gecko commits settings,
     * then restore Android's original app-process locale list immediately.
     */
    private fun createRuntimeWithProfileLocales(
        settings: GeckoRuntimeSettings,
        requestedLocales: Array<String>,
    ): GeckoRuntime {
        val originalLocales = LocaleList.getDefault()
        val originalLocale = java.util.Locale.getDefault()
        val profileLocales = LocaleList.forLanguageTags(requestedLocales.joinToString(","))
        return try {
            LocaleList.setDefault(profileLocales)
            GeckoRuntime.create(activity.applicationContext, settings)
        } finally {
            LocaleList.setDefault(originalLocales)
            java.util.Locale.setDefault(originalLocale)
        }
    }

    private fun yamlString(value: String): String = "\"${value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", " ")}\""

}

class BrowserActivity : ComponentActivity() {
    private lateinit var controller: BrowserController

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (intent.action == ACTION_CLEAR_PROFILE) {
            clearDiskProfile()
            return
        }
        if (!AppSecurityGuard.verifyRuntime(this) || AppVersionGate.loadCachedBlock(this) != null) {
            startActivity(Intent(this, BrowserHomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
            finish()
            return
        }
        controller = (lastCustomNonConfigurationInstance as? BrowserController)?.also { it.attach(this) }
            ?: BrowserController(this)
        BrowserEngineService.beforeExit = { controller.shutdown() }
        setContent {
            BrowserTheme(controller.library.theme) {
                androidx.compose.runtime.CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    BrowserScreen(controller)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_CLEAR_PROFILE) {
            // The portal normally restarts the engine before this action.
            if (::controller.isInitialized) {
                controller.shutdown()
                finish()
            } else clearDiskProfile()
        } else {
            controller.applyLaunchConfig(BrowserLaunchConfig.from(intent))
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (::controller.isInitialized) controller.onAndroidPermissionsResult(requestCode, grantResults)
    }

    override fun onDestroy() {
        if (isFinishing && ::controller.isInitialized) controller.shutdown()
        super.onDestroy()
        if (isFinishing) android.os.Process.killProcess(android.os.Process.myPid())
    }

    override fun onRetainCustomNonConfigurationInstance(): Any? =
        if (::controller.isInitialized) controller else null

    override fun onStart() {
        super.onStart()
        if (::controller.isInitialized) controller.setActive(true)
    }

    override fun onStop() {
        if (::controller.isInitialized) controller.setActive(false)
        super.onStop()
    }

    private fun clearDiskProfile() {
        val id = intent.getStringExtra(EXTRA_PROFILE_ID).orEmpty()
        Thread {
            val result = runCatching {
                val key = BrowserPolicy.profileKey(id)
                val directory = File(noBackupFilesDir, "browser-profiles/$key")
                check(!directory.exists() || directory.deleteRecursively())
                check(getSharedPreferences("kun_browser_$key", 0).edit().clear().commit())
                BrowserLibraryKeys.delete(id)
            }
            runOnUiThread {
                android.widget.Toast.makeText(
                    this,
                    if (result.isSuccess) "تم مسح بيانات الملف." else "تعذّر مسح بيانات الملف بالكامل. حاول مجددًا.",
                    android.widget.Toast.LENGTH_LONG,
                ).show()
                setResult(if (result.isSuccess) RESULT_OK else RESULT_CANCELED)
                finish()
            }
        }.start()
    }
}
