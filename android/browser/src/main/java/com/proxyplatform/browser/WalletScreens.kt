package com.proxyplatform.browser

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

@Composable
internal fun AccountScreen(email: String, onBack: () -> Unit, onWallet: () -> Unit, onLogout: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, null); Text(tr("رجوع")) }
            Text(tr("حسابي"), Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            TextButton(onClick = onLogout) { Text(tr("خروج")) }
        }
        Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(22.dp), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
            Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                Text(tr("بيانات الحساب"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Text(email, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Card(onClick = onWallet, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(22.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
            Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Icon(Icons.Default.AccountCircle, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                Column(Modifier.weight(1f)) {
                    Text(tr("المحفظة"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text(tr("عرض الرصيد وشحنه عبر USDT BEP20"), style = MaterialTheme.typography.bodySmall)
                }
                Text("›", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary)
            }
        }
        Spacer(Modifier.height(8.dp))
        Text(tr("إدارة جلساتك وبيانات حسابك من مكان واحد."), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun WalletScreen(api: BrowserApi, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var amount by remember { mutableStateOf("") }
    var txid by remember { mutableStateOf("") }
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var balance by remember { mutableStateOf("—") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    fun refreshBalance() {
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api.loadWallet() } }
                .onSuccess { response ->
                    val row = response.optJSONObject("data")
                    balance = row?.optString("balance")?.takeIf(String::isNotBlank) ?: "0.00"
                }
                .onFailure { error = it.message ?: tr("تعذر تحميل الرصيد.") }
        }
    }
    androidx.compose.runtime.LaunchedEffect(Unit) { refreshBalance() }

    Column(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, null); Text(tr("رجوع")) }
            Text(tr("المحفظة"), Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            TextButton(onClick = ::refreshBalance) { Icon(Icons.Default.Refresh, null); Text(tr("تحديث")) }
        }
        Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(22.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
            Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(tr("رصيدك"), style = MaterialTheme.typography.labelLarge)
                Text("$balance USD", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold)
            }
        }
        Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(22.dp), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
            Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(tr("شحن المحفظة"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.secondaryContainer) {
                    Text("USDT · BEP20", Modifier.fillMaxWidth().padding(13.dp), fontWeight = FontWeight.Bold)
                }
                if (data == null) {
                    Text(tr("أدخل مبلغ الشحن المطلوب بعملة USDT."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedTextField(amount, { amount = it.filter { ch -> ch.isDigit() || ch == '.' }.take(18); error = null },
                        Modifier.fillMaxWidth(), label = { Text(tr("المبلغ (USDT)")) }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), shape = RoundedCornerShape(14.dp))
                    Button(onClick = {
                        val value = amount.toBigDecimalOrNull()
                        if (value == null || value <= java.math.BigDecimal.ZERO) { error = tr("أدخل مبلغًا صحيحًا أكبر من صفر."); return@Button }
                        busy = true; error = null
                        scope.launch {
                            runCatching { withContext(Dispatchers.IO) { api.createWalletTopup(value.toPlainString()) } }
                                .onSuccess { response -> data = response.optJSONObject("data"); if (data == null) error = tr("تعذر إنشاء طلب الشحن.") }
                                .onFailure { error = it.message ?: tr("تعذر إنشاء طلب الشحن.") }
                            busy = false
                        }
                    }, enabled = !busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp)) {
                        if (busy) CircularProgressIndicator() else Text(tr("متابعة إلى الدفع"), fontWeight = FontWeight.Bold)
                    }
                } else {
                    val payment = data?.optJSONObject("payment")
                    val method = data?.optJSONObject("method")
                    val address = payment?.optString("address")?.takeIf(String::isNotBlank) ?: method?.optString("address").orEmpty()
                    Text(tr("حوّل {0} USDT على شبكة BEP20 إلى العنوان التالي فقط:", payment?.optString("payAmount")?.takeIf(String::isNotBlank) ?: amount), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(address.ifBlank { tr("العنوان غير مهيأ. تواصل مع الدعم.") }, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            TextButton(onClick = { if (address.isNotBlank()) clipboard.setText(AnnotatedString(address)) }, enabled = address.isNotBlank()) { Text(tr("نسخ")) }
                        }
                    }
                    Text(tr("بعد إتمام التحويل، أدخل TXID للتحقق من وصول المبلغ إلى العنوان الصحيح."), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                    OutlinedTextField(txid, { txid = it.trim(); error = null }, Modifier.fillMaxWidth(), label = { Text(tr("TXID / رقم المعاملة")) }, singleLine = true, shape = RoundedCornerShape(14.dp))
                    Button(onClick = {
                        if (txid.length !in 20..255) { error = tr("أدخل TXID صالحًا."); return@Button }
                        busy = true; error = null; message = null
                        scope.launch {
                            runCatching { withContext(Dispatchers.IO) { api.verifyWalletTopup(data!!.optString("id"), txid) } }
                                .onSuccess { response ->
                                    message = response.optString("message").ifBlank { tr("تم إرسال الطلب للتحقق. سيظهر الرصيد بعد تأكيد المعاملة.") }
                                    if (response.optJSONObject("data")?.optString("status") == "verified") refreshBalance()
                                }
                                .onFailure { error = it.message ?: tr("تعذر التحقق من المعاملة.") }
                            busy = false
                        }
                    }, enabled = !busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp)) {
                        if (busy) CircularProgressIndicator() else Text(tr("تأكيد الطلب والتحقق"), fontWeight = FontWeight.Bold)
                    }
                    OutlinedButton(onClick = { data = null; txid = ""; message = null }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(tr("إلغاء الطلب")) }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                message?.let { Text(it, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}
