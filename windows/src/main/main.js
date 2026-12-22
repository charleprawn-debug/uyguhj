'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  app, BrowserWindow, ipcMain, safeStorage, nativeTheme, dialog, shell, session,
} = require('electron');
const cryptoLib = require('../lib/crypto');
const { Store } = require('./store');
const { ApiClient } = require('./api');
const { SyncService, normalizeLibrary } = require('./sync');
const { ProfileService, windowsPresets } = require('./profiles');
const { BrowserManager } = require('./browserWindow');
const sessionPolicy = require('./sessionPolicy');
const { probeProxy } = require('./proxyCheck');
const { isObject, str, cleanId, arabicError, shouldUseLegacyKunUserData } = require('./util');

// Display name is privA. The appId / AppUserModelId below deliberately keep
// the original value so an upgrade replaces the existing installation (same
// NSIS identity, shortcuts and taskbar pin) instead of installing side by
// side; see docs/WINDOWS_BROWSER.md ("Name and upgrade compatibility").
const APP_NAME = 'privA';
// Windows installs from before the rename stored everything (data.json,
// secrets.bin, Chromium profile partitions, Local State/os_crypt key) under
// %APPDATA%\KUN Browser because app.setName('KUN Browser') determined the
// default userData directory. If that legacy data exists on Windows, pin
// userData to the legacy folder so no local profile or session is lost;
// fresh installs get the default %APPDATA%\privA. Linux/macOS never had a
// KUN install, so the legacy check is Windows-only there and userData stays
// at the default (~/.config/privA on Linux) with no side effects. This must
// run before the single-instance lock and before any session/store access.
const LEGACY_APP_NAME = 'KUN Browser';
app.setName(APP_NAME);
try {
  const legacyUserData = path.join(app.getPath('appData'), LEGACY_APP_NAME);
  const legacyDataExists = fs.existsSync(path.join(legacyUserData, 'data.json'));
  if (shouldUseLegacyKunUserData(process.platform, legacyDataExists)) {
    app.setPath('userData', legacyUserData);
  }
} catch (_) { /* fall back to the default userData directory */ }
if (process.platform === 'win32') app.setAppUserModelId('com.proxyplatform.uyguhj.windows');

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
}

let store = null;
let api = null;
let sync = null;
let profiles = null;
let browserManager = null;
let portalWindow = null;
let accountProxies = [];
let accountProxiesError = '';
let syncStatus = { busy: false, message: '', lastSyncAt: '' };
let quitting = false;
// profileId -> in-flight open promise. Opening is slow (proxy probe + cloud
// state restore); without this, double-clicking "فتح" — or a bulk open
// overlapping a single open — could prepare and create two windows for the
// same profile, orphaning one of them.
const openingProfiles = new Map();

function rendererPath(file) {
  return path.join(__dirname, '..', 'renderer', file);
}

function iconPath() {
  const candidate = path.join(__dirname, '..', '..', 'build', 'icon.png');
  return fs.existsSync(candidate) ? candidate : undefined;
}

function currentEmail() {
  return (store.secrets && store.secrets.email) || '';
}

function isSignedIn() {
  return Boolean(store.secrets && store.secrets.accessToken && store.secrets.email);
}

function applyTheme(theme) {
  nativeTheme.themeSource = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
}

function portalState() {
  const email = currentEmail();
  const bucket = email ? store.account(email) : null;
  return {
    signedIn: isSignedIn(),
    email,
    lastEmail: store.data.lastEmail || '',
    theme: store.settings.theme || 'system',
    secretsPersisted: store.secretsPersisted,
    encryptionAvailable: store.encryptionAvailable,
    secretsWarning: store.secretsWarning || '',
    profiles: email ? profiles.list().map((profile) => profiles.publicProfile(profile)) : [],
    accountProxies: accountProxies.map((proxy) => ({
      id: proxy.id,
      label: proxy.label,
      protocol: proxy.protocol,
      host: proxy.host,
      port: proxy.port,
      status: proxy.status,
      hasAuth: Boolean(proxy.username || proxy.password),
    })),
    accountProxiesError,
    windowsPresets: windowsPresets(),
    openProfileIds: email ? browserManager.openIds() : [],
    openingProfileIds: email ? Array.from(openingProfiles.keys()) : [],
    closingProfileIds: email ? browserManager.closingIds() : [],
    sync: {
      busy: syncStatus.busy,
      message: syncStatus.message,
      lastSyncAt: (bucket && bucket.lastSyncAt) || syncStatus.lastSyncAt || '',
      lastError: (bucket && bucket.lastSyncError) || '',
    },
    appVersion: app.getVersion(),
    chromeVersion: process.versions.chrome || '',
  };
}

