'use strict';
/* Wallet and packages view. Shares portal.js helpers ($, el, state, showModal, showToast). */

let accountBusy = false;

function billingState() {
  return (state && state.billing) || { overview: null, pendingTopup: null };
}

function durationLabel(days) {
  const known = { 30: 'شهر واحد', 60: 'شهران', 90: '3 أشهر', 180: '6 أشهر', 365: 'سنة' };
  return known[days] || days + ' يوم';
}

function priceLabel(plan) {
  return plan.currency.toUpperCase() === 'USD' ? '$' + plan.price : plan.price + ' ' + plan.currency.toUpperCase();
}

function renderPlanStrip() {
  const { overview } = billingState();
  const strip = $('plan-strip');
  if (!overview) {
    strip.textContent = 'تعذر تحميل بيانات باقتك بعد — اضغط لإعادة المحاولة.';
  } else if (!overview.activePlan) {
    strip.textContent = 'لا توجد باقة نشطة · الرصيد ' + overview.walletBalance + ' USD — اختر باقتك';
  } else {
    strip.textContent = overview.activePlan.name + ' · ' + (state.profiles || []).length + ' / ' +
      overview.activePlan.profileLimit + ' بروفايل · الرصيد ' + overview.walletBalance + ' USD';
  }
  strip.classList.toggle('warn', !overview || !overview.activePlan);
}

function renderAccount() {
  if (!state || !state.signedIn || $('account-view').classList.contains('hidden')) return;
  const { overview, pendingTopup } = billingState();
  const active = overview && overview.activePlan;
  $('account-owner').textContent = state.email;
  $('wallet-balance').textContent = overview ? overview.walletBalance + ' USD' : '—';
  $('plan-name').textContent = active ? active.name : (overview ? 'لا توجد باقة نشطة' : '—');
  $('plan-detail').textContent = active
    ? (state.profiles || []).length + ' / ' + active.profileLimit + ' بروفايل' +
      (overview.expiresAt ? ' · تنتهي ' + formatDate(overview.expiresAt) : '')
    : '';

  $('topup-new').classList.toggle('hidden', Boolean(pendingTopup));
  $('topup-pending').classList.toggle('hidden', !pendingTopup);
  if (pendingTopup) {
    $('topup-instructions').textContent = 'حوّل ' + pendingTopup.amount +
      ' USDT بالضبط إلى العنوان التالي، ثم أدخل TXID للتحقق.';
    $('topup-address').textContent = pendingTopup.address || 'العنوان غير مهيأ. تواصل مع الدعم.';
    $('topup-copy').disabled = accountBusy || !pendingTopup.address;
  }
  ['topup-create', 'topup-verify', 'topup-cancel', 'account-refresh']
    .forEach((id) => { $(id).disabled = accountBusy; });

  const grid = $('plan-grid');
  grid.replaceChildren();
  if (!overview || !overview.plans.length) {
    grid.append(el('p', 'muted', overview ? 'لا توجد باقات متاحة حاليًا.' : 'جارٍ تحميل الباقات…'));
    return;
  }
  overview.plans.forEach((plan) => {
    const current = active && active.id === plan.id;
    const card = el('div', 'card plan-card' + (plan.featured ? ' featured' : ''));
    if (plan.featured) card.append(el('span', 'pill ok', 'مميزة'));
    card.append(el('h3', '', plan.name));
    if (plan.description) card.append(el('p', 'muted', plan.description));
    card.append(el('strong', 'plan-price ltr', priceLabel(plan)));
    card.append(el('p', '', plan.profileLimit + ' بروفايل · ' + durationLabel(plan.durationDays)));
    if (current) card.append(el('p', 'plan-current', 'هذه باقتك الحالية'));
    const button = el('button', current ? 'ghost-btn' : 'primary-btn',
      current ? 'تجديد هذه الباقة' : (active ? 'تغيير الباقة' : 'اختيار الباقة'));
    button.type = 'button';
    button.disabled = accountBusy;
    button.addEventListener('click', () => confirmPurchase(plan));
    card.append(button);
    grid.append(card);
  });
}

function showBillingText(id, message) {
  $(id).textContent = message || '';
  $(id).classList.toggle('hidden', !message);
}

/** Runs one billing call at a time and reports failures next to their section. */
async function billingCall(errorId, call) {
  if (accountBusy) return null;
  accountBusy = true;
  showBillingText(errorId, '');
  renderAccount();
  try {
    const response = await call();
    state = response.state;
    return response;
  } catch (error) {
    showBillingText(errorId, error.message);
    return null;
  } finally {
    accountBusy = false;
    renderPlanStrip();
    renderAccount();
  }
}

function refreshBilling() {
  return billingCall('account-error', () => window.kun.portal.refreshBilling());
}

function confirmPurchase(plan) {
  const { overview } = billingState();
  showModal('تأكيد الاشتراك', [
    plan.name + ' · ' + priceLabel(plan),
    durationLabel(plan.durationDays) + ' · حتى ' + plan.profileLimit + ' بروفايل نشط',
    'رصيدك الحالي: ' + (overview ? overview.walletBalance : '—') + ' USD',
    'سيُخصم السعر من رصيد المحفظة. تحل هذه الباقة محل باقتك الحالية، ولا تُضاف المدة المتبقية.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'تأكيد والدفع',
      primary: true,
      onClick: async () => {
        const done = await billingCall('account-error', () => window.kun.portal.purchasePlan(plan.id));
        if (done) showToast('تم تفعيل باقة ' + plan.name + ' بنجاح.');
      },
    },
  ]);
}

function openAccount() {
  $('home-view').classList.add('hidden');
  $('account-view').classList.remove('hidden');
  ['account-error', 'topup-error', 'topup-message'].forEach((id) => showBillingText(id, ''));
  renderAccount();
  window.scrollTo(0, 0);
  refreshBilling();
}

$('account-referrals').addEventListener('click', () => {
  $('account-view').classList.add('hidden');
  openReferrals();
});
$('btn-account').addEventListener('click', openAccount);
$('plan-strip').addEventListener('click', openAccount);
$('account-refresh').addEventListener('click', refreshBilling);
$('account-back').addEventListener('click', () => {
  $('account-view').classList.add('hidden');
  $('home-view').classList.remove('hidden');
  renderHome();
});
$('topup-create').addEventListener('click', async () => {
  showBillingText('topup-message', '');
  await billingCall('topup-error', () => window.kun.portal.createTopup($('topup-amount').value.trim()));
});
$('topup-copy').addEventListener('click', async () => {
  const pending = billingState().pendingTopup;
  if (pending && await copyText(pending.address)) showToast('نُسخ العنوان.');
});
$('topup-verify').addEventListener('click', async () => {
  showBillingText('topup-message', '');
  const done = await billingCall('topup-error', () => window.kun.portal.verifyTopup($('topup-txid').value.trim()));
  if (!done) return;
  if (done.result.verified) { $('topup-txid').value = ''; $('topup-amount').value = ''; }
  showBillingText('topup-message', done.result.message);
});
$('topup-cancel').addEventListener('click', () => {
  showModal('إلغاء طلب الشحن؟', [
    'إذا كنت قد حوّلت المبلغ بالفعل فلا تلغِ الطلب: أدخل TXID بدلًا من ذلك.',
  ], [
    { label: 'رجوع', primary: true },
    { label: 'إلغاء الطلب', danger: true, onClick: () => billingCall('topup-error', () => window.kun.portal.cancelTopup()) },
  ]);
});
