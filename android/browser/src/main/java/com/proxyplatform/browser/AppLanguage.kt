package com.proxyplatform.browser

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/**
 * Portal interface language. Arabic is the default and the source text.
 * The browsing screens run in a separate process and are not affected.
 */
internal enum class AppLanguage(val tag: String, val nativeName: String) {
    ARABIC("ar", "العربية"),
    ENGLISH("en", "English"),
    HINDI("hi", "हिन्दी");

    val direction get() = if (this == ARABIC) LayoutDirection.Rtl else LayoutDirection.Ltr

    companion object {
        private const val PREFERENCES = "app_language"
        private const val KEY = "tag"

        /** Compose state: every screen reading [tr] redraws when it changes. */
        var current by mutableStateOf(ARABIC)
            private set

        fun load(context: Context) {
            val tag = context.getSharedPreferences(PREFERENCES, 0).getString(KEY, null)
            current = entries.firstOrNull { it.tag == tag } ?: ARABIC
        }

        fun select(context: Context, language: AppLanguage) {
            current = language
            context.getSharedPreferences(PREFERENCES, 0).edit().putString(KEY, language.tag).apply()
        }
    }
}

private val PLACEHOLDER = Regex("\\{(\\d+)\\}")

/** Translates an Arabic source string; `{0}`, `{1}`… are replaced by [args]. Unknown text is kept. */
internal fun tr(arabic: String, vararg args: Any?): String {
    val text = when (AppLanguage.current) {
        AppLanguage.ARABIC -> arabic
        AppLanguage.ENGLISH -> TRANSLATIONS[arabic]?.en ?: arabic
        AppLanguage.HINDI -> TRANSLATIONS[arabic]?.hi ?: arabic
    }
    if (args.isEmpty()) return text
    return PLACEHOLDER.replace(text) { args[it.groupValues[1].toInt()].toString() }
}

/** The dropdown pinned above every portal screen, including sign-in. */
@Composable
internal fun LanguageBar(onSelect: (AppLanguage) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp)) {
        Spacer(Modifier.weight(1f))
        Box {
            OutlinedButton(
                onClick = { expanded = true },
                modifier = Modifier.semantics { contentDescription = "Language / اللغة / भाषा" },
            ) {
                Text("🌐  ${AppLanguage.current.nativeName}", style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.width(4.dp))
                Icon(Icons.Default.ArrowDropDown, null)
            }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                AppLanguage.entries.forEach { language ->
                    DropdownMenuItem(
                        text = { Text(language.nativeName) },
                        trailingIcon = {
                            if (language == AppLanguage.current) Icon(Icons.Default.Check, null)
                        },
                        onClick = { expanded = false; onSelect(language) },
                    )
                }
            }
        }
    }
}
