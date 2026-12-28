'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  app, BrowserWindow, ipcMain, safeStorage, nativeTheme, dialog, shell, session, Menu,
} = require('electron');
const cryptoLib = require('../lib/crypto');
const { Store } = require('./store');
const { ApiClient, DESKTOP_APP_VERSION_CODE } = require('./api');
const { SyncService } = require('./sync');
const { ProfileService, windowsPresets } = require('./profiles');
const { BrowserManager, STATE_DOWNLOAD_FAILED_MESSAGE } = require('./browserWindow');
const { BillingService } = require('./billing');
const sessionPolicy = require('./sessionPolicy');
const { probeProxy } = require('./proxyCheck');
const {
  isObject, str, cleanId, arabicError, shouldUseLegacyKunUserData, realDesktopUserAgent,
} = require('./util');

// Anti-detect Chromium engine flags: disable AutomationControlled blink
// feature across all frames/workers/iframes and strip Electron/app tokens
// from the global User-Agent fallback (critical for Google Sign-In).
try {
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
  app.userAgentFallback = realDesktopUserAgent();
} catch (_) {}

// Production hardening: block debugger/inspection flags on packaged builds.
if (app.isPackaged) {
  const forbiddenFlag = /^--(inspect|inspect-brk|inspect-port|remote-debugging-port|remote-debugging-pipe|js-flags)(?:=|$)/i;
  if (process.argv.some((arg) => forbiddenFlag.test(String(arg || '')))) {
    app.exit(1);
  }
}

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
let billing = null;
let browserManager = null;
let portalWindow = null;
let accountProxies = [];
let accountProxiesError = '';
let syncStatus = { busy: false, message: '', lastSyncAt: '' };
let quitting = false;
let logoutInProgress = false;
let authExpired = false;
let updateRequired = null;
let backgroundSyncTimer = null;
let versionCheckTimer = null;
const SESSION_EXPIRED_MESSAGE =
  'انتهت جلستك. سجّل الدخول من جديد لمتابعة المزامنة وفتح البروفايلات؛ ' +
  'بياناتك المحلية والسحابية لم تُمسح.';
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
    authExpired,
    sessionExpiredMessage: authExpired ? SESSION_EXPIRED_MESSAGE : '',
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
    billing: email ? billing.publicState() : { overview: null, pendingTopup: null },
    appVersion: app.getVersion(),
    appVersionCode: DESKTOP_APP_VERSION_CODE,
    updateRequired: updateRequired && updateRequired.required ? updateRequired : null,
    chromeVersion: process.versions.chrome || '',
  };
}

function applyUpdateRequired(info) {
  if (!info || !info.required) return;
  const wasActive = Boolean(updateRequired && updateRequired.required);
  updateRequired = {
    required: true,
    minVersionCode: Number(info.minVersionCode) || 0,
    currentVersionCode: Number(info.currentVersionCode) || DESKTOP_APP_VERSION_CODE,
    updateUrl: str(info.updateUrl, 1000),
    message: str(info.message, 500) ||
      'هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.',
  };
  pushPortalState();
  if (!wasActive && browserManager) {
    browserManager.closeAll().catch(() => {});
  }
}

async function checkAppVersion() {
  if (!api) return { required: false };
  try {
    const status = await api.checkDesktopVersion(DESKTOP_APP_VERSION_CODE);
    if (status.required) {
      applyUpdateRequired(status);
    } else if (updateRequired) {
      updateRequired = null;
      pushPortalState();
    }
    return status;
  } catch (_) {
    return updateRequired || { required: false, currentVersionCode: DESKTOP_APP_VERSION_CODE };
  }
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
  if (!isSignedIn() || authExpired) {
    if (!isSignedIn()) accountProxies = [];
    accountProxiesError = authExpired ? SESSION_EXPIRED_MESSAGE : accountProxiesError;
    pushPortalState();
    return { ok: false, error: accountProxiesError };
  }
  try {
    accountProxies = await api.listAccountProxies();
    accountProxiesError = '';
    pushPortalState();
    return { ok: true, error: '' };
  } catch (error) {
    accountProxiesError = arabicError(error, 'تعذر تحميل بروكسيات الحساب الآن؛ تستطيع إضافة بروكسي يدويًا.');
    pushPortalState();
    return { ok: false, error: accountProxiesError };
  }
}

async function runAccountSync(reason) {
  if (authExpired) {
    setSyncStatus({ busy: false, message: SESSION_EXPIRED_MESSAGE });
    if (reason === 'manual') throw new Error(SESSION_EXPIRED_MESSAGE);
    return null;
  }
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
  authExpired = false;
  accountProxiesError = '';
  pushPortalState();
  await runAccountSync('login');
  await refreshAccountProxies();
  await billing.refresh().catch(() => {});
  pushPortalState();
}

