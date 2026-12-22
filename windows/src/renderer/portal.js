'use strict';
/* Portal renderer. All state and secrets live in the main process. */
const $ = (id) => document.getElementById(id);

let state = null;
let authMode = 'login';
let editingId = null;
let proxySource = 'manual'; // direct | manual | account
let regeneratePending = false;
let detected = null;
let busy = false;
let toastTimer = null;

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll('button').forEach((button) => { button.disabled = value; });
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || 'system';
  $('auth-theme').value = theme || 'system';
  $('home-theme').value = theme || 'system';
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' });
}

function render(nextState) {
  state = nextState;
  applyTheme(state.theme);
  const signedIn = state.signedIn;
  $('auth-view').classList.toggle('hidden', signedIn);
  $('home-view').classList.toggle('hidden', !signedIn || editingId !== null && !$('editor-view').classList.contains('hidden'));
  if (!signedIn) {
    $('editor-view').classList.add('hidden');
    $('home-view').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
    if (state.lastEmail && !$('auth-email').value) $('auth-email').value = state.lastEmail;
    const warning = $('auth-secrets-warning');
    warning.textContent = state.secretsWarning || '';
    warning.classList.toggle('hidden', !state.secretsWarning);
    return;
  }
  if ($('editor-view').classList.contains('hidden')) {
    $('home-view').classList.remove('hidden');
  }
  renderHome();
}

function renderHome() {
  $('account-email').textContent = state.email;
  const profiles = state.profiles || [];
  const withState = profiles.filter((p) => p.windowsStateRevision > 0 || p.stateRevision > 0).length;
  $('stat-profiles').textContent = profiles.length + ' ملف';
  $('stat-state').textContent = withState + ' بنسخة كوكيز محفوظة';
  $('sync-spinner').classList.toggle('hidden', !state.sync.busy);
  const syncParts = [];
  if (state.sync.message) syncParts.push(state.sync.message);
  if (state.sync.lastSyncAt) syncParts.push('آخر مزامنة: ' + formatDate(state.sync.lastSyncAt));
  if (state.sync.lastError) syncParts.push(state.sync.lastError);
  $('sync-message').textContent = syncParts.join(' · ') || 'ملفاتك وكوكيزك وبصماتك متزامنة مشفّرة مع حسابك.';
  const warning = $('home-warning');
  const warningText = [state.secretsWarning, state.accountProxiesError].filter(Boolean).join(' ');
  warning.textContent = warningText;
  warning.classList.toggle('hidden', !warningText);

  // Filters
  const groupSelect = $('filter-group');
  const tagSelect = $('filter-tag');
  const currentGroup = groupSelect.value;
  const currentTag = tagSelect.value;
  const groups = Array.from(new Set(profiles.map((p) => p.groupName).filter(Boolean))).sort();
  const tags = Array.from(new Set(profiles.flatMap((p) => p.tags || []))).sort();
  groupSelect.replaceChildren(new Option('كل المجموعات', ''));
  groups.forEach((group) => groupSelect.append(new Option(group, group)));
  groupSelect.value = groups.includes(currentGroup) ? currentGroup : '';
  tagSelect.replaceChildren(new Option('كل الوسوم', ''));
  tags.forEach((tag) => tagSelect.append(new Option(tag, tag)));
  tagSelect.value = tags.includes(currentTag) ? currentTag : '';

  const query = $('search').value.trim().toLowerCase();
  const filtered = profiles.filter((profile) => {
    if (groupSelect.value && profile.groupName !== groupSelect.value) return false;
    if (tagSelect.value && !(profile.tags || []).includes(tagSelect.value)) return false;
    if (!query) return true;
    const haystack = [
      profile.name, profile.host, profile.groupName, profile.notes,
      (profile.tags || []).join(' '), profile.detectedCountry,
    ].join(' ').toLowerCase();
    return haystack.includes(query);
  });

  const grid = $('profile-grid');
  grid.replaceChildren();
  $('empty-state').classList.toggle('hidden', filtered.length > 0);
  if (!filtered.length) {
    $('empty-title').textContent = profiles.length ? 'لا توجد نتائج مطابقة' : 'مساحتك الأولى بانتظارك';
    $('empty-text').textContent = profiles.length
      ? 'جرّب اسم الملف أو المجموعة أو الوسم أو عنوان البروكسي.'
      : 'أنشئ ملف تصفح مع بروكسي وبصمة ويندوز وأندرويد مستقلة، وستُحفظ بياناته وكوكيزه مشفّرة في حسابك.';
  }
  filtered.forEach((profile) => grid.append(profileCard(profile)));
}

