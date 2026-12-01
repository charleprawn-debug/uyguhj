package com.proxyplatform.browser

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

private val NightColors = darkColorScheme(
    primary = Color(0xFFC3B5FF), onPrimary = Color(0xFF25134D),
    primaryContainer = Color(0xFF302646), onPrimaryContainer = Color(0xFFEADDFF),
    secondary = Color(0xFF8ADCCB), onSecondary = Color(0xFF073B32),
    background = Color(0xFF0C0D14), onBackground = Color(0xFFF4F2FC),
    surface = Color(0xFF14151F), onSurface = Color(0xFFF4F2FC),
    surfaceVariant = Color(0xFF222330), onSurfaceVariant = Color(0xFFB5B2C7),
    outline = Color(0xFF494655), outlineVariant = Color(0xFF30303E),
    error = Color(0xFFFFB4AB), onError = Color(0xFF690005),
)
private val DayColors = lightColorScheme(
    primary = Color(0xFF6541C5), onPrimary = Color.White,
    primaryContainer = Color(0xFFECE5FF), onPrimaryContainer = Color(0xFF29124F),
    secondary = Color(0xFF006C5B), onSecondary = Color.White,
    background = Color(0xFFF8F7FC), onBackground = Color(0xFF1A1824),
    surface = Color.White, onSurface = Color(0xFF1A1824),
    surfaceVariant = Color(0xFFEFEDF5), onSurfaceVariant = Color(0xFF625D71),
    outline = Color(0xFF827B90), outlineVariant = Color(0xFFE4DFED),
    error = Color(0xFFB3261E), onError = Color.White,
)

@Composable
internal fun BrowserTheme(mode: String = "system", content: @Composable () -> Unit) {
    val dark = when (mode) { "dark" -> true; "light" -> false; else -> isSystemInDarkTheme() }
    val view = LocalView.current
    if (!view.isInEditMode) SideEffect {
        val window = (view.context as? android.app.Activity)?.window
        if (window != null) WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }
    MaterialTheme(colorScheme = if (dark) NightColors else DayColors, content = content)
}