function createPortalWindow() {
  if (portalWindow && !portalWindow.isDestroyed()) {
    if (portalWindow.isMinimized()) portalWindow.restore();
    portalWindow.focus();
    return portalWindow;
  }
  const savedPortal = (store && store.settings && store.settings.portalWindow) || {};
  portalWindow = new BrowserWindow({
    width: Math.max(900, Math.min(2400, Number(savedPortal.width) || 1180)),
    height: Math.max(620, Math.min(1600, Number(savedPortal.height) || 820)),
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
      devTools: !app.isPackaged,
    },
  });
  portalWindow.setMenuBarVisibility(false);
  if (app.isPackaged) {
    portalWindow.webContents.on('devtools-opened', () => {
      try { portalWindow.webContents.closeDevTools(); } catch (_) {}
    });
  }
  portalWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  portalWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  portalWindow.loadFile(rendererPath('portal.html')).catch(() => {});
  portalWindow.once('ready-to-show', () => {
    if (savedPortal.maximized) portalWindow.maximize();
    portalWindow.show();
  });
  let portalBoundsTimer = null;
  const savePortalBounds = () => {
    if (portalBoundsTimer) clearTimeout(portalBoundsTimer);
    portalBoundsTimer = setTimeout(() => {
      if (!portalWindow || portalWindow.isDestroyed() || !store) return;
      const bounds = portalWindow.getNormalBounds();
      store.saveSettings({
        portalWindow: {
          width: bounds.width,
          height: bounds.height,
          maximized: portalWindow.isMaximized(),
        },
      });
    }, 400);
  };
  portalWindow.on('resize', savePortalBounds);
  portalWindow.on('maximize', savePortalBounds);
  portalWindow.on('unmaximize', savePortalBounds);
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
async function openOneProfile(id) {
  for (;;) {
    if (quitting) throw new Error('جارٍ إغلاق التطبيق؛ لم يُفتح البروفايل.');
    if (logoutInProgress) throw new Error('جارٍ تسجيل الخروج؛ لم يُفتح البروفايل.');
    if (updateRequired && updateRequired.required) {
      throw new Error(updateRequired.message || 'يلزم تحديث التطبيق أولًا للمتابعة.');
    }
    if (!isSignedIn()) throw new Error('سجّل الدخول أولًا لفتح البروفايل.');
    if (authExpired) throw new Error(SESSION_EXPIRED_MESSAGE);
    if (browserManager.focus(id)) return { alreadyOpen: true };
    const inFlight = openingProfiles.get(id);
    if (inFlight) {
      // Join the in-flight open, then re-check: it may have been cancelled
      // by a close/logout, in which case claiming "already open" would lie
      // and a fresh open must start instead.
      try { await inFlight; } catch (_) { /* re-evaluated below */ }
      if (browserManager.focus(id)) return { alreadyOpen: true, joined: true };
      continue;
    }
    if (browserManager.isClosing(id)) {
      // Opening a profile that is still closing must wait for the close
      // (and its state upload) instead of creating a second window.
      await browserManager.closeProfile(id).catch(() => {});
      continue;
    }
    break;
  }
  const task = (async () => {
    const prepared = await profiles.prepareOpen(id);
    if (quitting || logoutInProgress) throw new Error('أُلغي فتح البروفايل.');
    const result = await browserManager.open(prepared.profile, prepared.env);
    if (quitting || logoutInProgress) {
      await browserManager.closeProfile(id).catch(() => {});
      throw new Error('أُلغي فتح البروفايل.');
    }
    if (!result.alreadyOpen) profiles.markOpened(id);
    return result;
  })();
  openingProfiles.set(id, task);
  pushPortalState();
  try {
    return await task;
  } finally {
    if (openingProfiles.get(id) === task) openingProfiles.delete(id);
    pushPortalState();
  }
}

/** Waits out an in-flight open so delete/clear cannot race window creation. */
async function waitForOpenToSettle(id) {
  const inFlight = openingProfiles.get(id);
  if (inFlight) {
    try { await inFlight; } catch (_) { /* failed open = nothing to close */ }
  }
}

