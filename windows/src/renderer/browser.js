'use strict';
/* Browser chrome renderer. Web pages run in separate WebContentsViews. */
const $ = (id) => document.getElementById(id);

let state = null;
let panel = ''; // '' | bookmarks | history | downloads | settings
let toastTimer = null;
let addressFocused = false;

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

  // Tabs
  const tabsRow = $('tabs');
  tabsRow.replaceChildren();
  state.tabs.forEach((item) => {
    const node = el('div', 'tab' + (item.id === state.activeTabId ? ' active' : ''));
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', item.id === state.activeTabId ? 'true' : 'false');
    node.tabIndex = 0;
    node.title = item.title + (item.url ? '\n' + item.url : '');
    if (item.loading) node.append(el('span', 'spinner'));
    if (item.privateMode) node.append(el('span', 'private-dot', 'خاص'));
    node.append(el('span', 'tab-title', item.title || 'تبويب جديد'));
    const close = el('button', 'tab-close', '✕');
    close.type = 'button';
    close.title = 'إغلاق التبويب (Ctrl+W)';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      action('close-tab', { tabId: item.id });
    });
    node.append(close);
    node.addEventListener('click', () => action('select-tab', { tabId: item.id }));
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        action('select-tab', { tabId: item.id });
      }
    });
    node.addEventListener('auxclick', (event) => {
      if (event.button === 1) action('close-tab', { tabId: item.id });
    });
    tabsRow.append(node);
  });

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
    lock.textContent = '🔒';
    lock.className = 'lock secure';
    lock.title = 'اتصال مشفّر (HTTPS)';
  } else if (tab && tab.url.startsWith('http://')) {
    lock.textContent = '⚠';
    lock.className = 'lock insecure';
    lock.title = 'اتصال غير مشفّر (HTTP)';
  } else {
    lock.textContent = '';
    lock.className = 'lock';
    lock.title = '';
  }
  $('btn-bookmark').textContent = tab && tab.bookmarked ? '★' : '☆';
  $('btn-bookmark').classList.toggle('active', Boolean(tab && tab.bookmarked));
  $('btn-desktop').textContent = tab && tab.desktopMode ? 'سطح مكتب' : 'جوال';
  $('btn-desktop').title = tab && tab.desktopMode
    ? 'وضع سطح المكتب مفعّل؛ اضغط لوضع الجوال'
    : 'وضع الجوال مفعّل؛ اضغط لوضع سطح المكتب';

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
    $('newtab-title').textContent = tab.privateMode ? 'تبويب خاص' : 'تبويب جديد';
    $('newtab-subtitle').textContent = tab.privateMode
      ? 'الكوكيز والتخزين في الذاكرة فقط وتُمسح عند إغلاق النافذة. حماية البروكسي والبصمة كما في الملف.'
      : state.profile.name + ' · ' + state.profile.proxyLabel + ' · ' + state.profile.timeZone;
    const grid = $('newtab-bookmarks');
    grid.replaceChildren();
    (state.bookmarks || []).slice(0, 12).forEach((bookmark) => {
      const card = el('button', 'shortcut');
      card.type = 'button';
      card.append(el('strong', '', bookmark.title || hostOf(bookmark.url)));
      card.append(el('span', 'muted', hostOf(bookmark.url)));
      card.addEventListener('click', () => action('navigate', { input: bookmark.url }));
      grid.append(card);
    });
  }
  if (showError) {
    $('error-title').textContent = tab.error.title || 'تعذّر فتح الصفحة';
    $('error-message').textContent = tab.error.message || '';
    $('error-url').textContent = tab.error.url || '';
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

function listRow(title, subtitle, onOpen, actions) {
  const row = el('div', 'list-row');
  const main = el('div', 'list-main');
  main.append(el('strong', '', title));
  if (subtitle) main.append(el('span', 'muted', subtitle));
  if (onOpen) main.addEventListener('click', onOpen);
  row.append(main);
  (actions || []).forEach((item) => {
    const button = el('button', 'ghost-btn' + (item.danger ? ' danger' : ''), item.label);
    button.type = 'button';
    button.addEventListener('click', item.onClick);
    row.append(button);
  });
  return row;
}

function openPanel(name) {
  panel = panel === name ? '' : name;
  $('panel').classList.toggle('hidden', !panel);
  if (panel) renderPanel();
  requestAnimationFrame(reportLayout);
}

/**
 * Rebuilding the panel on every state push must not lose what the user is
 * doing in it: scroll position, focus, and in-progress typing (settings
 * home-page field) all survive a background update.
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

function renderPanel() {
  const body = $('panel-body');
  body.replaceChildren();
  $('panel-clear').classList.add('hidden');
  $('panel-folder').classList.add('hidden');
  if (!state) return;

  if (panel === 'bookmarks') {
    $('panel-title').textContent = 'الإشارات';
    if (!state.bookmarks.length) body.append(el('p', 'muted', 'لا إشارات بعد. اضغط ☆ أو Ctrl+D لحفظ الصفحة الحالية.'));
    state.bookmarks.forEach((bookmark) => {
      body.append(listRow(bookmark.title || hostOf(bookmark.url), bookmark.url,
        () => { openPanel('bookmarks'); action('navigate', { input: bookmark.url }); },
        [
          { label: 'تبويب جديد', onClick: () => action('new-tab', { url: bookmark.url }) },
          { label: 'حذف', danger: true, onClick: () => action('remove-bookmark', { url: bookmark.url }) },
        ]));
    });
  } else if (panel === 'history') {
    $('panel-title').textContent = 'السجل';
    $('panel-clear').classList.toggle('hidden', !state.history.length);
    if (!state.history.length) body.append(el('p', 'muted', 'لا سجل بعد. التبويبات الخاصة لا تُسجّل هنا.'));
    state.history.slice(0, 200).forEach((entry) => {
      const when = entry.time ? new Date(entry.time).toLocaleString('ar') : '';
      body.append(listRow(entry.title || hostOf(entry.url), entry.url + (when ? ' · ' + when : ''),
        () => { openPanel('history'); action('navigate', { input: entry.url }); },
        [{ label: 'حذف', danger: true, onClick: () => action('remove-history', { url: entry.url }) }]));
    });
  } else if (panel === 'downloads') {
    $('panel-title').textContent = 'التنزيلات';
    $('panel-folder').classList.remove('hidden');
    if (!state.downloads.length) body.append(el('p', 'muted', 'لا تنزيلات بعد في هذا الملف.'));
    state.downloads.forEach((record) => {
      const stateLabel = {
        progressing: 'جارٍ التنزيل',
        completed: 'اكتمل',
        cancelled: 'أُلغي',
        interrupted: 'انقطع',
      }[record.state] || record.state;
      const subtitle = stateLabel + ' · ' + record.receivedLabel +
        (record.totalLabel ? ' / ' + record.totalLabel : '') +
        (record.privateMode ? ' · من تبويب خاص' : '');
      const rowActions = [];
      if (record.state === 'progressing') {
        rowActions.push({
          label: 'إلغاء التنزيل',
          danger: true,
          onClick: () => action('cancel-download', { id: record.id }),
        });
      } else {
        rowActions.push(
          { label: 'فتح', onClick: () => action('open-download', { id: record.id }) },
          { label: 'إظهار في المجلد', onClick: () => action('show-download', { id: record.id }) },
        );
      }
      rowActions.push({
        label: record.state === 'progressing' ? 'إلغاء وحذف السجل' : 'حذف السجل والملف',
        danger: true,
        onClick: () => action('delete-download', { id: record.id, deleteFile: true }),
      });
      const row = listRow(record.name, subtitle, null, rowActions);
      if (record.state === 'progressing' && record.percent !== null) {
        const progress = el('div', 'progress');
        const bar = el('div');
        bar.style.setProperty('--value', record.percent + '%');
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

function wire() {
  const newTab = async (privateMode) => {
    await action('new-tab', { privateMode: Boolean(privateMode) });
    const tab = activeTab();
    if (tab && tab.newTabPage) {
      $('address').focus();
      $('address').select();
    }
  };
  $('btn-new-tab').addEventListener('click', () => newTab(false));
  $('btn-new-private').addEventListener('click', () => newTab(true));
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

  const address = $('address');
  address.addEventListener('focus', () => { addressFocused = true; address.select(); });
  address.addEventListener('blur', () => { addressFocused = false; if (state) render(state); });
  address.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      action('navigate', { input: address.value });
      address.blur();
    } else if (event.key === 'Escape') {
      address.blur();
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
  const toggleFind = (show) => {
    findbar.classList.toggle('hidden', !show);
    if (show) { findInput.focus(); findInput.select(); }
    else action('stop-find');
    requestAnimationFrame(reportLayout);
  };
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
      toggleFind(false);
    }
  });
  $('find-next').addEventListener('click', () => action('find', { text: findInput.value, forward: true, findNext: true }));
  $('find-prev').addEventListener('click', () => action('find', { text: findInput.value, forward: false, findNext: true }));

  document.addEventListener('keydown', (event) => {
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl && key === 't') { event.preventDefault(); newTab(event.shiftKey); }
    else if (ctrl && key === 'w') { event.preventDefault(); const tab = activeTab(); if (tab) action('close-tab', { tabId: tab.id }); }
    else if (ctrl && key === 'l') { event.preventDefault(); address.focus(); address.select(); }
    else if ((ctrl && key === 'r') || key === 'f5') { event.preventDefault(); action('reload'); }
    else if (ctrl && key === 'f') { event.preventDefault(); toggleFind(true); }
    else if (ctrl && key === 'd') { event.preventDefault(); action('toggle-bookmark'); }
    else if (ctrl && key === 'h') { event.preventDefault(); openPanel('history'); }
    else if (ctrl && key === 'j') { event.preventDefault(); openPanel('downloads'); }
    else if (event.altKey && key === 'arrowleft') { event.preventDefault(); action('back'); }
    else if (event.altKey && key === 'arrowright') { event.preventDefault(); action('forward'); }
    else if (key === 'escape' && panel) { openPanel(panel); }
  });

  window.addEventListener('resize', reportLayout);
  window.kun.browser.onState(render);
  window.kun.browser.onToast(showToast);
  window.kun.browser.onShortcut((shortcut) => {
    if (shortcut === 'focus-address') { address.focus(); address.select(); }
    else if (shortcut === 'find') toggleFind(true);
    else if (shortcut === 'history') openPanel('history');
    else if (shortcut === 'downloads') openPanel('downloads');
  });
}

wire();
window.kun.browser.getState().then(render).catch((error) => showToast(error.message));
