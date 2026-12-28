const $ = (selector) => document.querySelector(selector);
const tokenKey = 'admin_access_token';
const featureCatalog = {
  vpn: { label: 'VPN', description: 'اتصال VPN على مستوى الجهاز' },
  advanced: { label: 'الوضع المتقدم', description: 'إعدادات الشبكة والاتصال المتقدمة' },
  sim: { label: 'SIM', description: 'أدوات وإعدادات شرائح SIM' },
  mock_location: { label: 'محاكاة الموقع', description: 'صلاحية أدوات محاكاة الموقع' },
};
let token = localStorage.getItem(tokenKey);
let state = { users: [], plans: [] };

const api = (path, options = {}) => fetch(`/api/v1/admin${path}`, {
  ...options,
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers || {}) },
}).then(async (response) => {
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) { const error = Error(payload.error?.message || 'تعذر تنفيذ الطلب'); error.status = response.status; throw error; }
  return payload;
});

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));
const money = (value, currency = 'USD') => `${Number(value || 0).toFixed(2)} ${currency}`;
const date = (value) => value ? new Date(value).toLocaleDateString('ar', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
const featureLabels = (flags = {}) => Object.entries(featureCatalog).filter(([key]) => flags[key] === true).map(([, meta]) => meta.label);
const featureChecks = (flags = {}, name = 'features') => Object.entries(featureCatalog).map(([key, meta]) => `<label class="check ${flags[key] ? 'selected' : ''}"><input type="checkbox" name="${name}" value="${key}" ${flags[key] ? 'checked' : ''}><span><b>${meta.label}</b><br><small>${meta.description}</small></span></label>`).join('');
const selectedFeatures = (root) => [...root.querySelectorAll('input[name="features"]:checked')].reduce((out, input) => ({ ...out, [input.value]: true }), {});

function toast(message, error = false) { const node = document.createElement('div'); node.className = `toast${error ? ' error' : ''}`; node.textContent = message; $('#toastRoot').appendChild(node); setTimeout(() => node.remove(), 3200); }
function action(fn) { return fn().catch((error) => { if ([401, 403].includes(error.status)) { localStorage.removeItem(tokenKey); location.reload(); return; } toast(error.message, true); }); }
function closeModal() { $('#modalRoot').innerHTML = ''; }
function openModal(title, body, onSubmit, submitLabel = 'حفظ التغييرات') {
  $('#modalRoot').innerHTML = `<div class="modal-backdrop"><section class="modal"><header class="modal-head"><h3>${title}</h3><button class="close" type="button" id="closeModal">×</button></header><form id="modalForm"><div class="modal-body">${body}</div><footer class="modal-foot"><button class="btn" type="submit">${submitLabel}</button><button class="btn ghost" type="button" id="cancelModal">إلغاء</button></footer></form></section></div>`;
  $('#closeModal').onclick = closeModal; $('#cancelModal').onclick = closeModal;
  $('#modalForm').onsubmit = async (event) => { event.preventDefault(); const button = event.target.querySelector('button[type="submit"]'); button.disabled = true; await action(async () => { await onSubmit(new FormData(event.target), event.target); closeModal(); await load(); toast('تم حفظ التغييرات بنجاح'); }); button.disabled = false; };
}
function bindFeatureCards(root) { root.querySelectorAll('input[name="features"]').forEach((input) => input.addEventListener('change', () => input.closest('.check').classList.toggle('selected', input.checked))); }

async function load() {
  try {
    const [overview, users, plans, methods, topups, variables, androidVersion, desktopVersion, appDownloads] = await Promise.all([api('/overview'), api(`/users-summary?page=${usersView.page}&search=${encodeURIComponent(usersView.search)}`), api('/subscription-plans'), api('/top-up-methods'), api('/top-up-requests?status=pending'), api('/variables'), api('/android-browser-version'), api('/desktop-browser-version'), api('/app-downloads')]);
    state = { users: users.data || [], plans: plans.data || [] };
    usersView.total = users.total; usersView.pageSize = users.pageSize;
    const counts = overview.data.counts || {};
    $('#stats').innerHTML = [
      ['👥', 'إجمالي المستخدمين', counts.users], ['✓', 'الاشتراكات النشطة', overview.data.activeSubscriptions], ['◆', 'خطط الاشتراك', state.plans.length], ['₿', 'طلبات الشحن المعلقة', (topups.data || []).length], ['↗', 'جلسات الاتصال', counts.connection_sessions],
    ].map(([icon, label, value]) => `<article class="stat"><div class="icon">${icon}</div><b>${value ?? 0}</b><span>${label}</span></article>`).join('');
    renderUsers(); renderSubscriptionPlans(); renderTopupMethods(methods.data || []); renderTopups(topups.data || []); renderVariables(variables.data || {}); renderAndroidVersion(androidVersion.data || {}); renderDesktopVersion(desktopVersion.data || {}); renderAppDownloads(appDownloads.data || {});
    // Loaded on their own so the rest of the dashboard works before migration 18 is applied.
    await Promise.all([loadWithdrawals(), loadWithdrawalMethods(), loadTrials(), loadSupport()]);
  } catch (error) { if ([401, 403].includes(error.status)) { localStorage.removeItem(tokenKey); location.reload(); return; } toast('تعذر تحميل بيانات اللوحة', true); }
}

async function actionForUser(actionName, userId, data) {
  const user = state.users.find((item) => item.id === userId);
  if (actionName === 'features') return openFeaturesModal(user);
  if (actionName === 'plan') return openPlanGrantModal(user);
  if (actionName === 'wallet') return openWalletModal(user);
  if (actionName === 'status') return action(async () => { await api(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ status: data.status }) }); await load(); toast('تم تحديث حالة الحساب'); });
}

