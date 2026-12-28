'use strict';
/* Portal renderer. All state and secrets live in the main process. */
const $ = (id) => document.getElementById(id);

let state = null;
let authMode = 'login';
let editingId = null;
let proxySource = 'manual'; // direct | manual | account
let regeneratePending = false;
let detected = null;
let clearPasswordPending = false;
let clearUsernamePending = false;
let usernameDirty = false;
let editingPresetOriginal = 'auto';
let globalBusy = false;
let authInFlight = false;
let wasAuthExpired = false;
let bulkBusy = false;
const busyIds = new Set(); // profile ids with a row action in flight
const selectedIds = new Set(); // bulk selection, survives re-renders
let filterSignature = '';
let toastTimer = null;
let sortKey = null; // name | status | proxy | fingerprint | lastOpen | sync
let sortDir = 1;
let density = 'comfortable'; // comfortable | compact
let hiddenColumns = new Set();
let lastCheckedId = null; // shift-click range anchor
let importBusy = false;
const editorTouched = new Set(); // fields the user edited (live validation)

function storageGet(key) {
  try { return localStorage.getItem(key); } catch (error) { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (error) { /* prefs are best-effort */ }
}
(function loadTablePrefs() {
  if (storageGet('priva.density') === 'compact') density = 'compact';
  try {
    const cols = JSON.parse(storageGet('priva.hiddenColumns') || '[]');
    if (Array.isArray(cols)) {
      hiddenColumns = new Set(cols.filter((col) =>
        ['status', 'proxy', 'fingerprint', 'last-open', 'sync', 'actions'].includes(col)));
    }
    const sort = JSON.parse(storageGet('priva.sort') || 'null');
    if (sort && ['name', 'status', 'proxy', 'fingerprint', 'lastOpen', 'sync'].includes(sort.key)) {
      sortKey = sort.key;
      sortDir = sort.dir === -1 ? -1 : 1;
    }
  } catch (error) { /* corrupted prefs fall back to defaults */ }
})();

function sortValue(profile, key) {
  switch (key) {
    case 'name': return profile.name || '';
    case 'status': return { opening: 0, open: 1, closing: 2, closed: 3 }[profileStatus(profile.id)];
    case 'proxy':
      return profile.proxyId === 'direct'
        ? '\uffffdirect'
        : String(profile.protocol || '') + ' ' + String(profile.host || '') + ':' + String(profile.port || '');
    case 'fingerprint':
      return (profile.highProtectionNoIsolation ? '\uffff' : '') + (profile.windowsLabel || '');
    case 'lastOpen': return Number(profile.lastOpenedAt) || 0;
    case 'sync':
      if (profile.pendingSync) return 0;
      if (profile.windowsStateRevision > 0) return 1;
      if (profile.stateRevision > 0) return 2;
      return 3;
    default: return '';
  }
}

function sortedProfiles(list) {
  if (!sortKey) return list;
  return list.slice().sort((a, b) => {
    const va = sortValue(a, sortKey);
    const vb = sortValue(b, sortKey);
    let cmp = typeof va === 'number' && typeof vb === 'number'
      ? va - vb
      : String(va).localeCompare(String(vb), 'ar', { numeric: true, sensitivity: 'base' });
    if (cmp === 0) {
      cmp = String(a.name || '').localeCompare(String(b.name || ''), 'ar', { sensitivity: 'base' });
      return cmp;
    }
    return cmp * sortDir;
  });
}

function updateSortHeaders() {
  document.querySelectorAll('.sort-btn').forEach((button) => {
    const active = button.dataset.sort === sortKey;
    button.classList.toggle('active', active);
    const indicator = button.querySelector('.sort-indicator');
    if (indicator) indicator.textContent = active ? (sortDir === 1 ? '▲' : '▼') : '';
    const th = button.closest('th');
    if (th) {
      if (active) th.setAttribute('aria-sort', sortDir === 1 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
  });
}

function applyTablePrefs() {
  const wrap = $('profile-table-wrap');
  if (!wrap) return;
  wrap.dataset.density = density;
  wrap.dataset.hiddenColumns = Array.from(hiddenColumns).join(' ');
  $('density-comfortable').classList.toggle('active', density === 'comfortable');
  $('density-compact').classList.toggle('active', density === 'compact');
  $('density-comfortable').setAttribute('aria-pressed', String(density === 'comfortable'));
  $('density-compact').setAttribute('aria-pressed', String(density === 'compact'));
  document.querySelectorAll('[data-column-toggle]').forEach((checkbox) => {
    checkbox.checked = !hiddenColumns.has(checkbox.dataset.columnToggle);
  });
  updateSortHeaders();
}

function applyViewMode() {
  const mode = storageGet('priva.view') === 'table' ? 'table' : 'cards';
  $('profile-table-wrap').dataset.view = mode;
  $('view-cards').classList.toggle('active', mode === 'cards');
  $('view-table').classList.toggle('active', mode === 'table');
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
}

function setBusy(value) {
  globalBusy = value;
  document.querySelectorAll('button').forEach((button) => { button.disabled = value; });
  // Row buttons are recreated on every state push; re-render so their
  // disabled state also reflects globalBusy instead of resetting to enabled.
  if (state && state.signedIn && !$('home-view').classList.contains('hidden')) renderHome();
  if (!value && editingId === '') $('btn-regenerate').disabled = true;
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
  return date.toLocaleString(document.documentElement.lang || 'ar', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatLastOpened(ms) {
  const value = Number(ms) || 0;
  if (!value) return '';
  const diffMs = Date.now() - value;
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'الآن';
  if (minutes < 60) return 'منذ ' + minutes + ' دقيقة';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return 'منذ ' + hours + ' ساعة';
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? 'أمس' : 'منذ ' + days + ' أيام';
  return formatDate(value);
}

function openIds() { return (state && state.openProfileIds) || []; }
function openingIds() { return (state && state.openingProfileIds) || []; }
function closingIds() { return (state && state.closingProfileIds) || []; }
function isOpen(id) { return openIds().includes(id); }
function isOpening(id) { return openingIds().includes(id); }
function isClosing(id) { return closingIds().includes(id); }
function profileStatus(id) {
  if (isOpening(id)) return 'opening';
  if (isClosing(id)) return 'closing';
  if (isOpen(id)) return 'open';
  return 'closed';
}
function rowBusy(id) {
  return globalBusy || bulkBusy || busyIds.has(id);
}

function render(nextState) {
  state = nextState;
  $('loading-view').classList.add('hidden');
  applyTheme(state.theme);
  if (state.updateRequired && state.updateRequired.required) {
    $('auth-view').classList.add('hidden');
    $('home-view').classList.add('hidden');
    $('editor-view').classList.add('hidden');
    $('account-view').classList.add('hidden');
    $('referrals-view').classList.add('hidden');
    $('modal-backdrop').classList.add('hidden');
    $('update-view').classList.remove('hidden');
    $('update-message').textContent = state.updateRequired.message ||
      'هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.';
    $('update-current-version').textContent =
      'النسخة الحالية: v' + (state.appVersion || '') + ' (#' + (state.updateRequired.currentVersionCode || state.appVersionCode || '') + ')';
    $('update-min-version').textContent =
      'المطلوب: #' + (state.updateRequired.minVersionCode || '');
    $('btn-update-download').classList.toggle('hidden', !state.updateRequired.updateUrl);
    return;
  }
  $('update-view').classList.add('hidden');
  if (state.authExpired && !wasAuthExpired) {
    showToast(state.sessionExpiredMessage || 'انتهت جلستك. سجّل الدخول من جديد.');
  }
  wasAuthExpired = Boolean(state.authExpired);
  if (!state.signedIn || state.authExpired) {
    // Expired session is a clear re-login state, not a half-working home
    // screen: show the auth form with the reason, email prefilled.
    if (!state.signedIn) selectedIds.clear();
    $('editor-view').classList.add('hidden');
    $('account-view').classList.add('hidden');
    $('referrals-view').classList.add('hidden');
    $('home-view').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
    const emailValue = state.email || state.lastEmail;
    if (emailValue && !$('auth-email').value) $('auth-email').value = emailValue;
    const warning = $('auth-secrets-warning');
    const warningText = [state.sessionExpiredMessage, state.secretsWarning]
      .filter(Boolean).join(' ');
    warning.textContent = warningText;
    warning.classList.toggle('hidden', !warningText);
    if (state.authExpired && !authInFlight) $('auth-password').focus();
    return;
  }
  $('auth-view').classList.add('hidden');
  const editorOpen = !$('editor-view').classList.contains('hidden');
  const accountOpen = !$('account-view').classList.contains('hidden') ||
    !$('referrals-view').classList.contains('hidden');
  $('home-view').classList.toggle('hidden', editorOpen || accountOpen);
  renderHome();
  renderAccount();
}

function syncFilterOptions(profiles) {
  const groups = Array.from(new Set(profiles.map((p) => p.groupName).filter(Boolean))).sort();
  const tags = Array.from(new Set(profiles.flatMap((p) => p.tags || []))).sort();
  const signature = groups.join('') + '' + tags.join('');
  if (signature === filterSignature) return;
  filterSignature = signature;
  const groupSelect = $('filter-group');
  const tagSelect = $('filter-tag');
  const currentGroup = groupSelect.value;
  const currentTag = tagSelect.value;
  groupSelect.replaceChildren(new Option('كل المجموعات', ''));
  groups.forEach((group) => groupSelect.append(new Option(group, group)));
  groupSelect.value = groups.includes(currentGroup) ? currentGroup : '';
  tagSelect.replaceChildren(new Option('كل الوسوم', ''));
  tags.forEach((tag) => tagSelect.append(new Option(tag, tag)));
  tagSelect.value = tags.includes(currentTag) ? currentTag : '';
}

function filteredProfiles(profiles) {
  const query = $('search').value.trim().toLowerCase();
  const group = $('filter-group').value;
  const tag = $('filter-tag').value;
  const status = $('filter-status').value;
  const filtered = profiles.filter((profile) => {
    if (group && profile.groupName !== group) return false;
    if (tag && !(profile.tags || []).includes(tag)) return false;
    if (status === 'open' && profileStatus(profile.id) === 'closed') return false;
    if (status === 'closed' && profileStatus(profile.id) !== 'closed') return false;
    if (!query) return true;
    const haystack = [
      profile.name, profile.host, profile.groupName, profile.notes,
      (profile.tags || []).join(' '), profile.detectedCountry, profile.detectedCity,
      profile.detectedIp, profile.protocol, profile.windowsLabel,
    ].join(' ').toLowerCase();
    return haystack.includes(query);
  });
  return sortedProfiles(filtered);
}

function renderHome() {
  if (!state || !state.signedIn) return;
  $('account-email').textContent = state.email;
  const verPill = $('app-version-pill');
  if (verPill) {
    verPill.textContent = 'v' + (state.appVersion || '0.7.0');
  }
  renderPlanStrip();
  const profiles = state.profiles || [];
  const withState = profiles.filter((p) => p.windowsStateRevision > 0 || p.stateRevision > 0).length;
  const openCount = profiles.filter((p) => profileStatus(p.id) !== 'closed').length;
  const plan = state.billing && state.billing.overview && state.billing.overview.activePlan;
  const limit = plan ? Number(plan.profileLimit) || 0 : 0;
  $('hero-count').textContent = limit ? profiles.length + ' / ' + limit : String(profiles.length);
  $('hero-meter').classList.toggle('hidden', !limit);
  if (limit) { $('hero-meter').max = limit; $('hero-meter').value = Math.min(profiles.length, limit); }
  $('stat-profiles').textContent = profiles.length + ' بروفايل';
  $('stat-open').textContent = openCount + ' مفتوح الآن';
  $('stat-state').textContent = withState + ' بنسخة كوكيز محفوظة';
  $('sync-spinner').classList.toggle('hidden', !state.sync.busy);
  const syncParts = [];
  if (state.sync.message) syncParts.push(state.sync.message);
  if (state.sync.lastSyncAt) syncParts.push('آخر مزامنة: ' + formatDate(state.sync.lastSyncAt));
  if (state.sync.lastError) syncParts.push(state.sync.lastError);
  $('sync-message').textContent = syncParts.join(' · ') || 'بروفايلاتك وكوكيزك وبصماتك متزامنة مشفّرة مع حسابك.';
  const warning = $('home-warning');
  const warningText = [state.secretsWarning, state.accountProxiesError].filter(Boolean).join(' ');
  warning.textContent = warningText;
  warning.classList.toggle('hidden', !warningText);

  syncFilterOptions(profiles);
  const filtered = filteredProfiles(profiles);
  const hasFilter = Boolean($('search').value.trim() || $('filter-group').value ||
    $('filter-tag').value || $('filter-status').value);
  $('results-count').textContent = 'عرض ' + filtered.length + ' من ' + profiles.length;
  $('btn-clear-filters').classList.toggle('hidden', !hasFilter);
  $('btn-export').disabled = globalBusy || importBusy || profiles.length === 0;
  $('btn-import').disabled = globalBusy || importBusy;
  $('btn-create').disabled = globalBusy || importBusy;
  applyTablePrefs();
  applyViewMode();

  // Drop selection entries for profiles that no longer exist.
  const existingIds = new Set(profiles.map((p) => p.id));
  Array.from(selectedIds).forEach((id) => { if (!existingIds.has(id)) selectedIds.delete(id); });

  const bulkBar = $('bulk-bar');
  bulkBar.classList.toggle('hidden', selectedIds.size === 0);
  if (selectedIds.size > 0) {
    $('bulk-label').textContent = bulkBusy
      ? 'جارٍ تنفيذ الإجراء الجماعي…'
      : 'تم تحديد ' + selectedIds.size + ' بروفايل';
    $('btn-bulk-open').disabled = bulkBusy || globalBusy || importBusy;
    $('btn-bulk-close').disabled = bulkBusy || globalBusy || importBusy;
    $('btn-bulk-clear').disabled = bulkBusy;
    $('btn-bulk-export').disabled = bulkBusy || globalBusy || importBusy;
  }

  const empty = $('empty-state');
  const wrap = $('profile-table-wrap');
  empty.classList.toggle('hidden', filtered.length > 0);
  wrap.classList.toggle('hidden', filtered.length === 0);
  if (!filtered.length) {
    const hasProfiles = profiles.length > 0;
    $('empty-title').textContent = hasProfiles ? 'لا توجد نتائج مطابقة' : 'بروفايلك الأول بانتظارك';
    $('empty-text').textContent = hasProfiles
      ? 'جرّب اسم البروفايل أو المجموعة أو الوسم أو عنوان البروكسي، أو امسح عوامل التصفية.'
      : 'أنشئ بروفايل تصفح مع بروكسي وبصمة سطح مكتب وأندرويد مستقلة، وستُحفظ بياناته وكوكيزه مشفّرة في حسابك.';
    const actionBtn = $('empty-action');
    actionBtn.textContent = hasProfiles ? 'مسح البحث والتصفية' : '+ إنشاء أول بروفايل';
    actionBtn.classList.remove('hidden');
    actionBtn.disabled = globalBusy;
    actionBtn.onclick = hasProfiles ? clearFilters : () => openEditor(null);
  }

  const selectAll = $('select-all');
  const selectedVisible = filtered.filter((p) => selectedIds.has(p.id)).length;
  selectAll.checked = filtered.length > 0 && selectedVisible === filtered.length;
  selectAll.indeterminate = selectedVisible > 0 && selectedVisible < filtered.length;
  selectAll.disabled = bulkBusy || filtered.length === 0;

  const rows = $('profile-rows');
  const wrapScrollTop = wrap.scrollTop;
  const pageScrollTop = window.scrollY;
  rows.replaceChildren();
  filtered.forEach((profile) => rows.append(profileRow(profile)));
  // Background state pushes must not yank the list scroll position.
  wrap.scrollTop = wrapScrollTop;
  if (window.scrollY !== pageScrollTop) window.scrollTo(0, pageScrollTop);
}

function clearFilters() {
  $('search').value = '';
  $('filter-group').value = '';
  $('filter-tag').value = '';
  $('filter-status').value = '';
  lastCheckedId = null;
  renderHome();
  if (!$('home-view').classList.contains('hidden')) $('search').focus();
}

function statusBadge(profile) {
  const status = profileStatus(profile.id);
  const labels = {
    open: 'مفتوح',
    closed: 'مغلق',
    opening: 'جارٍ الفتح…',
    closing: 'جارٍ الإغلاق…',
  };
  const badge = el('span', 'status-badge ' + (status === 'open' ? 'open' : status === 'closed' ? 'closed' : 'busy'));
  badge.append(el('span', 'status-dot'));
  badge.append(el('span', '', labels[status]));
  return badge;
}

function proxyCell(profile) {
  const cell = el('div', 'cell-stack');
  const head = el('div', 'pills');
  head.style.marginTop = '0';
  if (profile.proxyId === 'direct') {
    head.append(el('span', 'pill warn', 'مباشر'));
    cell.append(head);
    cell.append(el('span', 'cell-sub', 'بدون بروكسي · IP جهازك ظاهر'));
    return cell;
  }
  head.append(el('span', 'pill proto', String(profile.protocol || '').toUpperCase()));
  const host = el('span', 'cell-main ltr', profile.host + ':' + profile.port);
  head.append(host);
  cell.append(head);
  const exitParts = [profile.detectedCountry, profile.detectedCity].filter(Boolean).join(' · ');
  if (exitParts || profile.detectedIp) {
    const sub = el('span', 'cell-sub');
    sub.textContent = exitParts;
    if (profile.detectedIp) {
      const ip = el('span', 'ltr', (exitParts ? ' · ' : '') + profile.detectedIp);
      sub.append(ip);
    }
    sub.title = 'آخر خروج معروف للبروكسي';
    cell.append(sub);
  } else {
    cell.append(el('span', 'cell-sub', 'الخروج غير معروف بعد'));
  }
  return cell;
}

function fingerprintCell(profile) {
  const cell = el('div', 'cell-stack');
  cell.append(el('span', 'cell-main', profile.windowsLabel || 'بصمة سطح المكتب'));
  const pills = el('div', 'pills');
  pills.style.marginTop = '0';
  if (profile.highProtectionNoIsolation) {
    pills.append(el('span', 'pill warn', 'حماية عالية بدون عزل'));
  } else {
    pills.append(el('span', 'pill ok', 'عزل بصمة مفعّل'));
  }
  if (profile.windowsPresetId && profile.windowsPresetId !== 'auto') {
    const preset = el('span', 'pill ltr', profile.windowsPresetId);
    pills.append(preset);
  }
  cell.append(pills);
  return cell;
}

function syncCell(profile) {
  const cell = el('div', 'cell-stack');
  const pills = el('div', 'pills');
  pills.style.marginTop = '0';
  if (profile.pendingSync) {
    pills.append(el('span', 'pill warn', 'بانتظار المزامنة'));
  } else if (profile.windowsStateRevision > 0) {
    pills.append(el('span', 'pill ok', 'متزامن · سطح المكتب v' + profile.windowsStateRevision));
  } else if (profile.stateRevision > 0) {
    pills.append(el('span', 'pill', 'سحابة v' + profile.stateRevision + ' · تُستعاد عند الفتح'));
  } else {
    pills.append(el('span', 'pill', 'بلا كوكيز بعد'));
  }
  cell.append(pills);
  if (profile.stateSyncedAt) {
    cell.append(el('span', 'cell-sub', formatDate(profile.stateSyncedAt)));
  }
  if (profile.lastSyncError) {
    const err = el('span', 'cell-sub', 'آخر خطأ مزامنة موجود في التفاصيل');
    err.title = profile.lastSyncError;
    cell.append(err);
  }
  return cell;
}

function actionButton(label, className, title, onClick, disabled) {
  const button = el('button', className, label);
  button.type = 'button';
  if (title) button.title = title;
  button.disabled = Boolean(disabled);
  button.addEventListener('click', onClick);
  return button;
}

function profileRow(profile) {
  const status = profileStatus(profile.id);
  const busy = rowBusy(profile.id);
  const row = el('tr', (status !== 'closed' ? 'is-open ' : '') + (selectedIds.has(profile.id) ? 'is-selected' : ''));

  const checkCell = el('td', 'col-check');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = selectedIds.has(profile.id);
  checkbox.disabled = bulkBusy;
  checkbox.setAttribute('aria-label', 'تحديد «' + profile.name + '»');
  checkbox.addEventListener('click', (event) => {
    const visible = filteredProfiles(state.profiles || []);
    const index = visible.findIndex((item) => item.id === profile.id);
    const anchor = lastCheckedId
      ? visible.findIndex((item) => item.id === lastCheckedId)
      : -1;
    if (event.shiftKey && anchor >= 0 && index >= 0 && anchor !== index) {
      const from = Math.min(anchor, index);
      const to = Math.max(anchor, index);
      visible.slice(from, to + 1).forEach((item) => {
        if (checkbox.checked) selectedIds.add(item.id);
        else selectedIds.delete(item.id);
      });
    } else if (checkbox.checked) {
      selectedIds.add(profile.id);
    } else {
      selectedIds.delete(profile.id);
    }
    lastCheckedId = profile.id;
    renderHome();
  });
  checkCell.append(checkbox);
  row.append(checkCell);

  const nameCell = el('td', 'col-name');
  const nameWrap = el('div', 'cell-name');
  nameWrap.append(el('div', 'avatar', Array.from(profile.name || '؟')[0] || '؟'));
  const title = el('div', 'profile-title');
  const nameStrong = el('strong', '', profile.name);
  nameStrong.dataset.noI18n = '';
  nameStrong.title = profile.name;
  title.append(nameStrong);
  const pills = el('div', 'pills');
  if (profile.groupName) pills.append(el('span', 'pill group', profile.groupName));
  if (profile.groupName) pills.lastChild.dataset.noI18n = '';
  (profile.tags || []).slice(0, 3).forEach((tag) => pills.append(el('span', 'pill', '#' + tag)));
  if ((profile.tags || []).length > 3) pills.append(el('span', 'pill', '+' + (profile.tags.length - 3)));
  if (pills.children.length) title.append(pills);
  if (profile.notes) {
    const notes = el('span', 'cell-sub', profile.notes);
    notes.dataset.noI18n = '';
    notes.title = profile.notes;
    notes.style.display = 'block';
    notes.style.whiteSpace = 'nowrap';
    notes.style.overflow = 'hidden';
    notes.style.textOverflow = 'ellipsis';
    notes.style.maxWidth = '230px';
    title.append(notes);
  }
  nameWrap.append(title);
  nameCell.append(nameWrap);
  row.append(nameCell);

  const statusCell = el('td', 'col-status');
  statusCell.append(statusBadge(profile));
  row.append(statusCell);

  const proxyTd = el('td', 'col-proxy');
  proxyTd.append(proxyCell(profile));
  row.append(proxyTd);

  const fingerprintTd = el('td', 'col-fingerprint');
  fingerprintTd.append(fingerprintCell(profile));
  row.append(fingerprintTd);

  const lastOpenCell = el('td', 'col-last-open');
  const lastOpened = formatLastOpened(profile.lastOpenedAt);
  const lastOpenSpan = el('span', lastOpened ? 'cell-main' : 'cell-sub', lastOpened || 'لم يُفتح بعد');
  if (profile.lastOpenedAt) lastOpenSpan.title = formatDate(profile.lastOpenedAt);
  lastOpenCell.append(lastOpenSpan);
  row.append(lastOpenCell);

  const syncTd = el('td', 'col-sync');
  syncTd.append(syncCell(profile));
  row.append(syncTd);

  const actionsCell = el('td', 'col-actions');
  const actions = el('div', 'row-actions');
  if (status === 'open') {
    actions.append(actionButton('إظهار', 'primary-btn small', 'إحضار نافذة البروفايل إلى الأمام',
      () => openProfile(profile), busy));
    actions.append(actionButton('إيقاف', 'icon-action stop', 'إغلاق النافذة ومزامنة الكوكيز والمكتبة',
      () => closeProfile(profile), busy));
  } else if (status === 'opening') {
    actions.append(actionButton('جارٍ الفتح…', 'primary-btn small', 'يُفحص البروكسي وتُستعاد الحالة', () => {}, true));
  } else if (status === 'closing') {
    actions.append(actionButton('جارٍ الإغلاق…', 'primary-btn small', 'تُزامن الحالة قبل الإغلاق', () => {}, true));
  } else {
    actions.append(actionButton('فتح', 'primary-btn small', 'فتح البروفايل في نافذة معزولة',
      () => openProfile(profile), busy));
  }
  actions.append(actionButton('تعديل', 'icon-action', 'تعديل إعدادات البروفايل',
    () => openEditor(profile), busy || status === 'opening' || status === 'closing'));
  actions.append(actionButton('نسخ', 'icon-action', 'نسخ البروفايل بمعرّف وبذرة وبصمة جديدة، دون كوكيز',
    () => duplicateProfile(profile), busy));
  actions.append(actionButton('مزامنة', 'icon-action', 'مزامنة إعدادات وكوكيز البروفايل الآن',
    () => syncProfile(profile), busy || status === 'opening' || status === 'closing'));
  actions.append(actionButton('التفاصيل', 'icon-action', 'عرض تفاصيل البروفايل وحالة المزامنة',
    () => showDetails(profile), globalBusy || bulkBusy));
  actions.append(actionButton('حذف', 'icon-action danger', 'حذف البروفايل وبياناته نهائيًا',
    () => confirmDelete(profile), busy || status === 'opening' || status === 'closing'));
  actionsCell.append(actions);
  row.append(actionsCell);
  return row;
}

async function openProfile(profile) {
  if (busyIds.has(profile.id)) return;
  busyIds.add(profile.id);
  renderHome();
  showToast(isOpen(profile.id)
    ? 'إحضار نافذة «' + profile.name + '» إلى الأمام…'
    : 'جارٍ فحص البروكسي واستعادة «' + profile.name + '»…');
  try {
    const result = await window.kun.portal.openProfile(profile.id);
    render(result.state);
    showToast(result.alreadyOpen ? 'نافذة «' + profile.name + '» مفتوحة أصلًا.' : 'فُتح «' + profile.name + '» في privA.');
  } catch (error) {
    showToast(error.message);
    showModal('تعذّر فتح البروفايل', [error.message, 'لم تُفتح نافذة تصفح. أصلح السبب ثم حاول مجددًا (فحص fail-closed).'], [
      { label: 'حسنًا', primary: true },
    ]);
  } finally {
    busyIds.delete(profile.id);
    renderHome();
  }
}

async function closeProfile(profile) {
  if (busyIds.has(profile.id)) return;
  busyIds.add(profile.id);
  renderHome();
  showToast('جارٍ إغلاق «' + profile.name + '» ومزامنة حالته…');
  try {
    const result = await window.kun.portal.closeProfile(profile.id);
    render(result.state);
    showToast(result.wasOpen ? 'أُغلق «' + profile.name + '».' : '«' + profile.name + '» مغلق أصلًا.');
  } catch (error) {
    showToast(error.message);
  } finally {
    busyIds.delete(profile.id);
    renderHome();
  }
}

async function duplicateProfile(profile) {
  if (busyIds.has(profile.id)) return;
  busyIds.add(profile.id);
  renderHome();
  try {
    const result = await window.kun.portal.duplicateProfile(profile.id);
    render(result.state);
    showToast(result.synced
      ? 'نُسخ إلى «' + result.profile.name + '» ببصمة وبذرة جديدتين ودون كوكيز، وزومنت إعداداته.'
      : 'نُسخ إلى «' + result.profile.name + '» محليًا؛ ' + (result.message || 'ستتم مزامنته عند توفر الاتصال.'));
  } catch (error) {
    showToast(error.message);
  } finally {
    busyIds.delete(profile.id);
    renderHome();
  }
}

async function syncProfile(profile) {
  if (busyIds.has(profile.id)) return;
  busyIds.add(profile.id);
  renderHome();
  try {
    const next = await window.kun.portal.syncProfile(profile.id);
    render(next);
    if (next.sync && next.sync.message) showToast(next.sync.message);
  } catch (error) {
    showToast(error.message);
  } finally {
    busyIds.delete(profile.id);
    renderHome();
  }
}

function reportBulkResults(results, verb) {
  const succeeded = results.filter((result) => result.ok);
  const failed = results.filter((result) => !result.ok);
  succeeded.forEach((result) => selectedIds.delete(result.id));
  if (succeeded.length) {
    showToast(verb + ' ' + succeeded.length + ' من ' + results.length + ' بروفايل بنجاح.');
  }
  if (failed.length) {
    showModal('تعذّر إكمال بعض البروفايلات', [
      'نجح ' + succeeded.length + ' وفشل ' + failed.length + '. البروفايلات الفاشلة ما زالت محدّدة لإعادة المحاولة:',
      ...failed.map((result) => '«' + result.name + '»: ' + result.error),
    ], [{ label: 'حسنًا', primary: true }]);
  }
  renderHome();
}

async function bulkOpen() {
  if (bulkBusy || !selectedIds.size) return;
  const ids = Array.from(selectedIds);
  bulkBusy = true;
  renderHome();
  showToast('جارٍ فتح ' + ids.length + ' بروفايل واحدًا تلو الآخر…');
  try {
    const result = await window.kun.portal.openProfiles(ids);
    render(result.state);
    reportBulkResults(result.results, 'فُتح');
  } catch (error) {
    showToast(error.message);
  } finally {
    bulkBusy = false;
    renderHome();
  }
}

function bulkClose() {
  if (bulkBusy || !selectedIds.size) return;
  const ids = Array.from(selectedIds);
  const openSelected = ids.filter((id) => isOpen(id)).length;
  if (!openSelected) {
    showToast('لا يوجد بروفايل مفتوح ضمن التحديد.');
    return;
  }
  showModal('إغلاق البروفايلات المحدّدة؟', [
    'سيُغلق ' + openSelected + ' بروفايل مفتوح ضمن التحديد، وتُزامن كوكيز ومكتبة كل واحد قبل إغلاق نافذته.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'إغلاق المحدّد',
      primary: true,
      onClick: async () => {
        bulkBusy = true;
        renderHome();
        try {
          const result = await window.kun.portal.closeProfiles(ids);
          render(result.state);
          reportBulkResults(result.results, 'أُغلق');
        } catch (error) {
          showToast(error.message);
        } finally {
          bulkBusy = false;
          renderHome();
        }
      },
    },
  ]);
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
  const statusLabels = { open: 'مفتوح الآن', closed: 'مغلق', opening: 'جارٍ الفتح', closing: 'جارٍ الإغلاق' };
  const exitLine = [profile.detectedCountry, profile.detectedCity].filter(Boolean).join(' · ');
  const lines = [
    'الحالة: ' + statusLabels[profileStatus(profile.id)],
    profile.lastOpenedAt ? 'آخر فتح على هذا الجهاز: ' + formatDate(profile.lastOpenedAt) : 'لم يُفتح بعد على هذا الجهاز.',
    profile.groupName ? 'المجموعة: ' + profile.groupName : '',
    (profile.tags || []).length ? 'الوسوم: ' + profile.tags.join('، ') : '',
    'الاتصال: ' + (profile.proxyId === 'direct' ? 'مباشر بدون بروكسي' : profile.protocol.toUpperCase() + ' • ' + profile.host + ':' + profile.port),
    exitLine ? 'آخر خروج معروف: ' + exitLine + (profile.detectedIp ? ' (' + profile.detectedIp + ')' : '') : '',
    'اللغة: ' + (profile.languageMode === 'custom' ? profile.language : 'تلقائية حسب بلد خروج البروكسي'),
    'المنطقة الزمنية: ' + (profile.timeZoneMode === 'custom' ? profile.timeZone : (profile.detectedTimeZone || 'تلقائية')),
    'الموقع: ' + ({ auto: 'تلقائي عبر IP البروكسي', custom: 'مخصص (' + profile.latitude + ', ' + profile.longitude + ')', off: 'مغلق' }[profile.locationMode] || profile.locationMode),
    'نوع الشبكة: ' + ({ cellular: 'شريحة 4G/5G', wifi: 'واي فاي', auto: 'تلقائي' }[profile.networkType] || profile.networkType),
    'WebRTC: ' + ({ proxy: 'عبر البروكسي', public: 'تمرير طبيعي', disabled: 'محظور' }[profile.webrtcMode] || profile.webrtcMode),
    detailCard('بصمة سطح المكتب', [
      profile.highProtectionNoIsolation ? 'حماية عالية بدون عزل: قيم جهازك الحقيقية.' : (profile.windowsLabel || 'بصمة سطح مكتب مقفلة'),
      profile.windowsUserAgent,
      profile.hasWindowsFingerprint ? '' : 'لا توجد بصمة سطح مكتب بعد؛ ستُولّد من بذرة البروفايل عند أول فتح.',
    ]),
    detailCard('حالة المزامنة', [
      profile.windowsStateRevision > 0 ? 'حالة سطح المكتب: v' + profile.windowsStateRevision : 'لم تُرفع حالة سطح مكتب بعد.',
      profile.stateRevision > 0 ? 'حالة أندرويد/سحابة: v' + profile.stateRevision : '',
      profile.stateSyncedAt ? 'آخر مزامنة حالة: ' + formatDate(profile.stateSyncedAt) : '',
      profile.lastDeviceName ? 'آخر جهاز مزامن: ' + profile.lastDeviceName : '',
      profile.pendingSync ? 'توجد تغييرات بانتظار الرفع.' : '',
      profile.lastSyncError,
    ]),
    profile.notes ? 'ملاحظات: ' + profile.notes : '',
    'بيانات البروكسي والكوكيز والمكتبة مشفّرة طرف-لطرف عند المزامنة.',
  ].filter(Boolean);
  showModal(profile.name, lines, [
    { label: 'إغلاق', primary: true },
    { label: 'نسخ البروفايل', onClick: () => duplicateProfile(profile) },
    {
      label: 'مسح بيانات التصفح المحلية',
      onClick: () => confirmClearData(profile),
    },
  ]);
}

function confirmClearData(profile) {
  showModal('مسح بيانات التصفح المحلية؟', [
    (isOpen(profile.id) ? 'نافذة «' + profile.name + '» مفتوحة وستُغلق أولًا. ' : '') +
      'ستُمسح كوكيز وبيانات مواقع «' + profile.name + '» وأذونات المواقع المحفوظة ' +
      'من هذا الجهاز فقط؛ نسخة السحابة تبقى كما هي حتى المزامنة التالية.',
    'ستبقى المكتبة كما هي دون مسح: الإشارات والسجل والتبويبات المستعادة ' +
      'وسجل التنزيلات وإعدادات المتصفح.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'مسح البيانات المحلية',
      danger: true,
      onClick: async () => {
        busyIds.add(profile.id);
        renderHome();
        try {
          render(await window.kun.portal.clearProfileData(profile.id));
          showToast('مُسحت كوكيز وبيانات وأذونات «' + profile.name +
            '» المحلية؛ بقيت مكتبته (إشارات/سجل/تبويبات/تنزيلات).');
        } catch (error) {
          showToast(error.message);
        } finally {
          busyIds.delete(profile.id);
          renderHome();
        }
      },
    },
  ]);
}

function confirmDelete(profile) {
  showModal('حذف البروفايل؟', [
    (isOpen(profile.id) ? 'نافذة «' + profile.name + '» مفتوحة وستُغلق أولًا. ' : '') +
      'سيُحذف «' + profile.name + '» وكوكيزه وبصمته من هذا الجهاز ومن السحابة نهائيًا. لا يمكن التراجع عن ذلك.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'حذف نهائي',
      danger: true,
      onClick: async () => {
        busyIds.add(profile.id);
        renderHome();
        try {
          const result = await window.kun.portal.deleteProfile(profile.id);
          selectedIds.delete(profile.id);
          render(result.state);
          showToast(result.remoteError
            ? 'حُذف محليًا؛ تعذّر الحذف السحابي الآن (' + result.remoteError + ').'
            : 'تم حذف البروفايل وبياناته من الجهاز والسحابة.');
        } catch (error) {
          showToast(error.message);
        } finally {
          busyIds.delete(profile.id);
          renderHome();
        }
      },
    },
  ]);
}

/* Export / import profile list as JSON.
 * There is no bulk-create IPC: creation reuses the editor's own
 * window.kun.portal.saveProfile(draft) one profile at a time, exactly like
 * saving from the editor. Proxy passwords/usernames never reach this
 * renderer (only hasPassword/hasUsername flags), so exports cannot contain
 * them; any password present in an imported file is stripped, never sent. */
function exportProfileRecord(profile) {
  const record = {
    name: profile.name || '',
    groupName: profile.groupName || '',
    tags: (profile.tags || []).slice(),
    notes: profile.notes || '',
    highProtectionNoIsolation: Boolean(profile.highProtectionNoIsolation),
    windowsPresetId: profile.windowsPresetId || 'auto',
    networkType: profile.networkType || 'cellular',
    webrtcMode: profile.webrtcMode || 'proxy',
    languageMode: profile.languageMode || 'auto',
    language: profile.language || '',
    timeZoneMode: profile.timeZoneMode || 'auto',
    timeZone: profile.timeZone || '',
    locationMode: profile.locationMode || 'auto',
    latitude: profile.latitude === undefined ? '' : String(profile.latitude),
    longitude: profile.longitude === undefined ? '' : String(profile.longitude),
    proxyId: profile.proxyId || 'direct',
  };
  if (profile.proxyId === 'manual') {
    record.protocol = profile.protocol || 'socks5';
    record.host = profile.host || '';
    record.port = Number(profile.port) || 0;
    // Informational only: the values themselves are never in the renderer.
    record.hasUsername = Boolean(profile.hasUsername);
    record.hasPassword = Boolean(profile.hasPassword);
  }
  return record;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (ignored) { ok = false; }
    area.remove();
    return ok;
  }
}

function downloadText(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function exportProfiles(profiles) {
  if (!profiles.length) {
    showToast('لا توجد بروفايلات لتصديرها.');
    return;
  }
  const payload = {
    app: 'privA',
    kind: 'profile-list',
    version: 1,
    exportedAt: new Date().toISOString(),
    note: 'لا يحتوي هذا الملف كلمات مرور أو أسماء مستخدم للبروكسي؛ أعد إدخالها بعد الاستيراد.',
    profiles: profiles.map(exportProfileRecord),
  };
  const text = JSON.stringify(payload, null, 2);
  const withCredentials = profiles.filter((p) => p.hasPassword || p.hasUsername).length;
  showModal('تصدير ' + profiles.length + ' بروفايل JSON', [
    'سيحتوي الملف إعدادات البروفايلات وعناوين البروكسي (host/port) وpreset البصمة واللغة والمنطقة.',
    'تحذير: لن يحتوي أي كلمة مرور بروكسي — الواجهة لا تستلمها أصلًا من العملية الرئيسية — ولن يحتوي أسماء مستخدم.' +
      (withCredentials
        ? ' عدد ' + withCredentials + ' من البروفايلات لديها بيانات دخول محفوظة ستحتاج إعادة إدخالها بعد الاستيراد.'
        : ''),
    'عامل الملف كبيانات حساسة رغم غياب كلمات المرور، لأنه يكشف عناوين بروكسياتك وإعدادات حساباتك.',
  ], [
    { label: 'إلغاء' },
    {
      label: 'نسخ JSON',
      onClick: async () => {
        showToast(await copyText(text)
          ? 'نُسخ JSON إلى الحافظة (دون كلمات مرور).'
          : 'تعذّر النسخ إلى الحافظة؛ جرّب تنزيل الملف.');
      },
    },
    {
      label: 'تنزيل ملف JSON',
      primary: true,
      onClick: () => {
        downloadText('priva-profiles.json', text);
        showToast('بدأ تنزيل priva-profiles.json (دون كلمات مرور).');
      },
    },
  ]);
}

function validLanguageValue(value) {
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*(?:\s*,\s*[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)*$/
    .test(String(value || '').trim());
}

function validTimeZoneValue(value) {
  const zone = String(value || '').trim();
  if (!zone) return false;
  try {
    Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch (error) {
    return false;
  }
}

function normalizeImportedProfile(raw, index, context) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { label: 'عنصر ' + (index + 1), errors: ['ليس كائن بروفايل'], warnings, draft: null };
  }
  const src = Object.assign({}, raw);
  if (raw.proxy && typeof raw.proxy === 'object' && !Array.isArray(raw.proxy)) {
    // Tolerate a nested { proxy: { type, ... } } shape from other tools.
    if (raw.proxy.type === 'direct') src.proxyId = 'direct';
    else if (raw.proxy.type === 'account') src.proxyId = raw.proxy.proxyId || raw.proxy.id;
    else {
      src.proxyId = 'manual';
      src.protocol = raw.proxy.protocol;
      src.host = raw.proxy.host;
      src.port = raw.proxy.port;
      if (raw.proxy.username) src.username = raw.proxy.username;
    }
    if ('password' in raw.proxy) context.passwordsStripped += 1;
  }
  if ('password' in src) context.passwordsStripped += 1;

  let name = typeof src.name === 'string' ? src.name.trim() : '';
  if (!name) errors.push('بلا اسم');
  if (name.length > 80) {
    name = name.slice(0, 80);
    warnings.push('قُصّ الاسم إلى 80 حرفًا');
  }
  const label = name || 'عنصر ' + (index + 1);
  if (name && context.existingNames.has(name.toLowerCase())) {
    warnings.push('اسم مكرر لبروفايل موجود (سيُنشأ بروفايل جديد رغم ذلك)');
  }

  const enums = {
    networkType: ['cellular', 'wifi', 'auto'],
    webrtcMode: ['proxy', 'public', 'disabled'],
    languageMode: ['auto', 'custom'],
    timeZoneMode: ['auto', 'custom'],
    locationMode: ['auto', 'custom', 'off'],
  };
  const defaults = {
    networkType: 'cellular', webrtcMode: 'proxy', languageMode: 'auto',
    timeZoneMode: 'auto', locationMode: 'auto',
  };
  const picked = {};
  Object.keys(enums).forEach((key) => {
    if (src[key] === undefined || src[key] === '') picked[key] = defaults[key];
    else if (enums[key].includes(src[key])) picked[key] = src[key];
    else {
      picked[key] = defaults[key];
      warnings.push('قيمة ' + key + ' غير معروفة؛ استُخدم الافتراضي');
    }
  });

  let preset = typeof src.windowsPresetId === 'string' && src.windowsPresetId
    ? src.windowsPresetId
    : 'auto';
  if (preset !== 'auto' && !context.presetIds.has(preset)) {
    warnings.push('preset بصمة غير معروف (' + preset + ')؛ استُخدم التلقائي');
    preset = 'auto';
  }

  const language = typeof src.language === 'string' ? src.language.trim() : '';
  if (picked.languageMode === 'custom' && !validLanguageValue(language)) {
    errors.push('رمز لغة مخصص غير صالح');
  }
  const timeZone = typeof src.timeZone === 'string' ? src.timeZone.trim() : '';
  if (picked.timeZoneMode === 'custom' && !validTimeZoneValue(timeZone)) {
    errors.push('منطقة زمنية مخصصة غير صالحة');
  }
  const latitude = src.latitude === undefined || src.latitude === null ? '' : String(src.latitude);
  const longitude = src.longitude === undefined || src.longitude === null ? '' : String(src.longitude);
  if (picked.locationMode === 'custom') {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (latitude === '' || !(lat >= -90 && lat <= 90)) errors.push('خط عرض غير صالح');
    if (longitude === '' || !(lng >= -180 && lng <= 180)) errors.push('خط طول غير صالح');
  }

  let tags = [];
  if (Array.isArray(src.tags)) tags = src.tags.filter((tag) => typeof tag === 'string');
  else if (typeof src.tags === 'string') tags = src.tags.split(/[,،]/);
  tags = tags.map((tag) => tag.trim()).filter(Boolean).slice(0, 30);

  const draft = {
    name,
    groupName: typeof src.groupName === 'string' ? src.groupName.trim().slice(0, 60) : '',
    tags,
    notes: typeof src.notes === 'string' ? src.notes.trim().slice(0, 2000) : '',
    highProtectionNoIsolation: Boolean(src.highProtectionNoIsolation),
    windowsPresetId: preset,
    presetChanged: false,
    regenerateWindows: false,
    networkType: picked.networkType,
    webrtcMode: picked.webrtcMode,
    languageMode: picked.languageMode,
    language,
    timeZoneMode: picked.timeZoneMode,
    timeZone,
    locationMode: picked.locationMode,
    latitude,
    longitude,
    detected: null,
  };

  const proxyId = typeof src.proxyId === 'string' && src.proxyId
    ? src.proxyId
    : (src.host ? 'manual' : 'direct');
  if (proxyId === 'direct') {
    draft.proxyId = 'direct';
    context.directCount += 1;
  } else if (proxyId === 'manual') {
    draft.proxyId = 'manual';
    draft.protocol = src.protocol === 'http' ? 'http' : 'socks5';
    if (src.protocol && src.protocol !== 'http' && src.protocol !== 'socks5') {
      errors.push('بروتوكول بروكسي غير مدعوم: ' + src.protocol);
    }
    draft.host = typeof src.host === 'string' ? src.host.trim() : '';
    draft.port = Number(src.port) || 0;
    if (!draft.host) errors.push('بروكسي يدوي بلا عنوان');
    if (!(draft.port >= 1 && draft.port <= 65535)) errors.push('منفذ بروكسي غير صالح');
    if (typeof src.username === 'string' && src.username) draft.username = src.username;
    // Same shape the editor sends for a new manual profile: no password.
    draft.password = '';
    draft.clearPassword = false;
    context.manualCount += 1;
  } else if (context.accountProxyIds.has(proxyId)) {
    draft.proxyId = proxyId;
  } else {
    errors.push('بروكسي حساب غير موجود في قائمتك الحالية؛ حدّث البروكسيات أو عدّل الملف');
  }

  return { label, errors, warnings, draft: errors.length ? null : draft };
}

async function createImportedProfiles(valid) {
  importBusy = true;
  renderHome();
  const succeeded = [];
  const failed = [];
  let lastState = null;
  for (const item of valid) {
    try {
      const result = await window.kun.portal.saveProfile(item.draft);
      lastState = result.state;
      succeeded.push(item.label);
    } catch (error) {
      failed.push('«' + item.label + '»: ' + error.message);
    }
    showToast('جارٍ الاستيراد… ' + (succeeded.length + failed.length) + ' من ' + valid.length);
  }
  importBusy = false;
  if (lastState) render(lastState);
  else renderHome();
  showModal('نتيجة الاستيراد', [
    'نجح إنشاء ' + succeeded.length + ' وفشل ' + failed.length + ' من ' + valid.length + ' بروفايل.',
    succeeded.length ? 'أُنشئ: ' + succeeded.join('، ') : '',
    ...failed,
    'تذكير: البروفايلات ذات البروكسي اليدوي أُنشئت دون كلمة مرور؛ أضفها من تعديل البروفايل إن كان البروكسي يتطلبها، قبل فتحه.',
  ].filter(Boolean), [{ label: 'حسنًا', primary: true }]);
}

async function handleImportFile(file) {
  if (!file || importBusy || globalBusy || !state || !state.signedIn) return;
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (error) {
    showModal('تعذّر قراءة الملف', [
      'الملف ليس JSON صالحًا. صدّر قائمة من privA أو تأكد من بنية الملف ثم حاول مجددًا.',
    ], [{ label: 'حسنًا', primary: true }]);
    return;
  }
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.profiles) ? parsed.profiles : null);
  if (!list) {
    showModal('بنية ملف غير مدعومة', [
      'يُتوقع ملف تصدير privA (كائن فيه profiles) أو مصفوفة بروفايلات مباشرة.',
    ], [{ label: 'حسنًا', primary: true }]);
    return;
  }
  if (!list.length) {
    showToast('الملف لا يحتوي أي بروفايل.');
    return;
  }
  if (list.length > 200) {
    showModal('ملف كبير جدًا', [
      'يحتوي الملف ' + list.length + ' بروفايل؛ الحد الآمن للاستيراد دفعة واحدة هو 200. قسّم الملف وحاول مجددًا.',
    ], [{ label: 'حسنًا', primary: true }]);
    return;
  }
  const context = {
    accountProxyIds: new Set((state.accountProxies || [])
      .filter((proxy) => String(proxy.status).toLowerCase() === 'active')
      .map((proxy) => proxy.id)),
    presetIds: new Set((state.windowsPresets || []).map((preset) => preset.id)),
    existingNames: new Set((state.profiles || []).map((p) => String(p.name || '').toLowerCase())),
    passwordsStripped: 0,
    directCount: 0,
    manualCount: 0,
  };
  const results = list.map((raw, index) => normalizeImportedProfile(raw, index, context));
  const valid = results.filter((result) => !result.errors.length);
  const invalid = results.filter((result) => result.errors.length);
  const warningLines = results
    .flatMap((result) => result.warnings.map((warning) => '«' + result.label + '»: ' + warning))
    .slice(0, 8);
  showModal('استيراد بروفايلات من JSON', [
    'وُجد ' + list.length + ' بروفايل: ' + valid.length + ' صالح للإنشاء و' +
      invalid.length + ' غير صالح سيُتخطى. لن يُنشأ شيء قبل تأكيدك.',
    context.passwordsStripped
      ? 'تحذير: وُجدت ' + context.passwordsStripped + ' كلمة مرور في الملف؛ ستُتجاهل كلها ولن تُحفظ أو تُرسل.'
      : 'لا كلمات مرور في هذا الاستيراد؛ البروفايلات اليدوية ستُنشأ دون كلمة مرور.',
    context.directCount
      ? 'تنبيه: ' + context.directCount + ' بروفايل باتصال مباشر (IP جهازك ظاهر للمواقع).'
      : '',
    ...invalid.slice(0, 8).map((result) =>
      'غير صالح «' + result.label + '»: ' + result.errors.join('؛ ')),
    invalid.length > 8 ? '…و' + (invalid.length - 8) + ' غير صالح آخر.' : '',
    ...warningLines,
    valid.length
      ? 'سيُنشأ كل بروفايل على حدة عبر نفس مسار حفظ المحرر (مع مزامنته)، وستصلك نتيجة كل واحد نجاحًا أو فشلًا.'
      : '',
  ].filter(Boolean), [
    { label: 'إلغاء' },
    valid.length
      ? {
        label: 'إنشاء ' + valid.length + ' بروفايل الآن',
        primary: true,
        onClick: () => createImportedProfiles(valid),
      }
      : { label: 'لا شيء صالح للإنشاء', primary: true },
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
  updateEditorReadiness();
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
  updateEditorReadiness();
}

/**
 * Renders a proxy-check result as a structured card. Every field is optional:
 * older probe results (or a partially-known exit) simply omit what is absent.
 * The «تم التحقق عبر البروكسي» badge appears only when the probe explicitly
 * reports verifiedViaProxy — never as a default claim.
 */
function renderProbeResult(geo, options) {
  const opts = options || {};
  const box = $('probe-result');
  box.replaceChildren();
  if (!geo) {
    box.classList.add('hidden');
    return;
  }
  const head = el('div', 'probe-head');
  head.append(el('strong', '', opts.known ? 'آخر خروج معروف لهذا البروفايل' : 'نتيجة فحص البروكسي'));
  if (geo.verifiedViaProxy === true) {
    head.append(el('span', 'verified-badge', '✓ تم التحقق عبر البروكسي'));
  }
  box.append(head);

  const protocol = String(geo.protocol || geo.proxyProtocol || opts.protocol || '').toUpperCase();
  const latency = Number(geo.latencyMs);
  const coords = geo.latitude !== undefined && geo.latitude !== '' &&
    geo.longitude !== undefined && geo.longitude !== ''
    ? geo.latitude + ', ' + geo.longitude
    : '';
  const fields = [
    ['IP الخروج', geo.ip || '', true],
    ['البلد', [geo.country, geo.countryCode ? '(' + geo.countryCode + ')' : ''].filter(Boolean).join(' '), false],
    ['المدينة', geo.city || '', false],
    ['المنطقة الزمنية', geo.timeZone || '', true],
    ['زمن الاستجابة', Number.isFinite(latency) && latency > 0 ? Math.round(latency) + ' مللي ثانية' : '', false],
    ['نوع البروكسي', protocol, true],
    ['إحداثيات IP تقريبية', coords, true],
  ].filter((field) => field[1]);
  const grid = el('div', 'probe-grid');
  fields.forEach(([label, value, ltr]) => {
    const item = el('div', 'probe-field');
    item.append(el('span', '', label));
    item.append(el('strong', ltr ? 'ltr' : '', value));
    grid.append(item);
  });
  if (fields.length) box.append(grid);
  if (opts.known) {
    box.append(el('p', 'hint', 'هذه بيانات آخر فحص/فتح ناجح؛ اضغط «فحص البروكسي» للتأكد من الخروج الحالي قبل الحفظ.'));
  }
  box.classList.toggle('hidden', !fields.length && geo.verifiedViaProxy !== true);
  updateEditorReadiness();
}

function clearProbeResult() {
  detected = null;
  renderProbeResult(null);
  $('probe-error').classList.add('hidden');
  updateEditorReadiness();
}


/* Editor readiness summary + immediate visual field validation.
 * This layer never replaces editorValidationError()/main-process checks;
 * it only mirrors them live so mistakes are visible before saving. */
const FIELD_DEFS = {
  name: ['f-name', 'msg-name'],
  host: ['f-host', 'msg-host'],
  port: ['f-port', 'msg-port'],
  accountProxy: ['f-account-proxy', 'msg-account-proxy'],
  language: ['f-language', 'msg-language'],
  timezone: ['f-timezone', 'msg-timezone'],
  latitude: ['f-latitude', 'msg-latitude'],
  longitude: ['f-longitude', 'msg-longitude'],
};

function fieldError(key) {
  switch (key) {
    case 'name':
      return $('f-name').value.trim() ? '' : 'اكتب اسمًا للبروفايل.';
    case 'host':
      return proxySource !== 'manual' || $('f-host').value.trim()
        ? '' : 'أدخل عنوان البروكسي أو اختر الاتصال المباشر.';
    case 'port': {
      if (proxySource !== 'manual') return '';
      const port = Number($('f-port').value);
      return port >= 1 && port <= 65535 ? '' : 'منفذ صالح بين 1 و65535.';
    }
    case 'accountProxy':
      return proxySource !== 'account' || $('f-account-proxy').value
        ? '' : 'اختر بروكسيًا من حسابك.';
    case 'language':
      return $('f-language-mode').value !== 'custom' || validLanguageValue($('f-language').value)
        ? '' : 'رمز لغة مثل ar-SA أو en-CA,en-US.';
    case 'timezone':
      return $('f-timezone-mode').value !== 'custom' || validTimeZoneValue($('f-timezone').value)
        ? '' : 'منطقة IANA مثل Europe/Berlin.';
    case 'latitude': {
      if ($('f-location-mode').value !== 'custom') return '';
      const value = $('f-latitude').value.trim();
      return value !== '' && Number(value) >= -90 && Number(value) <= 90
        ? '' : 'خط عرض بين ‎-90 و90.';
    }
    case 'longitude': {
      if ($('f-location-mode').value !== 'custom') return '';
      const value = $('f-longitude').value.trim();
      return value !== '' && Number(value) >= -180 && Number(value) <= 180
        ? '' : 'خط طول بين ‎-180 و180.';
    }
    default:
      return '';
  }
}

function updateFieldVisuals() {
  Object.keys(FIELD_DEFS).forEach((key) => {
    const input = $(FIELD_DEFS[key][0]);
    const msg = $(FIELD_DEFS[key][1]);
    if (!input || !msg) return;
    const error = fieldError(key);
    const show = Boolean(error && editorTouched.has(key));
    input.classList.toggle('invalid', show);
    input.setAttribute('aria-invalid', show ? 'true' : 'false');
    msg.textContent = show ? error : '';
    msg.classList.toggle('hidden', !show);
  });
}

function setReadyItem(id, status, text) {
  const item = $(id);
  if (!item) return;
  item.dataset.status = status;
  const strong = item.querySelector('strong');
  if (strong) strong.textContent = text;
}

function updateEditorReadiness() {
  if ($('editor-view').classList.contains('hidden')) return;
  updateFieldVisuals();
  let missing = 0;
  let warnings = 0;
  if (!$('f-name').value.trim()) missing += 1;

  if (proxySource === 'direct') {
    warnings += 1;
    setReadyItem('ready-proxy', 'warn', 'مباشر — IP جهازك ظاهر');
  } else if (proxySource === 'manual') {
    if (fieldError('host') || fieldError('port')) {
      missing += 1;
      setReadyItem('ready-proxy', 'bad', 'أكمل عنوان البروكسي والمنفذ');
    } else if (detected) {
      setReadyItem('ready-proxy', 'ok',
        'تم فحصه · ' + [detected.country, detected.ip].filter(Boolean).join(' · '));
    } else {
      setReadyItem('ready-proxy', 'ok',
        $('f-protocol').value.toUpperCase() + ' ' + $('f-host').value.trim() + ':' + $('f-port').value);
    }
  } else if (fieldError('accountProxy')) {
    missing += 1;
    setReadyItem('ready-proxy', 'bad', 'اختر بروكسيًا من حسابك');
  } else {
    const select = $('f-account-proxy');
    const option = select.options[select.selectedIndex];
    setReadyItem('ready-proxy', 'ok', option ? option.textContent : 'من حسابك');
  }

  if ($('f-no-isolation').checked) {
    warnings += 1;
    setReadyItem('ready-fingerprint', 'warn', 'حماية عالية بدون عزل — قيم جهازك الحقيقية');
  } else if (regeneratePending) {
    warnings += 1;
    setReadyItem('ready-fingerprint', 'warn', 'ستُولّد بصمة سطح مكتب جديدة عند الحفظ');
  } else {
    const preset = $('f-windows-preset');
    const option = preset.options[preset.selectedIndex];
    setReadyItem('ready-fingerprint', 'ok',
      (editingId ? 'معزولة ومقفلة · ' : 'ستُولّد وتُقفل · ') + (option ? option.textContent : 'تلقائي'));
  }

  if ($('f-language-mode').value === 'custom') {
    if (fieldError('language')) {
      missing += 1;
      setReadyItem('ready-language', 'bad', 'رمز لغة غير صالح');
    } else {
      setReadyItem('ready-language', 'ok', $('f-language').value.trim());
    }
  } else {
    setReadyItem('ready-language', 'ok',
      proxySource === 'direct' ? 'en-US (اتصال مباشر)' : 'تلقائية حسب بلد خروج البروكسي');
  }

  const locationLabel = {
    auto: 'موقع تلقائي عبر IP', custom: 'موقع مخصص', off: 'الموقع مغلق',
  }[$('f-location-mode').value] || '';
  if (fieldError('timezone') || fieldError('latitude') || fieldError('longitude')) {
    missing += 1;
    setReadyItem('ready-region', 'bad', 'أصلح المنطقة الزمنية أو الإحداثيات');
  } else {
    const zone = $('f-timezone-mode').value === 'custom'
      ? $('f-timezone').value.trim()
      : (proxySource === 'direct' ? 'UTC (اتصال مباشر)' : 'منطقة تلقائية حسب البروكسي');
    setReadyItem('ready-region', 'ok', zone + ' · ' + locationLabel);
  }

  const overall = $('ready-overall');
  const summary = $('editor-save-summary');
  if (missing) {
    overall.dataset.status = 'bad';
    overall.textContent = 'ينقص ' + missing + ' عنصر أساسي';
    summary.textContent = 'ينقص ' + missing + ' عنصر أساسي قبل الحفظ';
  } else {
    overall.dataset.status = warnings ? 'warn' : 'ok';
    overall.textContent = warnings
      ? 'جاهز للحفظ · ' + warnings + ' تنبيه أعلاه'
      : 'جاهز للحفظ والمزامنة';
    summary.textContent = overall.textContent;
  }
}

function openEditor(profile) {
  const plan = !profile && state.billing && state.billing.overview;
  if (plan) {
    const limit = plan.activePlan ? plan.activePlan.profileLimit : 0;
    if (Math.max((state.profiles || []).length, plan.profileCount) >= limit) {
      showToast(limit ? 'وصلت إلى حد ' + limit + ' بروفايل في باقتك.' : 'اختر باقة أولًا لإنشاء بروفايل.');
      openAccount();
      return;
    }
  }
  editingId = profile ? profile.id : '';
  editorTouched.clear();
  regeneratePending = false;
  detected = null;
  clearPasswordPending = false;
  clearUsernamePending = false;
  usernameDirty = false;
  $('regenerate-pending').classList.add('hidden');
  renderProbeResult(null);
  $('probe-error').classList.add('hidden');
  $('editor-error').classList.add('hidden');
  $('editor-open-warning').classList.toggle('hidden', !(profile && isOpen(profile.id)));
  $('editor-title').textContent = profile ? 'تعديل البروفايل' : 'إنشاء بروفايل احترافي';
  $('editor-save').textContent = profile ? 'حفظ ومزامنة التغييرات' : 'إنشاء البروفايل ومزامنته';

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
  editingPresetOriginal = presetSelect.value;
  $('fingerprint-summary').textContent = profile
    ? (profile.highProtectionNoIsolation
      ? 'وضع بدون عزل مفعّل: تظهر قيم جهازك الحقيقية.'
      : (profile.windowsLabel || 'بصمة سطح المكتب'))
    : 'ستُولّد بصمتا سطح المكتب وأندرويد من نفس البذرة عند الإنشاء وتُقفلان مع البروفايل.';
  $('btn-regenerate').textContent = profile ? 'توليد بصمة سطح مكتب جديدة' : 'اختيار preset يكفي عند الإنشاء';
  $('btn-regenerate').disabled = !profile;

  // Account proxies
  const accountSelect = $('f-account-proxy');
  accountSelect.replaceChildren();
  const activeProxies = (state.accountProxies || []).filter((proxy) => String(proxy.status).toLowerCase() === 'active');
  activeProxies.forEach((proxy) => accountSelect.append(new Option(proxy.label || proxy.host, proxy.id)));
  // The profile's account proxy may be unavailable (deleted/expired/not yet
  // refreshed): keep it selected with a warning instead of silently
  // substituting the first available proxy.
  const accountProxyUnavailable = Boolean(profile && profile.proxyId !== 'direct' &&
    profile.proxyId !== 'manual' && !activeProxies.some((proxy) => proxy.id === profile.proxyId));
  if (accountProxyUnavailable) {
    accountSelect.append(new Option('البروكسي الحالي (غير متاح الآن)', profile.proxyId));
  }
  const accountWarning = $('account-proxy-warning');
  if (accountWarning) {
    accountWarning.textContent = accountProxyUnavailable
      ? 'بروكسي حساب هذا البروفايل غير متاح الآن؛ لن يُستبدل بغيره بصمت. الحفظ يُبقي إعداداته المحفوظة، أو حدّث القائمة/اختر بديلًا صراحةً.'
      : '';
    accountWarning.classList.toggle('hidden', !accountProxyUnavailable);
  }
  $('account-proxy-empty').classList.toggle('hidden', activeProxies.length > 0 || accountProxyUnavailable);

  if (profile && profile.proxyId === 'direct') {
    setProxySource('direct');
  } else if (profile && profile.proxyId !== 'manual') {
    setProxySource('account');
    accountSelect.value = profile.proxyId;
  } else {
    setProxySource('manual');
  }
  $('f-protocol').value = profile && profile.protocol !== 'direct' ? profile.protocol : 'socks5';
  $('f-host').value = profile ? profile.host : '';
  $('f-port').value = profile && profile.port ? profile.port : '';
  // Username/password never reach the renderer; blank means "keep stored"
  // for the same proxy identity. Typing replaces, clear buttons clear.
  $('f-username').value = '';
  $('f-username').placeholder = profile && profile.hasUsername ? 'محفوظ — اتركه فارغًا للإبقاء عليه' : '';
  $('f-password').value = '';
  $('password-hint').textContent = profile && profile.hasPassword
    ? 'محفوظة مشفّرة؛ اترك الحقل فارغًا للإبقاء عليها لنفس البروكسي، أو امسحها صراحةً بالزر.'
    : 'اترك بيانات الدخول فارغة إذا كان البروكسي لا يتطلب مصادقة.';
  const clearPasswordBtn = $('btn-clear-password');
  if (clearPasswordBtn) clearPasswordBtn.classList.toggle('hidden', !(profile && profile.hasPassword));
  const clearUsernameBtn = $('btn-clear-username');
  if (clearUsernameBtn) clearUsernameBtn.classList.toggle('hidden', !(profile && profile.hasUsername));

  if (profile && profile.proxyId !== 'direct' &&
      (profile.detectedIp || profile.detectedCountry || profile.detectedTimeZone)) {
    renderProbeResult({
      ip: profile.detectedIp,
      country: profile.detectedCountry,
      countryCode: profile.detectedCountryCode,
      city: profile.detectedCity,
      timeZone: profile.detectedTimeZone,
      latitude: profile.detectedLatitude,
      longitude: profile.detectedLongitude,
    }, { known: true, protocol: profile.protocol });
  }

  syncConditionalFields();
  $('home-view').classList.add('hidden');
  $('editor-view').classList.remove('hidden');
  updateEditorReadiness();
  $('f-name').focus();
}

function closeEditor() {
  editingId = null;
  editorTouched.clear();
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
    presetChanged: Boolean(editingId) && $('f-windows-preset').value !== editingPresetOriginal,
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
    if (clearUsernamePending) draft.username = '';
    else if (usernameDirty) draft.username = $('f-username').value;
    // else: username omitted = keep the stored one (never sent to renderer)
    draft.password = $('f-password').value;
    draft.clearPassword = clearPasswordPending;
  }
  return draft;
}

/** Client-side checks so obvious mistakes fail here with a clear message. */
function editorValidationError(requireName) {
  if (requireName && !$('f-name').value.trim()) return 'اكتب اسمًا للبروفايل.';
  if (proxySource === 'account' && !$('f-account-proxy').value) {
    return 'اختر بروكسيًا من حسابك، أو حدّث قائمة البروكسيات، أو أدخل بروكسيًا يدويًا.';
  }
  if (proxySource === 'manual') {
    if (!$('f-host').value.trim()) return 'أدخل عنوان البروكسي أو اختر الاتصال المباشر.';
    const port = Number($('f-port').value);
    if (!(port >= 1 && port <= 65535)) return 'أدخل منفذ بروكسي صالحًا بين 1 و65535.';
  }
  return '';
}

async function saveEditor() {
  const errorBox = $('editor-error');
  errorBox.classList.add('hidden');
  Object.keys(FIELD_DEFS).forEach((key) => editorTouched.add(key));
  updateEditorReadiness();
  const validation = editorValidationError(true);
  if (validation) {
    errorBox.textContent = validation;
    errorBox.classList.remove('hidden');
    const firstBad = Object.keys(FIELD_DEFS).find((key) => fieldError(key));
    if (firstBad) $(FIELD_DEFS[firstBad][0]).focus();
    return;
  }
  setBusy(true);
  try {
    const result = await window.kun.portal.saveProfile(editorDraft());
    render(result.state);
    closeEditor();
    showToast(result.synced
      ? 'تم حفظ البروفايل وبصمته ومزامنتهما سحابيًا.'
      : 'حُفظ البروفايل محليًا؛ ' + (result.message || 'ستتم مزامنته عند توفر الاتصال.'));
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
  } finally {
    setBusy(false);
  }
}

async function checkProxy() {
  const errorBox = $('probe-error');
  errorBox.classList.add('hidden');
  ['host', 'port', 'accountProxy'].forEach((key) => editorTouched.add(key));
  updateEditorReadiness();
  const validation = proxySource === 'manual' || proxySource === 'account'
    ? editorValidationError(false)
    : '';
  if (validation) {
    errorBox.textContent = validation;
    errorBox.classList.remove('hidden');
    return;
  }
  setBusy(true);
  try {
    const draft = editorDraft();
    const { geo } = await window.kun.portal.checkProxy(draft);
    detected = {
      country: geo.country,
      countryCode: geo.countryCode,
      city: geo.city || '',
      timeZone: geo.timeZone,
      latitude: geo.latitude,
      longitude: geo.longitude,
      ip: geo.ip,
    };
    renderProbeResult(geo, { protocol: draft.protocol });
  } catch (error) {
    detected = null;
    renderProbeResult(null);
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
  } finally {
    setBusy(false);
  }
}

/* Auth */
function setAuthMode(mode) {
  authMode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('field-name').classList.toggle('hidden', mode !== 'register');
  $('field-referral').classList.toggle('hidden', mode !== 'register');
  $('auth-hint').classList.toggle('hidden', mode !== 'register');
  $('auth-submit').textContent = mode === 'register' ? 'إنشاء الحساب' : 'تسجيل الدخول';
  $('auth-password').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  $('auth-error').classList.add('hidden');
}

async function submitAuth() {
  // Repeated Enter / double clicks must not launch parallel auth requests.
  if (authInFlight) return;
  const errorBox = $('auth-error');
  errorBox.classList.add('hidden');
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const name = $('auth-name').value.trim();
  if (!email || !password || (authMode === 'register' && (!name || password.length < 8))) {
    errorBox.textContent = authMode === 'register'
      ? 'أكمل الاسم والبريد الإلكتروني وكلمة مرور من 8 أحرف على الأقل.'
      : 'أكمل البريد الإلكتروني وكلمة المرور.';
    errorBox.classList.remove('hidden');
    return;
  }
  authInFlight = true;
  setBusy(true);
  try {
    const next = authMode === 'register'
      ? await window.kun.portal.register(name, email, password, $('auth-referral').value.trim())
      : await window.kun.portal.login(email, password);
    $('auth-password').value = '';
    $('auth-referral').value = '';
    render(next);
    showToast('أهلًا بك في privA.');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
  } finally {
    authInFlight = false;
    setBusy(false);
  }
}

/* Wiring */
function wire() {
  // Explicit clear-password / clear-username buttons (in portal.html).
  applyTablePrefs();
  const clearPasswordBtn = $('btn-clear-password');
  clearPasswordBtn.addEventListener('click', () => {
    clearPasswordPending = true;
    $('f-password').value = '';
    $('password-hint').textContent = 'ستُمسح كلمة المرور المحفوظة عند الحفظ؛ اكتب كلمة جديدة للإلغاء.';
    clearPasswordBtn.classList.add('hidden');
    clearProbeResult();
  });
  const clearUsernameBtn = $('btn-clear-username');
  clearUsernameBtn.addEventListener('click', () => {
    clearUsernamePending = true;
    usernameDirty = false;
    $('f-username').value = '';
    $('f-username').placeholder = 'سيُمسح عند الحفظ';
    clearUsernameBtn.classList.add('hidden');
    clearProbeResult();
  });
  // Live readiness: any editor input/change refreshes the summary, and
  // marks known fields touched so their inline message can appear.
  ['input', 'change'].forEach((type) => {
    $('editor-view').addEventListener(type, (event) => {
      const key = Object.keys(FIELD_DEFS)
        .find((name) => FIELD_DEFS[name][0] === event.target.id);
      if (key) editorTouched.add(key);
      updateEditorReadiness();
    });
  });
  $('f-username').addEventListener('input', () => {
    usernameDirty = true;
    clearUsernamePending = false;
  });
  $('f-password').addEventListener('input', () => {
    if ($('f-password').value) clearPasswordPending = false;
  });
  // Changing the preset on an existing profile is linked to fingerprint
  // regeneration (with confirmation) instead of being a dead control.
  $('f-windows-preset').addEventListener('change', () => {
    if (!editingId) return;
    const select = $('f-windows-preset');
    if (select.value === editingPresetOriginal) return;
    showModal('تطبيق preset جديد؟', [
      'تغيير preset بصمة سطح المكتب على بروفايل موجود يتطلب توليد بصمة جديدة عند الحفظ، وقد تلاحظ المواقع تغيّر الجهاز.',
    ], [
      {
        label: 'إلغاء وإعادة الاختيار السابق',
        onClick: () => { select.value = editingPresetOriginal; updateEditorReadiness(); },
      },
      {
        label: 'نعم، ولّد بصمة جديدة بالـ preset المختار',
        primary: true,
        onClick: () => {
          regeneratePending = true;
          $('regenerate-pending').classList.remove('hidden');
          updateEditorReadiness();
        },
      },
    ]);
  });
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));
  $('auth-submit').addEventListener('click', submitAuth);
  ['auth-name', 'auth-email', 'auth-password', 'auth-referral'].forEach((id) => {
    $(id).addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submitAuth();
    });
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
  ['cards', 'table'].forEach((mode) => {
    $('view-' + mode).addEventListener('click', () => {
      storageSet('priva.view', mode);
      applyViewMode();
    });
  });
  $('btn-clear-filters').addEventListener('click', clearFilters);
  document.querySelectorAll('.sort-btn').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.sort;
      if (sortKey === key) sortDir = -sortDir;
      else {
        sortKey = key;
        sortDir = key === 'lastOpen' ? -1 : 1; // most recent first
      }
      storageSet('priva.sort', JSON.stringify({ key: sortKey, dir: sortDir }));
      renderHome();
    });
  });
  [['density-comfortable', 'comfortable'], ['density-compact', 'compact']]
    .forEach(([id, value]) => {
      $(id).addEventListener('click', () => {
        density = value;
        storageSet('priva.density', density);
        applyTablePrefs();
      });
    });
  const columnsMenu = $('columns-menu');
  const closeColumnsMenu = () => {
    columnsMenu.classList.add('hidden');
    $('btn-columns').setAttribute('aria-expanded', 'false');
  };
  $('btn-columns').addEventListener('click', () => {
    const opening = columnsMenu.classList.contains('hidden');
    columnsMenu.classList.toggle('hidden', !opening);
    $('btn-columns').setAttribute('aria-expanded', String(opening));
  });
  document.addEventListener('click', (event) => {
    if (!columnsMenu.classList.contains('hidden') &&
        !event.target.closest('.columns-menu-wrap')) {
      closeColumnsMenu();
    }
  });
  document.querySelectorAll('[data-column-toggle]').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) hiddenColumns.delete(checkbox.dataset.columnToggle);
      else hiddenColumns.add(checkbox.dataset.columnToggle);
      storageSet('priva.hiddenColumns', JSON.stringify(Array.from(hiddenColumns)));
      applyTablePrefs();
    });
  });
  $('btn-export').addEventListener('click', () => exportProfiles(state.profiles || []));
  $('btn-import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = ''; // allow re-importing the same file
    handleImportFile(file);
  });
  $('search').addEventListener('input', renderHome);
  $('filter-group').addEventListener('change', renderHome);
  $('filter-tag').addEventListener('change', renderHome);
  $('filter-status').addEventListener('change', renderHome);
  $('select-all').addEventListener('change', (event) => {
    lastCheckedId = null;
    const visible = filteredProfiles(state.profiles || []);
    if (event.target.checked) visible.forEach((profile) => selectedIds.add(profile.id));
    else visible.forEach((profile) => selectedIds.delete(profile.id));
    renderHome();
  });
  $('btn-bulk-open').addEventListener('click', bulkOpen);
  $('btn-bulk-close').addEventListener('click', bulkClose);
  $('btn-bulk-clear').addEventListener('click', () => {
    selectedIds.clear();
    lastCheckedId = null;
    renderHome();
  });
  $('btn-bulk-export').addEventListener('click', () => {
    exportProfiles((state.profiles || []).filter((profile) => selectedIds.has(profile.id)));
  });
  $('btn-sync-all').addEventListener('click', async () => {
    setBusy(true);
    try {
      const next = await window.kun.portal.syncAll();
      render(next);
      // Real outcome, including partial errors — never a blanket success.
      if (next.syncResult && next.syncResult.errors && next.syncResult.errors.length) {
        showToast('اكتملت المزامنة مع ملاحظات: ' + next.syncResult.errors.join(' '));
      } else if (next.sync && next.sync.message) {
        showToast(next.sync.message);
      }
      if (next.proxiesOk === false && next.proxiesError) showToast(next.proxiesError);
    } catch (error) { showToast(error.message); }
    finally { setBusy(false); }
  });
  $('btn-refresh-proxies').addEventListener('click', async () => {
    setBusy(true);
    try {
      const next = await window.kun.portal.refreshProxies();
      render(next);
      if (next.proxiesOk === false) {
        showToast(next.proxiesError || next.accountProxiesError ||
          'تعذر تحديث قائمة بروكسيات الحساب.');
      } else {
        showToast('حُدّثت قائمة بروكسيات الحساب.');
      }
    } catch (error) { showToast(error.message); }
    finally { setBusy(false); }
  });
  $('btn-logout').addEventListener('click', () => {
    showModal('تسجيل الخروج؟', [
      'بروفايلاتك وكوكيزك وبصماتك المتزامنة محفوظة مشفّرة في حسابك، ويمكنك استعادتها عند الدخول من أي جهاز.',
    ], [
      { label: 'إلغاء' },
      {
        label: 'تسجيل الخروج',
        primary: true,
        onClick: async () => {
          setBusy(true);
          try {
            const next = await window.kun.portal.logout();
            render(next);
            if (next.signedIn && !next.authExpired) {
              showToast('أُلغي تسجيل الخروج؛ نوافذك ما زالت مفتوحة.');
            }
          } catch (error) { showToast(error.message); }
          finally { setBusy(false); }
        },
      },
    ]);
  });

  ['direct', 'manual', 'account'].forEach((source) => {
    $('proxy-' + source).addEventListener('click', () => {
      if (proxySource !== source) clearProbeResult();
      setProxySource(source);
    });
  });
  ['f-language-mode', 'f-timezone-mode', 'f-location-mode', 'f-webrtc'].forEach((id) => {
    $(id).addEventListener('change', syncConditionalFields);
  });
  ['f-host', 'f-port', 'f-username', 'f-password', 'f-protocol', 'f-account-proxy'].forEach((id) => {
    $(id).addEventListener('input', clearProbeResult);
    $(id).addEventListener('change', clearProbeResult);
  });
  $('btn-check-proxy').addEventListener('click', checkProxy);
  $('btn-regenerate').addEventListener('click', () => {
    showModal('توليد بصمة سطح مكتب جديدة؟', [
      'ستتغيّر بصمة سطح المكتب لهذا البروفايل عند الحفظ، وقد تلاحظ المواقع تغيّر الجهاز. بصمة أندرويد وبذرة البروفايل لن تتغيّرا. لا يحدث أي تدوير صامت دون هذا التأكيد.',
    ], [
      { label: 'إلغاء' },
      {
        label: 'نعم، ولّد بصمة جديدة',
        primary: true,
        onClick: () => {
          regeneratePending = true;
          $('regenerate-pending').classList.remove('hidden');
          updateEditorReadiness();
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
  $('modal-close').addEventListener('click', () => {
    $('modal-backdrop').classList.add('hidden');
  });
  document.addEventListener('keydown', (event) => {
    const modalOpen = !$('modal-backdrop').classList.contains('hidden');
    const homeOpen = Boolean(state && state.signedIn &&
      !$('home-view').classList.contains('hidden'));
    const modifier = (event.ctrlKey || event.metaKey) && !event.altKey;
    const code = event.code || '';
    const key = String(event.key || '').toLowerCase();
    if (modifier && (code === 'KeyK' || key === 'k')) {
      if (homeOpen) {
        event.preventDefault();
        $('search').focus();
        $('search').select();
      }
      return;
    }
    if (modifier && (code === 'KeyN' || key === 'n')) {
      if (homeOpen && !modalOpen && !globalBusy && !importBusy) {
        event.preventDefault();
        openEditor(null);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (modalOpen) {
        $('modal-backdrop').classList.add('hidden');
      } else if (!$('columns-menu').classList.contains('hidden')) {
        $('columns-menu').classList.add('hidden');
        $('btn-columns').setAttribute('aria-expanded', 'false');
      } else if (homeOpen && ($('search').value || $('filter-group').value ||
          $('filter-tag').value || $('filter-status').value)) {
        clearFilters();
      }
    }
  });

  $('btn-update-download').addEventListener('click', async () => {
    $('update-error').classList.add('hidden');
    try {
      await window.kun.portal.openUpdateUrl();
    } catch (error) {
      $('update-error').textContent = error.message;
      $('update-error').classList.remove('hidden');
    }
  });
  $('btn-update-recheck').addEventListener('click', async () => {
    $('update-error').classList.add('hidden');
    const btn = $('btn-update-recheck');
    btn.disabled = true;
    try {
      const res = await window.kun.portal.checkUpdate();
      if (res && res.state) render(res.state);
      if (res && !res.required) showToast('أنت تستخدم نسخة مدعومة.');
      else showToast('ما زال التحديث مطلوبًا للمتابعة.');
    } catch (error) {
      $('update-error').textContent = error.message;
      $('update-error').classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });
  $('btn-check-update').addEventListener('click', async () => {
    const btn = $('btn-check-update');
    btn.disabled = true;
    try {
      const res = await window.kun.portal.checkUpdate();
      if (res && res.state) render(res.state);
      if (res && !res.required) showToast('نسختك محدّثة (v' + (state.appVersion || '') + ').');
    } catch (error) {
      showToast(error.message);
    } finally {
      btn.disabled = false;
    }
  });

  window.kun.portal.onState((next) => {
    const editorOpen = !$('editor-view').classList.contains('hidden');
    state = next;
    if (!editorOpen || (next && next.updateRequired && next.updateRequired.required)) {
      render(next);
    } else {
      // Never clobber an in-progress edit with a background state push;
      // only the theme and the "profile is open" warning stay live.
      applyTheme(next.theme);
      $('editor-open-warning').classList.toggle(
        'hidden', !(editingId && isOpen(editingId)));
    }
  });
}

// Start only after account.js (loaded next) has defined the wallet view helpers.
document.addEventListener('DOMContentLoaded', () => {
  wire();
  window.kun.portal.getState().then(render).catch((error) => {
    $('loading-text').textContent = 'تعذّر تحميل privA: ' + error.message;
    showToast(error.message);
  });
});