function profileCard(profile) {
  const card = el('article', 'profile-card');
  const head = el('div', 'profile-head');
  head.append(el('div', 'avatar', (profile.name || '؟').slice(0, 1)));
  const title = el('div', 'profile-title');
  title.append(el('strong', '', profile.name));
  title.append(el('span', 'muted', profile.proxyId === 'direct'
    ? 'مباشر · بدون بروكسي'
    : profile.protocol.toUpperCase() + ' · ' + profile.host + ':' + profile.port));
  head.append(title);
  const detailsBtn = el('button', 'ghost-btn', 'التفاصيل');
  detailsBtn.type = 'button';
  detailsBtn.addEventListener('click', () => showDetails(profile));
  head.append(detailsBtn);
  card.append(head);

  const pills = el('div', 'pills');
  if (profile.groupName) pills.append(el('span', 'pill group', profile.groupName));
  (profile.tags || []).forEach((tag) => pills.append(el('span', 'pill', '#' + tag)));
  const syncText = profile.windowsStateRevision > 0
    ? 'ويندوز متزامن v' + profile.windowsStateRevision
    : (profile.stateRevision > 0 ? 'سحابة v' + profile.stateRevision + ' · تُستعاد عند الفتح' : 'سحابي · بلا كوكيز بعد');
  pills.append(el('span', 'pill ' + (profile.windowsStateRevision > 0 ? 'ok' : ''), syncText));
  if (profile.pendingSync) pills.append(el('span', 'pill warn', 'بانتظار المزامنة'));
  pills.append(el('span', 'pill', profile.highProtectionNoIsolation
    ? 'حماية عالية بدون عزل'
    : (profile.windowsLabel || 'بصمة ويندوز')));
  pills.append(el('span', 'pill', profile.languageMode === 'custom' ? profile.language : 'لغة تلقائية'));
  pills.append(el('span', 'pill', profile.timeZoneMode === 'custom'
    ? profile.timeZone
    : (profile.proxyId === 'direct' ? 'UTC' : (profile.detectedTimeZone || 'توقيت تلقائي'))));
  if (state.openProfileIds.includes(profile.id)) pills.append(el('span', 'pill ok', 'مفتوح الآن'));
  card.append(pills);

  if (profile.notes) card.append(el('p', 'profile-notes', profile.notes));

  const actions = el('div', 'profile-actions');
  const openBtn = el('button', 'primary-btn', state.openProfileIds.includes(profile.id) ? 'إظهار النافذة' : 'ابدأ التصفح');
  openBtn.type = 'button';
  openBtn.addEventListener('click', () => openProfile(profile));
  const syncBtn = el('button', 'ghost-btn', 'مزامنة');
  syncBtn.type = 'button';
  syncBtn.addEventListener('click', () => syncProfile(profile));
  const editBtn = el('button', 'ghost-btn', 'تعديل');
  editBtn.type = 'button';
  editBtn.addEventListener('click', () => openEditor(profile));
  const deleteBtn = el('button', 'ghost-btn danger', 'حذف');
  deleteBtn.type = 'button';
  deleteBtn.addEventListener('click', () => confirmDelete(profile));
  actions.append(openBtn, syncBtn, editBtn, deleteBtn);
  card.append(actions);
  return card;
}

