'use strict';
/* Browser chrome renderer. Web pages run in separate WebContentsViews.
   Popovers (menu / site info / tab context) and address suggestions live
   in-flow inside #chrome on purpose: the native content view sits below
   the chrome, so anything overflowing it would be hidden behind the page.
   Expanding the chrome (and reporting the new height) is what makes
   dropdowns visible, exactly like the find bar and panels already do. */
const $ = (id) => document.getElementById(id);

let state = null;
let panel = ''; // '' | bookmarks | history | downloads | settings
let panelQuery = { bookmarks: '', history: '' };
let toastTimer = null;
let addressFocused = false;
let popoverKind = ''; // '' | menu | site | context
let popoverTabId = null;
let siteSignature = '';
let lastActiveTabId = null;
const dragState = { active: false, tabId: null, insertion: null, deferred: false };
const suggestions = { open: false, items: [], index: -1, query: '' };

/* ---------- Inline SVG icons (stroke style, currentColor) ---------- */
const ICON_PATHS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chevronRight: '<path d="m9 5 7 7-7 7"/>',
  chevronLeft: '<path d="m15 5-7 7 7 7"/>',
  chevronUp: '<path d="m5 15 7-7 7 7"/>',
  chevronDown: '<path d="m5 9 7 7 7-7"/>',
  reload: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  home: '<path d="m3 10.5 9-7.5 9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/>',
  star: '<path d="M12 2.5l2.9 5.9 6.5.95-4.7 4.6 1.1 6.45L12 17.35l-5.8 3.05 1.1-6.45L2.6 9.35l6.5-.95z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  smartphone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M12 18h.01"/>',
  bookmark: '<path d="M6 3h12v18l-6-4.5L6 21z"/>',
  history: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3.5 2"/>',
  download: '<path d="M12 3v11"/><path d="m7 10 5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  sliders: '<path d="M4 7h9M19 7h1M4 17h3M13 17h7"/><circle cx="16" cy="7" r="2.4"/><circle cx="10" cy="17" r="2.4"/>',
  dots: '<circle cx="12" cy="5" r="1.9" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.9" fill="currentColor" stroke="none"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M9.9 5.2A9.8 9.8 0 0 1 12 5c5 0 9.3 4.5 10 7-.4 1.4-1.6 3.4-3.5 4.9"/><path d="M6.6 6.9C3.9 8.4 2.4 10.6 2 12c.7 2.5 5 7 10 7 1.5 0 3-.4 4.3-1"/>',
  speaker: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.4 5.6a9 9 0 0 1 0 12.8"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 6 6M22 9l-6 6"/>',
  pin: '<path d="M9 3h6l1 7 2.6 2.6a1 1 0 0 1-.7 1.4H6.1a1 1 0 0 1-.7-1.4L8 10z"/><path d="M12 14v7"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  print: '<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 13h6M9 17h6"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
  pip: '<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" stroke="none"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8 11h6"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  play: '<path d="M7 4.5v15l13-7.5z"/>',
  tabPlus: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 9v6M9 12h6"/>',
  shield: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>',
};
function icon(name) {
  const filled = name === 'starFilled';
  const paths = ICON_PATHS[filled ? 'star' : name] || ICON_PATHS.globe;
  return '<svg class="ic" viewBox="0 0 24 24" fill="' + (filled ? 'currentColor' : 'none') +
    '" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    paths + '</svg>';
}
function setIcon(button, name) {
  if (!button || button.dataset.icon === name) return;
  button.dataset.icon = name;
  button.innerHTML = icon(name);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showToast(message) {
  if (!message) return;
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
}

async function action(name, data) {
  try {
    const next = await window.kun.browser.action(name, data || {});
    if (next) render(next);
    return next;
  } catch (error) {
    showToast(error.message);
    return null;
  }
}

function activeTab() {
  if (!state) return null;
  return state.tabs.find((tab) => tab.id === state.activeTabId) || null;
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return url || ''; }
}
function originOf(url) {
  try { return new URL(url).origin; } catch (_) { return ''; }
}
function zoomOf(tab) {
  const value = tab && Number(tab.zoomPercent);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 100;
}

let lastLayoutKey = '';
function reportLayout() {
  const chrome = $('chrome');
  const height = Math.round(chrome.getBoundingClientRect().height);
  document.documentElement.style.setProperty('--chrome-height', height + 'px');
  const tab = activeTab();
  const overlayVisible = Boolean(tab && (tab.error || tab.newTabPage));
  $('overlay').classList.toggle('hidden', !overlayVisible);
  // render() runs on every tab event; only tell main when geometry changes.
  const key = height + ':' + overlayVisible;
  if (key === lastLayoutKey) return;
  lastLayoutKey = key;
  window.kun.browser.action('layout', {
    chromeHeight: height,
    contentHidden: overlayVisible,
  }).catch(() => { lastLayoutKey = ''; });
}
function reportLayoutSoon() { requestAnimationFrame(reportLayout); }

/* ---------- Popover: main menu / site info / tab context menu ---------- */
function menuItem(iconName, label, options) {
  const opts = options || {};
  const button = el('button', 'menu-item' + (opts.danger ? ' danger' : ''));
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  button.disabled = Boolean(opts.disabled);
  button.innerHTML = icon(iconName);
  button.append(el('span', '', label));
  if (opts.shortcut) button.append(el('span', 'menu-shortcut', opts.shortcut));
  button.addEventListener('click', () => {
    if (!opts.keepOpen) closePopover();
    if (opts.onClick) opts.onClick();
  });
  return button;
}
function menuSep() { return el('div', 'menu-sep'); }

function buildZoomRow() {
  const row = el('div', 'menu-zoom-row');
  row.innerHTML = icon('zoomIn');
  row.append(el('span', 'zoom-label', 'التكبير'));
  const out = el('button', 'zoom-btn');
  out.type = 'button';
  out.title = 'تصغير (Ctrl+−)';
  out.setAttribute('aria-label', 'تصغير');
  out.innerHTML = icon('minus');
  out.addEventListener('click', () => action('zoom-out'));
  const percent = el('span', 'zoom-percent', zoomOf(activeTab()) + '%');
  percent.dataset.zoomLabel = '1';
  const into = el('button', 'zoom-btn');
  into.type = 'button';
  into.title = 'تكبير (Ctrl++)';
  into.setAttribute('aria-label', 'تكبير');
  into.innerHTML = icon('plus');
  into.addEventListener('click', () => action('zoom-in'));
  const reset = el('button', 'zoom-reset-btn', 'إعادة');
  reset.type = 'button';
  reset.title = 'إعادة تعيين التكبير (Ctrl+0)';
  reset.addEventListener('click', () => action('zoom-reset'));
  row.append(out, percent, into, reset);
  return row;
}

function buildMenu() {
  const box = $('popover');
  box.replaceChildren();
  const closed = state ? Number(state.closedTabsCount) || 0 : 0;
  box.append(
    menuItem('tabPlus', 'تبويب جديد', { shortcut: 'Ctrl+T', onClick: () => newTab(false) }),
    menuItem('eyeOff', 'تبويب خاص جديد', { shortcut: 'Ctrl+Shift+N', onClick: () => newTab(true) }),
    menuItem('undo', 'استعادة التبويب المغلق' + (closed ? ' (' + closed + ')' : ''), {
      shortcut: 'Ctrl+Shift+T',
      disabled: !closed,
      onClick: () => action('reopen-closed-tab'),
    }),
    menuSep(),
    menuItem('bookmark', 'الإشارات', { onClick: () => openPanel('bookmarks') }),
    menuItem('history', 'السجل', { shortcut: 'Ctrl+H', onClick: () => openPanel('history') }),
    menuItem('download', 'التنزيلات', { shortcut: 'Ctrl+J', onClick: () => openPanel('downloads') }),
    menuSep(),
    buildZoomRow(),
    menuSep(),
    menuItem('print', 'طباعة', { shortcut: 'Ctrl+P', onClick: () => action('print') }),
    menuItem('fileText', 'حفظ كـ PDF', { onClick: () => action('save-pdf') }),
    menuItem('save', 'حفظ الصفحة', { shortcut: 'Ctrl+S', onClick: () => action('save-page') }),
    menuItem('pip', 'صورة داخل صورة', { onClick: () => action('picture-in-picture') }),
    menuItem('maximize', 'ملء الشاشة', { shortcut: 'F11', onClick: () => action('toggle-fullscreen') }),
    menuItem('search', 'بحث في الصفحة', { shortcut: 'Ctrl+F', onClick: () => toggleFind(true) }),
    menuSep(),
    menuItem('sliders', 'الإعدادات', { onClick: () => openPanel('settings') }),
  );
}

