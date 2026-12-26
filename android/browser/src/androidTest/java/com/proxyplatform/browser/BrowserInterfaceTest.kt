package com.proxyplatform.browser

import android.graphics.Bitmap
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.SoftwareKeyboardController
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Real Android/Compose smoke tests with deterministic local data and no external account calls. */
@RunWith(AndroidJUnit4::class)
class BrowserInterfaceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun languageDropdownTranslatesSignInAndFlipsDirection() {
        val context = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext
        AppLanguage.select(context, AppLanguage.ARABIC)
        try {
            compose.setContent {
                BrowserTheme("light") {
                    CompositionLocalProvider(LocalLayoutDirection provides AppLanguage.current.direction) {
                        Surface {
                            androidx.compose.foundation.layout.Column {
                                LanguageBar { AppLanguage.select(context, it) }
                                AuthPortal(false, "", "", "", false, null, {}, {}, {}, {}, {})
                            }
                        }
                    }
                }
            }
            val selector = "Language / اللغة / भाषा"
            compose.onNodeWithText("البريد الإلكتروني").assertExists()
            compose.onNodeWithContentDescription(selector).performClick()
            compose.onNodeWithText("English").performClick()
            compose.onNodeWithText("Email").assertExists()
            compose.onNodeWithText("Welcome back").assertExists()
            screenshot("language-english")
            compose.onNodeWithContentDescription(selector).performClick()
            compose.onNodeWithText("हिन्दी").performClick()
            compose.onNodeWithText("ईमेल").assertExists()
            screenshot("language-hindi")
            AppLanguage.load(context)
            compose.runOnIdle { assertEquals(AppLanguage.HINDI, AppLanguage.current) }
        } finally {
            AppLanguage.select(context, AppLanguage.ARABIC)
        }
    }

    private fun screenshot(name: String) {
        compose.waitForIdle()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val output = File(context.getExternalFilesDir(null), "ui-screenshots/$name.png")
        output.parentFile?.mkdirs()
        output.outputStream().use { compose.onRoot().captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Composable
    private fun Home(mode: String, onSearch: () -> Unit = {}, onPanel: (String) -> Unit = {}) {
        val focus = remember { FocusRequester() }
        BrowserTheme(mode) {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                        BrowserAddressBar("", {}, {}, false, true, false, false, focus, {}, {}, {})
                        Box(Modifier.weight(1f)) {
                            BrowserStartPage(
                                BrowserStartState("مساحة العمل", false, BrowserLibrary()),
                                onSearch, {}, onPanel,
                            )
                        }
                        BrowserNavigationDock(true, false, false, 3, true, {}, {}, {}, {}, {})
                    }
                }
            }
        }
    }

    @Test fun darkHomeShowsAccessibleActionsAndSearchResponds() {
        var searched = false
        compose.setContent { Home("dark", onSearch = { searched = true }) }
        compose.onNodeWithText("ابحث أو أدخل عنوان موقع").assertIsDisplayed().performClick()
        compose.runOnIdle { assertTrue(searched) }
        compose.onNodeWithContentDescription("قائمة المتصفح").assertIsDisplayed()
        compose.onNodeWithContentDescription("التبويبات المفتوحة: 3").assertIsDisplayed()
        screenshot("home-dark")
    }

    @Test fun lightHomeSettingsActionResponds() {
        var opened = ""
        compose.setContent { Home("light", onPanel = { opened = it }) }
        compose.onNodeWithContentDescription("الإعدادات").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals("settings", opened) }
        screenshot("home-light")
    }

    @Test fun resultPageHasTopActionsWithoutBottomDock() {
        var opened = ""
        compose.setContent {
            val focus = remember { FocusRequester() }
            BrowserTheme("dark") {
                Column {
                    BrowserAddressBar("https://example.com/", {}, {}, false, false,
                        true, false, focus, {}, {}, {}, tabCount = 2,
                        onTabs = { opened = "tabs" }, onMenu = { opened = "menu" })
                    BrowserNavigationDock(false, true, false, 2, true, {}, {}, {}, {}, {})
                }
            }
        }
        compose.onNodeWithContentDescription("أدوات الصفحة الرئيسية").assertDoesNotExist()
        compose.onNodeWithContentDescription("شريط العنوان والبحث").assertIsDisplayed()
        compose.onNodeWithContentDescription("التبويبات المفتوحة: 2").performClick()
        compose.runOnIdle { assertEquals("tabs", opened) }
        compose.onNodeWithContentDescription("قائمة المتصفح").performClick()
        compose.runOnIdle { assertEquals("menu", opened) }
        screenshot("result-toolbar-dark")
    }

    @Test fun returningHomeRestoresTheDock() {
        var home by mutableStateOf(false)
        compose.setContent {
            BrowserTheme("light") {
                BrowserNavigationDock(home, false, false, 1, true, {}, {}, {}, {}, {})
            }
        }
        compose.onNodeWithContentDescription("أدوات الصفحة الرئيسية").assertDoesNotExist()
        compose.runOnIdle { home = true }
        compose.onNodeWithContentDescription("أدوات الصفحة الرئيسية").assertIsDisplayed()
    }

    @Test fun editingKeepsTheAddressFieldAndSubmitActionAvailable() {
        compose.setContent {
            val focus = remember { FocusRequester() }
            BrowserTheme("light") {
                BrowserAddressBar("بحث جديد", {}, {}, true, false, false, false,
                    focus, {}, {}, {}, tabCount = 2)
            }
        }
        compose.onNodeWithContentDescription("شريط العنوان والبحث").assertIsDisplayed()
        compose.onNodeWithContentDescription("فتح العنوان أو البحث").assertIsDisplayed()
        compose.onNodeWithContentDescription("قائمة المتصفح").assertDoesNotExist()
        compose.onNodeWithContentDescription("التبويبات المفتوحة: 2").assertDoesNotExist()
    }

    @Test fun loginFormAcceptsInputWithoutSendingIt() {
        var email = ""
        var password = ""
        var submitted = false
        var keyboard: SoftwareKeyboardController? = null
        compose.setContent {
            keyboard = LocalSoftwareKeyboardController.current
            var emailValue by remember { mutableStateOf("") }
            var passwordValue by remember { mutableStateOf("") }
            BrowserTheme("dark") {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    Surface {
                        AuthPortal(false, "", emailValue, passwordValue, false, null,
                            {}, { emailValue = it; email = it }, { passwordValue = it; password = it },
                            {}, { submitted = true })
                    }
                }
            }
        }
        compose.onNodeWithText("البريد الإلكتروني").performScrollTo().performTextInput("test@example.com")
        compose.onNodeWithText("كلمة المرور").performScrollTo().performTextInput("local-test-only")
        compose.runOnIdle {
            assertEquals("test@example.com", email)
            assertEquals("local-test-only", password)
            assertTrue(!submitted)
        }
        compose.runOnIdle { keyboard?.hide() }
        compose.onNodeWithText("Priva").performScrollTo().assertIsDisplayed()
        compose.onRoot().performTouchInput { swipeDown() }
        screenshot("account-dark")
    }
}
