/* Support accounts tab. Uses the helpers in admin.js. */
async function loadSupport() {
  let values;
  try { values = (await api('/support')).data; } catch (error) { $('#support').innerHTML = `<div class="empty">${esc(error.message)}</div>`; return; }
  renderSupport(values);
}

function renderSupport(values) {
  const preview = (link) => link ? `<small class="muted">الرابط الحالي: <a href="${esc(link)}" target="_blank" rel="noopener noreferrer" dir="ltr">${esc(link)}</a></small>` : '<small class="muted">غير مضاف، ولن يظهر للمستخدمين.</small>';
  $('#support').innerHTML = `<div class="toolbar"><div><h2>التواصل مع الدعم</h2><span class="muted">تظهر هذه الحسابات للمستخدمين في صفحة الحساب وصفحة المحفظة. اترك الحقل فارغًا لإخفائه.</span></div></div>
    <form id="supportForm" class="form-grid">
      <label class="field">رقم واتساب<input class="input" name="whatsapp" dir="ltr" maxlength="100" placeholder="+963944000000" value="${esc(values.whatsapp ? '+' + values.whatsapp : '')}">${preview(values.links.whatsapp)}</label>
      <label class="field">حساب تلغرام<input class="input" name="telegram" dir="ltr" maxlength="100" placeholder="@username" value="${esc(values.telegram)}">${preview(values.links.telegram)}</label>
      <div class="field full"><button class="btn" type="submit">حفظ حسابات الدعم</button></div>
    </form>`;
  $('#supportForm').onsubmit = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    action(async () => {
      renderSupport((await api('/support', { method: 'PUT', body: JSON.stringify({ whatsapp: form.get('whatsapp'), telegram: form.get('telegram') }) })).data);
      toast('تم حفظ حسابات الدعم');
    });
  };
}
