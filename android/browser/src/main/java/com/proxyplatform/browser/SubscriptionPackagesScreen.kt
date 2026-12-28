package com.proxyplatform.browser

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun SubscriptionPackagesScreen(
    api: BrowserApi,
    current: SubscriptionOverview?,
    onBack: () -> Unit,
    onPurchased: (SubscriptionOverview) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var overview by remember { mutableStateOf(current) }
    var loading by remember { mutableStateOf(current == null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var selectedPlan by remember { mutableStateOf<SubscriptionPackage?>(null) }

    fun activate(offer: FreeTrialOffer) {
        busy = true; error = null; message = null
        scope.launch {
            val claim = runCatching { withContext(Dispatchers.IO) { api.claimFreeTrial(offer.id) } }
            // Reload either way: a refused offer must disappear too.
            runCatching { withContext(Dispatchers.IO) { api.loadSubscriptionOverview() } }
                .onSuccess { overview = it; onPurchased(it) }
            busy = false
            claim.onSuccess { message = tr("تم تفعيل «{0}» مجانًا.", offer.name) }
                .onFailure { error = it.message ?: tr("تعذر تفعيل العرض. حاول مجددًا.") }
        }
    }

    fun refresh() {
        loading = true
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api.loadSubscriptionOverview() } }
                .onSuccess { overview = it; onPurchased(it); error = null }
                .onFailure { error = it.message ?: tr("تعذر تحميل الباقات. تحقق من اتصالك وحاول مجددًا.") }
            loading = false
        }
    }
    LaunchedEffect(Unit) { refresh() }

    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 8.dp)) {
        PortalTopBar(tr("الباقات"), onBack) {
            TextButton(onClick = ::refresh, enabled = !loading && !busy) { Text(tr("تحديث")) }
        }
        Spacer(Modifier.height(8.dp))
        PortalHero {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(tr("رصيد المحفظة"), style = MaterialTheme.typography.labelLarge)
                    Text("${overview?.walletBalance ?: "—"} USD", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.ExtraBold)
                }
                val plan = overview?.activePlan
                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(if (plan != null) tr("الباقة الحالية") else tr("لا توجد باقة نشطة"), style = MaterialTheme.typography.labelMedium)
                    Text(plan?.name ?: tr("اختر باقتك"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    if (plan != null) Text(tr("{0} / {1} ملف", overview?.profileCount ?: 0, plan.profileLimit), style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        Text(tr("اختر الباقة المناسبة لعدد ملفاتك ومدة الاستخدام. يتم الدفع مباشرةً من رصيد المحفظة."), Modifier.padding(vertical = 13.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        message?.let { Text(it, Modifier.fillMaxWidth().padding(bottom = 8.dp), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall) }
        error?.let { Text(it, Modifier.fillMaxWidth().padding(bottom = 8.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }

        if (loading && overview == null) {
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                CircularProgressIndicator()
                Spacer(Modifier.height(12.dp))
                Text(tr("جارٍ تحميل الباقات…"), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else if (overview?.plans.isNullOrEmpty() && overview?.freeTrials.isNullOrEmpty()) {
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                Text(tr("لا توجد باقات متاحة حاليًا"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Text(tr("عد لاحقًا أو تواصل مع الدعم."), Modifier.padding(top = 6.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 20.dp)) {
                items(overview!!.freeTrials, key = { "free-" + it.id }) { offer ->
                    FreeTrialCard(offer = offer, busy = busy, onActivate = { activate(offer) })
                }
                items(overview!!.plans, key = { it.id }) { plan ->
                    PackageCard(
                        plan = plan,
                        activePlanId = overview?.activePlan?.id,
                        selected = overview?.activePlan?.id == plan.id,
                        busy = busy,
                        onChoose = { selectedPlan = plan },
                    )
                }
            }
        }
    }

    selectedPlan?.let { plan ->
        AlertDialog(
            onDismissRequest = { if (!busy) selectedPlan = null },
            title = { Text(tr("تأكيد الاشتراك"), fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("${plan.name} · ${plan.price} ${plan.currency}")
                    Text(tr("{0} · حتى {1} ملف نشط", durationLabel(plan.durationDays), plan.profileLimit))
                    Text(tr("رصيدك الحالي: {0} USD", overview?.walletBalance ?: "—"))
                    Text(tr("سيُخصم السعر من رصيد المحفظة. عند اختيار باقة أخرى، تحل محل باقتك الحالية."), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = {
                Button(enabled = !busy, onClick = {
                    busy = true; error = null; message = null
                    scope.launch {
                        val result = runCatching {
                            withContext(Dispatchers.IO) {
                                api.purchaseSubscriptionPackage(plan.id)
                                api.loadSubscriptionOverview()
                            }
                        }
                        busy = false
                        result.onSuccess { updated ->
                            overview = updated
                            onPurchased(updated)
                            message = tr("تم تفعيل باقة {0} بنجاح.", plan.name)
                            selectedPlan = null
                        }.onFailure { error = it.message ?: tr("تعذر شراء الباقة. تحقق من رصيد المحفظة وحاول مجددًا.") }
                    }
                }) { if (busy) CircularProgressIndicator() else Text(tr("تأكيد والدفع")) }
            },
            dismissButton = { TextButton(onClick = { if (!busy) selectedPlan = null }, enabled = !busy) { Text(tr("إلغاء")) } },
        )
    }
}

@Composable
private fun FreeTrialCard(offer: FreeTrialOffer, busy: Boolean, onActivate: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = PortalCardShape,
        border = BorderStroke(2.dp, MaterialTheme.colorScheme.primary),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
    ) {
        Column(Modifier.fillMaxWidth().padding(17.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(offer.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.ExtraBold)
            if (offer.description.isNotBlank()) Text(offer.description, style = MaterialTheme.typography.bodySmall)
            Text(tr("مجانًا"), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black, color = MaterialTheme.colorScheme.primary)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FeaturePill(tr("{0} ملف نشط", offer.profileLimit))
                FeaturePill(
                    if (offer.durationHours % 24 == 0) durationLabel(offer.durationHours / 24)
                    else tr("{0} ساعة", offer.durationHours),
                )
            }
            Text(tr("مرة واحدة لكل هاتف. بعد انتهائها تتعلّق ملفاتك حتى تشترك."), style = MaterialTheme.typography.bodySmall)
            Button(onClick = onActivate, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), shape = PortalButtonShape) {
                Text(tr("تفعيل مجاني"), fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun PackageCard(
    plan: SubscriptionPackage,
    activePlanId: String?,
    selected: Boolean,
    busy: Boolean,
    onChoose: () -> Unit,
) {
    val borderColor = if (plan.featured || selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = PortalCardShape,
        elevation = CardDefaults.cardElevation(defaultElevation = if (plan.featured) 6.dp else 0.dp),
        border = BorderStroke(if (plan.featured || selected) 2.dp else 1.dp, borderColor),
        colors = CardDefaults.cardColors(containerColor = if (plan.featured) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f) else MaterialTheme.colorScheme.surface),
    ) {
        Column(Modifier.fillMaxWidth().padding(17.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(plan.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.ExtraBold)
                    if (plan.description.isNotBlank()) Text(plan.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (plan.featured) Surface(shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.primary) {
                    Row(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Star, null, tint = MaterialTheme.colorScheme.onPrimary)
                        Text(tr("مميزة"), Modifier.padding(start = 4.dp), color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    if (plan.currency.equals("USD", ignoreCase = true)) "\$${plan.price}" else "${plan.price} ${plan.currency.uppercase()}",
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Black,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FeaturePill(tr("{0} ملف نشط", plan.profileLimit))
                FeaturePill(durationLabel(plan.durationDays))
            }
            if (selected) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Default.CheckCircle, null, tint = MaterialTheme.colorScheme.primary)
                    Text(tr("هذه باقتك الحالية"), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                }
            }
            if (activePlanId == null || activePlanId != plan.id) {
                Button(onClick = onChoose, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), shape = PortalButtonShape) {
                    Text(if (activePlanId == null) tr("اختيار الباقة") else tr("تغيير الباقة"), fontWeight = FontWeight.Bold)
                }
            } else {
                OutlinedButton(onClick = onChoose, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), shape = PortalButtonShape) {
                    Text(tr("تجديد هذه الباقة"), fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
private fun FeaturePill(text: String) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Text(text, Modifier.padding(horizontal = 11.dp, vertical = 7.dp), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
    }
}

private fun durationLabel(days: Int): String = when {
    days == 30 -> tr("شهر واحد")
    days == 60 -> tr("شهران")
    days == 90 -> tr("3 أشهر")
    days == 180 -> tr("6 أشهر")
    days == 365 -> tr("سنة")
    else -> tr("{0} يوم", days)
}