async function openFeaturesModal(user) {
  const result = await api(`/users/${user.id}/access`); const current = Object.fromEntries((result.data.grants || []).map((grant) => [grant.feature_key, grant.enabled]));
  openModal(`ميزات الحساب — ${esc(user.full_name || user.email)}`, `<div class="section-note">حدد الميزات التي تريد منحها للحساب. إزالة التحديد تعطل الميزة فورًا، بدون الحاجة لكتابة اسمها يدويًا.</div><div class="check-row">${featureChecks(current)}</div><div class="field" style="margin-top:18px">تاريخ انتهاء اختياري<input type="date" name="expiresAt" min="${new Date().toISOString().slice(0, 10)}"><small class="muted">اتركه فارغًا لتفعيل الميزة بدون انتهاء.</small></div>`, async (form) => { const features = selectedFeatures($('#modalForm')); await api(`/users/${user.id}/features`, { method: 'PUT', body: JSON.stringify({ features, expiresAt: form.get('expiresAt') ? new Date(`${form.get('expiresAt')}T23:59:59`).toISOString() : null }) }); }, 'حفظ الميزات');
  bindFeatureCards($('#modalForm'));
}

function openPlanGrantModal(user) {
  const active = state.plans.filter((plan) => plan.is_active !== false); const cards = active.map((plan, index) => `<label class="check plan-option ${index === 0 ? 'selected' : ''}"><input type="radio" name="planId" value="${plan.id}" ${index === 0 ? 'checked' : ''}><span><b>${esc(plan.name)}</b><br><small>${money(plan.price, plan.currency)} · ${plan.duration_days} يوم · ${plan.profile_limit ?? 1} ملف · ${featureLabels(plan.feature_flags).join('، ') || 'ميزات أساسية'}</small></span></label>`).join('');
  openModal(`تفعيل خطة — ${esc(user.full_name || user.email)}`, `<div class="section-note">اختر الخطة من القائمة وحدد مدة التفعيل. سيتم تسجيل العملية ضمن اشتراكات الحساب.</div><div class="check-row plan-list">${cards || '<div class="empty">لا توجد خطط مفعلة.</div>'}</div><div class="field" style="margin-top:18px">مدة التفعيل بالأيام<input name="days" type="number" min="1" max="3650" value="30" required></div>`, async (form) => { await api(`/users/${user.id}/grant-plan`, { method: 'POST', body: JSON.stringify({ planId: form.get('planId'), days: Number(form.get('days')) }) }); }, 'تفعيل الخطة');
  $('#modalForm').querySelectorAll('input[name="planId"]').forEach((input) => input.addEventListener('change', () => { $('#modalForm').querySelectorAll('.plan-option').forEach((item) => item.classList.toggle('selected', item.querySelector('input').checked)); }));
}

function openWalletModal(user) { openModal(`تعديل الرصيد — ${esc(user.full_name || user.email)}`, '<div class="section-note">استخدم رقمًا موجبًا للإضافة ورقمًا سالبًا للخصم. لا يمكن أن يصبح الرصيد سالبًا.</div><label class="field">المبلغ<input name="amount" type="number" step="0.01" required placeholder="مثال: 10 أو -5"></label>', async (form) => { const amount = Number(form.get('amount')); if (!amount) throw Error('أدخل مبلغًا غير صفري'); await api(`/users/${user.id}/wallet`, { method: 'POST', body: JSON.stringify({ amount }) }); }, 'حفظ الرصيد'); }