function buildContextMenu(tab) {
  const box = $('popover');
  box.replaceChildren();
  const index = state.tabs.findIndex((item) => item.id === tab.id);
  const isLast = index >= state.tabs.length - 1;
  box.append(
    menuItem('pin', tab.pinned ? 'إلغاء تثبيت التبويب' : 'تثبيت التبويب', {
      onClick: () => action('toggle-pin-tab', { tabId: tab.id }),
    }),
    menuItem('layers', 'تكرار التبويب', {
      onClick: () => action('duplicate-tab', { tabId: tab.id }),
    }),
    menuItem(tab.muted ? 'speaker' : 'mute', tab.muted ? 'إلغاء كتم الصوت' : 'كتم صوت التبويب', {
      onClick: () => action('toggle-mute-tab', { tabId: tab.id }),
    }),
    menuSep(),
    menuItem('x', 'إغلاق التبويبات الأخرى', {
      disabled: state.tabs.length <= 1,
      onClick: () => action('close-other-tabs', { tabId: tab.id }),
    }),
    menuItem('x', 'إغلاق التبويبات بعد هذا', {
      disabled: isLast,
      onClick: () => action('close-tabs-right', { tabId: tab.id }),
    }),
    menuSep(),
    menuItem('x', 'إغلاق التبويب', {
      shortcut: 'Ctrl+W',
      danger: true,
      onClick: () => action('close-tab', { tabId: tab.id }),
    }),
  );
}

const PERMISSION_FALLBACK_LABELS = {
  camera: 'الكاميرا',
  microphone: 'الميكروفون',
  media: 'الكاميرا والميكروفون',
  geolocation: 'الموقع الجغرافي',
  notifications: 'الإشعارات',
  'clipboard-read': 'قراءة الحافظة',
  'clipboard-sanitized-write': 'الكتابة في الحافظة',
  'display-capture': 'مشاركة الشاشة',
  fullscreen: 'ملء الشاشة',
  pointerLock: 'قفل المؤشر',
  midi: 'أجهزة MIDI',
  midiSysex: 'أجهزة MIDI (SysEx)',
  hid: 'أجهزة HID',
  serial: 'المنفذ التسلسلي',
  usb: 'أجهزة USB',
  bluetooth: 'البلوتوث',
  sensors: 'الحساسات',
  'idle-detection': 'كشف الخمول',
  'window-management': 'إدارة النوافذ',
  'local-fonts': 'الخطوط المحلية',
  'file-system-access': 'الوصول إلى الملفات',
  openExternal: 'فتح تطبيقات خارجية',
  speakerSelection: 'اختيار السماعة',
};

function permissionEntries() {
  // permissionLabels may arrive as {key: label} or [{key|permission|name, label}];
  // sitePermissions.permissions as {key: value} or [{permission|key, value|state}].
  const labels = (state && state.permissionLabels) || {};
  const rawPerms = (state && state.sitePermissions && state.sitePermissions.permissions) || {};
  const valueOf = (key) => {
    let value = null;
    if (Array.isArray(rawPerms)) {
      const found = rawPerms.find((item) => item && (item.permission === key || item.key === key || item.name === key));
      if (found) value = found.value !== undefined ? found.value : found.state;
    } else if (rawPerms && typeof rawPerms === 'object') {
      const entry = rawPerms[key];
      value = entry && typeof entry === 'object' ? (entry.value !== undefined ? entry.value : entry.state) : entry;
    }
    if (value === 'allow' || value === 'granted' || value === true) return 'allow';
    if (value === 'deny' || value === 'denied' || value === false) return 'deny';
    return 'default';
  };
  let pairs = [];
  if (Array.isArray(labels)) {
    pairs = labels.map((item) => {
      if (typeof item === 'string') return [item, PERMISSION_FALLBACK_LABELS[item] || item];
      const key = item && (item.key || item.permission || item.name || item.id);
      return key ? [key, item.label || item.title || PERMISSION_FALLBACK_LABELS[key] || key] : null;
    }).filter(Boolean);
  } else if (labels && typeof labels === 'object') {
    pairs = Object.entries(labels).map(([key, label]) => [
      key, typeof label === 'string' ? label : (PERMISSION_FALLBACK_LABELS[key] || key),
    ]);
  }
  if (!pairs.length) {
    const keys = Array.isArray(rawPerms)
      ? rawPerms.map((item) => item && (item.permission || item.key || item.name)).filter(Boolean)
      : Object.keys(rawPerms || {});
    pairs = keys.map((key) => [key, PERMISSION_FALLBACK_LABELS[key] || key]);
  }
  return pairs.map(([key, label]) => ({ key, label, value: valueOf(key) }));
}

function buildSitePanel() {
  const box = $('popover');
  const focusedKey = document.activeElement && box.contains(document.activeElement)
    ? document.activeElement.dataset.focusKey : null;
  box.replaceChildren();
  const tab = activeTab();
  const origin = (state && state.sitePermissions && state.sitePermissions.origin) ||
    (tab ? originOf(tab.url) : '');
  const isHttps = origin.startsWith('https://') || (tab && tab.url.startsWith('https://'));
  const isHttp = origin.startsWith('http://') || (tab && tab.url.startsWith('http://'));
  const isWeb = Boolean(origin && origin !== 'null' && (isHttps || isHttp));

  const head = el('div', 'site-head');
  const badge = el('div', 'site-icon' + (isHttps ? ' secure' : isHttp ? ' insecure' : ''));
  badge.innerHTML = icon(isHttps ? 'lock' : isHttp ? 'alert' : 'globe');
  const headText = el('div');
  headText.append(el('h3', '', isHttps
    ? 'اتصال مشفّر (HTTPS)'
    : isHttp ? 'اتصال غير مشفّر (HTTP)' : 'معلومات الموقع'));
  headText.append(el('div', 'site-origin', isWeb ? origin : (tab && tab.url ? tab.url : 'لا موقع مفتوح في هذا التبويب')));
  head.append(badge, headText);
  box.append(head);
  if (isHttp) {
    box.append(el('p', 'site-note',
      'هذا الموقع لا يستخدم التشفير؛ قد تُرى البيانات المرسلة إليه على الشبكة.'));
  }

  box.append(el('div', 'site-section-title', 'أذونات الموقع'));
  const entries = isWeb ? permissionEntries() : [];
  if (!isWeb) {
    box.append(el('p', 'site-note', 'لا أذونات موقع لهذا التبويب. افتح موقعًا لضبط أذوناته هنا.'));
  } else if (!entries.length) {
    box.append(el('p', 'site-note', 'لا أذونات قابلة للضبط لهذا الموقع بعد.'));
  } else {
    entries.forEach((entry) => {
      const row = el('div', 'permission-row');
      row.append(el('span', 'permission-name', entry.label));
      const segmented = el('div', 'segmented');
      segmented.setAttribute('role', 'group');
      segmented.setAttribute('aria-label', entry.label);
      [['allow', 'سماح'], ['deny', 'حظر'], ['default', 'افتراضي']].forEach(([value, label]) => {
        const button = el('button', 'seg-' + value, label);
        button.type = 'button';
        button.setAttribute('aria-pressed', entry.value === value ? 'true' : 'false');
        button.dataset.focusKey = entry.key + ':' + value;
        button.addEventListener('click', () => {
          action('set-site-permission', { permission: entry.key, value });
        });
        segmented.append(button);
      });
      row.append(segmented);
      box.append(row);
    });
  }

  box.append(el('div', 'site-section-title', 'تكبير الصفحة'));
  box.append(buildZoomRow());

  if (focusedKey) {
    const restored = box.querySelector('[data-focus-key="' + focusedKey + '"]');
    if (restored) restored.focus();
  }
  siteSignature = JSON.stringify([
    origin, tab && tab.id, zoomOf(tab),
    state && state.sitePermissions, state && state.permissionLabels,
  ]);
}

