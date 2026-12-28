/* Users tab: searchable overview and the full account view. Uses the helpers in admin.js. */
const usersView = { page: 1, search: '', total: 0, pageSize: 50 };

const dateTime = (value) => value ? new Date(value).toLocaleString('ar', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const ltr = (value) => `<span dir="ltr" style="word-break:break-all">${esc(value || '—')}</span>`;
const size = (bytes) => Number(bytes) > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(Number(bytes || 0) / 1024)} KB`;
const statusPill = (value) => {
  const good = ['active', 'verified', 'approved', 'completed', 'claimed'];
  const waiting = ['pending', 'pending_claim', 'processing'];
  const names = { active: 'نشط', verified: 'مؤكد', approved: 'تم التحويل', completed: 'مكتمل', claimed: 'تم الاستلام', pending: 'معلّق', pending_claim: 'بانتظار الاستلام', processing: 'قيد التنفيذ', rejected: 'مرفوض', cancelled: 'ملغى', expired: 'منتهٍ', banned: 'محظور', suspended: 'موقوف', failed: 'فشل' };
  return `<span class="pill ${good.includes(value) ? '' : waiting.includes(value) ? 'warn' : 'off'}">${esc(names[value] || value || '—')}</span>`;
};
const table = (headers, rows, empty) => rows.length
  ? `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : `<div class="empty">${empty}</div>`;

async function loadUsers() {
  const result = await api(`/users-summary?page=${usersView.page}&search=${encodeURIComponent(usersView.search)}`);
  state.users = result.data || [];
  usersView.total = result.total;
  usersView.pageSize = result.pageSize;
  renderUsers();
}

function renderUsers() {
  const rows = state.users;
  const pages = Math.max(1, Math.ceil(usersView.total / usersView.pageSize));
  $('#users').innerHTML = `<div class="toolbar"><div><h2>المستخدمون</h2><span class="muted">${usersView.total} حساب</span></div><form id="userSearch" class="toolbar-actions"><input class="input" name="search" style="width:260px;margin:0" placeholder="بحث بالبريد أو الاسم أو كود الإحالة" value="${esc(usersView.search)}"><button class="btn" type="submit">بحث</button><button class="btn secondary" type="button" id="refreshUsers">تحديث</button></form></div>
  ${table(['المستخدم', 'الباقة', 'الرصيد', 'رصيد الإحالة', 'الملفات', 'إحالاته', 'أتى من', 'إيداعاته', 'الحالة', 'إجراءات'], rows.map((user) => [
    `<div class="user-name">${esc(user.full_name || 'بدون اسم')}${user.role === 'admin' ? ' <span class="pill">أدمن</span>' : ''}</div><div class="user-email">${esc(user.email)}</div>`,
    user.planName ? `${esc(user.planName)}<br><small class="muted">حتى ${date(user.planExpiresAt)}</small>` : '<span class="pill off">بلا باقة</span>',
    `<b>${money(user.walletBalance)}</b>`,
    `${money(user.referralBalance)}<br><small class="muted">سحب ${money(user.referralWithdrawn)}</small>`,
    user.profileCount,
    user.invitedCount,
    user.referrerEmail ? ltr(user.referrerEmail) : '—',
    money(user.depositsTotal),
    statusPill(user.status),
    `<div class="actions"><button class="btn small" data-action="details" data-id="${user.id}">التفاصيل</button><button class="btn small secondary" data-action="features" data-id="${user.id}">الميزات</button><button class="btn small secondary" data-action="plan" data-id="${user.id}">تفعيل خطة</button><button class="btn small ghost" data-action="wallet" data-id="${user.id}">الرصيد</button><button class="btn small ${user.status === 'banned' ? 'secondary' : 'danger'}" data-action="status" data-id="${user.id}" data-status="${user.status === 'banned' ? 'active' : 'banned'}">${user.status === 'banned' ? 'إلغاء الحظر' : 'حظر'}</button></div>`,
  ]), 'لا توجد نتائج.')}
  <div class="toolbar-actions" style="justify-content:center;margin-top:14px"><button class="btn small ghost" id="prevPage" ${usersView.page <= 1 ? 'disabled' : ''}>السابق</button><span class="muted">صفحة ${usersView.page} من ${pages}</span><button class="btn small ghost" id="nextPage" ${usersView.page >= pages ? 'disabled' : ''}>التالي</button></div>`;
  $('#refreshUsers').onclick = load;
  $('#userSearch').onsubmit = (event) => { event.preventDefault(); usersView.search = new FormData(event.target).get('search').trim(); usersView.page = 1; action(loadUsers); };
  $('#prevPage').onclick = () => { usersView.page -= 1; action(loadUsers); };
  $('#nextPage').onclick = () => { usersView.page += 1; action(loadUsers); };
  $('#users').querySelectorAll('[data-action]').forEach((button) => button.onclick = () => {
    if (button.dataset.action === 'details') return action(() => openUserDetails(button.dataset.id));
    return actionForUser(button.dataset.action, button.dataset.id, button.dataset);
  });
}