function planForm(plan = {}) { const flags = plan.feature_flags || {}; return `<div class="form-grid"><label class="field">اسم الباقة<input name="name" value="${esc(plan.name)}" required></label><label class="field">السعر<input name="price" type="number" min="0" step="0.01" value="${esc(plan.price ?? 0)}" required></label><label class="field">العملة<input name="currency" maxlength="3" value="${esc(plan.currency || 'USD')}" required></label><label class="field">المدة بالأيام<input name="durationDays" type="number" min="1" value="${esc(plan.duration_days ?? 30)}" required></label><label class="field">عدد الملفات النشطة<input name="profileLimit" type="number" min="1" max="10000" value="${esc(plan.profile_limit ?? 1)}" required><small class="muted">أقصى عدد ملفات يمكن أن تبقى نشطة للحساب.</small></label><label class="field full">الوصف<textarea name="description">${esc(plan.description || '')}</textarea></label><label class="check"><input type="checkbox" name="isActive" ${plan.is_active !== false ? 'checked' : ''}> <span>الباقة مفعلة</span></label><label class="check"><input type="checkbox" name="isFeatured" ${plan.is_featured ? 'checked' : ''}> <span>باقة مميزة</span></label><div class="field full"><b>ميزات الباقة</b><div class="check-row" style="margin-top:9px">${featureChecks(flags)}</div></div></div>`; }
function openPlanEditor(plan = null) { openModal(plan ? 'تعديل خطة الاشتراك' : 'إضافة خطة اشتراك', planForm(plan || {}), async (form) => { const payload = { name: form.get('name'), price: Number(form.get('price')), currency: String(form.get('currency')).toUpperCase(), durationDays: Number(form.get('durationDays')), profileLimit: Number(form.get('profileLimit')), description: form.get('description'), isActive: form.get('isActive') === 'on', isFeatured: form.get('isFeatured') === 'on', featureFlags: selectedFeatures($('#modalForm')) }; await api(plan ? `/subscription-plans/${plan.id}` : '/subscription-plans', { method: plan ? 'PATCH' : 'POST', body: JSON.stringify(payload) }); }, plan ? 'حفظ التعديل' : 'إنشاء الباقة'); bindFeatureCards($('#modalForm')); }
function renderSubscriptionPlans() { const rows = state.plans; $('#subscriptionPlans').innerHTML = `<div class="toolbar"><div><h2>خطط الاشتراك</h2><span class="muted">أنشئ الباقات وعدّل ميزاتها وحالتها من مكان واحد</span></div><div class="toolbar-actions"><button class="btn" id="newPlan">إضافة باقة</button><button class="btn secondary" id="refreshPlans">تحديث</button></div></div>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>الباقة</th><th>السعر</th><th>المدة</th><th>الميزات</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>${rows.map((plan) => `<tr><td><b>${esc(plan.name)}</b><br><small class="muted">${esc(plan.description || 'بدون وصف')}</small></td><td>${money(plan.price, plan.currency)}</td><td>${plan.duration_days} يوم<br><small class="muted">${plan.profile_limit ?? 1} ملف نشط</small></td><td>${featureLabels(plan.feature_flags).map((label) => `<span class="pill">${esc(label)}</span>`).join(' ') || '<span class="muted">أساسية</span>'}</td><td><span class="pill ${plan.is_active ? '' : 'off'}">${plan.is_active ? 'مفعلة' : 'متوقفة'}</span>${plan.is_featured ? ' <span class="pill warn">مميزة</span>' : ''}</td><td><div class="actions"><button class="btn small secondary" data-edit-plan="${plan.id}">تعديل</button><button class="btn small danger" data-delete-plan="${plan.id}">حذف</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">لا توجد خطط اشتراك. ابدأ بإضافة أول باقة.</div>'}`; $('#newPlan').onclick = () => openPlanEditor(); $('#refreshPlans').onclick = load; $('#subscriptionPlans').querySelectorAll('[data-edit-plan]').forEach((button) => button.onclick = () => openPlanEditor(state.plans.find((plan) => plan.id === button.dataset.editPlan))); $('#subscriptionPlans').querySelectorAll('[data-delete-plan]').forEach((button) => button.onclick = () => action(async () => { const plan = state.plans.find((item) => item.id === button.dataset.deletePlan); if (!confirm(`هل تريد حذف الباقة «${plan.name}»؟`)) return; await api(`/subscription-plans/${plan.id}`, { method: 'DELETE' }); await load(); toast('تم حذف الباقة'); })); }

function renderTopupMethods(rows) { $('#topupMethods').innerHTML = `<div class="toolbar"><div><h2>طرق الشحن</h2><span class="muted">لا تظهر طريقة للمستخدم قبل تفعيلها وحفظ إعداداتها</span></div></div><div class="table-wrap"><table><thead><tr><th>الطريقة</th><th>العنوان</th><th>الحد الأدنى</th><th>سعر الصرف</th><th>الحالة</th><th>إجراء</th></tr></thead><tbody>${rows.map((row) => `<tr><td><b>${esc(row.name)}</b><br><small class="muted">${esc(row.currency)} ${esc(row.network || '')}</small></td><td><input class="method-address input" data-code="${esc(row.code)}" value="${esc(row.address)}"></td><td><input class="method-min input" data-code="${esc(row.code)}" type="number" min="0" step="any" value="${esc(row.min_amount)}"></td><td><input class="method-rate input" data-code="${esc(row.code)}" type="number" min="0.00000001" step="any" value="${esc(row.exchange_rate)}"></td><td><label><input class="method-enabled" data-code="${esc(row.code)}" type="checkbox" ${row.is_enabled ? 'checked' : ''}> مفعلة</label></td><td><button class="btn small secondary method-save" data-code="${esc(row.code)}">حفظ</button></td></tr>`).join('')}</tbody></table></div>`; $('#topupMethods').querySelectorAll('.method-save').forEach((button) => button.onclick = () => action(async () => { const code = button.dataset.code; const get = (className) => $(`.${className}[data-code="${code}"]`); await api(`/top-up-methods/${encodeURIComponent(code)}`, { method: 'PATCH', body: JSON.stringify({ address: get('method-address').value, minAmount: Number(get('method-min').value), exchangeRate: Number(get('method-rate').value), isEnabled: get('method-enabled').checked }) }); toast('تم حفظ طريقة الشحن'); })); }
function renderVariables(values) {
  $('#variables').innerHTML = `<div class="toolbar"><div><h2>المتغيرات</h2><span class="muted">إعدادات الربط والدفع. مفتاح API يُحفظ مشفرًا ولا يظهر مرة أخرى.</span></div></div>
    <form id="variablesForm" class="form-grid">
      <label class="field full">رابط API Syria<input class="input" name="syriaApiBaseUrl" type="url" value="${esc(values.syriaApiBaseUrl || 'https://apisyria.com/api/v1')}" required></label>
      <label class="field full">مفتاح API Syria<input class="input" name="syriaApiKey" type="password" autocomplete="new-password" placeholder="${values.syriaApiKeyConfigured ? 'مفتاح محفوظ — اتركه فارغًا للإبقاء عليه' : 'أدخل مفتاح API'}"></label>
      <label class="field full">عنوان محفظة USDT BEP20<input class="input" name="usdtBep20Address" value="${esc(values.usdtBep20Address || '')}" placeholder="0x…" spellcheck="false" dir="ltr" required></label>
      <label class="check"><input type="checkbox" name="usdtBep20Enabled" ${values.usdtBep20Enabled ? 'checked' : ''}><span>تفعيل الشحن (يتطلب عنوانًا صالحًا ومفتاح API)</span></label>
      <div class="field full"><div class="section-note">لن تتم إضافة الرصيد لمجرد إدخال TXID. الخادم يتحقق من رقم العملية والمبلغ والعنوان والشبكة وحالة التأكيد عبر API Syria. لا تفعّل الشحن قبل حفظ بيانات المزود والتحقق من عقد API في حسابك.</div><button class="btn" type="submit">حفظ المتغيرات</button></div>
    </form>`;
  $('#variablesForm').onsubmit = (event) => { event.preventDefault(); const form = new FormData(event.currentTarget); action(async () => { await api('/variables', { method: 'PUT', body: JSON.stringify({ syriaApiBaseUrl: form.get('syriaApiBaseUrl'), syriaApiKey: form.get('syriaApiKey'), usdtBep20Address: form.get('usdtBep20Address'), usdtBep20Enabled: form.get('usdtBep20Enabled') === 'on' }) }); toast('تم حفظ المتغيرات بأمان'); await load(); }); };
}

function renderAndroidVersion(values) {
  const minCode = Number(values.minVersionCode || 1);
  $('#androidVersion').innerHTML = `<div class="toolbar"><div><h2>إصدار متصفح الأندرويد المقبول</h2><span class="muted">تحكّم بالحد الأدنى لرقم الإصدار (versionCode) لتعطيل النسخ القديمة فورًا</span></div><span class="pill">الحد الحالي: versionCode ${esc(minCode)}</span></div>
    <form id="androidVersionForm" class="form-grid">
      <label class="field">الحد الأدنى لرقم الإصدار (versionCode)<input class="input" name="minVersionCode" type="number" min="1" max="2147483647" step="1" value="${esc(minCode)}" dir="ltr" required><small class="muted">أي نسخة APK تحمل versionCode أصغر من هذا الرقم ستتوقف عن العمل فورًا ولن يقبلها الخادم.</small></label>
      <label class="field">رابط تحميل النسخة الحديثة (اختياري)<input class="input" name="updateUrl" type="url" value="${esc(values.updateUrl || '')}" placeholder="https://..." spellcheck="false" dir="ltr"><small class="muted">يظهر كزر تحميل مباشر للمستخدم على شاشة التحديث الإجباري (HTTPS فقط).</small></label>
      <label class="field full">رسالة التحديث الإجباري للمستخدم (اختياري)<textarea name="updateMessage" maxlength="500" placeholder="اتركها فارغة لاستخدام الرسالة الافتراضية">${esc(values.updateMessage || '')}</textarea></label>
      <div class="field full"><div class="section-note">عند رفع رقم الإصدار المقبول، يتم حظر جميع النسخ الأقدم تلقائيًا على مستوى التطبيق والخادم (HTTP 426) فورًا دون الحاجة لإعادة تشغيل الخادم.</div><button class="btn" type="submit">حفظ إعدادات الإصدار</button></div>
    </form>`;
  $('#androidVersionForm').onsubmit = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    action(async () => {
      await api('/android-browser-version', {
        method: 'PUT',
        body: JSON.stringify({
          minVersionCode: Number(form.get('minVersionCode')),
          updateUrl: String(form.get('updateUrl') || '').trim(),
          updateMessage: String(form.get('updateMessage') || '').trim(),
        }),
      });
      toast('تم تحديث رقم الإصدار المقبول بنجاح');
      await load();
    });
  };
}

