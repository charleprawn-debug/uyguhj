package com.proxyplatform.browser

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoView
import java.text.DateFormat
import java.util.Date

private fun domain(url: String): String = runCatching {
    Uri.parse(url).host?.removePrefix("www.") ?: url
}.getOrDefault(url)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserScreen(controller: BrowserController) {
    val colors = MaterialTheme.colorScheme
    val tab = controller.selectedTab
    val home = tab == null || tab.uri.isBlank() || tab.uri == "about:blank"
    var address by remember(tab?.id) { mutableStateOf(if (home) "" else tab?.uri.orEmpty()) }
    var editing by remember(tab?.id) { mutableStateOf(false) }
    var panel by remember { mutableStateOf<String?>(null) }
    var query by remember(panel) { mutableStateOf("") }
    var confirmation by remember { mutableStateOf<String?>(null) }
    var clearBookmarks by remember { mutableStateOf(false) }
    var feedback by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val sheetHeight = (LocalConfiguration.current.screenHeightDp * .88f).dp

    LaunchedEffect(tab?.uri, editing) {
        if (!editing) address = if (home) "" else tab?.uri.orEmpty()
    }
    LaunchedEffect(feedback) {
        feedback?.let { snackbar.showSnackbar(it); feedback = null }
    }
    BackHandler(enabled = tab?.canGoBack == true) { controller.goBack() }
    BackHandler(enabled = editing) { focusManager.clearFocus(); keyboard?.hide() }
    fun focusAddress() { focus.requestFocus(); keyboard?.show() }
    fun navigate(raw: String) {
        controller.goToAddress(raw)
        focusManager.clearFocus()
        keyboard?.hide()
        panel = null
    }
    fun addTab(privateMode: Boolean) {
        if (controller.newTab(privateMode)) { panel = null; focusManager.clearFocus() }
        else feedback = "الحد الأقصى 24 تبويبًا. أغلق تبويبًا ثم حاول مجددًا."
    }
    fun removePage(page: BrowserPage, bookmark: Boolean) {
        if (bookmark) controller.removeBookmark(page.url) else controller.removeHistory(page.url)
        scope.launch {
            val result = snackbar.showSnackbar("تمت إزالة الصفحة", actionLabel = "تراجع", withDismissAction = true)
            if (result == SnackbarResult.ActionPerformed) controller.restoreLibraryPage(page, bookmark)
        }
    }

    Surface(Modifier.fillMaxSize(), color = colors.background) {
        Box(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            Column(Modifier.fillMaxSize()) {
                BrowserAddressBar(
                    address, { address = it }, { editing = it }, editing, home,
                    tab?.secureConnection == true, tab?.loading == true, focus,
                    onSubmit = { if (address.isNotBlank()) navigate(address) },
                    onRefresh = { if (tab?.loading == true) controller.stop() else controller.reload() },
                    onSecurity = { panel = "connection" },
                    tabCount = controller.tabs.size,
                    onTabs = { panel = "tabs" },
                    onMenu = { panel = "menu" },
                )
                if (editing && address.isNotBlank()) {
                    val trimmed = address.trim()
                    val localMatches = remember(trimmed, controller.library.bookmarks, controller.library.history) {
                        (controller.library.bookmarks + controller.library.history)
                            .distinctBy { it.url }
                            .filter { it.title.contains(trimmed, ignoreCase = true) || it.url.contains(trimmed, ignoreCase = true) }
                            .take(4)
                    }
                    Surface(
                        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp),
                        shape = RoundedCornerShape(18.dp),
                        color = colors.surface,
                        border = BorderStroke(1.dp, colors.outlineVariant),
                        tonalElevation = 3.dp,
                    ) {
                        Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                            Row(
                                Modifier.fillMaxWidth().clickable { navigate(trimmed) }
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(Icons.Default.Search, null, Modifier.size(18.dp), tint = colors.primary)
                                Text(
                                    "ابحث عن «$trimmed»",
                                    Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
                                )
                            }
                            localMatches.forEach { suggestion ->
                                HorizontalDivider(color = colors.outlineVariant.copy(alpha = 0.4f))
                                Row(
                                    Modifier.fillMaxWidth().clickable { navigate(suggestion.url) }
                                        .padding(horizontal = 14.dp, vertical = 9.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Icon(Icons.Default.Star, null, Modifier.size(17.dp), tint = colors.onSurfaceVariant)
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            suggestion.title.ifBlank { domain(suggestion.url) },
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = FontWeight.Medium,
                                        )
                                        Text(
                                            domain(suggestion.url),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                if (tab?.privateMode == true) {
                    Text("تبويب خاص · لا يُحفظ في السجل أو جلسة الاستعادة",
                        Modifier.fillMaxWidth().background(colors.primaryContainer).padding(10.dp),
                        color = colors.onPrimaryContainer, style = MaterialTheme.typography.labelSmall)
                }
                if (tab?.loading == true && !home) {
                    LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp),
                        color = colors.primary, trackColor = colors.surfaceVariant)
                }
                controller.storageError?.let { message ->
                    Row(Modifier.fillMaxWidth().background(colors.errorContainer).padding(start = 16.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(message, Modifier.weight(1f), color = colors.onErrorContainer,
                            style = MaterialTheme.typography.bodySmall)
                        IconButton(onClick = controller::dismissStorageError) {
                            Icon(Icons.Default.Close, "إخفاء تنبيه الحفظ", tint = colors.onErrorContainer)
                        }
                    }
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    when {
                        controller.configError != null -> BrowserEmptyState(
                            Icons.Default.Warning, "تعذّر فتح مساحتك", controller.configError.orEmpty(),
                            "إعادة المحاولة", controller::retryLaunchConfig,
                        )
                        !controller.connectionReady -> BrowserEmptyState(
                            Icons.Default.Lock, "نجهّز مساحتك",
                            "ننتظر تهيئة الاتصال وحماية الملف قبل السماح بالتصفح.",
                            "إدارة ملفات التصفح", controller::openProfileManager,
                        )
                        home -> BrowserStartPage(BrowserStartState(controller.activeProfileName, controller.directConnection, controller.library),
                            ::focusAddress, ::navigate, { panel = it })
                        else -> {
                            if (tab != null) key(tab.id, tab.viewGeneration) {
                                AndroidView(
                                    modifier = Modifier.fillMaxSize().background(Color.White),
                                    factory = { GeckoView(it) },
                                    update = { view ->
                                        if (!tab.crashed && view.session !== tab.session) {
                                            view.releaseSession()
                                            view.setSession(tab.session)
                                        }
                                    },
                                    onRelease = { it.releaseSession() },
                                )
                            }
                            tab?.errorMessage?.let {
                                BrowserEmptyState(Icons.Default.Warning, "لم نتمكن من تحميل الصفحة", it,
                                    "إعادة المحاولة", controller::reload, "العودة للرئيسية", controller::goHome)
                            }
                        }
                    }
                }
                if (home && !editing) BrowserNavigationDock(
                    home, tab?.canGoBack == true, tab?.canGoForward == true, controller.tabs.size,
                    controller.connectionReady, controller::goBack, controller::goForward,
                    controller::goHome, { panel = "tabs" }, { panel = "menu" },
                )
            }
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter)
                .padding(bottom = if (home && !editing) 88.dp else 12.dp, start = 16.dp, end = 16.dp))
        }
    }

    if (panel != null) ModalBottomSheet(
        onDismissRequest = { panel = null },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surface,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = sheetHeight).navigationBarsPadding().imePadding().padding(bottom = 18.dp)) {
            when (panel) {
                "tabs" -> {
                    SheetHeading("تبويباتك", "${controller.tabs.size} من ${BrowserLibrary.TAB_LIMIT} تبويب")
                    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(onClick = { addTab(false) }, modifier = Modifier.weight(1f),
                            enabled = controller.connectionReady && controller.tabs.size < 24) {
                            Icon(Icons.Default.Add, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("جديد")
                        }
                        OutlinedButton(onClick = { addTab(true) }, modifier = Modifier.weight(1f),
                            enabled = controller.connectionReady && controller.tabs.size < 24) { Text("تبويب خاص") }
                    }
                    LazyVerticalGrid(
                        columns = GridCells.Adaptive(150.dp),
                        modifier = Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 510.dp),
                        contentPadding = PaddingValues(20.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        items(controller.tabs, key = { it.id }) { item ->
                            TabCard(item, item.id == controller.selectedTabId,
                                { controller.selectTab(item.id); panel = null }, { controller.closeTab(item.id) })
                        }
                    }
                }
                "bookmarks", "history" -> {
                    val bookmarks = panel == "bookmarks"
                    val pages = if (bookmarks) controller.library.bookmarks else controller.library.history
                    val filtered = pages.filter { it.title.contains(query, true) || it.url.contains(query, true) }
                    SheetHeading(if (bookmarks) "المحفوظات" else "سجل التصفح",
                        if (bookmarks) "${pages.size} صفحة في هذا الملف" else "الأحدث أولًا · خاص بهذا الملف")
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                        placeholder = { Text("ابحث بالعنوان أو الرابط") },
                        leadingIcon = { Icon(Icons.Default.Search, null) },
                        singleLine = true, shape = RoundedCornerShape(18.dp))
                    if (!bookmarks && pages.isNotEmpty()) TextButton(
                        onClick = { confirmation = "history"; panel = null },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    ) { Text("مسح سجل هذا الملف", color = colors.error) }
                    if (filtered.isEmpty()) CompactEmpty(
                        if (bookmarks) Icons.Default.Star else Icons.Default.DateRange,
                        if (query.isBlank()) "لا توجد صفحات بعد" else "لا توجد نتائج مطابقة",
                        if (bookmarks) "احفظ صفحة من القائمة لتجدها هنا." else "زيارات التبويبات الخاصة لا تظهر هنا.",
                    ) else LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 470.dp), contentPadding = PaddingValues(horizontal = 16.dp)) {
                        items(filtered, key = { it.url }) { page ->
                            PageRow(page, showTime = !bookmarks, onClick = { navigate(page.url) },
                                onDelete = { removePage(page, bookmarks) })
                        }
                    }
                }
                "settings" -> Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp)) {
                    Text("على ذوقك", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                    Text("إعدادات محفوظة لهذا الملف فقط", color = colors.onSurfaceVariant)
                    SettingLabel("المظهر")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("system" to "النظام", "dark" to "داكن", "light" to "فاتح").forEach { (value, label) ->
                            FilterChip(controller.library.theme == value, { controller.updatePreferences(theme = value) }, label = { Text(label) })
                        }
                    }
                    SettingLabel("محرك البحث")
                    Column {
                        listOf("duckduckgo" to "DuckDuckGo", "google" to "Google", "brave" to "Brave Search").forEach { (value, label) ->
                            Row(Modifier.fillMaxWidth().clickable { controller.updatePreferences(engine = value) }.heightIn(min = 48.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(controller.library.searchEngine == value, { controller.updatePreferences(engine = value) })
                                Text(label)
                            }
                        }
                    }
                    HorizontalDivider(color = colors.outlineVariant)
                    SettingSwitch("استعادة التبويبات", "العادية فقط؛ تُحمَّل الصفحة عند اختيارها",
                        controller.library.restoreTabs) { controller.updatePreferences(restore = it) }
                    SettingSwitch("حفظ سجل التصفح", "إيقافه لا يمسح الزيارات المحفوظة سابقًا",
                        controller.library.rememberHistory) { controller.updatePreferences(history = it) }
                    MenuRow(Icons.Default.Delete, "إدارة ومسح بيانات الملف", "اختر ما تريد حذفه دون التأثير على بقية الملفات") {
                        panel = null; confirmation = "data"
                    }
                    Text("تُشفَّر المحفوظات والسجل والتبويبات والكوكيز والبصمة وتُزامَن مع حساب KUN الخاص بك لتبقى متاحة عند الدخول من أي هاتف.",
                        color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
                "connection" -> {
                    SheetHeading("اتصال وهوية هذا الملف", controller.activeProfileName)
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        StatusCard(
                            if (tab?.secureConnection == true) "اتصال HTTPS متحقق منه" else if (home) "لم تُفتح صفحة ويب بعد" else "لم يُثبت اتصال HTTPS آمن",
                            if (home) "ستظهر حالة الاتصال عند فتح موقع." else domain(tab?.uri.orEmpty()),
                            if (tab?.secureConnection == true) Icons.Default.Lock else Icons.Default.Info,
                        )
                        Text(controller.connectionLabel, fontWeight = FontWeight.SemiBold)
                        Text("${controller.languageLabel} · ${controller.timeZoneLabel}", color = colors.onSurfaceVariant)
                        controller.activeIdentity?.let { id ->
                            Surface(
                                shape = RoundedCornerShape(16.dp),
                                color = colors.surfaceVariant.copy(alpha = 0.55f),
                                border = BorderStroke(1.dp, colors.outlineVariant),
                            ) {
                                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    Text("بصمة الملف المقفلة سحابيًا", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge)
                                    Text("الجهاز: ${BrowserIdentity.labelFor(id.vendor, id.renderer)}", style = MaterialTheme.typography.bodySmall)
                                    Text("معالج الرسوميات (WebGL): ${id.vendor} · ${id.renderer}", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                    Text("الشاشة: ${id.width}×${id.height} (${id.pixelRatio}x) · ${id.platform}", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                    Text("المعرّف: ${id.seed.take(16)}…", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                    Text(id.userAgent, style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
                                }
                            }
                        }
                        Text("تُطبَّق البصمة على مستوى محرك Gecko الأصلي (HTTP، DOM، الإطارات، WebGL، والـ Workers) وتبقى مطابقة تمامًا على جميع أجهزتك.",
                            color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        Text(when {
                            controller.directConnection ->
                                "WebRTC مباشر مع حجب مرشّحات الشبكة المحلية. قد تكشف اتصالات STUN/TURN عنوانك العام."
                            controller.udpProxyActive ->
                                "البروكسي يدعم UDP (SOCKS5 UDP ASSOCIATE) · يتم تمرير اتصال WebRTC عبر البروكسي بأمان مع حجب عنوانك المحلي."
                            else ->
                                "بروكسي TCP فقط · WebRTC مقيّد عبر البروكسي لمنع أي تسريب لعنوان IP الحقيقي."
                        },
                            color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        Text(if (controller.directConnection)
                            "هذا اتصال مباشر بلا بروكسي؛ قد يظهر عنوان اتصالك العام للمواقع."
                        else "إعدادات البروكسي معزولة لهذا الملف. هذه الواجهة لا تعني إجراء تدقيق لتسريبات الشبكة.",
                            color = if (controller.directConnection) colors.error else colors.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyMedium)
                    }
                }
                else -> {
                    SheetHeading("مساحتك، تحت السيطرة", controller.activeProfileName)
                    Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                            TextButton(onClick = { controller.goBack(); panel = null },
                                enabled = tab?.canGoBack == true) {
                                Icon(Icons.AutoMirrored.Filled.ArrowBack, null, Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("رجوع")
                            }
                            TextButton(onClick = { controller.goHome(); panel = null },
                                enabled = controller.connectionReady) {
                                Icon(Icons.Default.Home, null, Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("الرئيسية")
                            }
                            TextButton(onClick = { controller.goForward(); panel = null },
                                enabled = tab?.canGoForward == true) {
                                Text("التالي")
                                Spacer(Modifier.width(6.dp))
                                Icon(Icons.AutoMirrored.Filled.ArrowForward, null, Modifier.size(18.dp))
                            }
                        }
                        MenuRow(Icons.Default.Add, "تبويب جديد", enabled = controller.connectionReady) { addTab(false) }
                        MenuRow(Icons.Default.Lock, "تبويب خاص", "لا يُحفظ السجل أو التبويب", controller.connectionReady) { addTab(true) }
                        val saved = controller.library.bookmarks.any { it.url == tab?.uri }
                        MenuRow(Icons.Default.Star, if (saved) "إزالة من المحفوظات" else "حفظ هذه الصفحة",
                            enabled = !home && controller.connectionReady) {
                            if (saved) {
                                tab?.let { controller.removeBookmark(it.uri) }
                                feedback = "أُزيلت الصفحة من المحفوظات"
                            } else if (controller.addBookmark()) feedback = "أُضيفت الصفحة إلى المحفوظات"
                            panel = null
                        }
                        MenuRow(Icons.Default.Star, "المحفوظات", "${controller.library.bookmarks.size} صفحة") { panel = "bookmarks" }
                        MenuRow(Icons.Default.DateRange, "سجل التصفح") { panel = "history" }
                        MenuRow(Icons.Default.Share, "مشاركة الرابط", enabled = !home) {
                            runCatching {
                                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"; putExtra(Intent.EXTRA_TEXT, tab?.uri)
                                }, "مشاركة الرابط"))
                            }.onFailure { feedback = "لا يوجد تطبيق متاح للمشاركة." }
                            panel = null
                        }
                        HorizontalDivider(Modifier.padding(vertical = 8.dp), color = colors.outlineVariant)
                        MenuRow(Icons.Default.Settings, "المظهر والإعدادات") { panel = "settings" }
                        MenuRow(Icons.Default.Info, "الاتصال والبصمة والخصوصية") { panel = "connection" }
                        MenuRow(Icons.Default.Refresh, "حفظ ومزامنة الكوكيز إلى السحابة", "إغلاق الجلسة بأمان ورفع الكوكيز والبيانات لحسابك") {
                            panel = null; controller.openProfileManager(syncToCloud = true)
                        }
                        MenuRow(Icons.Default.AccountCircle, "إدارة ملفات التصفح", "تغيير الملف أو إعداد الاتصال") {
                            panel = null; controller.openProfileManager(syncToCloud = true)
                        }
                    }
                }
            }
        }
    }
    confirmation?.let { kind ->
        AlertDialog(
            onDismissRequest = { confirmation = null },
            icon = { Icon(Icons.Default.Delete, null) },
            title = { Text(if (kind == "history") "مسح سجل هذا الملف؟" else "مسح بيانات التصفح؟") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(if (kind == "history") "ستُحذف الزيارات فقط. المحفوظات والكوكيز والتبويبات لن تتغير."
                    else "ستُغلق التبويبات وتُمسح الكوكيز وجلسات تسجيل الدخول والسجل لهذا الملف فقط. هوية الخصوصية وبقية الملفات لن تتغير.")
                    if (kind == "data") Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(clearBookmarks, { clearBookmarks = it })
                        Text("حذف المحفوظات أيضًا")
                    }
                }
            },
            confirmButton = { TextButton(onClick = {
                if (kind == "history") controller.clearHistory() else controller.clearBrowsingData(clearBookmarks)
                confirmation = null; clearBookmarks = false
            }) { Text("مسح البيانات", color = colors.error) } },
            dismissButton = { TextButton(onClick = { confirmation = null }) { Text("إلغاء") } },
        )
    }
}