async function openUserDetails(userId) {
  const { data } = await api(`/users/${userId}/details`);
  const { user, referrer, totals, access, activePlan } = data;
  const stat = (label, value) => `<article class="stat"><b>${value}</b><span>${label}</span></article>`;
  const info = (label, value) => `<div class="sub-item"><span class="muted">${label}</span><span>${value}</span></div>`;
  const tabs = {
    overview: ['نظرة عامة', () => `<div class="sub-list">
      ${info('البريد', ltr(user.email))}${info('الاسم', esc(user.full_name || '—'))}${info('الهاتف', ltr(user.phone))}
      ${info('الصلاحية', esc(user.role))}${info('الحالة', statusPill(user.status))}${info('تاريخ التسجيل', dateTime(user.created_at))}${info('آخر دخول', dateTime(user.last_login_at))}
      ${info('كود الإحالة الخاص به', ltr(user.referral_code))}
      ${info('سجّل عن طريق', referrer ? `<button type="button" class="btn small ghost" data-open="${referrer.id}">${esc(referrer.email)} (${esc(referrer.referral_code)})</button>` : 'بدون إحالة')}
      ${info('الباقة الحالية', activePlan ? `${esc(activePlan.name)} · ${activePlan.profileLimit} ملف · حتى ${dateTime(activePlan.expiresAt)}` : 'لا توجد')}
      ${access?.suspended && totals.profiles ? info('الملفات', `<span class="pill warn">معلّقة، تُحذف ${dateTime(access.delete_at)}</span>`) : ''}
    </div>`],
    profiles: [`الملفات (${totals.profiles})`, () => `<p class="muted">عدد الملفات المحذوفة أو المنقولة: ${totals.deletedProfiles}. كلمات المرور والكوكيز مشفرة ولا يمكن للإدارة قراءتها.</p>` + table(['الاسم', 'المجموعة', 'البروكسي', 'الدولة / IP', 'كوكيز', 'الحجم', 'آخر مزامنة', 'آخر جهاز', 'أُنشئ'], data.profiles.map((p) => [esc(p.name), esc(p.group_name || '—'), p.protocol === 'direct' ? 'مباشر' : ltr(`${p.protocol}://${p.host}:${p.port}`), `${esc(p.detected_country || '—')}<br>${ltr(p.detected_ip)}`, p.state_cookie_count, size(p.state_size_bytes), dateTime(p.state_synced_at), esc(p.last_device_name || '—'), date(p.created_at)]), 'لا توجد ملفات.')],
    referrals: [`الإحالات (${totals.invited})`, () => table(['المُحال', 'الاسم', 'تاريخ التسجيل', 'إيداعاته', 'ربح المحيل منه', ''], data.invited.map((r) => [ltr(r.email), esc(r.full_name || '—'), date(r.created_at), money(r.deposits), `<b>${money(r.commission)}</b>`, `<button type="button" class="btn small ghost" data-open="${r.id}">فتح</button>`]), 'لم يدعُ أحدًا بعد.') + '<h4>سجل العمولات</h4>' + table(['من', 'قيمة الشحن', 'العمولة', 'التاريخ'], data.earnings.map((e) => [ltr(e.from), money(e.base_amount), money(e.amount), dateTime(e.created_at)]), 'لا توجد عمولات.')],
    withdrawals: [`سحوبات الإحالة (${data.withdrawals.length})`, () => table(['الطريقة', 'المبلغ', 'العنوان', 'الحالة', 'ملاحظة', 'الطلب', 'المعالجة'], data.withdrawals.map((w) => [`${esc(w.method_name)} ${esc(w.network)}`, money(w.amount), ltr(w.address), statusPill(w.status), esc(w.admin_note || '—'), dateTime(w.created_at), dateTime(w.reviewed_at)]), 'لا توجد سحوبات.')],
    topups: [`الإيداعات (${data.topups.length})`, () => table(['الطريقة', 'المبلغ', 'القيمة', 'رقم العملية', 'الحالة', 'ملاحظة', 'التاريخ'], data.topups.map((t) => [esc(t.method_code), `${esc(t.submitted_amount)} ${esc(t.submitted_currency)}`, money(t.expected_usd), ltr(t.transaction_reference), statusPill(t.status), esc(t.admin_note || '—'), dateTime(t.created_at)]), 'لا توجد إيداعات.')],
    transactions: ['سجل الرصيد', () => table(['النوع', 'المبلغ', 'الرصيد بعدها', 'الوصف', 'التاريخ'], data.transactions.map((t) => [esc({ top_up: 'شحن', plan_purchase: 'شراء باقة', admin_credit: 'إضافة من الإدارة', admin_debit: 'خصم من الإدارة', refund: 'استرجاع', adjustment: 'تعديل' }[t.transaction_type] || t.transaction_type), `<b dir="ltr">${money(t.amount)}</b>`, money(t.balance_after), esc(t.description), dateTime(t.created_at)]), 'لا توجد حركات.')],
    subscriptions: ['الاشتراكات', () => table(['الباقة', 'السعر', 'الملفات', 'البداية', 'النهاية', 'الحالة'], data.subscriptions.map((s) => [esc(s.subscription_plans?.name || 'منتج'), s.subscription_plans ? money(s.subscription_plans.price) : '—', s.subscription_plans?.profile_limit ?? '—', dateTime(s.started_at), dateTime(s.expires_at), statusPill(s.status)]), 'لا توجد اشتراكات.') + '<h4>ميزات ممنوحة</h4>' + table(['الميزة', 'مفعلة', 'تنتهي'], data.grants.map((g) => [esc(featureCatalog[g.feature_key]?.label || g.feature_key), g.enabled ? 'نعم' : 'لا', date(g.expires_at)]), 'لا توجد.')],
    transfers: ['مشاركة الملفات', () => '<h4>أرسلها</h4>' + table(['الملف', 'إلى', 'الحالة', 'التاريخ'], data.transfersSent.map((t) => [esc(t.profile_name), ltr(t.email), statusPill(t.status), dateTime(t.created_at)]), 'لم يرسل ملفات.') + '<h4>استلمها</h4>' + table(['الملف', 'من', 'الحالة', 'التاريخ'], data.transfersReceived.map((t) => [esc(t.profile_name), ltr(t.email), statusPill(t.status), dateTime(t.created_at)]), 'لم يستلم ملفات.')],
    other: ['البروكسيات والجلسات', () => '<h4>بروكسيات الحساب</h4>' + table(['البروكسي', 'الحالة', 'ينتهي', 'أُضيف'], data.proxies.map((p) => [ltr(`${p.protocol}://${p.host}:${p.port}`), statusPill(p.status), date(p.expires_at), date(p.created_at)]), 'لا توجد.') + '<h4>طلبات شراء البروكسي</h4>' + table(['المزود', 'المبلغ', 'الحالة', 'خطأ', 'التاريخ'], data.purchases.map((p) => [esc(p.provider_code), money(p.amount, p.currency), statusPill(p.status), esc(p.error_message || '—'), dateTime(p.created_at)]), 'لا توجد.') + '<h4>جلسات الاتصال</h4>' + table(['الجهاز', 'البروتوكول', 'البداية', 'المدة', 'الحالة'], data.sessions.map((s) => [ltr(s.device_id), esc(s.protocol || '—'), dateTime(s.started_at), `${s.duration_seconds ?? 0} ث`, esc(s.status || '—')]), 'لا توجد.') + (data.audit.length ? '<h4>سجل إجراءات الإدارة</h4>' + table(['الإجراء', 'النوع', 'IP', 'التاريخ'], data.audit.map((a) => [esc(a.action), esc(a.entity_type), ltr(a.ip_address), dateTime(a.created_at)]), '') : '')],
  };
  $('#modalRoot').innerHTML = `<div class="modal-backdrop"><section class="modal" style="width:min(1150px,100%)"><header class="modal-head"><div><h3>${esc(user.full_name || user.email)}</h3><div class="user-email">${esc(user.email)}</div></div><button class="close" type="button" id="closeModal">×</button></header><div class="modal-body">
    ${data.missing.length ? '<div class="section-note">بعض الأقسام فارغة لأن ملفات قاعدة البيانات لم تُنفذ كلها (18 و19).</div>' : ''}
    <section class="stats">${stat('الرصيد', money(data.wallet.balance))}${stat('رصيد الإحالة', money(data.referralAccount.balance))}${stat('إجمالي ربح الإحالة', money(data.referralAccount.total_earned))}${stat('المسحوب من الإحالة', money(data.referralAccount.total_withdrawn))}${stat('سحوبات معلّقة', money(totals.pendingWithdrawals))}${stat('إجمالي الإيداعات', money(totals.deposits))}${stat('المصروف على الباقات', money(totals.spent))}${stat('عدد الملفات', totals.profiles)}${stat('عدد الإحالات', totals.invited)}</section>
    <nav class="tabs">${Object.entries(tabs).map(([key, [label]]) => `<button type="button" data-detail="${key}">${label}</button>`).join('')}</nav><div id="detailBody"></div></div></section></div>`;
  const show = (key) => {
    $('#modalRoot').querySelectorAll('[data-detail]').forEach((b) => b.classList.toggle('active', b.dataset.detail === key));
    $('#detailBody').innerHTML = tabs[key][1]();
    $('#detailBody').querySelectorAll('[data-open]').forEach((b) => b.onclick = () => action(() => openUserDetails(b.dataset.open)));
  };
  $('#closeModal').onclick = closeModal;
  $('#modalRoot').querySelectorAll('[data-detail]').forEach((b) => b.onclick = () => show(b.dataset.detail));
  show('overview');
}