function renderDesktopVersion(values) {
  const minCode = Number(values.minVersionCode || 1);
  $('#desktopVersion').innerHTML = `<div class="toolbar"><div><h2>إصدار متصفح اللابتوب المقبول (Windows & Linux)</h2><span class="muted">تحكّم بالحد الأدنى لرقم الإصدار (versionCode) لتعطيل النسخ القديمة فورًا</span></div><span class="pill">الحد الحالي: versionCode ${esc(minCode)}</span></div>
    <form id="desktopVersionForm" class="form-grid">
      <label class="field">الحد الأدنى لرقم الإصدار (versionCode)<input class="input" name="minVersionCode" type="number" min="1" max="2147483647" step="1" value="${esc(minCode)}" dir="ltr" required><small class="muted">أي نسخة لابتوب تحمل versionCode أصغر من هذا الرقم ستتوقف عن العمل فورًا ولن يقبلها الخادم.</small></label>
      <label class="field">رابط تحميل النسخة الحديثة (اختياري)<input class="input" name="updateUrl" type="url" value="${esc(values.updateUrl || '')}" placeholder="https://..." spellcheck="false" dir="ltr"><small class="muted">يظهر كزر تحميل مباشر للمستخدم على شاشة التحديث الإجباري (HTTPS فقط). إذا تُرك فارغًا يُستخدم رابط صفحة الهبوط.</small></label>
      <label class="field full">رسالة التحديث الإجباري للمستخدم (اختياري)<textarea name="updateMessage" maxlength="500" placeholder="اتركها فارغة لاستخدام الرسالة الافتراضية">${esc(values.updateMessage || '')}</textarea></label>
      <div class="field full"><div class="section-note">عند رفع رقم الإصدار المقبول لنسخة اللابتوب، يتم حظر جميع النسخ الأقدم تلقائيًا على مستوى التطبيق والخادم (HTTP 426) فورًا دون الحاجة لإعادة تشغيل الخادم.</div><button class="btn" type="submit">حفظ إعدادات إصدار اللابتوب</button></div>
    </form>`;
  $('#desktopVersionForm').onsubmit = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    action(async () => {
      await api('/desktop-browser-version', {
        method: 'PUT',
        body: JSON.stringify({
          minVersionCode: Number(form.get('minVersionCode')),
          updateUrl: String(form.get('updateUrl') || '').trim(),
          updateMessage: String(form.get('updateMessage') || '').trim(),
        }),
      });
      toast('تم تحديث رقم إصدار اللابتوب المقبول بنجاح');
      await load();
    });
  };
}