@Composable
internal fun BrowserAddressBar(value: String, onValue: (String) -> Unit, onEditing: (Boolean) -> Unit,
                       editing: Boolean, home: Boolean, secure: Boolean, loading: Boolean,
                       focus: FocusRequester, onSubmit: () -> Unit, onRefresh: () -> Unit, onSecurity: () -> Unit,
                       tabCount: Int = 0, onTabs: () -> Unit = {}, onMenu: () -> Unit = {}) {
    val colors = MaterialTheme.colorScheme
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            color = colors.surfaceVariant, shape = RoundedCornerShape(22.dp),
            border = BorderStroke(1.dp, if (editing) colors.primary else colors.outlineVariant)) {
            Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onSecurity) {
                    Icon(if (secure) Icons.Default.Lock else if (home) Icons.Default.Search else Icons.Default.Info,
                        if (secure) "عرض تفاصيل الاتصال المشفّر" else "عرض تفاصيل الاتصال",
                        tint = if (secure) colors.secondary else colors.onSurfaceVariant, modifier = Modifier.size(20.dp))
                }
                BasicTextField(
                    value, onValue,
                    Modifier.weight(1f).heightIn(min = 48.dp).wrapContentHeight()
                        .semantics { contentDescription = "شريط العنوان والبحث" }
                        .focusRequester(focus).onFocusChanged { onEditing(it.isFocused) },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.onSurface, textDirection = TextDirection.ContentOrLtr),
                    cursorBrush = SolidColor(colors.primary),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { onSubmit() }),
                    decorationBox = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (value.isEmpty()) Text("ابحث أو أدخل عنوانًا", color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                            inner()
                        }
                    },
                )
                if (editing && value.isNotEmpty()) {
                    IconButton(onClick = { onValue("") }) {
                        Icon(Icons.Default.Close, "مسح النص", tint = colors.onSurfaceVariant, modifier = Modifier.size(19.dp))
                    }
                }
                IconButton(onClick = if (editing) onSubmit else onRefresh, enabled = editing || !home) {
                    Icon(if (editing) Icons.AutoMirrored.Filled.ArrowForward else if (loading) Icons.Default.Close else Icons.Default.Refresh,
                        if (editing) "فتح العنوان أو البحث" else if (loading) "إيقاف التحميل" else "تحديث الصفحة",
                        tint = colors.primary, modifier = Modifier.size(21.dp))
                }
                if (!home && !editing) {
                    IconButton(onClick = onTabs, modifier = Modifier.semantics {
                        contentDescription = "التبويبات المفتوحة: $tabCount"
                    }) {
                        Surface(Modifier.size(24.dp), shape = RoundedCornerShape(6.dp),
                            color = Color.Transparent, border = BorderStroke(1.5.dp, colors.onSurfaceVariant)) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(tabCount.toString(), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    IconButton(onClick = onMenu) { Icon(Icons.Default.MoreVert, "قائمة المتصفح") }
                }
            }
        }
    }
}