async function openProfile(profile) {
  setBusy(true);
  showToast('جارٍ فحص البروكسي واستعادة «' + profile.name + '»…');
  try {
    const result = await window.kun.portal.openProfile(profile.id);
    render(result.state);
    showToast(result.alreadyOpen ? 'نافذة «' + profile.name + '» مفتوحة أصلًا.' : 'فُتح «' + profile.name + '».');
  } catch (error) {
    showToast(error.message);
    showModal('تعذّر فتح الملف', [error.message, 'لم تُفتح نافذة تصفح. أصلح السبب ثم حاول مجددًا (فحص fail-closed).'], [
      { label: 'حسنًا', primary: true },
    ]);
  } finally {
    setBusy(false);
  }
}

async function syncProfile(profile) {
  setBusy(true);
  try {
    render(await window.kun.portal.syncProfile(profile.id));
  } catch (error) {
    showToast(error.message);
  } finally {
    setBusy(false);
  }
}

function showModal(title, lines, actions) {
  $('modal-title').textContent = title;
  const body = $('modal-body');
  body.replaceChildren();
  lines.forEach((line) => {
    if (typeof line === 'string') body.append(el('p', '', line));
    else body.append(line);
  });
  const actionsRow = $('modal-actions');
  actionsRow.replaceChildren();
  (actions || [{ label: 'إغلاق', primary: true }]).forEach((action) => {
    const button = el('button', action.primary ? 'primary-btn' : 'ghost-btn' + (action.danger ? ' danger' : ''), action.label);
    button.type = 'button';
    button.addEventListener('click', async () => {
      $('modal-backdrop').classList.add('hidden');
      if (action.onClick) await action.onClick();
    });
    actionsRow.append(button);
  });
  $('modal-backdrop').classList.remove('hidden');
}

function detailCard(title, lines) {
  const card = el('div', 'card');
  card.append(el('strong', '', title));
  lines.filter(Boolean).forEach((line) => card.append(el('p', 'muted', line)));
  return card;
}

function showDetails(profile) {
  const lines = [
    profile.groupName ? 'المجموعة: ' + profile.groupName : '',
    (profile.tags || []).length ? 'الوسوم: ' + profile.tags.join('، ') : '',
    'الاتصال: ' + (profile.proxyId === 'direct' ? 'مباشر بدون بروكسي' : profile.protocol.toUpperCase() + ' • ' + profile.host + ':' + profile.port),
    'اللغة: ' + (profile.languageMode === 'custom' ? profile.language : 'تلقائية حسب بلد خروج البروكسي'),
    'المنطقة الزمنية: ' + (profile.timeZoneMode === 'custom' ? profile.timeZone : (profile.detectedTimeZone || 'تلقائية')),
    'الموقع: ' + ({ auto: 'تلقائي عبر IP البروكسي', custom: 'مخصص (' + profile.latitude + ', ' + profile.longitude + ')', off: 'مغلق' }[profile.locationMode] || profile.locationMode),
    'نوع الشبكة: ' + ({ cellular: 'شريحة 4G/5G', wifi: 'واي فاي', auto: 'تلقائي' }[profile.networkType] || profile.networkType),
    'WebRTC: ' + ({ proxy: 'عبر البروكسي', public: 'تمرير طبيعي', disabled: 'محظور' }[profile.webrtcMode] || profile.webrtcMode),
    detailCard('بصمة ويندوز', [
      profile.highProtectionNoIsolation ? 'حماية عالية بدون عزل: قيم جهازك الحقيقية.' : (profile.windowsLabel || 'بصمة ويندوز مقفلة'),
      profile.windowsUserAgent,
      profile.seedPreview ? 'بذرة البصمة: ' + profile.seedPreview : '',
      profile.hasWindowsFingerprint ? '' : 'لا توجد بصمة ويندوز بعد؛ ستُولّد من بذرة الملف عند أول فتح.',
    ]),
    detailCard('حالة المزامنة', [
      profile.windowsStateRevision > 0 ? 'حالة ويندوز: v' + profile.windowsStateRevision : 'لم تُرفع حالة ويندوز بعد.',
      profile.stateRevision > 0 ? 'حالة أندرويد/سحابة: v' + profile.stateRevision : '',
      profile.lastDeviceName ? 'آخر جهاز مزامن: ' + profile.lastDeviceName : '',
      profile.pendingSync ? 'توجد تغييرات بانتظار الرفع.' : '',
      profile.lastSyncError,
    ]),
    profile.notes ? 'ملاحظات: ' + profile.notes : '',
    'بيانات البروكسي والكوكيز والمكتبة مشفّرة طرف-لطرف عند المزامنة.',
  ].filter(Boolean);
  showModal(profile.name, lines, [
    { label: 'إغلاق', primary: true },
    {
      label: 'مسح بيانات التصفح المحلية',
      onClick: async () => {
        setBusy(true);
        try {
          render(await window.kun.portal.clearProfileData(profile.id));
          showToast('مُسحت كوكيز وبيانات «' + profile.name + '» المحلية.');
        } catch (error) {
          showToast(error.message);
        } finally {
          setBusy(false);
        }
      },
    },
  ]);
}