function renderAppDownloads(values) {
  const platforms = values.platforms || {};
  const meta = [
    { key: 'android', title: 'نسخة الأندرويد (Android APK)', placeholder: 'https://.../priva-android.apk' },
    { key: 'windows', title: 'نسخة ويندوز (Windows)', placeholder: 'https://.../Priva-Setup.exe' },
    { key: 'linux', title: 'نسخة لينكس (Linux)', placeholder: 'https://.../Priva-x86_64.AppImage' },
  ];
  const activeCount = meta.filter((m) => platforms[m.key]?.enabled).length;
  const cards = meta.map((m) => {
    const item = platforms[m.key] || {};
    return `<div class="field full" style="border:1px solid var(--line);border-radius:16px;padding:18px;background:#fafbfe">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap">
        <b style="font-size:16px;color:var(--ink)">${m.title}</b>
        <label class="check ${item.enabled ? 'selected' : ''}" style="padding:8px 12px">
          <input type="checkbox" name="${m.key}_enabled" ${item.enabled ? 'checked' : ''}>
          <span>${item.enabled ? 'مفعلة على صفحة الهبوط' : 'متوقفة (مخفية عن المستخدمين)'}</span>
        </label>
      </div>
      <div class="form-grid">
        <label class="field full">رابط التحميل المباشر (HTTPS)<input class="input" name="${m.key}_url" type="url" value="${esc(item.downloadUrl || '')}" placeholder="${m.placeholder}" spellcheck="false" dir="ltr"></label>
        <label class="field">رقم الإصدار الظاهر (اختياري)<input class="input" name="${m.key}_version" value="${esc(item.versionLabel || '')}" placeholder="مثال: v0.4.0" dir="ltr"></label>
        <label class="field">حجم الملف (اختياري)<input class="input" name="${m.key}_size" value="${esc(item.fileSize || '')}" placeholder="مثال: 48 MB" dir="ltr"></label>
        <label class="field full">ملاحظة قصيرة للنسخة (اختياري)<input class="input" name="${m.key}_notes" maxlength="300" value="${esc(item.notes || '')}" placeholder="مثال: تحسينات الحماية والأداء"></label>
      </div>
    </div>`;
  }).join('');

  $('#appDownloads').innerHTML = `<div class="toolbar"><div><h2>صفحة الهبوط وروابط التحميل</h2><span class="muted">فعّل أو عطّل أي نسخة وضع رابط التحميل المباشر لها، واربط زر التحديث الإجباري بصفحة الهبوط</span></div><span class="pill ${activeCount ? '' : 'off'}">${activeCount} / 3 نسخ مفعلة</span></div>
    <form id="appDownloadsForm" class="form-grid">
      <label class="field full">رابط صفحة الهبوط (الدومين المستقل)<input class="input" name="landingPageUrl" type="url" value="${esc(values.landingPageUrl || '')}" placeholder="https://priva.yourdomain.com" spellcheck="false" dir="ltr"><small class="muted">عند إجبار مستخدم الأندرويد على التحديث، يأخذه زر «تحديث التطبيق» تلقائيًا إلى هذا الرابط (ما لم تحدد رابطًا خاصًا في تبويب إصدار الأندرويد).</small></label>
      ${cards}
      <div class="field full"><div class="section-note">يمكنك تفعيل نسخة واحدة فقط (مثل الأندرويد) وإطفاء الباقي، أو تفعيل ويندوز ولينكس وإطفاء الأندرويد؛ تتحدث صفحة الهبوط فورًا دون إعادة نشر.</div><button class="btn" type="submit">حفظ إعدادات صفحة الهبوط والتحميلات</button></div>
    </form>`;

  $('#appDownloadsForm').querySelectorAll('input[type="checkbox"]').forEach((box) => {
    box.addEventListener('change', () => {
      const label = box.closest('.check');
      label.classList.toggle('selected', box.checked);
      label.querySelector('span').textContent = box.checked ? 'مفعلة على صفحة الهبوط' : 'متوقفة (مخفية عن المستخدمين)';
    });
  });

  $('#appDownloadsForm').onsubmit = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const readPlatform = (key) => ({
      enabled: form.get(`${key}_enabled`) === 'on',
      downloadUrl: String(form.get(`${key}_url`) || '').trim(),
      versionLabel: String(form.get(`${key}_version`) || '').trim(),
      fileSize: String(form.get(`${key}_size`) || '').trim(),
      notes: String(form.get(`${key}_notes`) || '').trim(),
    });
    action(async () => {
      await api('/app-downloads', {
        method: 'PUT',
        body: JSON.stringify({
          landingPageUrl: String(form.get('landingPageUrl') || '').trim(),
          platforms: {
            android: readPlatform('android'),
            windows: readPlatform('windows'),
            linux: readPlatform('linux'),
          },
        }),
      });
      toast('تم حفظ روابط التحميل وإعدادات صفحة الهبوط بنجاح');
      await load();
    });
  };
}