function openPopover(kind, tabId) {
  popoverKind = kind;
  popoverTabId = tabId || null;
  closeSuggestions();
  const box = $('popover');
  box.className = 'popover ' + (kind === 'site' ? 'site-pop' : kind === 'menu' ? 'menu-pop' : 'context-pop');
  if (kind === 'menu') buildMenu();
  else if (kind === 'site') buildSitePanel();
  else if (kind === 'context') {
    const tab = state && state.tabs.find((item) => item.id === tabId);
    if (!tab) { closePopover(); return; }
    buildContextMenu(tab);
  }
  box.classList.remove('hidden');
  $('btn-menu').setAttribute('aria-expanded', kind === 'menu' ? 'true' : 'false');
  reportLayoutSoon();
}

function closePopover() {
  if (!popoverKind) return;
  popoverKind = '';
  popoverTabId = null;
  siteSignature = '';
  $('popover').classList.add('hidden');
  $('popover').replaceChildren();
  $('btn-menu').setAttribute('aria-expanded', 'false');
  reportLayoutSoon();
}

function togglePopover(kind, tabId) {
  if (popoverKind === kind && (kind !== 'context' || popoverTabId === tabId)) closePopover();
  else openPopover(kind, tabId);
}

/* ---------- Address suggestions (local only: bookmarks / tabs / history) ---------- */
function looksLikeUrl(text) {
  const value = text.trim();
  return Boolean(value) && !/\s/.test(value) &&
    (/^https?:\/\//i.test(value) || value.includes('.') || value.startsWith('localhost'));
}

function collectSuggestions(query) {
  const q = query.trim().toLowerCase();
  if (!q || !state) return [];
  const seen = new Set();
  const scored = [];
  const consider = (kind, title, url, extra) => {
    if (!url || seen.has(url)) return;
    const host = hostOf(url).toLowerCase();
    const titleLower = (title || '').toLowerCase();
    const urlLower = url.toLowerCase();
    let score = null;
    if (host.startsWith(q)) score = 0;
    else if (titleLower.startsWith(q)) score = 1;
    else if (host.includes(q)) score = 2;
    else if (titleLower.includes(q)) score = 3;
    else if (urlLower.includes(q)) score = 4;
    if (score === null) return;
    seen.add(url);
    const kindBonus = kind === 'bookmark' ? -0.3 : kind === 'tab' ? -0.2 : 0;
    scored.push(Object.assign({ kind, title: title || hostOf(url), url, score: score + kindBonus }, extra || {}));
  };
  (state.bookmarks || []).forEach((item) => consider('bookmark', item.title, item.url));
  (state.tabs || []).forEach((item) => {
    if (item.url && !item.newTabPage) consider('tab', item.title, item.url, { tabId: item.id, favicon: item.favicon });
  });
  (state.history || []).forEach((item) => consider('history', item.title, item.url));
  scored.sort((a, b) => (a.score - b.score) || (a.title.length - b.title.length));
  const raw = {
    kind: looksLikeUrl(query) ? 'url' : 'search',
    title: looksLikeUrl(query) ? query.trim() : 'بحث عن «' + query.trim() + '»',
    url: query.trim(),
    raw: true,
  };
  return [raw].concat(scored.slice(0, 8));
}

function renderSuggestions() {
  const box = $('suggestions');
  box.replaceChildren();
  const kindLabels = { bookmark: 'إشارة', tab: 'تبويب مفتوح', history: 'سجل', search: 'بحث', url: 'عنوان' };
  const kindIcons = { bookmark: 'star', tab: 'tabPlus', history: 'history', search: 'search', url: 'globe' };
  suggestions.items.forEach((item, index) => {
    const row = el('div', 'suggestion' + (index === suggestions.index ? ' selected' : ''));
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', index === suggestions.index ? 'true' : 'false');
    const iconBox = el('span', 's-icon');
    if (item.favicon) {
      const img = document.createElement('img');
      img.src = item.favicon;
      img.alt = '';
      iconBox.append(img);
    } else {
      iconBox.innerHTML = icon(kindIcons[item.kind] || 'globe');
    }
    row.append(iconBox);
    row.append(el('span', 's-title', item.title));
    if (!item.raw) row.append(el('span', 's-url', item.url));
    row.append(el('span', 's-kind', kindLabels[item.kind] || ''));
    // mousedown (not click) + preventDefault keeps the address focused, so
    // the blur handler cannot close the list before the choice lands.
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
      activateSuggestion(item);
    });
    row.addEventListener('mouseenter', () => {
      suggestions.index = index;
      box.querySelectorAll('.suggestion').forEach((node, i) =>
        node.classList.toggle('selected', i === index));
    });
    box.append(row);
  });
  box.classList.toggle('hidden', !suggestions.open || !suggestions.items.length);
  $('address').setAttribute('aria-expanded', suggestions.open ? 'true' : 'false');
  reportLayoutSoon();
}

function updateSuggestions(query, allowComplete) {
  suggestions.query = query;
  suggestions.items = collectSuggestions(query);
  suggestions.open = suggestions.items.length > 0;
  suggestions.index = suggestions.open ? 0 : -1;
  renderSuggestions();
  // Inline completion: extend the typed text with the best host/path match
  // and select the added suffix, Chrome-style. Never on delete/paste.
  if (!allowComplete || !suggestions.open) return;
  const typed = query.trim();
  if (typed.length < 2 || /\s/.test(typed)) return;
  const best = suggestions.items.find((item) => !item.raw);
  if (!best) return;
  const candidate = best.url.replace(/^https?:\/\/(www\.)?/i, '');
  if (candidate.length > typed.length &&
      candidate.toLowerCase().startsWith(typed.toLowerCase())) {
    const address = $('address');
    address.value = typed + candidate.slice(typed.length);
    try { address.setSelectionRange(typed.length, address.value.length); } catch (_) { /* noop */ }
    // The default (raw) row now represents the completed address, so
    // pressing Enter goes where the omnibox visibly points.
    if (suggestions.items[0] && suggestions.items[0].raw) {
      suggestions.items[0] = { kind: 'url', title: address.value, url: address.value, raw: true };
      renderSuggestions();
    }
  }
}

function closeSuggestions() {
  if (!suggestions.open) return;
  suggestions.open = false;
  suggestions.items = [];
  suggestions.index = -1;
  renderSuggestions();
}

function activateSuggestion(item) {
  closeSuggestions();
  $('address').blur();
  if (item.kind === 'tab' && item.tabId) action('select-tab', { tabId: item.tabId });
  else action('navigate', { input: item.url });
}

function moveSuggestion(delta) {
  if (!suggestions.open || !suggestions.items.length) return;
  const count = suggestions.items.length;
  suggestions.index = ((suggestions.index + delta) % count + count) % count;
  const item = suggestions.items[suggestions.index];
  const address = $('address');
  address.value = item.raw ? suggestions.query : item.url;
  try { address.setSelectionRange(address.value.length, address.value.length); } catch (_) { /* noop */ }
  renderSuggestions();
}