function confirmDelete(profile) {
  showModal('حذف ملف التصفح؟', [
    'سيُحذف «' + profile.name + '» وكوكيزه وبصمته من هذا الجهاز ومن السحابة نهائيًا. لا يمكن التراجع عن ذلك.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'حذف نهائي',
      danger: true,
      onClick: async () => {
        setBusy(true);
        try {
          const result = await window.kun.portal.deleteProfile(profile.id);
          render(result.state);
          showToast(result.remoteError
            ? 'حُذف محليًا؛ تعذّر الحذف السحابي الآن (' + result.remoteError + ').'
            : 'تم حذف الملف وبياناته من الجهاز والسحابة.');
        } catch (error) {
          showToast(error.message);
        } finally {
          setBusy(false);
        }
      },
    },
  ]);
}

/* Editor */
function setProxySource(source) {
  proxySource = source;
  ['direct', 'manual', 'account'].forEach((key) => {
    $('proxy-' + key).classList.toggle('active', key === source);
  });
  $('direct-warning').classList.toggle('hidden', source !== 'direct');
  $('manual-proxy').classList.toggle('hidden', source !== 'manual');
  $('account-proxy').classList.toggle('hidden', source !== 'account');
  $('proxy-check-row').classList.toggle('hidden', source === 'direct');
  if (source === 'direct' && $('f-location-mode').value === 'auto') {
    $('f-location-mode').value = 'off';
    syncConditionalFields();
  }
}

function syncConditionalFields() {
  $('field-language').classList.toggle('hidden', $('f-language-mode').value !== 'custom');
  $('field-timezone').classList.toggle('hidden', $('f-timezone-mode').value !== 'custom');
  $('field-coords').classList.toggle('hidden', $('f-location-mode').value !== 'custom');
  $('webrtc-hint').textContent = {
    disabled: 'يُحظر WebRTC فعليًا (سياسة UDP مقيّدة + منع واجهات RTC في الصفحة) لمنع أي تسريب.',
    public: 'يمرر WebRTC بمرشّحات عامة فقط دون IP محلي؛ مناسب مع VPN أو بروكسي يدعم UDP. يحتاج عنوان خروج موثّقًا من فحص البروكسي.',
    proxy: 'يبقى WebRTC مفعّلًا مع حصر UDP بمسار البروكسي وحجب الـ IP الحقيقي.',
  }[$('f-webrtc').value] || '';
}