const topupReasons = { not_found: 'لم يُعثر على تحويل لعنوانك بهذا الرقم', amount_mismatch: 'المبلغ الواصل لا يطابق المطلوب', outside_time_window: 'التحويل قبل إنشاء الطلب أو بعده بأكثر من 6 ساعات', provider_error: 'خطأ من API Syria', network_error: 'تعذر الاتصال بـ API Syria', not_configured: 'مفتاح API أو العنوان غير مهيأ' };
function renderTopups(rows) {
  const repeated = (txid) => txid && rows.filter((row) => row.claimed_txid === txid).length > 1;
  const txCell = (row) => /^0x[0-9a-f]{64}$/i.test(row.claimed_txid || '') ? `<a href="https://bscscan.com/tx/${esc(row.claimed_txid)}" target="_blank" rel="noopener noreferrer" dir="ltr" style="word-break:break-all">${esc(row.claimed_txid)}</a>` : esc(row.claimed_txid || '—');
  $('#topups').innerHTML = `<div class="toolbar"><div><h2>طلبات شحن تحتاج مراجعة</h2><span class="muted">عمليات لم تتأكد تلقائيًا. قبل الموافقة افتح رقم العملية وتأكد أن التحويل وصل إلى عنوانك وأنه يخص هذا المستخدم.</span></div><button class="btn secondary" id="refreshTopups">تحديث</button></div>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>المستخدم</th><th>المطلوب</th><th>الواصل</th><th>رقم العملية</th><th>السبب</th><th>التاريخ</th><th>إجراء</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row.users?.email || row.user_id)}</td><td>${esc(row.submitted_amount)} ${esc(row.submitted_currency)}</td><td>${row.chain_amount == null ? '—' : `<b>${esc(row.chain_amount)}</b>`}</td><td>${txCell(row)}${repeated(row.claimed_txid) ? '<br><span class="pill warn">نفس الرقم في أكثر من طلب</span>' : ''}</td><td>${esc(topupReasons[row.review_reason] || '—')}${row.provider_error ? `<br><small class="muted" dir="ltr">${esc(row.provider_error)}</small>` : ''}</td><td>${date(row.created_at)}</td><td><div class="actions"><button class="btn small topup-approve" data-id="${row.id}">موافقة</button><button class="btn small danger topup-reject" data-id="${row.id}">رفض</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">لا توجد طلبات بانتظار المراجعة.</div>'}`;
  $('#refreshTopups').onclick = load;
  $('#topups').querySelectorAll('.topup-approve').forEach((button) => button.onclick = () => approveTopup(rows.find((row) => row.id === button.dataset.id)));
  $('#topups').querySelectorAll('.topup-reject').forEach((button) => button.onclick = () => rejectTopup(button.dataset.id));
}
function approveTopup(row) {
  const suggested = row.chain_amount == null ? Number(row.expected_usd) : Math.floor(Number(row.chain_amount) * 100) / 100;
  openModal(`اعتماد شحن — ${esc(row.users?.email || row.user_id)}`, `<div class="section-note">أدخل المبلغ الذي وصلك فعلًا. سيُضاف إلى رصيد المستخدم ولا يمكن استخدام رقم العملية مرة أخرى.</div><div class="form-grid"><label class="field">المبلغ المضاف (USD)<input name="amount" type="number" min="0.01" step="0.01" value="${esc(suggested)}" required></label><label class="field">ملاحظة (اختيارية)<input name="note" maxlength="1000"></label></div>`,
    (form) => api(`/top-up-requests/${row.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'approve', amount: Number(form.get('amount')), note: form.get('note') }) }), 'إضافة الرصيد');
}
async function rejectTopup(id) { const note = prompt('سبب الرفض:', 'لم يتم التحقق من العملية'); if (note === null) return; await action(async () => { await api(`/top-up-requests/${id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'reject', note }) }); await load(); toast('تم رفض الطلب'); }); }