function pushPortalState() {
  if (portalWindow && !portalWindow.isDestroyed()) {
    portalWindow.webContents.send('portal:state', portalState());
  }
}

function setSyncStatus(patch) {
  syncStatus = Object.assign({}, syncStatus, patch);
  pushPortalState();
}

async function refreshAccountProxies() {
  if (!isSignedIn()) {
    accountProxies = [];
    return;
  }
  try {
    accountProxies = await api.listAccountProxies();
    accountProxiesError = '';
  } catch (error) {
    accountProxiesError = arabicError(error, 'تعذر تحميل بروكسيات الحساب الآن؛ تستطيع إضافة بروكسي يدويًا.');
  }
  pushPortalState();
}

async function runAccountSync(reason) {
  if (!isSignedIn() || syncStatus.busy) return null;
  setSyncStatus({ busy: true, message: 'جارٍ مزامنة الملفات والمكتبات مع السحابة…' });
  try {
    const result = await sync.syncAccount();
    const message = result.errors.length
      ? 'اكتملت المزامنة مع ملاحظات: ' + result.errors.join(' ')
      : (result.uploaded || result.downloaded
        ? 'تمت المزامنة (رُفع ' + result.uploaded + '، نُزّل ' + result.downloaded + ').'
        : 'جميع ملفاتك محدّثة على السحابة.');
    setSyncStatus({ busy: false, message, lastSyncAt: new Date().toISOString() });
    return result;
  } catch (error) {
    const message = arabicError(error, 'تعذرت المزامنة السحابية؛ تُعرض ملفاتك المحلية ويمكنك إعادة المحاولة.');
    setSyncStatus({ busy: false, message });
    if (reason === 'manual') throw new Error(message);
    return null;
  }
}

async function afterSignIn(email, password, tokens) {
  const syncKey = cryptoLib.deriveKey(password, email);
  let syncKeyB64;
  if (Buffer.isBuffer(syncKey) || syncKey instanceof Uint8Array) {
    syncKeyB64 = Buffer.from(syncKey).toString('base64');
  } else if (typeof syncKey === 'string' && /^[0-9a-fA-F]{64}$/.test(syncKey)) {
    syncKeyB64 = Buffer.from(syncKey, 'hex').toString('base64');
  } else if (typeof syncKey === 'string') {
    syncKeyB64 = Buffer.from(syncKey, 'base64').toString('base64');
  } else {
    throw new Error('تعذّر اشتقاق مفتاح تشفير المزامنة.');
  }
  const previousCreds = (store.secrets && store.secrets.proxyCreds) || {};
  store.setSecrets({
    email: email.trim().toLowerCase(),
    accessToken: tokens.accessToken || '',
    refreshToken: tokens.refreshToken || '',
    syncKeyB64,
    proxyCreds: previousCreds,
  });
  store.data.lastEmail = email.trim().toLowerCase();
  store.saveData();
  pushPortalState();
  await runAccountSync('login');
  await refreshAccountProxies();
  pushPortalState();
}