/* ---------- Tabs ---------- */
function renderTabs() {
  const tabsRow = $('tabs');
  tabsRow.replaceChildren();
  let activeNode = null;
  state.tabs.forEach((item) => {
    const node = el('div', 'tab' +
      (item.id === state.activeTabId ? ' active' : '') +
      (item.pinned ? ' pinned' : ''));
    if (item.pinned && (item.audible || item.muted)) node.classList.add('has-audio');
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', item.id === state.activeTabId ? 'true' : 'false');
    node.dataset.tabId = item.id;
    node.tabIndex = 0;
    node.draggable = true;
    node.title = (item.title || 'تبويب جديد') + (item.url ? '\n' + item.url : '') +
      (item.pinned ? '\nمثبّت' : '') + (item.muted ? '\nمكتوم الصوت' : '');
    if (item.id === state.activeTabId) activeNode = node;

    if (item.loading) {
      node.append(el('span', 'spinner'));
    } else if (item.favicon) {
      const img = document.createElement('img');
      img.className = 'favicon';
      img.src = item.favicon;
      img.alt = '';
      img.draggable = false;
      img.addEventListener('error', () => {
        const fallback = el('span', 'favicon-fallback');
        fallback.innerHTML = icon(item.privateMode ? 'eyeOff' : 'globe');
        img.replaceWith(fallback);
      });
      node.append(img);
    } else {
      const fallback = el('span', 'favicon-fallback');
      fallback.innerHTML = icon(item.privateMode ? 'eyeOff' : 'globe');
      node.append(fallback);
    }
    if (item.privateMode && !item.pinned) node.append(el('span', 'private-dot', 'خاص'));
    if (!item.pinned) node.append(el('span', 'tab-title', item.title || 'تبويب جديد'));
    if (item.pinned) {
      const pin = el('span', 'pin-mark');
      pin.innerHTML = icon('pin');
      node.append(pin);
    }
    if (item.audible || item.muted) {
      const audio = el('button', 'audio-btn' + (item.muted ? ' muted' : ''));
      audio.type = 'button';
      audio.innerHTML = icon(item.muted ? 'mute' : 'speaker');
      audio.title = item.muted ? 'إلغاء كتم الصوت' : 'كتم صوت التبويب';
      audio.setAttribute('aria-label', audio.title);
      audio.addEventListener('click', (event) => {
        event.stopPropagation();
        action('toggle-mute-tab', { tabId: item.id });
      });
      node.append(audio);
    }
    if (!item.pinned) {
      const close = el('button', 'tab-close');
      close.type = 'button';
      close.innerHTML = icon('x');
      close.title = 'إغلاق التبويب (Ctrl+W)';
      close.setAttribute('aria-label', 'إغلاق التبويب');
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        action('close-tab', { tabId: item.id });
      });
      node.append(close);
    }
    node.addEventListener('click', () => {
      closePopover();
      action('select-tab', { tabId: item.id });
    });
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        action('select-tab', { tabId: item.id });
      }
    });
    node.addEventListener('auxclick', (event) => {
      if (event.button === 1) action('close-tab', { tabId: item.id });
    });
    node.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      openPopover('context', item.id);
    });
    node.addEventListener('dragstart', (event) => {
      dragState.active = true;
      dragState.tabId = item.id;
      dragState.insertion = null;
      dragState.deferred = false;
      node.classList.add('dragging');
      closePopover();
      closeSuggestions();
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', String(item.id)); } catch (_) { /* noop */ }
      }
    });
    node.addEventListener('dragend', () => finishDrag(false));
    tabsRow.append(node);
  });
  // Keep the newly active tab visible without fighting manual scrolling
  // on every background state push.
  if (activeNode && state.activeTabId !== lastActiveTabId) {
    activeNode.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  lastActiveTabId = state.activeTabId;
}

function clearDropIndicators() {
  $('tabs').querySelectorAll('.drop-before, .drop-after').forEach((node) =>
    node.classList.remove('drop-before', 'drop-after'));
}

function updateDragInsertion(clientX) {
  if (!state) return;
  const nodes = Array.from($('tabs').querySelectorAll('.tab'));
  let insertion = nodes.length;
  // RTL strip: DOM order runs right → left, so a pointer right of a tab's
  // centre means "insert before that tab".
  for (let i = 0; i < nodes.length; i += 1) {
    const rect = nodes[i].getBoundingClientRect();
    if (clientX > rect.left + rect.width / 2) { insertion = i; break; }
  }
  // Pinned tabs stay in the pinned group, like Chrome.
  const pinnedCount = state.tabs.filter((tab) => tab.pinned).length;
  const dragged = state.tabs.find((tab) => tab.id === dragState.tabId);
  if (dragged && dragged.pinned) insertion = Math.min(insertion, pinnedCount);
  else insertion = Math.max(insertion, pinnedCount);
  dragState.insertion = insertion;
  clearDropIndicators();
  const sourceIndex = state.tabs.findIndex((tab) => tab.id === dragState.tabId);
  if (insertion === sourceIndex || insertion === sourceIndex + 1) return;
  if (insertion < nodes.length) nodes[insertion].classList.add('drop-before');
  else if (nodes.length) nodes[nodes.length - 1].classList.add('drop-after');
}

function finishDrag(commit) {
  if (!dragState.active) return;
  const { tabId, insertion, deferred } = dragState;
  dragState.active = false;
  dragState.tabId = null;
  dragState.insertion = null;
  dragState.deferred = false;
  clearDropIndicators();
  $('tabs').querySelectorAll('.dragging').forEach((node) => node.classList.remove('dragging'));
  if (commit && state && insertion !== null) {
    const sourceIndex = state.tabs.findIndex((tab) => tab.id === tabId);
    if (sourceIndex >= 0 && insertion !== sourceIndex && insertion !== sourceIndex + 1) {
      // move-tab takes the final index after removal.
      const toIndex = insertion > sourceIndex ? insertion - 1 : insertion;
      action('move-tab', { tabId, toIndex });
      return;
    }
  }
  // A render was deferred while dragging (or the drop was a no-op):
  // rebuild from the latest state so nothing is stale.
  if (deferred && state) render(state);
  else if (state) renderTabs();
}

const SEARCH_HOMES = {
  duckduckgo: 'https://duckduckgo.com/',
  brave: 'https://search.brave.com/',
  google: 'https://www.google.com/',
};

/* Start page mirroring the Android client: search, quick links, recent pages. */
function renderStartPage(tab) {
  $('newtab-title').textContent = tab.privateMode ? 'تبويب خاص' : 'ماذا تريد أن تفتح؟';
  $('newtab-subtitle').textContent = tab.privateMode
    ? 'الكوكيز والتخزين في الذاكرة فقط وتُمسح عند إغلاق النافذة. حماية البروكسي والبصمة كما في الملف.'
    : 'ابحث على الويب أو انتقل مباشرة إلى موقعك المفضل.';
  const links = [
    ['بحث ويب', SEARCH_HOMES[(state.settings || {}).searchEngine] || SEARCH_HOMES.google, '⌕'],
    ['ويكيبيديا', 'https://ar.wikipedia.org/', 'W'],
    ['يوتيوب', 'https://www.youtube.com/', '▶'],
    ['GitHub', 'https://github.com/', '‹›'],
  ];
  $('newtab-quick').replaceChildren(...links.map(([label, url, glyph]) => {
    const link = el('button', 'quick-link');
    link.type = 'button';
    link.append(el('span', 'quick-icon', glyph), el('span', '', label));
    link.addEventListener('click', () => action('navigate', { input: url }));
    return link;
  }));
  // A private tab shows no history from the normal session.
  const bookmarks = state.bookmarks || [];
  const recent = bookmarks.length ? bookmarks.slice(0, 8)
    : (tab.privateMode ? [] : (state.history || []).slice(0, 8));
  $('newtab-recent-title').textContent = !recent.length ? ''
    : (bookmarks.length ? 'المحفوظات الأخيرة' : 'تابع من حيث توقفت');
  $('newtab-bookmarks').replaceChildren(...recent.map((page) => {
    const card = el('button', 'shortcut');
    card.type = 'button';
    card.append(el('strong', '', page.title || hostOf(page.url)));
    card.append(el('span', 'muted', hostOf(page.url)));
    card.addEventListener('click', () => action('navigate', { input: page.url }));
    return card;
  }));
  $('newtab-profile-name').textContent = state.profile.name;
  $('newtab-profile-info').textContent = state.profile.proxyLabel + ' · ' + state.profile.timeZone;
}

