/* Free offers tab. Uses the helpers in admin.js and users.js. */
const durationText = (hours) => hours % 24 === 0 ? `${hours / 24} يوم` : `${hours} ساعة`;

async function loadTrials() {
  let offers;
  try { offers = (await api('/free-trials')).data || []; } catch (error) { $('#freeTrials').innerHTML = `<div class="empty">${esc(error.message)}</div>`; return; }
  const total = (key) => offers.reduce((sum, offer) => sum + Number(offer[key] || 0), 0);
  const rate = (offer) => Number(offer.claims) ? `${Math.round((offer.converted / offer.claims) * 100)}%` : '—';
  $('#freeTrials').innerHTML = `<div class="toolbar"><div><h2>العروض المجانية</h2><span class="muted">كل عرض يُفعَّل مرة واحدة للحساب ومرة واحدة للهاتف، ويظهر فقط لمن ليس لديه باقة نشطة.</span></div><div class="toolbar-actions"><button class="btn" id="newTrial">عرض مجاني جديد</button><button class="btn secondary" id="refreshTrials">تحديث</button></div></div>
  <section class="stats">${[['كل التفعيلات', total('claims')], ['نشطة الآن', total('running')], ['آخر 24 ساعة', total('last_day')], ['آخر 7 أيام', total('last_week')], ['اشتركوا بباقة مدفوعة بعده', total('converted')]].map(([label, value]) => `<article class="stat"><b>${value}</b><span>${label}</span></article>`).join('')}</section>
  ${table(['العرض', 'المدة', 'الملفات', 'الحالة', 'المستفيدون', 'نشط الآن', 'اشتركوا بعده', 'أُنشئ', 'إجراءات'], offers.map((offer) => [
    `<b>${esc(offer.name)}</b><br><small class="muted">${esc(offer.description)}</small>`,
    durationText(offer.duration_hours), offer.profile_limit,
    `<span class="pill ${offer.is_enabled ? '' : 'off'}">${offer.is_enabled ? 'مفعّل' : 'مطفأ'}</span>`,
    offer.claims, offer.running, `${offer.converted} <small class="muted">(${rate(offer)})</small>`, date(offer.created_at),
    `<div class="actions"><button class="btn small" data-trial="toggle" data-id="${offer.id}">${offer.is_enabled ? 'إطفاء' : 'تفعيل'}</button><button class="btn small secondary" data-trial="claims" data-id="${offer.id}">المستفيدون</button><button class="btn small ghost" data-trial="edit" data-id="${offer.id}">تعديل</button>${Number(offer.claims) ? '' : `<button class="btn small danger" data-trial="delete" data-id="${offer.id}">حذف</button>`}</div>`,
  ]), 'لا توجد عروض مجانية. أنشئ أول عرض.')}`;
  $('#newTrial').onclick = () => editTrial();
  $('#refreshTrials').onclick = () => action(loadTrials);
  $('#freeTrials').querySelectorAll('[data-trial]').forEach((button) => button.onclick = () => action(async () => {
    const offer = offers.find((item) => item.id === button.dataset.id);
    const kind = button.dataset.trial;
    if (kind === 'edit') return editTrial(offer);
    if (kind === 'claims') return showClaims(offer, 1);
    if (kind === 'delete') {
      if (!confirm(`حذف العرض «${offer.name}»؟`)) return;
      await api(`/free-trials/${offer.id}`, { method: 'DELETE' });
    } else {
      await api(`/free-trials/${offer.id}`, { method: 'PUT', body: JSON.stringify({ name: offer.name, description: offer.description, durationHours: offer.duration_hours, profileLimit: offer.profile_limit, isEnabled: !offer.is_enabled }) });
    }
    await loadTrials();
    toast('تم الحفظ');
  }));
}

function editTrial(offer = null) {
  const hours = offer?.duration_hours ?? 3;
  const days = hours % 24 === 0;
  openModal(offer ? 'تعديل العرض المجاني' : 'عرض مجاني جديد', `<div class="form-grid"><label class="field full">اسم العرض<input name="name" maxlength="120" value="${esc(offer?.name)}" placeholder="تجربة مجانية" required></label><label class="field">المدة<input name="amount" type="number" min="1" step="1" value="${days ? hours / 24 : hours}" required></label><label class="field">الوحدة<select name="unit"><option value="1" ${days ? '' : 'selected'}>ساعة</option><option value="24" ${days ? 'selected' : ''}>يوم</option></select></label><label class="field">عدد الملفات<input name="profileLimit" type="number" min="1" max="10000" value="${esc(offer?.profile_limit ?? 1)}" required></label><label class="field full">وصف يظهر للمستخدم (اختياري)<textarea name="description" maxlength="500">${esc(offer?.description)}</textarea></label><label class="check"><input type="checkbox" name="isEnabled" ${offer?.is_enabled ? 'checked' : ''}> <span>مفعّل ويظهر للمستخدمين</span></label></div>`, async (form) => {
    const payload = { name: form.get('name'), description: form.get('description'), durationHours: Number(form.get('amount')) * Number(form.get('unit')), profileLimit: Number(form.get('profileLimit')), isEnabled: form.get('isEnabled') === 'on' };
    await api(offer ? `/free-trials/${offer.id}` : '/free-trials', { method: offer ? 'PUT' : 'POST', body: JSON.stringify(payload) });
  }, offer ? 'حفظ' : 'إنشاء');
}

async function showClaims(offer, page) {
  const result = await api(`/free-trials/${offer.id}/claims?page=${page}`);
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  $('#modalRoot').innerHTML = `<div class="modal-backdrop"><section class="modal" style="width:min(1000px,100%)"><header class="modal-head"><div><h3>المستفيدون من «${esc(offer.name)}»</h3><span class="muted">${result.total} تفعيل</span></div><button class="close" type="button" id="closeModal">×</button></header><div class="modal-body">
    ${table(['المستخدم', 'فعّله', 'ينتهي', 'الحالة', 'ملفاته', 'اشترك بعده', ''], result.data.map((row) => [row.email ? `${esc(row.full_name || '')}<br>${ltr(row.email)}` : 'حساب محذوف', dateTime(row.claimed_at), dateTime(row.expires_at), `<span class="pill ${row.running ? '' : 'off'}">${row.running ? 'نشط' : 'انتهى'}</span>`, row.profiles, row.converted ? '<span class="pill">نعم</span>' : 'لا', row.user_id ? `<button type="button" class="btn small ghost" data-open="${row.user_id}">التفاصيل</button>` : '']), 'لم يستفد منه أحد بعد.')}
    <div class="toolbar-actions" style="justify-content:center;margin-top:14px"><button class="btn small ghost" id="prevClaims" ${page <= 1 ? 'disabled' : ''}>السابق</button><span class="muted">صفحة ${page} من ${pages}</span><button class="btn small ghost" id="nextClaims" ${page >= pages ? 'disabled' : ''}>التالي</button></div></div></section></div>`;
  $('#closeModal').onclick = closeModal;
  $('#prevClaims').onclick = () => action(() => showClaims(offer, page - 1));
  $('#nextClaims').onclick = () => action(() => showClaims(offer, page + 1));
  $('#modalRoot').querySelectorAll('[data-open]').forEach((button) => button.onclick = () => action(() => openUserDetails(button.dataset.open)));
}