function openEditor(profile) {
  editingId = profile ? profile.id : '';
  regeneratePending = false;
  detected = null;
  $('regenerate-pending').classList.add('hidden');
  $('probe-result').classList.add('hidden');
  $('probe-error').classList.add('hidden');
  $('editor-error').classList.add('hidden');
  $('editor-title').textContent = profile ? 'تعديل الملف' : 'إنشاء ملف احترافي';
  $('editor-save').textContent = profile ? 'حفظ ومزامنة التغييرات' : 'إنشاء الملف ومزامنته';

  $('f-name').value = profile ? profile.name : '';
  $('f-group').value = profile ? profile.groupName : '';
  $('f-tags').value = profile ? (profile.tags || []).join('، ') : '';
  $('f-notes').value = profile ? profile.notes : '';
  $('f-no-isolation').checked = profile ? profile.highProtectionNoIsolation : false;
  $('f-network').value = profile ? profile.networkType : 'cellular';
  $('f-webrtc').value = profile ? profile.webrtcMode : 'proxy';
  $('f-language-mode').value = profile ? profile.languageMode : 'auto';
  $('f-language').value = profile ? profile.language : '';
  $('f-timezone-mode').value = profile ? profile.timeZoneMode : 'auto';
  $('f-timezone').value = profile ? profile.timeZone : '';
  $('f-location-mode').value = profile ? profile.locationMode : 'auto';
  $('f-latitude').value = profile ? profile.latitude : '';
  $('f-longitude').value = profile ? profile.longitude : '';

  const presetSelect = $('f-windows-preset');
  presetSelect.replaceChildren(new Option('تلقائي', 'auto'));
  (state.windowsPresets || []).forEach((preset) => presetSelect.append(new Option(preset.label, preset.id)));
  presetSelect.value = profile && profile.windowsPresetId ? profile.windowsPresetId : 'auto';
  if (!Array.from(presetSelect.options).some((option) => option.value === presetSelect.value)) {
    presetSelect.value = 'auto';
  }
  $('fingerprint-summary').textContent = profile
    ? (profile.highProtectionNoIsolation
      ? 'وضع بدون عزل مفعّل: تظهر قيم جهازك الحقيقية.'
      : (profile.windowsLabel || 'بصمة ويندوز') + (profile.seedPreview ? ' · بذرة ' + profile.seedPreview : ''))
    : 'ستُولّد بصمتا ويندوز وأندرويد من نفس البذرة عند الإنشاء وتُقفلان مع الملف.';
  $('btn-regenerate').textContent = profile ? 'توليد بصمة ويندوز جديدة' : 'اختيار preset يكفي عند الإنشاء';
  $('btn-regenerate').disabled = !profile;

  // Account proxies
  const accountSelect = $('f-account-proxy');
  accountSelect.replaceChildren();
  const activeProxies = (state.accountProxies || []).filter((proxy) => String(proxy.status).toLowerCase() === 'active');
  activeProxies.forEach((proxy) => accountSelect.append(new Option(proxy.label || proxy.host, proxy.id)));
  $('account-proxy-empty').classList.toggle('hidden', activeProxies.length > 0);

  if (profile && profile.proxyId === 'direct') {
    setProxySource('direct');
  } else if (profile && profile.proxyId !== 'manual') {
    setProxySource('account');
    accountSelect.value = profile.proxyId;
    if (!accountSelect.value && activeProxies.length) accountSelect.value = activeProxies[0].id;
  } else {
    setProxySource('manual');
  }
  $('f-protocol').value = profile && profile.protocol !== 'direct' ? profile.protocol : 'socks5';
  $('f-host').value = profile ? profile.host : '';
  $('f-port').value = profile && profile.port ? profile.port : '';
  $('f-username').value = profile ? profile.username : '';
  $('f-password').value = '';
  $('password-hint').textContent = profile && profile.hasPassword
    ? 'محفوظة مشفّرة؛ اترك الحقل فارغًا للإبقاء عليها.'
    : 'اترك بيانات الدخول فارغة إذا كان البروكسي لا يتطلب مصادقة.';

  syncConditionalFields();
  $('home-view').classList.add('hidden');
  $('editor-view').classList.remove('hidden');
  $('f-name').focus();
}

function closeEditor() {
  editingId = null;
  $('editor-view').classList.add('hidden');
  $('home-view').classList.remove('hidden');
  renderHome();
}

