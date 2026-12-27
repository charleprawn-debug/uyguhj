package com.proxyplatform.browser

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.math.BigDecimal
import java.math.RoundingMode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private fun JSONObject.money(key: String): BigDecimal =
    optString(key).toBigDecimalOrNull()?.setScale(2, RoundingMode.DOWN) ?: BigDecimal("0.00")

private fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key)

private fun JSONObject.rows(key: String): List<JSONObject> {
    val array = optJSONArray(key) ?: return emptyList()
    return (0 until array.length()).mapNotNull { array.optJSONObject(it) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ReferralScreen(api: BrowserApi, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var formOpen by remember { mutableStateOf(false) }
    var methodId by remember { mutableStateOf("") }
    var amount by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var formError by remember { mutableStateOf<String?>(null) }
    var confirming by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    // One id per distinct request: a retry reuses it, an edit replaces it.
    val requestId = remember(methodId, amount, address) { java.util.UUID.randomUUID().toString() }

    fun refresh() {
        loading = true
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api.loadReferrals() } }
                .onSuccess { data = it; error = null }
                .onFailure { error = it.message ?: tr("تعذر تحميل بيانات الإحالات.") }
            loading = false
        }
    }
    LaunchedEffect(Unit) { refresh() }
    BackHandler(onBack = onBack)

    val info = data
    val balance = info?.money("balance") ?: BigDecimal("0.00")
    val methods = info?.rows("methods").orEmpty()
    val method = methods.firstOrNull { it.optString("id") == methodId }
    val minimum = methods.minOfOrNull { it.money("min_amount") }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        PortalTopBar(tr("الإحالات"), onBack) {
            TextButton(onClick = ::refresh, enabled = !loading) { Text(tr("تحديث")) }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (info == null) {
            if (loading) CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
            else OutlinedButton(onClick = ::refresh, modifier = Modifier.fillMaxWidth()) { Text(tr("إعادة المحاولة")) }
        } else {
            PortalHero {
                Text(tr("رصيد الإحالة"), style = MaterialTheme.typography.labelLarge, color = Color.White.copy(alpha = 0.85f))
                Text("$balance USD", style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.ExtraBold)
                Text(tr("المسجلون بكودك: {0}", info.optInt("invitedCount")))
                Text(tr("إجمالي الأرباح: {0} USD", info.money("totalEarned")))
                Text(tr("إجمالي المسحوب: {0} USD", info.money("totalWithdrawn")))
            }
            PortalCard {
                Text(tr("كود الدعوة الخاص بك"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(info.text("code"), Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold, color = MaterialTheme.colorScheme.primary)
                    TextButton(onClick = { clipboard.setText(AnnotatedString(info.text("code"))); notice = tr("تم نسخ الكود.") }) { Text(tr("نسخ")) }
                }
                Text(
                    tr("تربح {0}% من كل شحن رصيد يقوم به من أنشأ حسابه بكودك.", info.optInt("ratePercent")),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            notice?.let { Text(it, color = MaterialTheme.colorScheme.primary) }

            PortalCard {
                Text(tr("سحب الأرباح"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                if (minimum == null) {
                    Text(tr("لا توجد طرق سحب متاحة حاليًا."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else if (!formOpen) {
                    if (balance < minimum) Text(tr("الحد الأدنى للسحب {0} USD.", minimum), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(onClick = { formOpen = true; notice = null; formError = null }, enabled = balance >= minimum, modifier = Modifier.fillMaxWidth(), shape = PortalButtonShape) {
                        Text(tr("طلب سحب"), fontWeight = FontWeight.Bold)
                    }
                } else {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        methods.forEach { item ->
                            val label = listOf(item.text("name"), item.text("network")).filter(String::isNotBlank).joinToString(" ")
                            FilterChip(selected = methodId == item.optString("id"), onClick = { methodId = item.optString("id"); formError = null }, label = { Text(label) })
                        }
                    }
                    method?.let {
                        if (it.text("instructions").isNotBlank()) Text(it.text("instructions"), style = MaterialTheme.typography.bodySmall)
                        Text(tr("الحد الأدنى للسحب {0} USD.", it.money("min_amount")), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    OutlinedTextField(
                        amount, { input -> amount = input.replace('٫', '.').replace(',', '.').filter { it.isDigit() || it == '.' }.take(12); formError = null },
                        Modifier.fillMaxWidth(), label = { Text(tr("المبلغ (USD)")) }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    )
                    OutlinedTextField(
                        address, { address = it.take(200); formError = null }, Modifier.fillMaxWidth(),
                        label = { Text(tr("عنوان الاستلام")) }, singleLine = true,
                    )
                    formError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    Button(onClick = {
                        val value = amount.toBigDecimalOrNull()
                        formError = when {
                            method == null -> tr("اختر طريقة السحب.")
                            value == null || value <= BigDecimal.ZERO || value.stripTrailingZeros().scale() > 2 -> tr("أدخل مبلغًا صالحًا.")
                            value < method.money("min_amount") -> tr("الحد الأدنى للسحب {0} USD.", method.money("min_amount"))
                            value > balance -> tr("رصيد الإحالة لا يكفي.")
                            address.trim().length < 4 -> tr("أدخل عنوان الاستلام.")
                            else -> null
                        }
                        confirming = formError == null
                    }, enabled = !sending, modifier = Modifier.fillMaxWidth(), shape = PortalButtonShape) {
                        if (sending) CircularProgressIndicator() else Text(tr("تأكيد طلب السحب"), fontWeight = FontWeight.Bold)
                    }
                    TextButton(onClick = { formOpen = false }, enabled = !sending, modifier = Modifier.fillMaxWidth()) { Text(tr("إلغاء")) }
                }
            }

            Text(tr("سجل طلبات السحب"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            val withdrawals = info.rows("withdrawals")
            if (withdrawals.isEmpty()) Text(tr("لا توجد طلبات سحب بعد."), color = MaterialTheme.colorScheme.onSurfaceVariant)
            withdrawals.forEach { row ->
                PortalCard {
                    val status = row.text("status")
                    Row(Modifier.fillMaxWidth()) {
                        Text("${row.money("amount")} USD", Modifier.weight(1f), fontWeight = FontWeight.Bold)
                        Text(
                            when (status) { "approved" -> tr("تم التحويل"); "rejected" -> tr("مرفوض"); else -> tr("قيد المراجعة") },
                            fontWeight = FontWeight.Bold,
                            color = when (status) { "approved" -> MaterialTheme.colorScheme.secondary; "rejected" -> MaterialTheme.colorScheme.error; else -> MaterialTheme.colorScheme.primary },
                        )
                    }
                    Text("${row.text("method_name")} ${row.text("network")} · ${row.text("created_at").take(10)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(row.text("address"), style = MaterialTheme.typography.bodySmall)
                    val note = row.text("admin_note")
                    if (note.isNotBlank()) {
                        Text(if (status == "rejected") tr("سبب الرفض: {0}", note) else tr("ملاحظة الإدارة: {0}", note), style = MaterialTheme.typography.bodySmall)
                    }
                    if (status == "rejected") Text(tr("أُعيد المبلغ إلى رصيد الإحالة."), style = MaterialTheme.typography.bodySmall)
                }
            }

            Text(tr("سجل الأرباح"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            val earnings = info.rows("earnings")
            if (earnings.isEmpty()) Text(tr("لا توجد أرباح بعد. شارك كودك لتبدأ."), color = MaterialTheme.colorScheme.onSurfaceVariant)
            earnings.forEach { row ->
                PortalCard {
                    Text("+${row.money("amount")} USD", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.secondary)
                    Text(tr("من شحن {0} USD · {1}", row.money("base_amount"), row.text("created_at").take(10)), style = MaterialTheme.typography.bodySmall)
                    Text(row.text("from"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    if (confirming && method != null) AlertDialog(
        onDismissRequest = { confirming = false },
        title = { Text(tr("تأكيد طلب السحب")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(tr("سيُخصم {0} USD من رصيد الإحالة ويُرسل الطلب للإدارة.", amount))
                Text("${method.text("name")} ${method.text("network")}", fontWeight = FontWeight.Bold)
                Text(address.trim())
                Text(tr("تأكد من صحة العنوان."), style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = {
            TextButton(onClick = {
                confirming = false
                sending = true
                val value = amount.toBigDecimal().toPlainString()
                val selected = methodId
                val target = address
                val id = requestId
                scope.launch {
                    runCatching { withContext(Dispatchers.IO) { api.requestWithdrawal(selected, value, target, id) } }
                        .onSuccess {
                            formOpen = false; amount = ""; address = ""; formError = null
                            notice = tr("تم إرسال طلب السحب.")
                        }
                        .onFailure { formError = it.message ?: tr("تعذر إرسال طلب السحب.") }
                    sending = false
                    refresh()
                }
            }) { Text(tr("تأكيد")) }
        },
        dismissButton = { TextButton(onClick = { confirming = false }) { Text(tr("إلغاء")) } },
    )
}