/** Waits until no profile open is in flight (logout/quit gate). */
async function waitForAllOpensToSettle() {
  while (openingProfiles.size) {
    await Promise.allSettled(Array.from(openingProfiles.values()));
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
    const tokens = await api.register(name, email, password, str(payload.referralCode, 16));
    if (!tokens.accessToken) throw new Error('أُنشئ الحساب لكن تعذّر تسجيل الدخول تلقائيًا؛ سجّل الدخول الآن.');
    await afterSignIn(email, password, tokens);
    return portalState();
  });

  handlePortal('portal:logout', async () => {
    if (logoutInProgress) return portalState();
    // Gate new opens from the first moment: a profile opening while the
    // confirm dialog is up (or while windows close) must never produce a
    // window after the session is cleared.
    logoutInProgress = true;
    try {
      const busyIds = new Set([
        ...browserManager.openIds(),
        ...Array.from(openingProfiles.keys()),
      ]);
      if (busyIds.size) {
        const result = await dialog.showMessageBox(portalWindow, {
          type: 'question',
          title: 'تسجيل الخروج؟',
          message: 'توجد نوافذ تصفح مفتوحة أو جارٍ فتحها (' + busyIds.size +
            '). ستُغلق وتُزامن قبل الخروج.',
          buttons: ['إغلاق النوافذ والخروج', 'إلغاء'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (result.response !== 0) return portalState();
      }
      // Cancel/close first, then wait out prepare-phase opens (they check
      // logoutInProgress and abort), then close anything that slipped in.
      await browserManager.closeAll();
      await waitForAllOpensToSettle();
      await browserManager.closeAll();
      store.clearSession();
      billing.reset();
      authExpired = false;
      accountProxies = [];
      accountProxiesError = '';
      setSyncStatus({ busy: false, message: '' });
      pushPortalState();
      return portalState();
    } finally {
      logoutInProgress = false;
      pushPortalState();
    }
  });

  handlePortal('portal:sync-all', async () => {
    const result = await runAccountSync('manual');
    const proxies = await refreshAccountProxies();
    return Object.assign({}, portalState(), {
      syncResult: result
        ? { uploaded: result.uploaded, downloaded: result.downloaded, errors: result.errors }
        : null,
      proxiesOk: proxies.ok,
      proxiesError: proxies.error,
    });
  });

  handlePortal('portal:refresh-proxies', async () => {
    const proxies = await refreshAccountProxies();
    return Object.assign({}, portalState(), {
      proxiesOk: proxies.ok,
      proxiesError: proxies.error,
    });
  });

  const billingAction = (channel, fn) => handlePortal(channel, async (payload) => {
    if (!isSignedIn()) throw new Error('سجّل الدخول أولًا.');
    if (authExpired) throw new Error(SESSION_EXPIRED_MESSAGE);
    try {
      const result = await fn(payload);
      return Object.assign({ result }, { state: portalState() });
    } finally {
      pushPortalState();
    }
  });
  billingAction('portal:billing-refresh', async () => { await billing.refresh(); });
  billingAction('portal:plan-purchase', async (payload) => { await billing.purchase(str(payload.planId, 128)); });
  billingAction('portal:topup-create', async (payload) => { await billing.createTopup(str(payload.amount, 40)); });
  billingAction('portal:topup-verify', async (payload) => billing.verifyTopup(str(payload.txid, 100)));
  billingAction('portal:topup-cancel', async () => { billing.cancelTopup(); });

  const referralAccess = () => {
    if (!isSignedIn()) throw new Error('سجّل الدخول أولًا.');
    if (authExpired) throw new Error(SESSION_EXPIRED_MESSAGE);
  };
  handlePortal('portal:referrals', async () => {
    referralAccess();
    return api.loadReferrals();
  });
  handlePortal('portal:withdraw', async (payload) => {
    referralAccess();
    await api.requestWithdrawal(str(payload.methodId, 64), str(payload.amount, 20),
      str(payload.address, 200).trim(), str(payload.clientRequestId, 64));
    return true;
  });

  handlePortal('portal:save-profile', async (payload) => {
    // Only new profiles count against the plan; existing ones stay editable.
    const draftId = isObject(payload.profile) ? str(payload.profile.id, 128) : '';
    if (!draftId || !profiles.get(draftId)) await billing.assertCanCreate(profiles.list().length);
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
    await billing.assertCanCreate(profiles.list().length);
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
    if (authExpired) throw new Error(SESSION_EXPIRED_MESSAGE);
    const ctx = browserManager.windows.get(id);
    if (ctx && !ctx.closing) {
      if (ctx.stateDownloadFailed) {
        // Same guard as close/sync-now, with the same Arabic explanation.
        setSyncStatus({ message: '«' + profile.name + '»: ' + STATE_DOWNLOAD_FAILED_MESSAGE });
      } else {
        const result = await sync.uploadState(profile, ctx.session, ctx.library, { force: true });
        setSyncStatus({
          message: result.uploaded
            ? 'زومنت كوكيز ومكتبة «' + profile.name + '» (' + result.cookieCount + ' كوكي).'
            : 'حالة «' + profile.name + '» محدّثة أصلًا.',
        });
      }
    } else if (ctx && ctx.closing) {
      setSyncStatus({
        message: '«' + profile.name + '» جارٍ إغلاقه ومزامنة حالته؛ انتظر اكتمال الإغلاق.',
      });
    } else {
      const result = await runAccountSync('manual');
      if (!result) {
        setSyncStatus({
          message: 'المزامنة جارية أصلًا؛ لم تُزامن إعدادات «' + profile.name + '» بعد.',
        });
      } else if (result.errors && result.errors.length) {
        setSyncStatus({
          message: 'اكتملت مزامنة «' + profile.name + '» مع ملاحظات: ' + result.errors.join(' '),
        });
      } else {
        setSyncStatus({
          message: 'زومنت إعدادات «' + profile.name + '»؛ ستُستعاد كوكيز سطح المكتب عند فتحه إن وُجدت نسخة أحدث.',
        });
      }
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
    try { if (ses.clearAuthCache) await ses.clearAuthCache(); } catch (_) {}
    // Saved site permissions go too; the library (bookmarks, history,
    // restored tabs, downloads, settings) is explicitly KEPT — clearing
    // site data must never silently wipe it.
    const permissions = store.getPermissions(currentEmail(), id);
    for (const origin of Object.keys(permissions)) delete permissions[origin];
    store.saveData();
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

  handlePortal('portal:check-update', async () => {
    const status = await checkAppVersion();
    return Object.assign({}, status, { state: portalState() });
  });

  handlePortal('portal:open-update-url', async () => {
    const raw = updateRequired && updateRequired.updateUrl ? String(updateRequired.updateUrl).trim() : '';
    if (!raw) throw new Error('لا يوجد رابط تحديث محدد حاليًا. تواصل مع الدعم أو افتح صفحة التحميل.');
    let parsed;
    try { parsed = new URL(raw); } catch (_) { throw new Error('رابط التحديث غير صالح.'); }
    if (parsed.protocol !== 'https:') throw new Error('يُسمح بفتح روابط التحديث الآمنة (HTTPS) فقط.');
    await shell.openExternal(parsed.href);
    return { opened: true };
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
  // No default Electron menu: Alt must not reveal File/Edit/View… in the
  // portal or profile windows. All intended shortcuts are handled by the
  // renderers / before-input-event, not by menu accelerators.
  Menu.setApplicationMenu(null);
  store = new Store(app.getPath('userData'), safeStorage).load();
  applyTheme(store.settings.theme || 'system');
  api = new ApiClient({
    getAuth: () => store.secrets || null,
    setAuth: (patch) => store.setSecrets(patch),
    onAuthExpired: () => {
      if (authExpired) return;
      authExpired = true;
      setSyncStatus({ busy: false, message: SESSION_EXPIRED_MESSAGE });
      pushPortalState();
    },
    onUpdateRequired: (info) => {
      applyUpdateRequired(info);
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
  billing = new BillingService({ api, store, getEmail: currentEmail });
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

  checkAppVersion().catch(() => {});

  if (isSignedIn()) {
    runAccountSync('startup').then(() => refreshAccountProxies()).catch(() => {});
    billing.refresh().then(pushPortalState).catch(() => {});
  }

  // Periodic background sync (5 min) and version policy check (15 min) so
  // profiles stay up to date and forced updates take effect promptly.
  backgroundSyncTimer = setInterval(() => {
    if (quitting || logoutInProgress || authExpired || (updateRequired && updateRequired.required)) return;
    if (isSignedIn() && !syncStatus.busy) {
      runAccountSync('periodic').catch(() => {});
    }
  }, 5 * 60 * 1000);
  if (backgroundSyncTimer.unref) backgroundSyncTimer.unref();

  versionCheckTimer = setInterval(() => {
    if (quitting) return;
    checkAppVersion().catch(() => {});
  }, 15 * 60 * 1000);
  if (versionCheckTimer.unref) versionCheckTimer.unref();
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
    if (quitting || !browserManager) return;
    if (browserManager.windows.size === 0 && openingProfiles.size === 0) return;
    event.preventDefault();
    quitting = true;
    // An opening profile is gated first (openOneProfile rejects new opens
    // once quitting, and in-flight opens are awaited/cancelled) so no
    // window can appear after quit has already been decided.
    browserManager.closeAll()
      .then(() => waitForAllOpensToSettle())
      .then(() => browserManager.closeAll())
      .catch(() => {})
      .finally(() => app.quit());
  });
  // External links from any UI surface are denied by default; browsing
  // windows handle mailto/tel explicitly with a confirmation dialog.
  app.on('web-contents-created', (event, contents) => {
    contents.on('will-attach-webview', (attachEvent) => attachEvent.preventDefault());
  });
}