function editorDraft() {
  const tags = $('f-tags').value.split(/[,،]/).map((tag) => tag.trim()).filter(Boolean);
  const draft = {
    id: editingId || undefined,
    name: $('f-name').value.trim(),
    groupName: $('f-group').value.trim(),
    tags,
    notes: $('f-notes').value.trim(),
    highProtectionNoIsolation: $('f-no-isolation').checked,
    windowsPresetId: $('f-windows-preset').value,
    regenerateWindows: regeneratePending,
    networkType: $('f-network').value,
    webrtcMode: $('f-webrtc').value,
    languageMode: $('f-language-mode').value,
    language: $('f-language').value.trim(),
    timeZoneMode: $('f-timezone-mode').value,
    timeZone: $('f-timezone').value.trim(),
    locationMode: $('f-location-mode').value,
    latitude: $('f-latitude').value.trim(),
    longitude: $('f-longitude').value.trim(),
    detected,
  };
  if (proxySource === 'direct') {
    draft.proxyId = 'direct';
  } else if (proxySource === 'account') {
    draft.proxyId = $('f-account-proxy').value;
  } else {
    draft.proxyId = 'manual';
    draft.protocol = $('f-protocol').value;
    draft.host = $('f-host').value.trim();
    draft.port = Number($('f-port').value) || 0;
    draft.username = $('f-username').value;
    draft.password = $('f-password').value;
  }
  return draft;
}

async function saveEditor() {
  const errorBox = $('editor-error');
  errorBox.classList.add('hidden');
  setBusy(true);
  try {
    const result = await window.kun.portal.saveProfile(editorDraft());
    render(result.state);
    closeEditor();
    showToast(result.synced
      ? 'تم حفظ الملف وبصمته ومزامنتهما سحابيًا.'
      : 'حُفظ الملف محليًا؛ ' + (result.message || 'ستتم مزامنته عند توفر الاتصال.'));
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
  } finally {
    setBusy(false);
    if (editingId === '') $('btn-regenerate').disabled = true;
  }
}

async function checkProxy() {
  const resultBox = $('probe-result');
  const errorBox = $('probe-error');
  resultBox.classList.add('hidden');
  errorBox.classList.add('hidden');
  setBusy(true);
  try {
    const { geo } = await window.kun.portal.checkProxy(editorDraft());
    detected = {
      country: geo.country,
      countryCode: geo.countryCode,
      timeZone: geo.timeZone,
      latitude: geo.latitude,
      longitude: geo.longitude,
      ip: geo.ip,
    };
    resultBox.textContent = 'تم اكتشاف خروج البروكسي' + (geo.ip ? ' (' + geo.ip + ')' : '') +
      ': ' + geo.country + ' · ' + geo.timeZone +
      ' · إحداثيات IP تقريبية ' + geo.latitude + ', ' + geo.longitude;
    resultBox.classList.remove('hidden');
  } catch (error) {
    detected = null;
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
  } finally {
    setBusy(false);
    if (editingId === '') $('btn-regenerate').disabled = true;
  }
}

/* Auth */
function setAuthMode(mode) {
  authMode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('field-name').classList.toggle('hidden', mode !== 'register');
  $('auth-hint').classList.toggle('hidden', mode !== 'register');
  $('auth-submit').textContent = mode === 'register' ? 'إنشاء الحساب' : 'تسجيل الدخول';
  $('auth-password').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  $('auth-error').classList.add('hidden');
}

async function submitAuth() {
  const errorBox = $('auth-error');
  errorBox.classList.add('hidden');
  setBusy(true);
  try {
    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    const next = authMode === 'register'
      ? await window.kun.portal.register($('auth-name').value.trim(), email, password)
      : await window.kun.portal.login(email, password);
    $('auth-password').value = '';
    render(next);
    showToast('أهلًا بك في KUN Browser.');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
  } finally {
    setBusy(false);
  }
}