let withdrawalFilter = 'pending';
const withdrawalStatus = { pending: ['معلق', 'warn'], approved: ['تم التحويل', ''], rejected: ['مرفوض', 'off'] };
const referralUnavailable = (selector, error) => { $(selector).innerHTML = `<div class="empty">${esc(error.message)}<br>تأكد من تنفيذ ملف قاعدة البيانات 18_referrals.sql.</div>`; };

async function loadWithdrawals() {
  let rows;
  try { rows = (await api(`/withdrawals?status=${withdrawalFilter}`)).data || []; } catch (error) { return referralUnavailable('#withdrawals', error); }
  const options = [['pending', 'المعلقة'], ['approved', 'المحولة'], ['rejected', 'المرفوضة'], ['all', 'الكل']].map(([value, label]) => `<option value="${value}" ${value === withdrawalFilter ? 'selected' : ''}>${label}</option>`).join('');
  $('#withdrawals').innerHTML = `<div class="toolbar"><div><h2>طلبات السحب</h2><span class="muted">حوّل المبلغ يدويًا أولًا، ثم اضغط «تم التحويل». الرفض يعيد المبلغ لرصيد إحالة المستخدم.</span></div><div class="toolbar-actions"><select id="withdrawalFilter" class="input">${options}</select><button class="btn secondary" id="refreshWithdrawals">تحديث</button></div></div>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>المستخدم</th><th>الطريقة</th><th>المبلغ</th><th>العنوان</th><th>التاريخ</th><th>الحالة</th><th>إجراء</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row.user?.email || row.user_id)}</td><td>${esc(row.method_name)} ${esc(row.network)}</td><td><b>${money(row.amount)}</b></td><td><span dir="ltr" style="word-break:break-all">${esc(row.address)}</span><br><button class="btn small ghost" data-copy="${esc(row.address)}">نسخ</button></td><td>${date(row.created_at)}</td><td><span class="pill ${withdrawalStatus[row.status]?.[1] ?? ''}">${withdrawalStatus[row.status]?.[0] ?? esc(row.status)}</span>${row.admin_note ? `<br><small class="muted">${esc(row.admin_note)}</small>` : ''}</td><td>${row.status === 'pending' ? `<div class="actions"><button class="btn small" data-review="approve" data-id="${row.id}">تم التحويل</button><button class="btn small danger" data-review="reject" data-id="${row.id}">رفض</button></div>` : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">لا توجد طلبات.</div>'}`;
  $('#withdrawalFilter').onchange = (event) => { withdrawalFilter = event.target.value; action(loadWithdrawals); };
  $('#refreshWithdrawals').onclick = () => action(loadWithdrawals);
  $('#withdrawals').querySelectorAll('[data-copy]').forEach((button) => button.onclick = () => action(async () => { await navigator.clipboard.writeText(button.dataset.copy); toast('تم نسخ العنوان'); }));
  $('#withdrawals').querySelectorAll('[data-review]').forEach((button) => button.onclick = () => reviewWithdrawal(button.dataset.id, button.dataset.review));
}