internal data class BrowserStartState(val profileName: String, val direct: Boolean, val library: BrowserLibrary)

@Composable
internal fun BrowserStartPage(state: BrowserStartState, onSearch: () -> Unit, onNavigate: (String) -> Unit, onPanel: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val searchHome = when (state.library.searchEngine) {
        "google" -> "https://www.google.com/"
        "brave" -> "https://search.brave.com/"
        else -> "https://duckduckgo.com/"
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
        verticalArrangement = Arrangement.spacedBy(24.dp)) {
        Spacer(Modifier.height(8.dp))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Surface(shape = RoundedCornerShape(14.dp), color = colors.primaryContainer) {
                Image(painterResource(R.drawable.priva_icon), contentDescription = null, modifier = Modifier.size(52.dp))
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.app_name), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Black)
                Text("مساحة تصفح مستقلة", color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
            }
            IconButton(onClick = { onPanel("settings") }) { Icon(Icons.Default.Settings, "الإعدادات", tint = colors.onSurfaceVariant) }
        }
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("تصفّح بطريقتك.", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
            Text("صفحة جديدة، وتركيز على ما يهمك.", color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
        Surface(onClick = onSearch, shape = RoundedCornerShape(24.dp),
            color = colors.surface, border = BorderStroke(1.dp, colors.outlineVariant)) {
            Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.Search, null, tint = colors.primary)
                Text("إلى أين اليوم؟", Modifier.weight(1f).padding(horizontal = 12.dp), color = colors.onSurfaceVariant)
                Icon(Icons.AutoMirrored.Filled.ArrowForward, null, tint = colors.primary, modifier = Modifier.size(20.dp))
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            SettingLabel("اختصارات سريعة")
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                listOf("بحث" to searchHome, "Wikipedia" to "https://ar.wikipedia.org/",
                    "YouTube" to "https://m.youtube.com/", "GitHub" to "https://github.com/").forEach { (label, url) ->
                    Column(Modifier.weight(1f).clip(RoundedCornerShape(20.dp)).clickable { onNavigate(url) }.padding(vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        Surface(Modifier.size(52.dp), shape = RoundedCornerShape(18.dp), color = colors.surfaceVariant) {
                            Box(contentAlignment = Alignment.Center) {
                                if (label == "بحث") Icon(Icons.Default.Search, null, tint = colors.primary)
                                else Text(label.take(1), color = colors.primary, fontWeight = FontWeight.Bold, fontSize = 21.sp)
                            }
                        }
                        Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        }
        Surface(shape = RoundedCornerShape(24.dp), color = colors.primaryContainer) {
            Column(Modifier.fillMaxWidth().background(Brush.horizontalGradient(listOf(colors.primaryContainer, colors.surfaceVariant)))
                .padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.AccountCircle, null, tint = colors.primary)
                    Text(state.profileName, Modifier.weight(1f).padding(horizontal = 10.dp), fontWeight = FontWeight.Bold)
                    TextButton(onClick = { onPanel("connection") }) { Text("التفاصيل") }
                }
                Text(if (state.direct) "اتصال مباشر · بدون بروكسي" else "إعدادات بروكسي مستقلة لهذا الملف",
                    color = colors.onPrimaryContainer, style = MaterialTheme.typography.bodySmall)
                if (state.direct) Text("قد يظهر عنوان اتصالك الحقيقي للمواقع.", color = colors.error,
                    style = MaterialTheme.typography.labelSmall)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    AssistChip(onClick = { onPanel("bookmarks") }, label = { Text("${state.library.bookmarks.size} محفوظة") },
                        leadingIcon = { Icon(Icons.Default.Star, null, Modifier.size(16.dp)) })
                    AssistChip(onClick = { onPanel("history") }, label = { Text("السجل") },
                        leadingIcon = { Icon(Icons.Default.DateRange, null, Modifier.size(16.dp)) })
                }
            }
        }
        val recent = state.library.bookmarks.take(3).ifEmpty { state.library.history.take(3) }
        if (recent.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(if (state.library.bookmarks.isNotEmpty()) "قريبة منك" else "تابع من حيث توقفت",
                    Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                TextButton(onClick = { onPanel(if (state.library.bookmarks.isNotEmpty()) "bookmarks" else "history") }) { Text("عرض الكل") }
            }
            recent.forEach { page -> PageRow(page, onClick = { onNavigate(page.url) }) }
        }
        Text("البيانات محفوظة محليًا داخل هذا الملف فقط.", color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(bottom = 12.dp))
    }
}