function render(next) {
  state = next;
  document.documentElement.dataset.theme = state.settings.theme || 'system';
  const tab = activeTab();

  const badge = $('profile-badge');
  badge.textContent = state.profile.name + ' · ' + state.profile.proxyLabel;
  badge.title = [
    'اللغة: ' + state.profile.language,
    'المنطقة الزمنية: ' + state.profile.timeZone,
    'الموقع: ' + state.profile.locationMode,
    'WebRTC: ' + state.profile.webrtcMode,
    'الشبكة: ' + state.profile.networkType,
    state.profile.highProtectionNoIsolation ? 'حماية عالية بدون عزل' : 'عزل بصمة مفعّل',
    state.profile.detectedIp
      ? 'خروج البروكسي: ' + state.profile.detectedIp +
        (state.profile.detectedCity ? ' · ' + state.profile.detectedCity : '') +
        (state.profile.countryCode ? ' (' + state.profile.countryCode + ')' : '')
      : '',
  ].filter(Boolean).join('\n');

  // Tabs: rebuilding mid-drag would kill the HTML5 drag, so defer.
  if (dragState.active) dragState.deferred = true;
  else renderTabs();

  const closedCount = Number(state.closedTabsCount) || 0;
  const reopenBtn = $('btn-reopen-closed');
  reopenBtn.classList.toggle('hidden', closedCount <= 0);
  reopenBtn.title = 'استعادة التبويب المغلق' +
    (closedCount ? ' (' + closedCount + ')' : '') + ' (Ctrl+Shift+T)';

  // Toolbar
  $('btn-back').disabled = !tab || !tab.canGoBack;
  $('btn-forward').disabled = !tab || !tab.canGoForward;
  $('btn-reload').classList.toggle('hidden', Boolean(tab && tab.loading));
  $('btn-stop').classList.toggle('hidden', !tab || !tab.loading);
  if (!addressFocused) $('address').value = tab ? tab.url : '';
  $('address').placeholder = 'ابحث في ' + ({
    google: 'Google', duckduckgo: 'DuckDuckGo', brave: 'Brave',
  }[state.settings.searchEngine] || 'Google') + ' أو أدخل عنوانًا';
  const lock = $('lock');
  if (tab && tab.url.startsWith('https://')) {
    setIcon(lock, 'lock');
    lock.className = 'lock secure';
    lock.title = 'اتصال مشفّر (HTTPS) — معلومات الموقع وأذوناته';
  } else if (tab && tab.url.startsWith('http://')) {
    setIcon(lock, 'alert');
    lock.className = 'lock insecure';
    lock.title = 'اتصال غير مشفّر (HTTP) — معلومات الموقع وأذوناته';
  } else {
    setIcon(lock, 'globe');
    lock.className = 'lock';
    lock.title = 'معلومات الموقع وأذوناته';
  }
  setIcon($('btn-bookmark'), tab && tab.bookmarked ? 'starFilled' : 'star');
  $('btn-bookmark').classList.toggle('active', Boolean(tab && tab.bookmarked));
  setIcon($('btn-desktop'), tab && tab.desktopMode ? 'monitor' : 'smartphone');
  $('btn-desktop').title = tab && tab.desktopMode
    ? 'وضع سطح المكتب مفعّل؛ اضغط لوضع الجوال'
    : 'وضع الجوال مفعّل؛ اضغط لوضع سطح المكتب';
  const zoom = zoomOf(tab);
  const zoomChip = $('zoom-chip');
  zoomChip.classList.toggle('hidden', zoom === 100);
  zoomChip.textContent = zoom + '%';

  // Downloads: badge + thin progress bar under the toolbar.
  const downloads = state.downloads || [];
  const activeDownloads = downloads.filter((record) =>
    record.state === 'progressing' || record.state === 'paused');
  const dlBadge = $('downloads-badge');
  dlBadge.classList.toggle('hidden', activeDownloads.length === 0);
  dlBadge.textContent = activeDownloads.length ? String(activeDownloads.length) : '';
  $('btn-downloads').title = 'التنزيلات (Ctrl+J)' +
    (activeDownloads.length ? ' — ' + activeDownloads.length + ' جارية/موقوفة' : '');
  const progressWrap = $('load-progress');
  const progressing = downloads.filter((record) => record.state === 'progressing');
  if (activeDownloads.length) {
    progressWrap.classList.remove('hidden');
    const known = activeDownloads.filter((record) =>
      record.percent !== null && record.percent !== undefined);
    const bar = $('load-progress-bar');
    if (known.length) {
      progressWrap.classList.remove('indeterminate');
      const percent = Math.max(...known.map((record) => Number(record.percent) || 0));
      bar.style.width = Math.min(100, Math.max(0, percent)) + '%';
    } else if (progressing.length) {
      progressWrap.classList.add('indeterminate');
      bar.style.width = '';
    } else {
      progressWrap.classList.remove('indeterminate');
      bar.style.width = '0%';
    }
  } else {
    progressWrap.classList.add('hidden');
    progressWrap.classList.remove('indeterminate');
  }

  // Find result: always from the active tab; switching tabs can never
  // leave a stale counter from the previous tab.
  if (tab && tab.findResult) {
    $('find-count').textContent = tab.findResult.total
      ? tab.findResult.active + ' / ' + tab.findResult.total
      : 'لا نتائج';
  } else {
    $('find-count').textContent = '';
  }

  // Overlay: new tab / error
  const showNewTab = Boolean(tab && tab.newTabPage && !tab.error);
  const showError = Boolean(tab && tab.error);
  $('newtab').classList.toggle('hidden', !showNewTab);
  $('error-page').classList.toggle('hidden', !showError);
  if (showNewTab) {
    renderStartPage(tab);
  }
  if (showError) {
    $('error-title').textContent = tab.error.title || 'تعذّر فتح الصفحة';
    $('error-message').textContent = tab.error.message || '';
    $('error-url').textContent = tab.error.url || '';
  }

  // Open popovers stay in sync without being rebuilt under the pointer:
  // menu/context only need the zoom label; the site panel rebuilds only
  // when its data actually changed; a context menu for a vanished tab closes.
  if (popoverKind === 'context' &&
      !state.tabs.some((item) => item.id === popoverTabId)) {
    closePopover();
  } else if (popoverKind === 'site') {
    const signature = JSON.stringify([
      (state.sitePermissions && state.sitePermissions.origin) || (tab ? originOf(tab.url) : ''),
      tab && tab.id, zoom, state.sitePermissions, state.permissionLabels,
    ]);
    if (signature !== siteSignature) buildSitePanel();
  } else if (popoverKind) {
    $('popover').querySelectorAll('[data-zoom-label]').forEach((node) => {
      node.textContent = zoom + '%';
    });
  }
  // Suggestions stay open while typing; refresh their contents from the
  // newest local data but keep the user's place in the list.
  if (suggestions.open && addressFocused) {
    const keepIndex = suggestions.index;
    const keepUrl = suggestions.items[keepIndex] && suggestions.items[keepIndex].url;
    suggestions.items = collectSuggestions(suggestions.query);
    const restored = keepUrl
      ? suggestions.items.findIndex((item) => item.url === keepUrl) : -1;
    suggestions.index = restored >= 0 ? restored
      : Math.min(Math.max(keepIndex, 0), Math.max(suggestions.items.length - 1, 0));
    if (!suggestions.items.length) suggestions.open = false;
    renderSuggestions();
  }

  if (panel) preservePanelState(renderPanel);
  // Closing freeze: the window is hidden by main and actions are rejected
  // there; mirror it here so nothing looks clickable during state upload.
  const closing = Boolean(state.closing);
  document.body.style.pointerEvents = closing ? 'none' : '';
  document.body.style.opacity = closing ? '0.55' : '';
  if (closing) showToast('جارٍ إغلاق النافذة ومزامنة حالة الملف…');
  if (state.toast) showToast(state.toast);
  requestAnimationFrame(reportLayout);
}

