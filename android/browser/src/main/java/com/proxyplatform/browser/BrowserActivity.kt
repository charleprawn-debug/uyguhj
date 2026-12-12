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
private const val EXTRA_PROXY_UDP_SUPPORTED = "kun.browser.proxy_udp_supported"
private const val EXTRA_PROFILE_NAME = "kun.browser.profile_name"
internal const val EXTRA_PROFILE_ID = "kun.browser.profile_id"
internal const val EXTRA_FINGERPRINT_JSON = "kun.browser.fingerprint_json"
internal const val EXTRA_SYNC_PROFILE_ID = "kun.browser.sync_profile_id"
private const val EXTRA_LOCATION_MODE = "kun.browser.location_mode"
private const val EXTRA_LATITUDE = "kun.browser.latitude"
private const val EXTRA_LONGITUDE = "kun.browser.longitude"
private const val PROFILE_EXTENSION_URI = "resource://android/assets/kun-profile/"
private const val PROFILE_EXTENSION_ID = "kun-profile-environment@kun.app"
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
    val fingerprintJson: String = "",
    val proxyUdpSupported: Boolean = false,
) {
    val connectionReady: Boolean
        get() = mode == "direct" ||
            (mode in setOf("vpn", "advanced") && localPort in 1024..65535) ||
            (mode == "profile" && proxyHost.isNotBlank() && localPort in 1..65535 && proxyProtocol in setOf("http", "socks5"))

    fun signature(): String = "$mode|$localPort|$proxyProtocol|$proxyHost|$proxyUsername|$proxyPassword|$language|$timeZone|$profileId|$locationMode|$latitude|$longitude|$fingerprintJson|$proxyUdpSupported"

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
            fingerprintJson = intent?.getStringExtra(EXTRA_FINGERPRINT_JSON).orEmpty(),
            proxyUdpSupported = intent?.getBooleanExtra(EXTRA_PROXY_UDP_SUPPORTED, false) ?: false,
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
    var viewGeneration by mutableStateOf(0)
    var cancelPermission: (() -> Unit)? = null
    var restorePending = false
    var sessionState: String = ""
    var lastAutoRecoveryAt = 0L
    var autoRecoveryCount = 0
}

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
    var udpProxyActive by mutableStateOf(false)
        private set
    var connectionLabel by mutableStateOf("افتح المتصفح من KUN بعد تشغيل الاتصال")
        private set
    var languageLabel by mutableStateOf("en-US")
        private set
    var timeZoneLabel by mutableStateOf(BrowserEnvironment.DEFAULT_TIME_ZONE)
        private set
    var configError by mutableStateOf<String?>(null)
        private set
    var activeIdentity by mutableStateOf<BrowserIdentity?>(null)
        private set
    var library by mutableStateOf(BrowserLibrary())
        private set
    var storageError by mutableStateOf<String?>(null)
        private set
    private var libraryStore: BrowserLibraryStore? = null
    private val storageWriter = Executors.newSingleThreadExecutor()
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
        udpProxyActive = config.mode == "profile" && config.proxyProtocol == "socks5" && config.proxyUdpSupported
        connectionLabel = when (config.mode) {
            "vpn" -> "اتصال KUN VPN"
            "advanced" -> "بروكسي KUN المحلي"
            "direct" -> "اتصال مباشر • بدون بروكسي"
            "profile" -> if (udpProxyActive) "ملف: ${config.profileName} • SOCKS5 (TCP+UDP)" else "ملف: ${config.profileName} • ${config.proxyProtocol.uppercase()}"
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
            // Load and verify deterministic or cloud-locked per-profile Android identity, then apply it
            // natively through Gecko runtime prefs so HTTP, DOM, iframes, and workers match.
            val identity = BrowserIdentity.load(profileDirectory(config.profileId), config.profileId, config.parsedFingerprint())
            activeIdentity = identity
            libraryStore = BrowserLibraryStore(profileDirectory(config.profileId), config.profileId)
            library = libraryStore?.load() ?: BrowserLibrary(
                bookmarks = preferences.getStringSet("bookmarks_${config.profileId}", emptySet()).orEmpty()
                    .filter(BrowserLibrary::safePage).map { BrowserPage(it) },
                history = preferences.getStringSet("history_${config.profileId}", emptySet()).orEmpty()
                    .filter(BrowserLibrary::safePage).map { BrowserPage(it) },
            )
            // No page, including popups, may navigate before document_start scripts are registered.
            connectionReady = false
            val socks5BridgePort = if (config.connectionReady && config.mode == "profile" && config.proxyProtocol == "socks5") {
                Socks5ProxyBridge(
                    config.proxyHost,
                    config.localPort,
                    config.proxyUsername,
                    config.proxyPassword,
                    udpEnabled = config.proxyUdpSupported,
                )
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
                        .antiTracking(ContentBlocking.AntiTracking.DEFAULT)
                        .safeBrowsing(ContentBlocking.SafeBrowsing.DEFAULT)
                        .cookieBehavior(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
                        .cookieBehaviorPrivateMode(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
                        .build(),
                )
                .build()
            settings.setFingerprintingProtection(true)
            settings.setFingerprintingProtectionPrivateBrowsing(true)
            settings.setFingerprintingProtectionOverrides(
                BrowserEnvironment.FINGERPRINTING_PROTECTION_OVERRIDES,
            )
            settings.setBaselineFingerprintingProtection(true)
            settings.setBaselineFingerprintingProtectionOverrides(
                BrowserEnvironment.FINGERPRINTING_PROTECTION_OVERRIDES,
            )
            runtime = createRuntimeWithProfileLocales(settings, requestedLocales)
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
        initialState: String = "",
    ): BrowserTab? {
        val currentRuntime = runtime ?: return null
        if (!privacyReady || tabs.size >= 24 || profileId != activeProfileId) return null
        val settingsBuilder = GeckoSessionSettings.Builder()
            .usePrivateMode(privateMode)
            .useTrackingProtection(true)
        // Private mode is not a substitute for a profile's storage context.
        settingsBuilder.contextId(profileId)
        val session = GeckoSession(settingsBuilder.build())
        configureProfileEnvironment(session)
        val tab = BrowserTab(UUID.randomUUID().toString(), session, privateMode, profileId)
        tab.uri = initialUri
        tab.sessionState = if (privateMode) "" else initialState
        tab.restorePending = restoreLazily && (initialState.isNotBlank() || (initialUri.isNotBlank() && initialUri != "about:blank"))
        session.setContentDelegate(object : GeckoSession.ContentDelegate {
            override fun onTitleChange(session: GeckoSession, title: String?) {
                if (!isLiveTab(tab)) return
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

            override fun onCrash(session: GeckoSession) = handleProcessInterruption(tab, fromKill = false)
            override fun onKill(session: GeckoSession) = handleProcessInterruption(tab, fromKill = true)
        })
        session.setNavigationDelegate(object : GeckoSession.NavigationDelegate {
            override fun onLoadRequest(
                session: GeckoSession,
                request: GeckoSession.NavigationDelegate.LoadRequest,
            ): GeckoResult<AllowOrDeny> {
                if (isLiveTab(tab) && connectionReady && BrowserPolicy.allowsNavigation(request.uri)) {
                    return GeckoResult.fromValue(AllowOrDeny.ALLOW)
                }
                tab.loading = false
                tab.errorMessage = "لم يُفتح الرابط: نوع الرابط غير مدعوم أو الاتصال غير جاهز."
                return GeckoResult.fromValue(AllowOrDeny.DENY)
            }
            override fun onLocationChange(
                session: GeckoSession,
                url: String?,
                perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                hasUserGesture: Boolean,
            ) {
                if (!isLiveTab(tab)) return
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
                tab.errorMessage = socks5Bridge?.failureMessageFor(destinationHost) ?: when (error.code) {
                    WebRequestError.ERROR_UNKNOWN_HOST, WebRequestError.ERROR_UNKNOWN_PROXY_HOST -> "تعذّر العثور على الموقع أو خادم البروكسي. تحقق من العنوان وإعداد الاتصال."
                    WebRequestError.ERROR_PROXY_CONNECTION_REFUSED, WebRequestError.ERROR_CONNECTION_REFUSED -> "رفض خادم البروكسي الاتصال. تحقق من بيانات البروكسي أو اختر اتصالًا مباشرًا."
                    WebRequestError.ERROR_NET_TIMEOUT -> "انتهت مهلة الاتصال. حاول مجددًا أو افحص البروكسي."
                    WebRequestError.ERROR_SECURITY_SSL, WebRequestError.ERROR_SECURITY_BAD_CERT, WebRequestError.ERROR_BAD_HSTS_CERT -> "تعذّر التحقق من شهادة أمان الموقع. لم نفتح الصفحة لحمايتك."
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
                if (!isLiveTab(tab)) return
                tab.loading = true
                tab.secureConnection = false
                tab.uri = url
                tab.errorMessage = null
            }

            override fun onPageStop(session: GeckoSession, success: Boolean) {
                if (!isLiveTab(tab)) return
                tab.loading = false
                if (success) {
                    tab.autoRecoveryCount = 0
                    recordVisit(tab.uri, tab.title, tab.privateMode, tab.profileId)
                }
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

            override fun onSessionStateChange(
                session: GeckoSession,
                sessionState: GeckoSession.SessionState,
            ) {
                if (!isLiveTab(tab) || tab.privateMode) return
                val serialized = sessionState.toString()
                if (serialized.isNotBlank() && serialized != tab.sessionState) {
                    tab.sessionState = serialized.take(BrowserLibrary.TAB_STATE_LIMIT)
                    persistLibrary()
                }
            }
        })
        session.setPermissionDelegate(object : GeckoSession.PermissionDelegate {
            override fun onContentPermissionRequest(
                session: GeckoSession,
                perm: GeckoSession.PermissionDelegate.ContentPermission,
            ): GeckoResult<Int> = requestPermission(tab, perm)
        })
        if (openImmediately) session.open(currentRuntime)
        tabs.add(tab)
        if (openImmediately) {
            if (selectImmediately) selectTab(tab.id) else session.setActive(false)
            if (!restoreLazily && connectionReady && initialUri.isNotBlank() && initialUri != "about:blank") session.loadUri(initialUri)
        } else if (!restoreLazily) {
            tab.uri = initialUri
            mainHandler.post {
                if (tab in tabs && session.isOpen) selectTab(tab.id)
            }
        }
        return tab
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
        if (next.restorePending && connectionReady) {
            next.restorePending = false
            restoreTabSessionOrUri(next)
        }
        persistLibrary()
    }

    private fun restoreTabSessionOrUri(tab: BrowserTab) {
        val restored = if (!tab.privateMode && tab.sessionState.isNotBlank()) {
            runCatching {
                val parsed = GeckoSession.SessionState.fromString(tab.sessionState)
                if (parsed != null) {
                    tab.session.restoreState(parsed)
                    true
                } else false
            }.getOrDefault(false)
        } else false
        if (!restored && tab.uri.isNotBlank() && tab.uri != "about:blank" && BrowserPolicy.allowsNavigation(tab.uri)) {
            tab.session.loadUri(tab.uri)
        }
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
        socks5Bridge?.clearFailures()
        tab.errorMessage = null
        tab.uri = target
        tab.restorePending = false
        tab.session.loadUri(target)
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
        if (recovering) {
            if (BrowserPolicy.allowsNavigation(tab.uri)) tab.session.loadUri(tab.uri)
        } else tab.session.reload()
    }
    fun stop() { selectedTab?.takeIf { it.session.isOpen }?.session?.stop() }
    fun goHome() {
        selectedTab?.let { tab ->
            if (ensureSessionOpen(tab)) {
                tab.session.stop()
                tab.restorePending = false
                tab.errorMessage = null
                tab.uri = "about:blank"
                tab.title = "تبويب جديد"
                tab.loading = false
                tab.secureConnection = false
                tab.session.loadUri("about:blank")
            }
        }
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
        try {
            if (saved.restoreTabs) saved.tabs.forEach { entry ->
                createTab(
                    privateMode = false,
                    profileId = activeProfileId,
                    initialUri = entry.url,
                    openImmediately = false,
                    selectImmediately = false,
                    restoreLazily = true,
                    initialState = entry.state,
                )?.let { it.title = entry.title.ifBlank { "تبويب جديد" } }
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
                BrowserLiveTab(it.id, it.uri, it.title, it.privateMode, if (it.privateMode) "" else it.sessionState)
            }, selectedTabId)
            library = snapshot
            storageWriter.execute {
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
        storageWriter.shutdown()
        runCatching { storageWriter.awaitTermination(2, TimeUnit.SECONDS) }
        preferences.edit().commit()
    }

    fun attach(activity: BrowserActivity) { this.activity = activity }

    fun setActive(active: Boolean) {
        if (!active) tabs.forEach { it.cancelPermission?.invoke() }
        selectedTab?.takeIf { it.session.isOpen }?.session?.setActive(active)
        if (!active) persistLibrary(immediate = true)
    }

    private fun isLiveTab(tab: BrowserTab): Boolean =
        privacyReady && tab.profileId == activeProfileId && tabs.any { it === tab }

    private fun handleProcessInterruption(tab: BrowserTab, fromKill: Boolean) {
        if (!isLiveTab(tab)) return
        val currentRuntime = runtime ?: run {
            markCrashed(tab)
            return
        }
        // Background tabs killed by Android LMK restore silently when the user switches back to them.
        if (fromKill && tab.id != selectedTabId) {
            tab.cancelPermission?.invoke()
            runCatching { tab.session.close() }
            tab.loading = false
            tab.crashed = false
            tab.errorMessage = null
            if (tab.uri.isNotBlank() && tab.uri != "about:blank") {
                tab.restorePending = true
            }
            return
        }
        val now = System.currentTimeMillis()
        val maxAutoAttempts = if (fromKill) 2 else 1
        val withinWindow = now - tab.lastAutoRecoveryAt < 15_000L
        val nextAttempts = if (withinWindow) tab.autoRecoveryCount + 1 else 1
        if (nextAttempts <= maxAutoAttempts) {
            tab.lastAutoRecoveryAt = now
            tab.autoRecoveryCount = nextAttempts
            tab.cancelPermission?.invoke()
            tab.loading = false
            tab.errorMessage = null
            tab.crashed = false
            val recovered = runCatching {
                if (tab.session.isOpen) runCatching { tab.session.close() }
                tab.session.open(currentRuntime)
                tab.viewGeneration++
                tab.session.setActive(tab.id == selectedTabId)
                if (connectionReady) {
                    restoreTabSessionOrUri(tab)
                }
                true
            }.getOrDefault(false)
            if (recovered) return
        }
        markCrashed(tab)
    }

    private fun markCrashed(tab: BrowserTab) {
        if (!isLiveTab(tab)) return
        tab.cancelPermission?.invoke()
        tab.crashed = true
        tab.secureConnection = false
        tab.viewGeneration++
        tab.loading = false
        tab.errorMessage = "توقّف محرك هذا التبويب. اضغط إعادة المحاولة لاستعادته، أو حدّث تطبيق Priva إذا تكررت المشكلة."
    }

    private fun ensureSessionOpen(tab: BrowserTab): Boolean = runCatching {
        if (tab.crashed && tab.session.isOpen) {
            runCatching { tab.session.close() }
        }
        if (!tab.session.isOpen) {
            tab.session.open(checkNotNull(runtime))
            tab.crashed = false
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
        if (!isLiveTab(tab) || !connectionReady) return GeckoResult.fromValue(deny)
        if (permission.permission == GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE) {
            return GeckoResult.fromValue(allow)
        }
        val storageRequest = permission.permission in setOf(
            GeckoSession.PermissionDelegate.PERMISSION_STORAGE_ACCESS,
            GeckoSession.PermissionDelegate.PERMISSION_PERSISTENT_STORAGE,
        )
        if (!storageRequest || !isLiveTab(tab) || !connectionReady ||
            tab.id != selectedTabId || activity.isFinishing || activity.isDestroyed) {
            return GeckoResult.fromValue(deny)
        }
        tab.cancelPermission?.invoke()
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
        val host = Uri.parse(permission.uri).host.orEmpty().take(150)
        val thirdPartyHost = permission.thirdPartyOrigin?.let { Uri.parse(it).host }.orEmpty().take(150)
        val dialog = android.app.AlertDialog.Builder(activity)
            .setTitle("السماح بالتخزين لهذا الموقع؟")
            .setMessage(
                if (thirdPartyHost.isNotBlank()) "$host يطلب وصول $thirdPartyHost إلى كوكيز تسجيل الدخول داخل هذا الملف فقط."
                else "$host يطلب الاحتفاظ ببيانات الموقع داخل هذا الملف.",
            )
            .setPositiveButton("السماح") { _, _ ->
                complete(if (isLiveTab(tab) && tab.id == selectedTabId &&
                    tab.uri == originAtPrompt && connectionReady) allow else deny)
            }
            .setNegativeButton("رفض") { _, _ -> complete(deny) }
            .setOnDismissListener { complete(deny) }
            .create()
        tab.cancelPermission = { dialog.dismiss(); complete(deny) }
        dialog.show()
        permission.notifyShown()
        return result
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
        })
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
                                .put("gpuVendor", id?.vendor.orEmpty())
                                .put("gpuRenderer", id?.renderer.orEmpty())
                                .put("canvasNoiseSeed", id?.canvasNoiseSeed ?: 0)
                                .put("webglNoiseSeed", id?.webglNoiseSeed ?: 0)
                                .put("networkType", resolvedNet),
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
        // GeckoView applies this environment map to its runtime; never call Android's TimeZone.setDefault().
        val yaml = (
            listOf(
                "env:",
                "  TZ: ${yamlString(safeTimeZone)}",
                "prefs:",
                // Per-profile native Gecko identity: applied uniformly across HTTP headers,
                // documents, iframes, Web Workers, and WebGL without JS page-realm tampering.
                "  general.useragent.override: ${yamlString(identity.userAgent)}",
                "  general.appversion.override: ${yamlString(identity.firefoxAppVersion)}",
                "  general.platform.override: ${yamlString(identity.platform)}",
                "  general.oscpu.override: ${yamlString(identity.platform)}",
                "  webgl.vendor-string-override: ${yamlString(identity.vendor)}",
                "  webgl.renderer-string-override: ${yamlString(identity.renderer)}",
                "  intl.accept_languages: ${yamlString(safeLanguage)}",
                // Match standard Android mobile browser defaults: no Sec-GPC header, no desktop PDF
                // plugin list, native Gecko 157 buildID, and native Network Information API.
                "  privacy.globalprivacycontrol.enabled: false",
                "  privacy.globalprivacycontrol.pbmode.enabled: false",
                "  privacy.globalprivacycontrol.functionality.enabled: false",
                "  pdfjs.disabled: true",
                "  general.buildID.override: ${yamlString(BrowserEnvironment.GECKO_BUILD_ID)}",
                "  dom.netinfo.enabled: true",
                // Modern cookie partitioning replaces legacy FPI, which breaks SSO.
                "  privacy.firstparty.isolate: false",
                "  browser.cache.disk.parent_directory: ${yamlString(File(directory, "cache").absolutePath)}",
                "  network.proxy.no_proxies_on: \"\"",
                "  network.proxy.allow_hijacking_localhost: true",
                "  network.http.speculative-parallel-limit: 0",
                "  network.trr.mode: 5",
                "  security.mixed_content.block_active_content: true",
                "  signon.rememberSignons: false",
            ) + BrowserNetworkPolicy.proxyPreferences(proxyPrefs).map { "  $it" } +
                BrowserNetworkPolicy.preferences(config.mode, udpProxySupported = config.proxyUdpSupported && config.proxyProtocol == "socks5")
                    .map { (name, value) -> "  $name: $value" }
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