/* Wiring */
function wire() {
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));
  $('auth-submit').addEventListener('click', submitAuth);
  $('auth-password').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitAuth();
  });
  $('auth-reveal').addEventListener('click', () => {
    const input = $('auth-password');
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('auth-reveal').textContent = reveal ? 'إخفاء' : 'إظهار';
  });
  const themeChanged = async (event) => {
    try { render(await window.kun.portal.setTheme(event.target.value)); }
    catch (error) { showToast(error.message); }
  };
  $('auth-theme').addEventListener('change', themeChanged);
  $('home-theme').addEventListener('change', themeChanged);

  $('btn-create').addEventListener('click', () => openEditor(null));
  $('search').addEventListener('input', renderHome);
  $('filter-group').addEventListener('change', renderHome);
  $('filter-tag').addEventListener('change', renderHome);
  $('btn-sync-all').addEventListener('click', async () => {
    setBusy(true);
    try { render(await window.kun.portal.syncAll()); }
    catch (error) { showToast(error.message); }
    finally { setBusy(false); }
  });
  $('btn-refresh-proxies').addEventListener('click', async () => {
    setBusy(true);
    try {
      render(await window.kun.portal.refreshProxies());
      showToast('حُدّثت قائمة بروكسيات الحساب.');
    } catch (error) { showToast(error.message); }
    finally { setBusy(false); }
  });
  $('btn-logout').addEventListener('click', () => {
    showModal('تسجيل الخروج؟', [
      'ملفاتك وكوكيزك وبصماتك المتزامنة محفوظة مشفّرة في حسابك، ويمكنك استعادتها عند الدخول من أي جهاز.',
    ], [
      { label: 'إلغاء' },
      {
        label: 'تسجيل الخروج',
        primary: true,
        onClick: async () => {
          setBusy(true);
          try { render(await window.kun.portal.logout()); }
          catch (error) { showToast(error.message); }
          finally { setBusy(false); }
        },
      },
    ]);
  });

  $('proxy-direct').addEventListener('click', () => setProxySource('direct'));
  $('proxy-manual').addEventListener('click', () => setProxySource('manual'));
  $('proxy-account').addEventListener('click', () => setProxySource('account'));
  ['f-language-mode', 'f-timezone-mode', 'f-location-mode', 'f-webrtc'].forEach((id) => {
    $(id).addEventListener('change', syncConditionalFields);
  });
  ['f-host', 'f-port', 'f-username', 'f-password', 'f-protocol', 'f-account-proxy'].forEach((id) => {
    $(id).addEventListener('input', () => { detected = null; });
    $(id).addEventListener('change', () => { detected = null; });
  });
  $('btn-check-proxy').addEventListener('click', checkProxy);
  $('btn-regenerate').addEventListener('click', () => {
    showModal('توليد بصمة ويندوز جديدة؟', [
      'ستتغيّر بصمة ويندوز لهذا الملف عند الحفظ، وقد تلاحظ المواقع تغيّر الجهاز. بصمة أندرويد وبذرة الملف لن تتغيّرا. لا يحدث أي تدوير صامت دون هذا التأكيد.',
    ], [
      { label: 'إلغاء' },
      {
        label: 'نعم، ولّد بصمة جديدة',
        primary: true,
        onClick: () => {
          regeneratePending = true;
          $('regenerate-pending').classList.remove('hidden');
        },
      },
    ]);
  });
  $('editor-save').addEventListener('click', saveEditor);
  const cancel = () => closeEditor();
  $('editor-cancel').addEventListener('click', cancel);
  $('editor-cancel-2').addEventListener('click', cancel);
  $('modal-backdrop').addEventListener('click', (event) => {
    if (event.target === $('modal-backdrop')) $('modal-backdrop').classList.add('hidden');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') $('modal-backdrop').classList.add('hidden');
  });

  window.kun.portal.onState((next) => {
    const editorOpen = !$('editor-view').classList.contains('hidden');
    state = next;
    if (!editorOpen) render(next);
    else applyTheme(next.theme);
  });
}

wire();
window.kun.portal.getState().then(render).catch((error) => showToast(error.message));