@Composable
internal fun BrowserNavigationDock(home: Boolean, back: Boolean, forward: Boolean, count: Int, ready: Boolean,
                           onBack: () -> Unit, onForward: () -> Unit, onHome: () -> Unit, onTabs: () -> Unit, onMenu: () -> Unit) {
    if (!home) return
    val colors = MaterialTheme.colorScheme
    Surface(color = colors.surface, border = BorderStroke(1.dp, colors.outlineVariant),
        shape = RoundedCornerShape(26.dp), modifier = Modifier.fillMaxWidth()
            .semantics { contentDescription = "أدوات الصفحة الرئيسية" }
            .padding(horizontal = 16.dp, vertical = 10.dp)) {
        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
            Row(Modifier.fillMaxWidth().padding(vertical = 7.dp, horizontal = 5.dp),
                horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                IconButton(onBack, enabled = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "رجوع") }
                IconButton(onForward, enabled = forward) { Icon(Icons.AutoMirrored.Filled.ArrowForward, "التالي") }
                FilledTonalIconButton(onHome, enabled = ready) {
                    Icon(Icons.Default.Home, "الرئيسية", tint = if (home) colors.primary else colors.onSurfaceVariant)
                }
                IconButton(onTabs, enabled = ready, modifier = Modifier.semantics { contentDescription = "التبويبات المفتوحة: $count" }) {
                    Surface(Modifier.size(25.dp), shape = RoundedCornerShape(7.dp), color = Color.Transparent,
                        border = BorderStroke(1.8.dp, colors.onSurface)) {
                        Box(contentAlignment = Alignment.Center) { Text(count.toString(), fontSize = 12.sp, fontWeight = FontWeight.Bold) }
                    }
                }
                IconButton(onMenu) { Icon(Icons.Default.Menu, "قائمة المتصفح") }
            }
        }
    }
}