/* ---------- Panels: bookmarks / history / downloads / settings ---------- */
function listRow(title, subtitle, onOpen, actions) {
  const row = el('div', 'list-row');
  const main = el('div', 'list-main' + (onOpen ? ' clickable' : ''));
  main.append(el('strong', '', title));
  if (subtitle) main.append(el('span', 'muted', subtitle));
  if (onOpen) main.addEventListener('click', onOpen);
  row.append(main);
  (actions || []).forEach((item) => {
    const button = el('button', 'ghost-btn' + (item.danger ? ' danger' : ''), item.label);
    button.type = 'button';
    button.disabled = Boolean(item.disabled);
    if (item.title) button.title = item.title;
    button.addEventListener('click', item.onClick);
    row.append(button);
  });
  return row;
}

function openPanel(name) {
  panel = panel === name ? '' : name;
  if (panel) closePopover();
  $('panel').classList.toggle('hidden', !panel);
  if (panel) renderPanel();
  requestAnimationFrame(reportLayout);
}

/**
 * Rebuilding the panel on every state push must not lose what the user is
 * doing in it: scroll position, focus, and in-progress typing (settings
 * home-page field, panel search) all survive a background update.
 */
function preservePanelState(rebuild) {
  const body = $('panel-body');
  const scrollTop = body ? body.scrollTop : 0;
  const active = document.activeElement;
  let saved = null;
  if (active && body && body.contains(active) && active.dataset.preserve) {
    saved = {
      key: active.dataset.preserve,
      value: active.value,
      selectionStart: active.selectionStart,
      selectionEnd: active.selectionEnd,
    };
  }
  rebuild();
  if (body) body.scrollTop = scrollTop;
  if (saved) {
    const restored = body.querySelector('[data-preserve="' + saved.key + '"]');
    if (restored) {
      if (restored.value !== saved.value) restored.value = saved.value;
      restored.focus();
      try {
        restored.setSelectionRange(saved.selectionStart, saved.selectionEnd);
      } catch (_) { /* selects have no selection range */ }
    }
  }
}

function panelSearchBox(name, placeholder, refill) {
  const wrap = el('div', 'panel-search');
  wrap.innerHTML = icon('search');
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.dataset.preserve = 'panel-search';
  input.value = panelQuery[name] || '';
  input.setAttribute('aria-label', placeholder);
  input.addEventListener('input', () => {
    panelQuery[name] = input.value;
    refill();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) {
      event.stopPropagation();
      input.value = '';
      panelQuery[name] = '';
      refill();
    }
  });
  wrap.append(input);
  return wrap;
}

function matchesQuery(query, title, url) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (title || '').toLowerCase().includes(q) || (url || '').toLowerCase().includes(q);
}

