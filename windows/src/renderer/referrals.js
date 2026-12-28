'use strict';
/* Referrals view (same data as the Android ReferralScreen). Uses portal.js helpers. */

let referralData = null;
let referralBusy = false;
let withdrawalId = ''; // reused on retry of the same request, renewed on edit

function money(value) {
  const number = Number(value);
  return (Number.isFinite(number) ? number : 0).toFixed(2);
}

const WITHDRAWAL_STATUS = { approved: 'تم التحويل', rejected: 'مرفوض' };

function historyCard(lines) {
  const card = el('div', 'card');
  lines.filter(Boolean).forEach((line) => card.append(el('p', '', line)));
  return card;
}

function selectedMethod() {
  return ((referralData && referralData.methods) || [])
    .find((method) => method.id === $('ref-method').value) || null;
}

function renderMethodNote() {
  const method = selectedMethod();
  $('ref-method-note').textContent = method
    ? 'الحد الأدنى للسحب ' + money(method.min_amount) + ' USD.' +
      (method.instructions ? ' ' + method.instructions : '')
    : '';
}

function renderReferrals() {
  const data = referralData;
  $('referrals-content').classList.toggle('hidden', !data);
  $('referrals-loading').classList.toggle('hidden', !referralBusy || Boolean(data));
  ['referrals-refresh', 'ref-submit'].forEach((id) => { $(id).disabled = referralBusy; });
  if (!data) return;
  $('ref-balance').textContent = money(data.balance) + ' USD';
  $('ref-invited').textContent = String(Number(data.invitedCount) || 0);
  $('ref-earned').textContent = money(data.totalEarned) + ' USD';
  $('ref-withdrawn').textContent = money(data.totalWithdrawn) + ' USD';
  $('ref-code').textContent = data.code || '—';
  $('ref-rate').textContent = 'تربح ' + data.ratePercent + '% من كل شحن رصيد يقوم به من أنشأ حسابه بكودك.';

  const methods = data.methods || [];
  const select = $('ref-method');
  const chosen = select.value;
  select.replaceChildren(...methods.map((method) =>
    new Option([method.name, method.network].filter(Boolean).join(' '), method.id)));
  if (methods.some((method) => method.id === chosen)) select.value = chosen;
  $('ref-nomethods').classList.toggle('hidden', methods.length > 0);
  $('ref-form').classList.toggle('hidden', methods.length === 0);
  renderMethodNote();

  const withdrawals = (data.withdrawals || []).map((row) => historyCard([
    money(row.amount) + ' USD · ' + (WITHDRAWAL_STATUS[row.status] || 'قيد المراجعة'),
    [row.method_name, row.network].filter(Boolean).join(' ') + ' · ' + String(row.created_at).slice(0, 10),
    row.address,
    row.admin_note ? (row.status === 'rejected' ? 'سبب الرفض: ' : 'ملاحظة الإدارة: ') + row.admin_note : '',
    row.status === 'rejected' ? 'أُعيد المبلغ إلى رصيد الإحالة.' : '',
  ]));
  $('ref-withdrawals').replaceChildren(...(withdrawals.length
    ? withdrawals : [el('p', 'muted', 'لا توجد طلبات سحب بعد.')]));
  const earnings = (data.earnings || []).map((row) => historyCard([
    '+' + money(row.amount) + ' USD',
    'من شحن ' + money(row.base_amount) + ' USD · ' + String(row.created_at).slice(0, 10),
    row.from,
  ]));
  $('ref-earnings').replaceChildren(...(earnings.length
    ? earnings : [el('p', 'muted', 'لا توجد أرباح بعد. شارك كودك لتبدأ.')]));
}

async function refreshReferrals() {
  if (referralBusy) return;
  referralBusy = true;
  showBillingText('referrals-error', '');
  renderReferrals();
  const owner = state.email;
  try {
    const data = await window.kun.portal.loadReferrals();
    // Never show a late response to a different account.
    if (state.email === owner) referralData = data;
  } catch (error) {
    showBillingText('referrals-error', error.message);
  } finally {
    referralBusy = false;
    renderReferrals();
  }
}

function openReferrals() {
  referralData = null;
  $('ref-amount').value = '';
  $('ref-address').value = '';
  withdrawalId = '';
  showBillingText('ref-form-error', '');
  $('home-view').classList.add('hidden');
  $('referrals-view').classList.remove('hidden');
  window.scrollTo(0, 0);
  refreshReferrals();
}

function submitWithdrawal() {
  const method = selectedMethod();
  const amount = $('ref-amount').value.trim().replace(/[٫,]/g, '.');
  const address = $('ref-address').value.trim();
  const value = Number(amount);
  let problem = '';
  if (!method) problem = 'اختر طريقة السحب.';
  else if (!/^\d+(\.\d{1,2})?$/.test(amount) || value <= 0) problem = 'أدخل مبلغًا صالحًا.';
  else if (value < Number(method.min_amount)) problem = 'الحد الأدنى للسحب ' + money(method.min_amount) + ' USD.';
  else if (value > Number(referralData.balance)) problem = 'رصيد الإحالة لا يكفي.';
  else if (address.length < 4) problem = 'أدخل عنوان الاستلام.';
  showBillingText('ref-form-error', problem);
  if (problem) return;
  withdrawalId = withdrawalId || crypto.randomUUID();
  const request = { methodId: method.id, amount, address, clientRequestId: withdrawalId };
  showModal('تأكيد طلب السحب', [
    'سيُخصم ' + amount + ' USD من رصيد الإحالة ويُرسل الطلب للإدارة.',
    [method.name, method.network].filter(Boolean).join(' '),
    address,
    'تأكد من صحة العنوان.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'تأكيد',
      primary: true,
      onClick: async () => {
        if (referralBusy) return;
        referralBusy = true;
        renderReferrals();
        try {
          await window.kun.portal.withdraw(request);
          $('ref-amount').value = '';
          $('ref-address').value = '';
          withdrawalId = '';
          showToast('تم إرسال طلب السحب.');
        } catch (error) {
          showBillingText('ref-form-error', error.message);
        } finally {
          referralBusy = false;
          refreshReferrals();
        }
      },
    },
  ]);
}

$('referrals-back').addEventListener('click', () => {
  $('referrals-view').classList.add('hidden');
  openAccount();
});
$('referrals-refresh').addEventListener('click', refreshReferrals);
$('ref-submit').addEventListener('click', submitWithdrawal);
$('ref-method').addEventListener('change', () => { withdrawalId = ''; renderMethodNote(); });
['ref-amount', 'ref-address'].forEach((id) => $(id).addEventListener('input', () => { withdrawalId = ''; }));
$('ref-copy').addEventListener('click', async () => {
  if (referralData && await copyText(referralData.code)) showToast('تم نسخ الكود.');
});