async function reviewWithdrawal(id, decision) {
  const note = prompt(decision === 'approve' ? 'أكد أنك حوّلت المبلغ. ملاحظة أو رقم العملية (اختياري، يراه المستخدم):' : 'سبب الرفض (يراه المستخدم):', '');
  if (note === null) return;
  if (decision === 'reject' && !note.trim()) return toast('اكتب سبب الرفض', true);
  await action(async () => { await api(`/withdrawals/${id}/review`, { method: 'POST', body: JSON.stringify({ decision, note }) }); toast('تم تحديث طلب السحب'); });
  await action(loadWithdrawals);
}

async function loadWithdrawalMethods() {
  let rows;
  try { rows = (await api('/withdrawal-methods')).data || []; } catch (error) { return referralUnavailable('#withdrawalMethods', error); }
  $('#withdrawalMethods').innerHTML = `<div class="toolbar"><div><h2>طرق السحب</h2><span class="muted">الطرق المفعلة تظهر للمستخدم عند طلب سحب رصيد الإحالة (المبالغ بالدولار)</span></div><button class="btn" id="newWithdrawalMethod">إضافة طريقة</button></div>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>الطريقة</th><th>الشبكة</th><th>الحد الأدنى</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>${rows.map((row) => `<tr><td><b>${esc(row.name)}</b><br><small class="muted">${esc(row.instructions)}</small></td><td>${esc(row.network || '—')}</td><td>${money(row.min_amount)}</td><td><span class="pill ${row.is_active ? '' : 'off'}">${row.is_active ? 'مفعلة' : 'متوقفة'}</span></td><td><div class="actions"><button class="btn small secondary" data-edit-method="${row.id}">تعديل</button><button class="btn small danger" data-delete-method="${row.id}">حذف</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">لا توجد طرق سحب. أضف مثلًا شام كاش أو USDT BEP20.</div>'}`;
  $('#newWithdrawalMethod').onclick = () => editWithdrawalMethod();
  $('#withdrawalMethods').querySelectorAll('[data-edit-method]').forEach((button) => button.onclick = () => editWithdrawalMethod(rows.find((row) => row.id === button.dataset.editMethod)));
  $('#withdrawalMethods').querySelectorAll('[data-delete-method]').forEach((button) => button.onclick = () => action(async () => { if (!confirm('حذف طريقة السحب؟ سجل الطلبات السابقة يبقى.')) return; await api(`/withdrawal-methods/${button.dataset.deleteMethod}`, { method: 'DELETE' }); await loadWithdrawalMethods(); toast('تم الحذف'); }));
}

function editWithdrawalMethod(method = null) {
  const row = method || {};
  openModal(method ? 'تعديل طريقة السحب' : 'إضافة طريقة سحب', `<div class="form-grid"><label class="field">الاسم<input name="name" maxlength="80" value="${esc(row.name)}" placeholder="شام كاش / USDT" required></label><label class="field">الشبكة (اختياري)<input name="network" maxlength="30" value="${esc(row.network)}" placeholder="BEP20" dir="ltr"><small class="muted">اكتب BEP20 ليتم التحقق من صيغة العنوان.</small></label><label class="field">الحد الأدنى للسحب (USD)<input name="minAmount" type="number" min="0.01" step="0.01" value="${esc(row.min_amount ?? 5)}" required></label><label class="field">الترتيب<input name="sortOrder" type="number" step="1" value="${esc(row.sort_order ?? 0)}"></label><label class="field full">تعليمات للمستخدم (اختياري)<textarea name="instructions" maxlength="500" placeholder="مثال: أدخل رقم حساب شام كاش">${esc(row.instructions)}</textarea></label><label class="check"><input type="checkbox" name="isActive" ${row.is_active !== false ? 'checked' : ''}> <span>مفعلة</span></label></div>`, async (form) => {
    await api(method ? `/withdrawal-methods/${method.id}` : '/withdrawal-methods', { method: method ? 'PATCH' : 'POST', body: JSON.stringify({ name: form.get('name'), network: form.get('network'), minAmount: Number(form.get('minAmount')), sortOrder: Number(form.get('sortOrder') || 0), instructions: form.get('instructions'), isActive: form.get('isActive') === 'on' }) });
  });
}

$('#loginForm').onsubmit = async (event) => { event.preventDefault(); $('#loginError').textContent = ''; try { const response = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#email').value, password: $('#password').value }) }); const payload = await response.json(); if (!response.ok) throw Error(payload.error?.message || 'بيانات الدخول غير صحيحة'); token = payload.data.accessToken; localStorage.setItem(tokenKey, token); showApp(); } catch (error) { $('#loginError').textContent = error.message; } };
function showApp() { $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); load(); }
$('#logout').onclick = () => { localStorage.removeItem(tokenKey); location.reload(); };
document.querySelectorAll('[data-tab]').forEach((button) => button.onclick = () => { document.querySelectorAll('[data-tab]').forEach((item) => item.classList.toggle('active', item === button)); document.querySelectorAll('.tab').forEach((item) => item.classList.add('hidden')); $(`#${button.dataset.tab}`).classList.remove('hidden'); });
if (token) showApp();