@Composable
private fun TabCard(tab: BrowserTab, selected: Boolean, onSelect: () -> Unit, onClose: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(onClick = onSelect, shape = RoundedCornerShape(22.dp), color = if (selected) colors.primaryContainer else colors.surfaceVariant,
        border = BorderStroke(if (selected) 2.dp else 1.dp, if (selected) colors.primary else colors.outlineVariant)) {
        Column(Modifier.fillMaxWidth().heightIn(min = 170.dp).padding(start = 14.dp, end = 4.dp, bottom = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(if (tab.privateMode) Icons.Default.Lock else Icons.Default.Search, null, Modifier.size(19.dp), tint = colors.primary)
                Text(if (tab.privateMode) "خاص" else if (selected) "الحالي" else "تبويب", Modifier.weight(1f).padding(start = 6.dp),
                    style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
                IconButton(onClose) { Icon(Icons.Default.Close, "إغلاق ${tab.title}", Modifier.size(19.dp)) }
            }
            Spacer(Modifier.height(14.dp))
            Text(tab.title, Modifier.padding(end = 10.dp), maxLines = 2, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Text(if (tab.uri.isBlank() || tab.uri == "about:blank") "صفحة بداية" else domain(tab.uri),
                Modifier.padding(end = 10.dp), maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
        }
    }
}

@Composable
private fun PageRow(page: BrowserPage, showTime: Boolean = false, onClick: () -> Unit, onDelete: (() -> Unit)? = null) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).clickable(onClick = onClick).padding(vertical = 8.dp, horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Surface(Modifier.size(44.dp), shape = RoundedCornerShape(14.dp), color = colors.surfaceVariant) {
            Box(contentAlignment = Alignment.Center) { Text(domain(page.url).take(1).uppercase(),
                fontWeight = FontWeight.Bold, color = colors.primary, fontSize = 18.sp) }
        }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(page.title.ifBlank { domain(page.url) }, maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Text(domain(page.url), maxLines = 1, overflow = TextOverflow.Ellipsis,
                color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
            if (showTime && page.time > 0) Text(DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(page.time)),
                color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
        }
        if (onDelete != null) IconButton(onDelete) {
            Icon(Icons.Default.Delete, "إزالة ${page.title.ifBlank { domain(page.url) }}", tint = colors.onSurfaceVariant, modifier = Modifier.size(20.dp))
        }
    }
}

@Composable
private fun SheetHeading(title: String, subtitle: String) {
    Column(Modifier.padding(horizontal = 24.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun SettingLabel(text: String) { Text(text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold) }

@Composable
private fun MenuRow(icon: ImageVector, title: String, description: String? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).clickable(enabled = enabled, onClick = onClick).padding(14.dp).heightIn(min = 28.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Icon(icon, null, Modifier.size(23.dp), tint = if (enabled) colors.primary else colors.onSurface.copy(alpha = .38f))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, color = colors.onSurface.copy(alpha = if (enabled) 1f else .38f), style = MaterialTheme.typography.bodyMedium)
            if (description != null) Text(description, color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable
private fun SettingSwitch(title: String, description: String, checked: Boolean, onChecked: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(title, fontWeight = FontWeight.SemiBold)
            Text(description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked, onChecked, modifier = Modifier.semantics { contentDescription = title })
    }
}

@Composable
private fun StatusCard(title: String, description: String, icon: ImageVector) {
    Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Row(Modifier.fillMaxWidth().padding(18.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = MaterialTheme.colorScheme.primary)
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(title, fontWeight = FontWeight.SemiBold)
                Text(description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun CompactEmpty(icon: ImageVector, title: String, subtitle: String) {
    Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(icon, null, Modifier.size(36.dp), tint = MaterialTheme.colorScheme.primary)
        Text(title, fontWeight = FontWeight.SemiBold)
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun BrowserEmptyState(icon: ImageVector, title: String, subtitle: String, action: String, onAction: () -> Unit,
                              secondary: String? = null, onSecondary: (() -> Unit)? = null) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background), contentAlignment = Alignment.Center) {
        Column(Modifier.padding(28.dp).verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(18.dp)) {
            CompactEmpty(icon, title, subtitle)
            Button(onAction) { Text(action) }
            if (secondary != null && onSecondary != null) TextButton(onSecondary) { Text(secondary) }
        }
    }
}
