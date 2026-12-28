package com.proxyplatform.browser

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Links the admin set for reaching support; null when that channel is not offered. */
internal data class SupportLinks(val whatsapp: String?, val telegram: String?)

/** Opens the messaging app straight on the support chat, or the web link without one. */
private fun openSupport(context: Context, link: String): Boolean {
    val web = Uri.parse(link)
    val account = web.lastPathSegment.orEmpty()
    val app = Uri.parse(
        when {
            web.host == "wa.me" -> "whatsapp://send?phone=$account"
            account.startsWith("+") -> "tg://resolve?phone=${account.drop(1)}"
            else -> "tg://resolve?domain=$account"
        },
    )
    return listOf(app, web).any { target ->
        runCatching {
            context.startActivity(Intent(Intent.ACTION_VIEW, target).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }.isSuccess
    }
}

/** Bottom sheet with the WhatsApp and Telegram choices. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SupportSheet(api: BrowserApi, onDismiss: () -> Unit) {
    val context = LocalContext.current
    var links by remember { mutableStateOf<SupportLinks?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }

    LaunchedEffect(attempt) {
        error = null
        runCatching { withContext(Dispatchers.IO) { api.loadSupport() } }
            .onSuccess { links = it }
            .onFailure { error = it.message ?: tr("تعذر تحميل حسابات الدعم.") }
    }

    fun open(link: String) {
        if (openSupport(context, link)) onDismiss() else error = tr("لا يوجد تطبيق يمكنه فتح هذا الرابط.")
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(tr("التواصل مع الدعم"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.ExtraBold)
            Text(tr("اختر الطريقة المناسبة لك"), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val current = links
            if (current == null && error == null) {
                CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
            }
            // The Telegram glyph is its own round badge; WhatsApp sits inside a green one.
            current?.whatsapp?.let {
                SupportOption(tr("واتساب"), R.drawable.ic_whatsapp, Color(0xFF25D366), 26) { open(it) }
            }
            current?.telegram?.let {
                SupportOption(tr("تلغرام"), R.drawable.ic_telegram, Color.White, 46) { open(it) }
            }
            if (current != null && current.whatsapp == null && current.telegram == null) {
                Text(tr("لم تتم إضافة حسابات الدعم بعد."), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            error?.let {
                Text(it, color = MaterialTheme.colorScheme.error)
                if (current == null) TextButton(onClick = { attempt++ }) { Text(tr("إعادة المحاولة")) }
            }
        }
    }
}

@Composable
private fun SupportOption(name: String, icon: Int, badge: Color, iconSize: Int, onClick: () -> Unit) {
    Card(
        onClick = onClick, modifier = Modifier.fillMaxWidth(), shape = PortalCardShape,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(46.dp).background(badge, CircleShape), contentAlignment = Alignment.Center) {
                Image(painterResource(icon), contentDescription = null, modifier = Modifier.size(iconSize.dp))
            }
            Text(name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text("›", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary)
        }
    }
}

/** The support button, with an optional line explaining when to use it. */
@Composable
internal fun SupportSection(api: BrowserApi, hint: String? = null) {
    var open by remember { mutableStateOf(false) }
    PortalCard {
        Text(tr("هل تحتاج مساعدة؟"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        if (hint != null) Text(hint, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) {
            Text(tr("التواصل مع الدعم"), fontWeight = FontWeight.Bold)
        }
    }
    if (open) SupportSheet(api) { open = false }
}