function createPortalWindow() {
  if (portalWindow && !portalWindow.isDestroyed()) {
    if (portalWindow.isMinimized()) portalWindow.restore();
    portalWindow.focus();
    return portalWindow;
  }
  portalWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: iconPath(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14171c' : '#f5f6f8',
    webPreferences: {
      preload: rendererPath('preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  portalWindow.setMenuBarVisibility(false);
  portalWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  portalWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  portalWindow.loadFile(rendererPath('portal.html')).catch(() => {});
  portalWindow.once('ready-to-show', () => portalWindow.show());
  portalWindow.on('closed', () => { portalWindow = null; });
  return portalWindow;
}

function assertPortalSender(event) {
  if (!portalWindow || portalWindow.isDestroyed() || event.sender.id !== portalWindow.webContents.id) {
    throw new Error('طلب غير مصرّح به.');
  }
}

function handlePortal(channel, fn) {
  ipcMain.handle(channel, async (event, payload) => {
    assertPortalSender(event);
    try {
      return { ok: true, data: await fn(isObject(payload) ? payload : {}) };
    } catch (error) {
      return { ok: false, error: arabicError(error, 'حدث خطأ غير متوقع. حاول مجددًا.') };
    }
  });
}

/**
 * Opens one profile, or focuses its window if it is already open. Concurrent
 * requests for the same profile share a single in-flight open. Fail-closed:
 * prepareOpen throws before any window exists when the proxy/env check fails.
 */
function openOneProfile(id) {
  if (browserManager.focus(id)) {
    return Promise.resolve({ alreadyOpen: true });
  }
  const inFlight = openingProfiles.get(id);
  if (inFlight) {
    return inFlight.then((result) => {
      browserManager.focus(id);
      return { alreadyOpen: true, joined: true, result };
    });
  }
  const task = (async () => {
    const prepared = await profiles.prepareOpen(id);
    const result = await browserManager.open(prepared.profile, prepared.env);
    if (!result.alreadyOpen) profiles.markOpened(id);
    return result;
  })();
  openingProfiles.set(id, task);
  pushPortalState();
  const settle = () => {
    if (openingProfiles.get(id) === task) openingProfiles.delete(id);
    pushPortalState();
  };
  task.then(settle, settle);
  return task;
}

/** Waits out an in-flight open so delete/clear cannot race window creation. */
async function waitForOpenToSettle(id) {
  const inFlight = openingProfiles.get(id);
  if (inFlight) {
    try { await inFlight; } catch (_) { /* failed open = nothing to close */ }
  }
}

/** Validates a bulk id list from the renderer: strings only, deduped, capped. */
function cleanIdList(value) {
  if (!Array.isArray(value)) throw new Error('لم تُحدّد أي بروفايل.');
  const ids = [];
  for (const item of value.slice(0, 100)) {
    const id = cleanId(item);
    if (!ids.includes(id)) ids.push(id);
  }
  if (!ids.length) throw new Error('لم تُحدّد أي بروفايل.');
  return ids;
}

function registerIpc() {
  handlePortal('portal:get-state', async () => portalState());

  handlePortal('portal:login', async (payload) => {
    const email = str(payload.email, 320).trim().toLowerCase();
    const password = str(payload.password, 1024);
    if (!email || !password) throw new Error('أكمل البريد الإلكتروني وكلمة المرور.');
    const tokens = await api.login(email, password);
    if (!tokens.accessToken) throw new Error('لم يُرجع الخادم جلسة صالحة. حاول مجددًا.');
    await afterSignIn(email, password, tokens);
    return portalState();
  });

  handlePortal('portal:register', async (payload) => {
    const name = str(payload.name, 200).trim();
    const email = str(payload.email, 320).trim().toLowerCase();
    const password = str(payload.password, 1024);
    if (!name || !email || password.length < 8) {
      throw new Error('أكمل الاسم والبريد الإلكتروني وكلمة مرور من 8 أحرف على الأقل.');
    }
    const tokens = await api.register(name, email, password);
    if (!tokens.accessToken) throw new Error('أُنشئ الحساب لكن تعذّر تسجيل الدخول تلقائيًا؛ سجّل الدخول الآن.');
    await afterSignIn(email, password, tokens);
    return portalState();
  });

  handlePortal('portal:logout', async () => {
    const open = profiles.list().filter((profile) => browserManager.isOpen(profile.id));
    if (open.length) {
      const result = await dialog.showMessageBox(portalWindow, {
        type: 'question',
        title: 'تسجيل الخروج؟',
        message: 'توجد نوافذ تصفح مفتوحة (' + open.length + '). ستُغلق وتُزامن قبل الخروج.',
        buttons: ['إغلاق النوافذ والخروج', 'إلغاء'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (result.response !== 0) return portalState();
      await browserManager.closeAll();
    }
    store.clearSession();
    accountProxies = [];
    accountProxiesError = '';
    setSyncStatus({ busy: false, message: '' });
    pushPortalState();
    return portalState();
  });

  handlePortal('portal:sync-all', async () => {
    await runAccountSync('manual');
    await refreshAccountProxies();
    return portalState();
  });

  handlePortal('portal:refresh-proxies', async () => {
    await refreshAccountProxies();
    return portalState();
  });

  handlePortal('portal:save-profile', async (payload) => {
    const result = await profiles.save(payload.profile);
    pushPortalState();
    return Object.assign({}, result, { state: portalState() });
  });

  handlePortal('portal:delete-profile', async (payload) => {
    const id = cleanId(payload.id);
    await waitForOpenToSettle(id);
    await browserManager.closeProfile(id);
    const ses = sessionPolicy.getProfileSession(id, false);
    try { await ses.clearStorageData(); } catch (_) {}
    try { await ses.clearCache(); } catch (_) {}
    const result = await profiles.remove(id);
    pushPortalState();
    return { remoteError: result.remoteError, state: portalState() };
  });

  handlePortal('portal:check-proxy', async (payload) => {
    const geo = await profiles.checkProxyDraft(payload.profile);
    return { geo };
  });

  handlePortal('portal:open-profile', async (payload) => {
    const id = cleanId(payload.id);
    const result = await openOneProfile(id);
    pushPortalState();
    return { alreadyOpen: Boolean(result.alreadyOpen), state: portalState() };
  });

  handlePortal('portal:close-profile', async (payload) => {
    const id = cleanId(payload.id);
    await waitForOpenToSettle(id);
    // Idempotent: closing an already-closed profile is a no-op success so a
    // stale list row can never error. closeContext syncs state on the way out.
    const wasOpen = await browserManager.closeProfile(id);
    pushPortalState();
    return { wasOpen, state: portalState() };
  });

  handlePortal('portal:duplicate-profile', async (payload) => {
    const id = cleanId(payload.id);
    const result = await profiles.duplicate(id);
    pushPortalState();
    return Object.assign({}, result, { state: portalState() });
  });

  // Bulk open/close run sequentially: each profile gets its own proxy probe,
  // window and isolation, one failure never blocks the rest, and every
  // outcome is reported back per profile.
  handlePortal('portal:open-profiles', async (payload) => {
    const ids = cleanIdList(payload.ids);
    const results = [];
    for (const id of ids) {
      const profile = profiles.get(id);
      try {
        const result = await openOneProfile(id);
        results.push({
          id,
          name: profile ? profile.name : id,
          ok: true,
          alreadyOpen: Boolean(result.alreadyOpen),
        });
      } catch (error) {
        results.push({
          id,
          name: profile ? profile.name : id,
          ok: false,
          error: arabicError(error, 'تعذّر فتح البروفايل.'),
        });
      }
      pushPortalState();
    }
    return { results, state: portalState() };
  });

  handlePortal('portal:close-profiles', async (payload) => {
    const ids = cleanIdList(payload.ids);
    const results = [];
    for (const id of ids) {
      const profile = profiles.get(id);
      try {
        await waitForOpenToSettle(id);
        const wasOpen = await browserManager.closeProfile(id);
        results.push({ id, name: profile ? profile.name : id, ok: true, wasOpen });
      } catch (error) {
        results.push({
          id,
          name: profile ? profile.name : id,
          ok: false,
          error: arabicError(error, 'تعذّر إغلاق البروفايل.'),
        });
      }
      pushPortalState();
    }
    return { results, state: portalState() };
  });

  handlePortal('portal:sync-profile', async (payload) => {
    const id = cleanId(payload.id);
    const profile = profiles.get(id);
    if (!profile) throw new Error('الملف غير موجود.');
    if (browserManager.isOpen(id)) {
      const ctx = browserManager.windows.get(id);
      const result = await sync.uploadState(profile, ctx.session, ctx.library, { force: true });
      setSyncStatus({
        message: result.uploaded
          ? 'زومنت كوكيز ومكتبة «' + profile.name + '» (' + result.cookieCount + ' كوكي).'
          : 'حالة «' + profile.name + '» محدّثة أصلًا.',
      });
    } else {
      await runAccountSync('manual');
      setSyncStatus({
        message: 'زومنت إعدادات «' + profile.name + '»؛ ستُستعاد كوكيز سطح المكتب عند فتحه إن وُجدت نسخة أحدث.',
      });
    }
    pushPortalState();
    return portalState();
  });

  handlePortal('portal:clear-profile-data', async (payload) => {
    const id = cleanId(payload.id);
    await waitForOpenToSettle(id);
    await browserManager.closeProfile(id);
    const ses = sessionPolicy.getProfileSession(id, false);
    await ses.clearStorageData();
    await ses.clearCache();
    store.setLibrary(currentEmail(), id, normalizeLibrary(null));
    store.saveSyncMeta(currentEmail(), id, { windowsPlainChecksum: '' });
    pushPortalState();
    return portalState();
  });

  handlePortal('portal:set-theme', async (payload) => {
    const theme = ['light', 'dark', 'system'].includes(payload.theme) ? payload.theme : 'system';
    store.saveSettings({ theme });
    applyTheme(theme);
    pushPortalState();
    return portalState();
  });

  ipcMain.handle('browser:get-state', async (event) => {
    const ctx = browserManager.contextForWebContents(event.sender.id);
    if (!ctx) return { ok: false, error: 'نافذة غير معروفة.' };
    return { ok: true, data: browserManager.publicState(ctx) };
  });

  ipcMain.handle('browser:action', async (event, payload) => {
    const ctx = browserManager.contextForWebContents(event.sender.id);
    if (!ctx) return { ok: false, error: 'نافذة غير معروفة.' };
    try {
      const action = str(isObject(payload) ? payload.action : '', 60);
      const data = await browserManager.action(ctx, action, isObject(payload) ? payload.data : {});
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: arabicError(error, 'تعذّر تنفيذ الإجراء.') };
    }
  });
}

async function init() {
  store = new Store(app.getPath('userData'), safeStorage).load();
  applyTheme(store.settings.theme || 'system');
  api = new ApiClient({
    getAuth: () => store.secrets || null,
    setAuth: (patch) => store.setSecrets(patch),
    onAuthExpired: () => {
      setSyncStatus({ message: 'انتهت الجلسة. سجّل الدخول من جديد لمتابعة المزامنة.' });
      pushPortalState();
    },
  });
  sync = new SyncService({
    store,
    api,
    getEmail: currentEmail,
    onProfileDeletedRemotely: (id) => {
      browserManager.closeProfile(id).catch(() => {});
    },
  });
  profiles = new ProfileService({
    store,
    sync,
    getEmail: currentEmail,
    getAccountProxies: () => accountProxies,
    probeProxy,
  });
  browserManager = new BrowserManager({
    store,
    sync,
    getEmail: currentEmail,
    downloadsDir: path.join(app.getPath('downloads'), APP_NAME),
    preloadPath: rendererPath('preload.js'),
    chromeHtmlPath: rendererPath('browser.html'),
    iconPath: iconPath(),
    onSyncStatus: (message) => setSyncStatus({ message }),
    onWindowsChanged: () => pushPortalState(),
  });

  // Default session (portal/chrome UI) must never browse the web.
  const defaultSession = session.defaultSession;
  defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = String(details.url || '');
    callback({ cancel: !/^(file|data|blob|devtools|chrome-extension):/i.test(url) });
  });
  defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(false));

  registerIpc();
  createPortalWindow();

  if (isSignedIn()) {
    runAccountSync('startup').then(() => refreshAccountProxies()).catch(() => {});
  }
}

if (singleInstance) {
  app.on('second-instance', () => {
    createPortalWindow();
  });
  app.whenReady().then(init).catch((error) => {
    dialog.showErrorBox(APP_NAME, 'تعذّر بدء التطبيق: ' + arabicError(error, 'خطأ غير متوقع.'));
    app.quit();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createPortalWindow();
    else createPortalWindow();
  });
  app.on('window-all-closed', () => {
    if (!quitting) app.quit();
  });
  app.on('before-quit', (event) => {
    if (quitting || !browserManager || browserManager.windows.size === 0) return;
    event.preventDefault();
    quitting = true;
    browserManager.closeAll()
      .catch(() => {})
      .finally(() => app.quit());
  });
  // External links from any UI surface are denied by default; browsing
  // windows handle mailto/tel explicitly with a confirmation dialog.
  app.on('web-contents-created', (event, contents) => {
    contents.on('will-attach-webview', (attachEvent) => attachEvent.preventDefault());
  });
}