function renderPanel() {
  const body = $('panel-body');
  body.replaceChildren();
  $('panel-clear').classList.add('hidden');
  $('panel-folder').classList.add('hidden');
  if (!state) return;

  if (panel === 'bookmarks') {
    $('panel-title').textContent = 'الإشارات';
    const list = el('div');
    const refill = () => {
      list.replaceChildren();
      const query = panelQuery.bookmarks;
      const items = state.bookmarks.filter((bookmark) =>
        matchesQuery(query, bookmark.title, bookmark.url));
      if (!state.bookmarks.length) {
        list.append(el('p', 'muted', 'لا إشارات بعد. اضغط زر الإشارة أو Ctrl+D لحفظ الصفحة الحالية.'));
      } else if (!items.length) {
        list.append(el('p', 'muted', 'لا نتائج مطابقة لبحثك في الإشارات.'));
      }
      items.forEach((bookmark) => {
        list.append(listRow(bookmark.title || hostOf(bookmark.url), bookmark.url,
          () => { openPanel('bookmarks'); action('navigate', { input: bookmark.url }); },
          [
            { label: 'تبويب جديد', onClick: () => action('new-tab', { url: bookmark.url }) },
            { label: 'حذف', danger: true, onClick: () => action('remove-bookmark', { url: bookmark.url }) },
          ]));
      });
    };
    body.append(panelSearchBox('bookmarks', 'بحث في الإشارات…', refill), list);
    refill();
  } else if (panel === 'history') {
    $('panel-title').textContent = 'السجل';
    $('panel-clear').classList.toggle('hidden', !state.history.length);
    const list = el('div');
    const refill = () => {
      list.replaceChildren();
      const query = panelQuery.history;
      const items = state.history.filter((entry) =>
        matchesQuery(query, entry.title, entry.url)).slice(0, 200);
      if (!state.history.length) {
        list.append(el('p', 'muted', 'لا سجل بعد. التبويبات الخاصة لا تُسجّل هنا.'));
      } else if (!items.length) {
        list.append(el('p', 'muted', 'لا نتائج مطابقة لبحثك في السجل.'));
      }
      items.forEach((entry) => {
        const when = entry.time ? new Date(entry.time).toLocaleString('ar') : '';
        list.append(listRow(entry.title || hostOf(entry.url), entry.url + (when ? ' · ' + when : ''),
          () => { openPanel('history'); action('navigate', { input: entry.url }); },
          [{ label: 'حذف', danger: true, onClick: () => action('remove-history', { url: entry.url }) }]));
      });
    };
    body.append(panelSearchBox('history', 'بحث في السجل…', refill), list);
    refill();
  } else if (panel === 'downloads') {
    $('panel-title').textContent = 'التنزيلات';
    $('panel-folder').classList.remove('hidden');
    if (!state.downloads.length) body.append(el('p', 'muted', 'لا تنزيلات بعد في هذا الملف.'));
    state.downloads.forEach((record) => {
      const stateLabel = {
        progressing: 'جارٍ التنزيل',
        paused: 'موقوف مؤقتًا',
        completed: 'اكتمل',
        cancelled: 'أُلغي',
        interrupted: 'انقطع',
      }[record.state] || record.state;
      const subtitle = stateLabel + ' · ' + record.receivedLabel +
        (record.totalLabel ? ' / ' + record.totalLabel : '') +
        (record.percent !== null && record.percent !== undefined &&
          (record.state === 'progressing' || record.state === 'paused')
          ? ' · ' + Math.round(record.percent) + '%' : '') +
        (record.privateMode ? ' · من تبويب خاص' : '');
      const rowActions = [];
      if (record.state === 'progressing') {
        rowActions.push(
          { label: 'إيقاف مؤقت', onClick: () => action('pause-download', { id: record.id }) },
          { label: 'إلغاء التنزيل', danger: true, onClick: () => action('cancel-download', { id: record.id }) },
        );
      } else if (record.state === 'paused') {
        rowActions.push(
          { label: 'استئناف', onClick: () => action('resume-download', { id: record.id }) },
          { label: 'إلغاء التنزيل', danger: true, onClick: () => action('cancel-download', { id: record.id }) },
        );
      } else if (record.state === 'completed') {
        rowActions.push(
          { label: 'فتح', onClick: () => action('open-download', { id: record.id }) },
          { label: 'إظهار في المجلد', onClick: () => action('show-download', { id: record.id }) },
        );
      }
      // Interrupted/cancelled downloads get no "open" (the file is partial
      // or gone); only record cleanup remains.
      rowActions.push({
        label: (record.state === 'progressing' || record.state === 'paused')
          ? 'إلغاء وحذف السجل' : 'حذف السجل والملف',
        danger: true,
        onClick: () => action('delete-download', { id: record.id, deleteFile: true }),
      });
      const row = listRow(record.name, subtitle, null, rowActions);
      if ((record.state === 'progressing' || record.state === 'paused') &&
          record.percent !== null && record.percent !== undefined) {
        const progress = el('div', 'progress' + (record.state === 'paused' ? ' paused' : ''));
        const bar = el('div');
        bar.style.setProperty('--value', Math.min(100, Math.max(0, record.percent)) + '%');
        progress.append(bar);
        row.querySelector('.list-main').append(progress);
      }
      body.append(row);
    });
  } else if (panel === 'settings') {
    $('panel-title').textContent = 'إعدادات هذا الملف';
    const grid = el('div', 'settings-grid');

    const engineLabel = el('label', '', 'محرك البحث الافتراضي');
    const engine = document.createElement('select');
    [['google', 'Google'], ['duckduckgo', 'DuckDuckGo'], ['brave', 'Brave']].forEach(([value, label]) => {
      engine.append(new Option(label, value));
    });
    engine.dataset.preserve = 'search-engine';
    engine.value = state.settings.searchEngine || 'google';
    engine.addEventListener('change', () => action('set-settings', { settings: { searchEngine: engine.value } }));
    engineLabel.append(engine);
    grid.append(engineLabel);

    const themeLabel = el('label', '', 'المظهر');
    const theme = document.createElement('select');
    [['system', 'حسب النظام'], ['light', 'فاتح'], ['dark', 'داكن']].forEach(([value, label]) => {
      theme.append(new Option(label, value));
    });
    theme.dataset.preserve = 'theme';
    theme.value = state.settings.theme || 'system';
    theme.addEventListener('change', () => action('set-settings', { settings: { theme: theme.value } }));
    themeLabel.append(theme);
    grid.append(themeLabel);

    const homeLabel = el('label', '', 'الصفحة الرئيسية (فارغ = تبويب جديد)');
    const home = document.createElement('input');
    home.type = 'text';
    home.dir = 'ltr';
    home.placeholder = 'https://example.com';
    home.dataset.preserve = 'home-page';
    home.value = state.settings.homePage || '';
    home.addEventListener('change', () => action('set-settings', { settings: { homePage: home.value.trim() } }));
    homeLabel.append(home);
    grid.append(homeLabel);
    body.append(grid);

    const info = el('p', 'muted',
      'البيئة الحالية: ' + state.profile.language + ' · ' + state.profile.timeZone +
      ' · موقع ' + state.profile.locationMode + ' · WebRTC ' + state.profile.webrtcMode +
      ' · شبكة ' + state.profile.networkType +
      (state.profile.highProtectionNoIsolation ? ' · حماية عالية بدون عزل' : ' · عزل بصمة مفعّل') +
      (state.profile.direct ? ' · اتصال مباشر دون بروكسي' : ' · ' + state.profile.proxyLabel));
    body.append(info);

    const actions = el('div', 'settings-actions');
    const syncBtn = el('button', 'primary-btn', 'مزامنة الكوكيز والمكتبة الآن');
    syncBtn.type = 'button';
    syncBtn.addEventListener('click', () => action('sync-now'));
    if (state.stateDownloadFailed) {
      body.append(el('p', 'muted',
        'تنبيه: تعذّرت استعادة حالة السحابة عند فتح هذا الملف، لذا لن تُرفع حالته ' +
        'المحلية فوق نسخة السحابة عند المزامنة أو الإغلاق. أعد فتحه بعد عودة الاتصال.'));
    }
    const clearBtn = el('button', 'ghost-btn danger', 'مسح كوكيز وبيانات مواقع هذا الملف');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', () => {
      if (window.confirm(
        'سيُمسح تخزين مواقع هذا الملف محليًا (كوكيز وlocalStorage وIndexedDB) ' +
        'وأذونات المواقع المحفوظة. ستبقى المكتبة كما هي: الإشارات والسجل ' +
        'والتبويبات المستعادة وسجل التنزيلات والإعدادات. متابعة؟')) {
        action('clear-site-data');
      }
    });
    const permissionsBtn = el('button', 'ghost-btn',
      'إلغاء أذونات المواقع المحفوظة' +
      (state.settings.permissionsCount ? ' (' + state.settings.permissionsCount + ' موقع)' : ''));
    permissionsBtn.type = 'button';
    permissionsBtn.addEventListener('click', () => {
      if (window.confirm('ستُلغى كل أذونات المواقع المحفوظة لهذا الملف وستُطلب من جديد عند الحاجة. متابعة؟')) {
        action('clear-permissions');
      }
    });
    const restoreBtn = el('button', 'ghost-btn',
      state.settings.restoreTabs ? 'استعادة التبويبات: مفعّلة' : 'استعادة التبويبات: متوقفة');
    restoreBtn.type = 'button';
    restoreBtn.addEventListener('click', () => action('set-settings', {
      settings: { restoreTabs: !state.settings.restoreTabs },
    }));
    const historyBtn = el('button', 'ghost-btn',
      state.settings.rememberHistory ? 'تذكّر السجل: مفعّل' : 'تذكّر السجل: متوقف');
    historyBtn.type = 'button';
    historyBtn.addEventListener('click', () => action('set-settings', {
      settings: { rememberHistory: !state.settings.rememberHistory },
    }));
    actions.append(syncBtn, restoreBtn, historyBtn, permissionsBtn, clearBtn);
    body.append(actions);
  }
}

async function newTab(privateMode) {
  closePopover();
  await action('new-tab', { privateMode: Boolean(privateMode) });
  const tab = activeTab();
  if (tab && tab.newTabPage) {
    $('address').focus();
    $('address').select();
  }
}

function toggleFind(show) {
  const findbar = $('findbar');
  const findInput = $('find-input');
  findbar.classList.toggle('hidden', !show);
  if (show) { findInput.focus(); findInput.select(); }
  else action('stop-find');
  requestAnimationFrame(reportLayout);
}

/* ---------- Wiring ---------- */
function wire() {
  // Static toolbar icons. Downloads keeps its badge span; the private
  // button keeps its text label next to the icon.
  setIcon($('btn-new-tab'), 'plus');
  setIcon($('btn-reopen-closed'), 'undo');
  $('btn-new-private').innerHTML = icon('eyeOff') + '<span>خاص</span>';
  setIcon($('btn-back'), 'chevronRight'); // RTL: back points right
  setIcon($('btn-forward'), 'chevronLeft');
  setIcon($('btn-reload'), 'reload');
  setIcon($('btn-stop'), 'x');
  setIcon($('btn-home'), 'home');
  setIcon($('lock'), 'globe');
  setIcon($('btn-bookmark'), 'star');
  setIcon($('btn-find'), 'search');
  setIcon($('btn-copy-link'), 'copy');
  setIcon($('btn-share'), 'mail');
  setIcon($('btn-desktop'), 'smartphone');
  setIcon($('btn-bookmarks'), 'bookmark');
  setIcon($('btn-history'), 'history');
  $('btn-downloads').insertAdjacentHTML('afterbegin', icon('download'));
  setIcon($('btn-settings'), 'sliders');
  setIcon($('btn-menu'), 'dots');
  setIcon($('find-prev'), 'chevronUp');
  setIcon($('find-next'), 'chevronDown');
  setIcon($('find-close'), 'x');
  setIcon($('panel-close'), 'x');

  $('btn-new-tab').addEventListener('click', () => newTab(false));
  $('btn-new-private').addEventListener('click', () => newTab(true));
  $('btn-reopen-closed').addEventListener('click', () => action('reopen-closed-tab'));
  $('btn-back').addEventListener('click', () => action('back'));
  $('btn-forward').addEventListener('click', () => action('forward'));
  $('btn-reload').addEventListener('click', () => action('reload'));
  $('btn-stop').addEventListener('click', () => action('stop'));
  $('btn-home').addEventListener('click', () => action('home'));
  $('btn-bookmark').addEventListener('click', () => action('toggle-bookmark'));
  $('btn-copy-link').addEventListener('click', () => {
    const tab = activeTab();
    if (!tab || !tab.url) { showToast('لا يوجد رابط لنسخه في هذا التبويب بعد.'); return; }
    action('copy-link');
  });
  $('btn-share').addEventListener('click', () => {
    const tab = activeTab();
    if (!tab || !tab.url) { showToast('لا يوجد رابط لمشاركته في هذا التبويب بعد.'); return; }
    action('share-email');
  });
  $('btn-desktop').addEventListener('click', () => {
    const tab = activeTab();
    action('set-desktop-mode', { desktopMode: !(tab && tab.desktopMode) });
  });
  $('btn-bookmarks').addEventListener('click', () => openPanel('bookmarks'));
  $('btn-history').addEventListener('click', () => openPanel('history'));
  $('btn-downloads').addEventListener('click', () => openPanel('downloads'));
  $('btn-settings').addEventListener('click', () => openPanel('settings'));
  $('panel-close').addEventListener('click', () => openPanel(panel));
  $('panel-clear').addEventListener('click', () => action('clear-history'));
  $('panel-folder').addEventListener('click', () => action('open-downloads-folder'));
  $('zoom-chip').addEventListener('click', () => action('zoom-reset'));
  $('btn-menu').addEventListener('click', () => togglePopover('menu'));
  $('lock').addEventListener('click', () => {
    const opening = popoverKind !== 'site';
    togglePopover('site');
    // Ask main for the current site's permissions; the returned state
    // re-renders the open panel in place.
    if (opening) action('site-permissions');
  });

  // Tab strip drag targets (per-tab dragstart/dragend live in renderTabs).
  const tabsRow = $('tabs');
  tabsRow.addEventListener('dragover', (event) => {
    if (!dragState.active) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    updateDragInsertion(event.clientX);
  });
  tabsRow.addEventListener('drop', (event) => {
    if (!dragState.active) return;
    event.preventDefault();
    updateDragInsertion(event.clientX);
    finishDrag(true);
  });
  tabsRow.addEventListener('dragleave', (event) => {
    if (!tabsRow.contains(event.relatedTarget)) clearDropIndicators();
  });

  const address = $('address');
  address.addEventListener('focus', () => {
    addressFocused = true;
    closePopover();
    address.select();
  });
  address.addEventListener('blur', () => {
    addressFocused = false;
    closeSuggestions();
    if (state) render(state);
  });
  address.addEventListener('input', (event) => {
    const deleting = event.inputType && event.inputType.startsWith('delete');
    const pasting = event.inputType === 'insertFromPaste';
    updateSuggestions(address.value, !deleting && !pasting);
  });
  address.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (suggestions.open && suggestions.items[suggestions.index]) {
        activateSuggestion(suggestions.items[suggestions.index]);
      } else {
        closeSuggestions();
        action('navigate', { input: address.value });
        address.blur();
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!suggestions.open) updateSuggestions(address.value, false);
      else moveSuggestion(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (suggestions.open) {
        closeSuggestions();
        address.value = suggestions.query;
        address.select();
      } else {
        address.blur();
      }
    }
  });

  const newTabInput = $('newtab-input');
  const goNewTab = () => action('navigate', { input: newTabInput.value });
  $('newtab-go').addEventListener('click', goNewTab);
  newTabInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') goNewTab();
  });

  $('error-retry').addEventListener('click', () => action('reload'));
  $('error-home').addEventListener('click', () => action('home'));

  const findbar = $('findbar');
  const findInput = $('find-input');
  $('btn-find').addEventListener('click', () => toggleFind(findbar.classList.contains('hidden')));
  $('find-close').addEventListener('click', () => toggleFind(false));
  findInput.addEventListener('input', () => {
    if (findInput.value) action('find', { text: findInput.value, forward: true, findNext: false });
    else action('stop-find');
  });
  findInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      action('find', { text: findInput.value, forward: !event.shiftKey, findNext: true });
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      toggleFind(false);
    }
  });
  $('find-next').addEventListener('click', () => action('find', { text: findInput.value, forward: true, findNext: true }));
  $('find-prev').addEventListener('click', () => action('find', { text: findInput.value, forward: false, findNext: true }));

  // Clicking elsewhere dismisses popovers/suggestions.
  document.addEventListener('mousedown', (event) => {
    const target = event.target;
    if (popoverKind &&
        !target.closest('#popover') &&
        !target.closest('#btn-menu') &&
        !target.closest('#lock') &&
        !target.closest('.tab')) {
      closePopover();
    }
    if (suggestions.open &&
        !target.closest('#suggestions') &&
        target !== address) {
      closeSuggestions();
    }
  });

  document.addEventListener('keydown', (event) => {
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl && event.shiftKey && key === 't') { event.preventDefault(); action('reopen-closed-tab'); }
    else if (ctrl && event.shiftKey && key === 'n') { event.preventDefault(); newTab(true); }
    else if (ctrl && key === 't') { event.preventDefault(); newTab(false); }
    else if (ctrl && key === 'w') { event.preventDefault(); const tab = activeTab(); if (tab) action('close-tab', { tabId: tab.id }); }
    else if (ctrl && key === 'l') { event.preventDefault(); address.focus(); address.select(); }
    else if ((ctrl && key === 'r') || key === 'f5') { event.preventDefault(); action('reload'); }
    else if (ctrl && key === 'f') { event.preventDefault(); toggleFind(true); }
    else if (ctrl && key === 'd') { event.preventDefault(); action('toggle-bookmark'); }
    else if (ctrl && key === 'h') { event.preventDefault(); openPanel('history'); }
    else if (ctrl && key === 'j') { event.preventDefault(); openPanel('downloads'); }
    else if (ctrl && key === 'p') { event.preventDefault(); action('print'); }
    else if (ctrl && event.shiftKey && key === 's') { event.preventDefault(); action('save-pdf'); }
    else if (ctrl && key === 's') { event.preventDefault(); action('save-page'); }
    else if (ctrl && (key === '+' || key === '=')) { event.preventDefault(); action('zoom-in'); }
    else if (ctrl && (key === '-' || key === '_')) { event.preventDefault(); action('zoom-out'); }
    else if (ctrl && key === '0') { event.preventDefault(); action('zoom-reset'); }
    else if (key === 'f11') { event.preventDefault(); action('toggle-fullscreen'); }
    else if (event.altKey && key === 'arrowleft') { event.preventDefault(); action('back'); }
    else if (event.altKey && key === 'arrowright') { event.preventDefault(); action('forward'); }
    else if (key === 'escape') {
      if (popoverKind) closePopover();
      else if (suggestions.open) closeSuggestions();
      else if (panel) openPanel(panel);
    }
  });

  window.addEventListener('resize', reportLayout);
  window.kun.browser.onState(render);
  window.kun.browser.onToast(showToast);
  window.kun.browser.onShortcut((shortcut) => {
    if (shortcut === 'focus-address') { address.focus(); address.select(); }
    else if (shortcut === 'find') toggleFind(true);
    else if (shortcut === 'history') openPanel('history');
    else if (shortcut === 'downloads') openPanel('downloads');
    else if ([
      'reopen-closed-tab', 'zoom-in', 'zoom-out', 'zoom-reset',
      'print', 'save-pdf', 'save-page', 'picture-in-picture', 'toggle-fullscreen',
    ].includes(shortcut)) action(shortcut);
  });
}

wire();
window.kun.browser.getState().then(render).catch((error) => showToast(error.message));
