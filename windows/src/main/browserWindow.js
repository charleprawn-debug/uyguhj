'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  app, BrowserWindow, WebContentsView, Menu, clipboard, shell, dialog, nativeTheme, screen,
} = require('electron');

function isPackagedBuild() {
  return Boolean(app && app.isPackaged);
}

function isAuthPopupRequest(url, disposition, features) {
  if (disposition === 'new-window') return true;
  if (features && /\b(width|height)\s*=/.test(String(features))) return true;
  try {
    const parsed = new URL(String(url || ''));
    const host = parsed.hostname.toLowerCase();
    if (host === 'accounts.google.com' ||
        host === 'appleid.apple.com' ||
        host === 'login.microsoftonline.com' ||
        host === 'login.live.com' ||
        host.endsWith('.auth0.com')) {
      return true;
    }
    if (/\/(oauth|oauth2|authorize|signin|sign-in|auth\/)/i.test(parsed.pathname)) {
      return true;
    }
  } catch (_) {}
  return false;
}
const libraryLib = require('../lib/library');
const proxyLib = require('../lib/proxy');
const sessionPolicy = require('./sessionPolicy');
const { normalizeLibrary } = require('./sync');
const {
  isObject, str, newId, isSafeWebUrl, searchUrl, hostOf, originOf,
  formatBytes, androidUserAgent, arabicError, withTimeout,
} = require('./util');

// Hard deadlines for the open path (see util.withTimeout): no step may
// leave a profile stuck on «جارٍ الفتح…» forever.
const CONFIGURE_SESSION_TIMEOUT_MS = 30000;
const STATE_DOWNLOAD_TIMEOUT_MS = 20000;
const CHROME_LOAD_TIMEOUT_MS = 15000;
const CREATE_TAB_TIMEOUT_MS = 30000;

const MAX_TABS = 24;
const CHROME_DEFAULT_HEIGHT = 104;
// URLs are never silently truncated: inputs up to this length navigate
// intact, longer ones fail with an explicit Arabic error instead of
// loading a mangled prefix.
const MAX_URL_LENGTH = 16384;
const STATE_DOWNLOAD_FAILED_MESSAGE =
  'لم تُرفع الحالة إلى السحابة لأن استعادة حالتها تعذّرت عند فتح هذا الملف؛ ' +
  'إعادة فتحه بعد عودة الاتصال هي الطريق الآمن حتى لا تُكتب فوق نسخة أحدث من جهاز آخر.';

/**
 * Removes userinfo (user:password@) from an http(s) URL so credentials can
 * never reach the address bar, history, bookmarks, restored tabs, download
 * records or the clipboard. Non-URL / credential-free input is returned
 * unchanged (trimmed only by callers).
 */
function stripUrlCredentials(value) {
  const text = String(value === null || value === undefined ? '' : value);
  try {
    const url = new URL(text);
    if ((url.protocol === 'http:' || url.protocol === 'https:') &&
        (url.username || url.password)) {
      url.username = '';
      url.password = '';
      return url.href;
    }
    return text;
  } catch (_) {
    return text;
  }
}

function hasUrlCredentials(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  try {
    const url = new URL(text);
    if ((url.protocol === 'http:' || url.protocol === 'https:') &&
        (url.username || url.password)) return true;
  } catch (_) { /* bare form below */ }
  // Bare user:secret@host (or user@host.tld) typed in the address bar.
  // "user:" formally looks like a scheme, so only known non-web schemes
  // are excluded; anything else with an @ before any / is userinfo.
  if (/^(?:javascript|file|mailto|tel|data|about|chrome|view-source|intent|blob|ftp|ws|wss):/i.test(text)) {
    return false;
  }
  return /^[^/\s@]+@[^/\s]+(?:\/.*)?$/.test(text) && !text.includes('://');
}

/**
 * Address-bar input -> a decision, never a silent search/truncation:
 *   { kind: 'blank' }                       empty / about:blank / home
 *   { kind: 'url', url, strippedCredentials }
 *   { kind: 'error', message }              invalid scheme/host, too long
 * Credential-bearing input navigates to the credential-free host only;
 * user:secret@host is never turned into a credential URL.
 */
function resolveAddressInput(input, searchEngine) {
  const raw = String(input === null || input === undefined ? '' : input);
  if (raw.length > MAX_URL_LENGTH) {
    return {
      kind: 'error',
      message: 'الرابط أطول من الحد المدعوم (' + MAX_URL_LENGTH +
        ' حرفًا)؛ لم يُقتطع ولم يُفتح حتى لا يتحول إلى عنوان مختلف.',
    };
  }
  let text = raw.trim();
  if (!text || text.toLowerCase() === 'about:blank') return { kind: 'blank' };
  let strippedCredentials = false;
  if (hasUrlCredentials(text)) {
    strippedCredentials = true;
    if (/^https?:\/\//i.test(text)) {
      text = stripUrlCredentials(text);
    } else {
      // user[:secret]@host[:port][/path] -> host[:port][/path]
      text = text.slice(text.indexOf('@') + 1);
    }
    if (!text) {
      return { kind: 'error', message: 'العنوان ناقص بعد إزالة بيانات الدخول منه.' };
    }
  }
  if (isSafeWebUrl(text)) {
    return { kind: 'url', url: stripUrlCredentials(text), strippedCredentials };
  }
  // libraryLib.webAddress is the strict Android-mirrored policy: bare hosts
  // get https, plain words search, and javascript:/file:/credential or
  // malformed authorities return null instead of being searched silently.
  const addressed = libraryLib.webAddress(text, searchEngine || 'google');
  if (addressed && isSafeWebUrl(addressed)) {
    return { kind: 'url', url: stripUrlCredentials(addressed), strippedCredentials };
  }
  return {
    kind: 'error',
    // Never echo credentials back into the error page.
    message: '«' + str(text.replace(/\/\/[^/\s@]+@/, '//').replace(/^[^/\s@]+@/, ''), 120) +
      '» ليس عنوان ويب صالحًا ولا كلمة بحث؛ ' +
      'لم يُفتح شيء. اكتب عنوانًا مثل example.com أو كلمات للبحث.',
  };
}

/**
 * Permissions object for the private session that discards every write:
 * sessionPolicy remembers decisions by mutating the object it was given,
 * so a private tab's decision must land nowhere — not on the profile's
 * saved permissions and not even in private-session memory.
 */
function discardPermissions() {
  return new Proxy({}, {
    get: () => undefined,
    set: () => true,
    has: () => false,
    ownKeys: () => [],
    getOwnPropertyDescriptor: () => undefined,
  });
}

/** Which restored tab to select/load first, honouring library.selectedTab. */
function planTabRestore(urls, selectedTab) {
  const list = Array.isArray(urls) ? urls : [];
  const raw = Number.isInteger(selectedTab) ? selectedTab : 0;
  const selectedIndex = list.length
    ? Math.min(Math.max(raw, 0), list.length - 1)
    : -1;
  return { selectedIndex };
}


function sanitizeDownloadName(name) {
  let clean = '';
  try { clean = libraryLib.sanitizeFileName(name); } catch (_) { clean = ''; }
  if (!clean) {
    clean = String(name || 'download').replace(/[\\/:*?"<>|]/g, '_').trim() || 'download';
  }
  return clean.slice(0, 180);
}

function uniquePath(dir, fileName) {
  let candidate = path.join(dir, fileName);
  const ext = path.extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, base + ' (' + counter + ')' + ext);
    counter += 1;
  }
  return candidate;
}

class BrowserManager {
  constructor(options) {
    this.store = options.store;
    this.sync = options.sync;
    this.getEmail = options.getEmail;
    this.downloadsDir = options.downloadsDir;
    this.preloadPath = options.preloadPath;
    this.chromeHtmlPath = options.chromeHtmlPath;
    this.iconPath = options.iconPath || undefined;
    this.onSyncStatus = options.onSyncStatus || (() => {});
    // Fired whenever the set of open/closing profile windows changes so the
    // portal list can update its status column in real time (including when
    // the user closes a browsing window directly with its X button).
    this.onWindowsChanged = options.onWindowsChanged || (() => {});
    this.windows = new Map(); // profileId -> ctx
  }

  notifyWindowsChanged() {
    try { this.onWindowsChanged(); } catch (_) {}
  }

  isOpen(profileId) {
    return this.windows.has(profileId);
  }

  isClosing(profileId) {
    const ctx = this.windows.get(profileId);
    return Boolean(ctx && ctx.closing);
  }

  /**
   * Waits out a previous window for this profile that is still opening or
   * closing, so a reopen can never create a second window beside it (or
   * resurrect the closing one). Returns true when a live window remains.
   */
  async waitForExistingWindow(profileId) {
    for (;;) {
      const ctx = this.windows.get(profileId);
      if (!ctx) return false;
      if (ctx.closing) {
        // closeContextOnce removes the ctx from the map when it finishes.
        if (ctx.closePromise) await ctx.closePromise.catch(() => {});
        else if (this.windows.get(profileId) === ctx) this.windows.delete(profileId);
        continue;
      }
      if (ctx.opening) {
        await ctx.openSettled;
        continue;
      }
      return true;
    }
  }

  openIds() {
    return Array.from(this.windows.keys());
  }

  closingIds() {
    return Array.from(this.windows.values())
      .filter((ctx) => ctx.closing)
      .map((ctx) => ctx.profile.id);
  }

  contextForWebContents(webContentsId) {
    for (const ctx of this.windows.values()) {
      if (ctx.win && !ctx.win.isDestroyed() && ctx.win.webContents.id === webContentsId) return ctx;
    }
    return null;
  }

  focus(profileId) {
    const ctx = this.windows.get(profileId);
    if (ctx && ctx.win && !ctx.win.isDestroyed() && !ctx.closing) {
      if (ctx.win.isMinimized()) ctx.win.restore();
      if (!ctx.win.isVisible()) ctx.win.show();
      ctx.win.focus();
      return true;
    }
    return false;
  }

  async open(profile, env) {
    // A window for this profile may still be closing (state upload in
    // flight) or opening: wait for it instead of creating a second one.
    if (await this.waitForExistingWindow(profile.id)) {
      if (this.focus(profile.id)) return { alreadyOpen: true };
    }
    const email = this.getEmail();
    const ses = sessionPolicy.getProfileSession(profile.id, false);
    const privateSes = sessionPolicy.getProfileSession(profile.id, true, newId().slice(0, 8));
    const ctx = {
      profile,
      env,
      email,
      session: ses,
      privateSession: privateSes,
      // Captured SOCKS5 forwarders (authenticated SOCKS5 only, else null)
      // so cleanup closes exactly this window's, never a reopened one's.
      sessionForwarder: null,
      privateForwarder: null,
      win: null,
      tabs: new Map(),
      tabOrder: [],
      popups: new Set(),
      activeTabId: null,
      library: normalizeLibrary(this.store.getLibrary(email, profile.id)),
      downloads: new Map(),
      chromeHeight: CHROME_DEFAULT_HEIGHT,
      contentHidden: false,
      closing: false,
      opening: true,
      cancelled: false,
      stateDownloadFailed: false,
      openSettled: null,
      _settleOpen: null,
      libraryTimer: null,
      cloudLibraryTimer: null,
      preserveRestoreTabs: false,
      privateResetPromise: null,
      toast: '',
      htmlFullscreen: false,
      metricsTimer: null,
      metricsKey: '',
      closedTabs: [],
      pushTimer: null,
    };
    ctx.openSettled = new Promise((resolve) => { ctx._settleOpen = resolve; });
    const settleOpening = () => {
      ctx.opening = false;
      if (ctx._settleOpen) ctx._settleOpen();
    };
    ctx._settleOpening = settleOpening;
    const permissionState = {
      permissions: this.store.getPermissions(email, profile.id),
      savePermission: (origin, permission, allowed) =>
        this.store.setPermission(email, profile.id, origin, permission, allowed),
      getParentWindow: () => (ctx.win && !ctx.win.isDestroyed() ? ctx.win : null),
      onDownload: (event, item, webContents) => this.handleDownload(ctx, item, webContents),
    };
    // Private tabs never read or write the profile's saved permissions:
    // decisions are discarded outright, not remembered anywhere.
    const privatePermissionState = Object.assign({}, permissionState, {
      permissions: discardPermissions(),
      savePermission: () => {},
    });
    // Register before any await: logout/quit/delete/close-all must see (and
    // be able to cancel) this open even while the session is being
    // configured or cloud state is downloading — otherwise a window could
    // appear after logout/quit already finished.
    this.windows.set(profile.id, ctx);
    this.notifyWindowsChanged();
    try {
      await withTimeout(sessionPolicy.configureSession(Object.assign({
        session: ses, profile, env,
      }, permissionState)), CONFIGURE_SESSION_TIMEOUT_MS,
      'انتهت مهلة تجهيز جلسة الملف؛ لم يُفتح الملف. حاول مجددًا.');
      ctx.sessionForwarder = sessionPolicy.getSessionForwarder(ses);
      await withTimeout(sessionPolicy.configureSession(Object.assign({
        session: privateSes, profile, env,
      }, privatePermissionState)), CONFIGURE_SESSION_TIMEOUT_MS,
      'انتهت مهلة تجهيز جلسة الملف الخاصة؛ لم يُفتح الملف. حاول مجددًا.');
      ctx.privateForwarder = sessionPolicy.getSessionForwarder(privateSes);
    } catch (error) {
      // No window will open: neither session may keep a live forwarder.
      await this.releaseForwarders(ctx);
      if (this.windows.get(profile.id) === ctx) this.windows.delete(profile.id);
      this.notifyWindowsChanged();
      settleOpening();
      throw error;
    }
    if (ctx.cancelled) {
      await this.releaseForwarders(ctx);
      if (this.windows.get(profile.id) === ctx) this.windows.delete(profile.id);
      this.notifyWindowsChanged();
      settleOpening();
      throw new Error('أُلغي فتح الملف.');
    }

    // Import newer cloud state BEFORE any tab loads, with a hard deadline.
    // A slow/unreachable sync server must not hang or block the local
    // profile: on failure/timeout the profile still opens with its local
    // partition, the user is warned, and the close-time upload is skipped
    // (ctx.stateDownloadFailed) so a possibly-newer cloud state is never
    // overwritten by this stale local copy.
    try {
      const result = await withTimeout(
        this.sync.downloadStateIfNewer(profile, ses, {
          deadlineAt: Date.now() + STATE_DOWNLOAD_TIMEOUT_MS,
        }),
        STATE_DOWNLOAD_TIMEOUT_MS,
        'انتهت مهلة تنزيل حالة الملف من السحابة.');
      if (result.downloaded) {
        ctx.library = normalizeLibrary(this.store.getLibrary(email, profile.id));
        ctx.toast = 'استُعيدت كوكيز ومكتبة هذا الملف من السحابة.';
      }
    } catch (error) {
      ctx.stateDownloadFailed = true;
      ctx.toast = 'تعذّرت استعادة حالة السحابة الآن؛ فُتح الملف ببياناته المحلية ولن يُرفع فوق نسخة السحابة عند الإغلاق.';
    }
    if (ctx.cancelled) {
      await this.releaseForwarders(ctx);
      if (this.windows.get(profile.id) === ctx) this.windows.delete(profile.id);
      this.notifyWindowsChanged();
      settleOpening();
      throw new Error('أُلغي فتح الملف.');
    }

    // Open at a size that fits both the claimed screen and the real
    // display, like AdsPower: a 1920x1080 fingerprint opens near that
    // size (capped by the work area), a laptop fingerprint opens smaller.
    // The window stays freely resizable/maximizable afterwards and the
    // page viewport follows it (layout()).
    let initialWidth = 1280;
    let initialHeight = 860;
    try {
      const identity = sessionPolicy.deviceIdentity(env, true);
      const workArea = screen.getPrimaryDisplay().workAreaSize;
      if (identity && identity.kind === 'desktop') {
        initialWidth = Math.max(1024, Math.min(identity.width, workArea.width));
        initialHeight = Math.max(640, Math.min(identity.height, workArea.height));
      } else {
        initialWidth = Math.max(1024, Math.min(1440, workArea.width));
        initialHeight = Math.max(640, Math.min(920, workArea.height));
      }
    } catch (_) { /* defaults above */ }
    // The user's own last size for this profile wins over the preset fit.
    const savedWindow = this.store && this.store.settings &&
      this.store.settings.profileWindows &&
      this.store.settings.profileWindows[profile.id];
    if (savedWindow && Number(savedWindow.width) >= 760 && Number(savedWindow.height) >= 520) {
      initialWidth = Math.min(3840, Number(savedWindow.width));
      initialHeight = Math.min(2160, Number(savedWindow.height));
    }
    const win = new BrowserWindow({
      width: initialWidth,
      height: initialHeight,
      minWidth: 760,
      minHeight: 520,
      show: false,
      autoHideMenuBar: true,
      title: profile.name + ' — privA',
      icon: this.iconPath,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#14171c' : '#f5f6f8',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: !isPackagedBuild(),
      },
    });
    ctx.win = win;
    win.setMenuBarVisibility(false);
    if (isPackagedBuild()) {
      win.webContents.on('devtools-opened', () => {
        try { win.webContents.closeDevTools(); } catch (_) {}
      });
    }
    win.on('resize', () => this.layout(ctx));
    win.on('maximize', () => this.layout(ctx));
    win.on('unmaximize', () => this.layout(ctx));
    win.on('restore', () => this.layout(ctx));
    win.on('enter-full-screen', () => this.layout(ctx));
    win.on('leave-full-screen', () => this.layout(ctx));
    win.on('close', (event) => {
      if (ctx.closing) return;
      event.preventDefault();
      this.closeContext(ctx).catch(() => {});
    });
    win.on('closed', () => {
      // Backstop: however the window died, its forwarders die with it.
      // Identity-guarded, so it cannot kill a reopened window's forwarder.
      this.releaseForwarders(ctx).catch(() => {});
      if (this.windows.get(profile.id) === ctx) {
        this.windows.delete(profile.id);
        this.notifyWindowsChanged();
      }
    });
    this.notifyWindowsChanged();
    try {
      await withTimeout(win.loadFile(this.chromeHtmlPath, { query: { profileId: profile.id } }),
        CHROME_LOAD_TIMEOUT_MS, 'انتهت مهلة تحميل واجهة نافذة الملف؛ لم يُفتح الملف. حاول مجددًا.');
      if (ctx.cancelled) throw new Error('أُلغي فتح الملف.');

      const restored = (ctx.library.restoreTabs === false ? [] : (ctx.library.tabs || []))
        .map((tab) => ({
          url: stripUrlCredentials(
            String((isObject(tab) ? tab.url : tab) || '').slice(0, MAX_URL_LENGTH)),
          pinned: Boolean(isObject(tab) && tab.pinned),
        }))
        .filter((tab) => isSafeWebUrl(tab.url))
        .slice(0, MAX_TABS);
      if (restored.length) {
        const { selectedIndex } = planTabRestore(
          restored.map((tab) => tab.url), ctx.library.selectedTab);
        for (let i = 0; i < restored.length; i += 1) {
          await withTimeout(this.createTab(ctx, {
            url: restored[i].url,
            pinned: restored[i].pinned,
            lazy: i !== selectedIndex,
            select: i === selectedIndex,
          }), CREATE_TAB_TIMEOUT_MS, 'انتهت مهلة إنشاء تبويب الملف؛ لم يُفتح الملف. حاول مجددًا.');
        }
      } else {
        await withTimeout(this.createTab(ctx, { url: '', select: true }),
          CREATE_TAB_TIMEOUT_MS, 'انتهت مهلة إنشاء تبويب الملف؛ لم يُفتح الملف. حاول مجددًا.');
      }
    } catch (error) {
      // Never leave a half-open window registered as "open": it would block
      // reopening (focus would resurrect a broken window) and lie in the list.
      ctx.closing = true;
      for (const tab of ctx.tabs.values()) {
        try { tab.view.webContents.close(); } catch (_) {}
      }
      ctx.tabs.clear();
      await this.releaseForwarders(ctx);
      if (this.windows.get(profile.id) === ctx) this.windows.delete(profile.id);
      if (!win.isDestroyed()) win.destroy();
      this.notifyWindowsChanged();
      settleOpening();
      throw error;
    }
    if (ctx.cancelled) {
      ctx.closing = true;
      for (const tab of ctx.tabs.values()) {
        try { tab.view.webContents.close(); } catch (_) {}
      }
      ctx.tabs.clear();
      await this.releaseForwarders(ctx);
      if (this.windows.get(profile.id) === ctx) this.windows.delete(profile.id);
      if (!win.isDestroyed()) win.destroy();
      this.notifyWindowsChanged();
      settleOpening();
      throw new Error('أُلغي فتح الملف.');
    }
    this.layout(ctx);
    this.pushState(ctx);
    if (savedWindow && savedWindow.maximized) win.maximize();
    win.show();
    win.focus();
    let boundsTimer = null;
    const saveBounds = () => {
      if (boundsTimer) clearTimeout(boundsTimer);
      boundsTimer = setTimeout(() => {
        if (win.isDestroyed() || !this.store || !this.store.saveSettings) return;
        const bounds = win.getNormalBounds();
        const profileWindows = Object.assign(
          {}, this.store.settings.profileWindows || {});
        profileWindows[profile.id] = {
          width: bounds.width,
          height: bounds.height,
          maximized: win.isMaximized(),
        };
        this.store.saveSettings({ profileWindows });
      }, 500);
    };
    win.on('resize', saveBounds);
    win.on('maximize', saveBounds);
    win.on('unmaximize', saveBounds);
    this.notifyWindowsChanged();
    settleOpening();
    return { alreadyOpen: false };
  }

  /** Closes exactly this context's captured session forwarders. */
  async releaseForwarders(ctx) {
    // Only the captured forwarders: a null capture means this window never
    // owned one (direct/HTTP/unauthenticated SOCKS5, or setup failed before
    // capture and configureSession already cleaned up after itself).
    if (ctx.sessionForwarder) {
      await sessionPolicy.releaseSessionProxy(ctx.session, ctx.sessionForwarder).catch(() => {});
      ctx.sessionForwarder = null;
    }
    if (ctx.privateForwarder) {
      await sessionPolicy.releaseSessionProxy(ctx.privateSession, ctx.privateForwarder).catch(() => {});
      ctx.privateForwarder = null;
    }
  }

  closeContext(ctx) {
    // Concurrent close requests (list button, window X, logout, delete)
    // share one close+sync instead of racing each other.
    if (ctx.closePromise) return ctx.closePromise;
    ctx.closePromise = this.closeContextOnce(ctx);
    return ctx.closePromise;
  }

  async closeContextOnce(ctx) {
    ctx.closing = true;
    this.notifyWindowsChanged();
    // Freeze instantly: hide the window and tell the chrome it is closing
    // so no click/keystroke can race the state upload and silently vanish.
    // action() also rejects everything while ctx.closing.
    if (ctx.win && !ctx.win.isDestroyed()) {
      try { ctx.win.hide(); } catch (_) {}
      this.pushState(ctx);
    }
    if (ctx.opening) {
      // Closed while still opening (window X / bulk close / logout): cancel
      // the open, wait for it to settle (its own cleanup removes the
      // half-open window), then finish idempotently. No state upload: the
      // profile never browsed in this window.
      ctx.cancelled = true;
      await ctx.openSettled;
      for (const tab of ctx.tabs.values()) {
        try { tab.view.webContents.close(); } catch (_) {}
      }
      ctx.tabs.clear();
      await this.releaseForwarders(ctx);
      if (this.windows.get(ctx.profile.id) === ctx) this.windows.delete(ctx.profile.id);
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.destroy();
      this.notifyWindowsChanged();
      return;
    }
    if (ctx.libraryTimer) clearTimeout(ctx.libraryTimer);
    if (ctx.cloudLibraryTimer) clearTimeout(ctx.cloudLibraryTimer);
    // Closing via the last tab keeps the restore list (same as the window
    // X); only a close with tabs still open re-saves the open set.
    if (!ctx.preserveRestoreTabs) this.saveOpenTabs(ctx);
    this.persistLibrary(ctx, true);
    let cancelledDownloads = 0;
    for (const record of ctx.downloads.values()) {
      if (record.state === 'progressing' && record._item) {
        cancelledDownloads += 1;
        record.deleted = true;
        try { record._item.cancel(); } catch (_) {}
      }
    }
    let message = '';
    if (ctx.stateDownloadFailed) {
      // Cloud state could not be restored at open; uploading this stale
      // local copy could overwrite a newer state from another device.
      message = 'حُفظ «' + ctx.profile.name + '» محليًا؛ لم يُرفع إلى السحابة لأن استعادة حالتها تعذّرت عند الفتح.';
      this.store.saveSyncMeta(ctx.email, ctx.profile.id, { lastError: message });
    }
    try {
      const result = ctx.stateDownloadFailed
        ? { uploaded: false, reason: 'state-download-failed' }
        : await Promise.race([
        this.sync.uploadState(ctx.profile, ctx.session, ctx.library),
          new Promise((resolve) => setTimeout(() => resolve({ uploaded: false, reason: 'timeout' }), 20000)),
        ]);
      if (result.uploaded) message = 'زومنت كوكيز ومكتبة «' + ctx.profile.name + '» إلى السحابة.';
      else if (result.reason === 'timeout') message = 'حُفظ «' + ctx.profile.name + '» محليًا؛ تأخر الرفع السحابي وسيُعاد عند المزامنة التالية.';
    } catch (error) {
      message = 'حُفظ «' + ctx.profile.name + '» محليًا؛ تعذّر الرفع السحابي (' +
        arabicError(error, 'تحقق من الاتصال') + ').';
      this.store.saveSyncMeta(ctx.email, ctx.profile.id, { lastError: message });
    }
    for (const popup of ctx.popups) {
      try { if (!popup.isDestroyed()) popup.destroy(); } catch (_) {}
    }
    ctx.popups.clear();
    for (const tab of ctx.tabs.values()) {
      try { tab.view.webContents.close(); } catch (_) {}
    }
    ctx.tabs.clear();
    // Tabs are gone and state sync already ran: close this window's SOCKS5
    // forwarders so no authenticated upstream stays reachable on loopback
    // and no ephemeral port leaks across reopen/proxy changes.
    await this.releaseForwarders(ctx);
    if (ctx.libraryTimer) clearTimeout(ctx.libraryTimer);
    if (ctx.cloudLibraryTimer) clearTimeout(ctx.cloudLibraryTimer);
    if (this.windows.get(ctx.profile.id) === ctx) this.windows.delete(ctx.profile.id);
    if (ctx.win && !ctx.win.isDestroyed()) ctx.win.destroy();
    // Always refresh the portal list, even when there is no sync message —
    // otherwise a window closed via its X button stays "مفتوح" in the list.
    this.notifyWindowsChanged();
    if (cancelledDownloads) {
      message = (message ? message + ' ' : '') +
        'أُلغي ' + cancelledDownloads + ' تنزيل كان جاريًا عند الإغلاق.';
    }
    if (message) this.onSyncStatus(message);
  }

  async closeAll() {
    const contexts = Array.from(this.windows.values());
    await Promise.all(contexts.map((ctx) => this.closeContext(ctx).catch(() => {})));
  }

  async closeProfile(profileId) {
    const ctx = this.windows.get(profileId);
    if (!ctx) return false;
    await this.closeContext(ctx);
    return true;
  }

  /** Bounds of one tab's view inside the window content area. */
  tabBounds(ctx, tab) {
    const bounds = ctx.win.getContentBounds();
    const chrome = ctx.htmlFullscreen ? 0 : ctx.chromeHeight;
    const availWidth = Math.max(0, bounds.width);
    const availHeight = Math.max(0, bounds.height - chrome);
    if (!tab.desktopMode && !ctx.htmlFullscreen) {
      // Mobile mode: a real phone-sized view centred in the window, so
      // the page lays out and scrolls at phone size instead of being
      // stretched/squeezed across a desktop window.
      let phoneWidth = 412;
      let phoneHeight = 915;
      try {
        const identity = sessionPolicy.deviceIdentity(ctx.env, false);
        if (identity && identity.kind === 'mobile') {
          phoneWidth = identity.width;
          phoneHeight = identity.height;
        }
      } catch (_) { /* defaults above */ }
      const width = Math.min(availWidth, phoneWidth);
      const height = Math.min(availHeight, phoneHeight);
      return {
        x: Math.round((availWidth - width) / 2),
        y: chrome,
        width,
        height,
      };
    }
    return { x: 0, y: chrome, width: availWidth, height: availHeight };
  }

  layout(ctx) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    for (const tab of ctx.tabs.values()) {
      const active = tab.id === ctx.activeTabId;
      tab.view.setVisible(active && !ctx.contentHidden && !tab.error && !tab.newTabPage);
      tab.view.setBounds(this.tabBounds(ctx, tab));
    }
    this.scheduleMetrics(ctx);
  }

  /**
   * Keeps every tab's CDP viewport equal to its on-screen view size.
   * Debounced so a drag-resize sends one metrics update at the end (plus
   * the bounds themselves already resize the compositor surface live).
   * A failure here never breaks browsing silently: it is surfaced once.
   */
  scheduleMetrics(ctx) {
    if (!ctx.win || ctx.win.isDestroyed() || ctx.closing) return;
    const active = ctx.tabs.get(ctx.activeTabId);
    if (!active) return;
    const bounds = this.tabBounds(ctx, active);
    const key = bounds.width + 'x' + bounds.height + ':' + active.desktopMode;
    if (key === ctx.metricsKey) return;
    if (ctx.metricsTimer) clearTimeout(ctx.metricsTimer);
    ctx.metricsTimer = setTimeout(() => {
      ctx.metricsTimer = null;
      ctx.metricsKey = key;
      for (const tab of ctx.tabs.values()) {
        // A tab still being prepared has no debugger yet; its protection
        // setup applies the metrics itself, so this is not a failure.
        const dbg = tab.view.webContents.debugger;
        if (dbg && !dbg.isAttached()) continue;
        const tabBounds = this.tabBounds(ctx, tab);
        sessionPolicy.applyDeviceMetrics(
          tab.view.webContents, ctx.env, tab.desktopMode, undefined,
          { width: tabBounds.width, height: tabBounds.height },
        ).catch(() => {
          if (!ctx.metricsWarned) {
            ctx.metricsWarned = true;
            ctx.toast = 'تعذّر تحديث أبعاد عرض الصفحة مع حجم النافذة؛ أعد فتح الملف إن بدا العرض غير سليم.';
            this.pushState(ctx);
          }
        });
      }
    }, 90);
  }

  async createTab(ctx, options) {
    const opts = options || {};
    if (ctx.cancelled || (ctx.closing && !ctx.opening)) {
      throw new Error('جارٍ إغلاق نافذة هذا الملف؛ لم يُفتح تبويب جديد.');
    }
    if (opts.privateMode && ctx.privateResetPromise) {
      // A previous private session is still being wiped after its last
      // tab closed; the new private tab must start from the clean state.
      await ctx.privateResetPromise.catch(() => {});
    }
    if (ctx.tabs.size >= MAX_TABS) {
      ctx.toast = 'وصلت إلى الحد الأقصى للتبويبات (' + MAX_TABS + ').';
      this.pushState(ctx);
      return null;
    }
    const privateMode = Boolean(opts.privateMode);
    const view = new WebContentsView({
      // Match the chrome theme so tab switches/resizes never flash white
      // over a dark UI (or black over a light one).
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#191d24' : '#ffffff',
      webPreferences: {
        session: privateMode ? ctx.privateSession : ctx.session,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        devTools: !isPackagedBuild(),
      },
    });
    const tab = {
      id: newId(),
      view,
      privateMode,
      title: privateMode ? 'تبويب خاص' : 'تبويب جديد',
      url: '',
      pendingUrl: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
      newTabPage: false,
      desktopMode: opts.desktopMode !== undefined
        ? Boolean(opts.desktopMode)
        : ctx.library.desktopMode !== false,
      loginAttempts: 0,
      findText: '',
      pinned: Boolean(opts.pinned),
      favicon: '',
      zoomLevel: 0,
    };
    ctx.tabs.set(tab.id, tab);
    if (tab.pinned) {
      const pinnedCount = ctx.tabOrder
        .filter((id) => ctx.tabs.get(id) && ctx.tabs.get(id).pinned).length;
      ctx.tabOrder.splice(pinnedCount, 0, tab.id);
    } else {
      ctx.tabOrder.push(tab.id);
    }
    ctx.win.contentView.addChildView(view);
    this.wireTab(ctx, tab);

    const url = stripUrlCredentials(String(opts.url || '').slice(0, MAX_URL_LENGTH));
    try {
      const bounds = this.tabBounds(ctx, tab);
      view.setBounds(bounds);
      await sessionPolicy.attachInjection(view.webContents, ctx.env, {
        desktopMode: tab.desktopMode,
        androidUserAgent: androidUserAgent(),
        viewport: { width: bounds.width, height: bounds.height },
      });
      // The window may have been resized while this tab was being prepared.
      ctx.metricsKey = null;
    } catch (error) {
      ctx.tabs.delete(tab.id);
      ctx.tabOrder = ctx.tabOrder.filter((id) => id !== tab.id);
      try { ctx.win.contentView.removeChildView(view); } catch (_) {}
      try { view.webContents.close(); } catch (_) {}
      throw error;
    }
    if (ctx.cancelled || ctx.closing) {
      ctx.tabs.delete(tab.id);
      ctx.tabOrder = ctx.tabOrder.filter((id) => id !== tab.id);
      try { ctx.win.contentView.removeChildView(view); } catch (_) {}
      try { view.webContents.close(); } catch (_) {}
      throw new Error('أُلغي فتح الملف.');
    }
    if (opts.select !== false) ctx.activeTabId = tab.id;
    if (url && opts.lazy) {
      tab.pendingUrl = url;
      tab.url = url;
      tab.title = hostOf(url) || tab.title;
    } else if (url) {
      this.navigateTab(ctx, tab, url);
    } else {
      tab.newTabPage = true;
      tab.url = '';
      view.webContents.loadURL('about:blank').catch(() => {});
    }
    this.layout(ctx);
    this.pushState(ctx);
    this.saveOpenTabs(ctx);
    if (opts.select !== false && tab.newTabPage && ctx.win && !ctx.win.isDestroyed()) {
      // A fresh blank tab is ready to type in: focus the address bar.
      const win = ctx.win;
      setTimeout(() => {
        if (!win.isDestroyed()) win.webContents.send('browser:shortcut', 'focus-address');
      }, 60);
    }
    return tab;
  }

  wireTab(ctx, tab) {
    const wc = tab.view.webContents;
    if (isPackagedBuild()) {
      wc.on('devtools-opened', () => {
        try { wc.closeDevTools(); } catch (_) {}
      });
    }
    wc.setWindowOpenHandler(({ url, disposition, features }) => {
      if (isSafeWebUrl(url)) {
        if (isAuthPopupRequest(url, disposition, features) && ctx.popups.size < 4) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 540,
              height: 680,
              minWidth: 380,
              minHeight: 460,
              autoHideMenuBar: true,
              icon: this.iconPath,
              title: ctx.profile.name + ' — privA',
              backgroundColor: nativeTheme.shouldUseDarkColors ? '#191d24' : '#ffffff',
              webPreferences: {
                session: tab.privateMode ? ctx.privateSession : ctx.session,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true,
                allowRunningInsecureContent: false,
                devTools: !isPackagedBuild(),
              },
            },
          };
        }
        this.createTab(ctx, {
          url: stripUrlCredentials(url), privateMode: tab.privateMode,
        }).catch(() => {});
      } else if (/^(mailto|tel):/i.test(url)) {
        this.confirmExternal(ctx, url);
      }
      return { action: 'deny' };
    });
    wc.on('did-create-window', (popupWin) => {
      ctx.popups.add(popupWin);
      popupWin.setMenuBarVisibility(false);
      popupWin.on('closed', () => { ctx.popups.delete(popupWin); });
      const pwc = popupWin.webContents;
      if (isPackagedBuild()) {
        pwc.on('devtools-opened', () => {
          try { pwc.closeDevTools(); } catch (_) {}
        });
      }
      pwc.setWindowOpenHandler(({ url }) => {
        if (isSafeWebUrl(url)) {
          this.createTab(ctx, {
            url: stripUrlCredentials(url), privateMode: tab.privateMode,
          }).catch(() => {});
        }
        return { action: 'deny' };
      });
      pwc.on('will-navigate', (event, navUrl) => {
        if (!isSafeWebUrl(navUrl) && navUrl !== 'about:blank') event.preventDefault();
      });
      pwc.on('certificate-error', (event) => { event.preventDefault(); });
      pwc.on('login', (event, request, authInfo, callback) => {
        if (authInfo && authInfo.isProxy) {
          event.preventDefault();
          if (proxyLib.proxyAuthMatchesProfile(ctx.profile, authInfo)) {
            callback(ctx.profile.username || '', ctx.profile.password || '');
          } else {
            callback();
          }
        }
      });
      sessionPolicy.attachInjection(pwc, ctx.env, {
        desktopMode: tab.desktopMode,
        androidUserAgent: androidUserAgent(),
        viewport: { width: 540, height: 680 },
      }).catch(() => {
        try { if (!popupWin.isDestroyed()) popupWin.destroy(); } catch (_) {}
      });
    });
    const guardNavigation = (event, url) => {
      if (isSafeWebUrl(url) || url === 'about:blank') return;
      event.preventDefault();
      if (/^(mailto|tel):/i.test(url)) this.confirmExternal(ctx, url);
      else {
        tab.error = {
          title: 'لم يُفتح الرابط',
          message: 'نوع الرابط غير مدعوم أو غير آمن (' +
            str(stripUrlCredentials(url).replace(/\/\/[^/\s@]+@/, '//'), 80) + ').',
          url: tab.url,
        };
        this.layout(ctx);
        this.pushState(ctx);
      }
    };
    wc.on('will-navigate', guardNavigation);
    wc.on('will-redirect', (event, url) => {
      if (!isSafeWebUrl(url) && url !== 'about:blank') event.preventDefault();
    });
    wc.on('login', (event, request, authInfo, callback) => {
      // Proxy credentials go only to this profile's own proxy (HTTP proxy
      // auth; authenticated SOCKS5 goes through the local forwarder, which
      // never challenges Chromium). A proxy challenge from anything else —
      // including the loopback forwarder address — is refused, never answered.
      if (authInfo && authInfo.isProxy && !proxyLib.proxyAuthMatchesProfile(ctx.profile, authInfo)) {
        event.preventDefault();
        callback();
        tab.error = {
          title: 'رفضنا طلب مصادقة بروكسي غير متوقع',
          message: 'طلبت جهة غير بروكسي هذا الملف بيانات دخول؛ لم تُرسل أي بيانات.',
          url: tab.url,
        };
        this.layout(ctx);
        this.pushState(ctx);
      } else if (authInfo && authInfo.isProxy) {
        if (tab.loginAttempts < 2) {
          tab.loginAttempts += 1;
          event.preventDefault();
          callback(ctx.profile.username || '', ctx.profile.password || '');
        } else {
          event.preventDefault();
          callback();
          tab.error = {
            title: 'رفض البروكسي بيانات الدخول',
            message: 'تحقق من اسم مستخدم وكلمة مرور البروكسي في إعدادات الملف.',
            url: tab.url,
          };
          this.layout(ctx);
          this.pushState(ctx);
        }
      }
      // Site HTTP auth: let Chromium show its native prompt.
    });
    wc.on('certificate-error', (event, url, error, certificate, callback, isMainFrame) => {
      // A bad certificate on an embedded request is blocked by Chromium's
      // default; it must not replace the whole page with an error screen.
      if (isMainFrame === false) return;
      event.preventDefault();
      tab.loading = false;
      tab.error = {
        title: 'شهادة أمان غير صالحة',
        message: 'أوقفنا فتح «' + (hostOf(url) || stripUrlCredentials(url)) +
          '» لأن شهادته غير موثوقة (' + str(error, 80) +
          '). لا يوجد تجاوز لهذا التحذير في ملفات الحماية.',
        url: stripUrlCredentials(url),
      };
      this.layout(ctx);
      this.pushState(ctx);
    });
    wc.on('did-start-loading', () => {
      tab.loading = true;
      tab.loginAttempts = 0;
      this.pushState(ctx);
    });
    wc.on('did-stop-loading', () => {
      tab.loading = false;
      this.updateNavState(ctx, tab);
      this.pushState(ctx);
    });
    const onNavigate = (event, url) => {
      if (url === 'about:blank') {
        // Home / new-tab: the address bar must not keep showing the
        // previous page's URL.
        tab.url = '';
        tab.pendingUrl = '';
      } else if (url) {
        tab.url = stripUrlCredentials(url);
        tab.newTabPage = false;
        if (!tab.privateMode && isSafeWebUrl(tab.url)) {
          this.recordHistory(ctx, tab.url, tab.title);
        }
      }
      this.applyOriginZoom(ctx, tab);
      this.updateNavState(ctx, tab);
      this.layout(ctx);
      this.pushState(ctx);
      this.saveOpenTabs(ctx);
    };
    wc.on('did-navigate', onNavigate);
    wc.on('did-navigate-in-page', onNavigate);
    wc.on('page-title-updated', (event, title) => {
      tab.title = str(title, 300) || tab.title;
      if (!tab.privateMode && tab.url) this.recordHistory(ctx, tab.url, tab.title);
      this.pushState(ctx);
    });
    wc.on('page-favicon-updated', (event, favicons) => {
      const candidate = (favicons || []).find((url) => isSafeWebUrl(url));
      if (candidate) this.loadFavicon(ctx, tab, candidate);
    });
    wc.on('media-started-playing', () => { tab.audible = true; this.pushState(ctx); });
    wc.on('media-paused', () => { tab.audible = false; this.pushState(ctx); });
    wc.on('enter-html-full-screen', () => {
      ctx.htmlFullscreen = true;
      this.layout(ctx);
    });
    wc.on('leave-html-full-screen', () => {
      ctx.htmlFullscreen = false;
      this.layout(ctx);
    });
    wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // -3 = aborted by user/navigation
      tab.loading = false;
      tab.error = {
        title: 'تعذّر فتح الصفحة',
        message: this.loadErrorMessage(errorCode, errorDescription, validatedURL),
        // Retry must reload the URL that actually failed, not whatever
        // page the tab was on before.
        url: stripUrlCredentials(validatedURL || tab.url || ''),
        code: errorCode,
      };
      this.layout(ctx);
      this.pushState(ctx);
    });
    wc.on('found-in-page', (event, result) => {
      // A background tab's result must never paint the active tab's counter.
      if (tab.id !== ctx.activeTabId) {
        tab.findResult = null;
        return;
      }
      tab.findResult = { active: result.activeMatchOrdinal, total: result.matches };
      this.pushState(ctx);
    });
    wc.on('context-menu', (event, params) => this.showContextMenu(ctx, tab, params));
    wc.on('before-input-event', (event, input) => {
      if (this.handleShortcut(ctx, tab, input)) event.preventDefault();
    });
    wc.on('render-process-gone', () => {
      tab.loading = false;
      tab.error = {
        title: 'توقفت صفحة التبويب',
        message: 'انهارت عملية عرض هذه الصفحة. أعد تحميلها؛ بقية التبويبات والملف لم تتأثر.',
        url: tab.url,
      };
      this.layout(ctx);
      this.pushState(ctx);
    });
  }

  loadErrorMessage(errorCode, description, url) {
    const host = hostOf(url) || 'الموقع';
    const known = {
      '-2': 'فشل الاتصال عبر البروكسي أو الشبكة.',
      '-6': 'الملف أو الصفحة غير موجودة.',
      '-7': 'انتهت مهلة الاتصال.',
      '-21': 'تغيّرت الشبكة أثناء التحميل.',
      '-100': 'أُغلق الاتصال قبل اكتمال الرد.',
      '-101': 'قطع الخادم أو البروكسي الاتصال.',
      '-102': 'رفض الخادم أو البروكسي الاتصال.',
      '-105': 'تعذّر حل اسم النطاق عبر البروكسي (DNS).',
      '-106': 'لا يوجد اتصال بالإنترنت عبر هذا المسار.',
      '-118': 'انتهت مهلة الاتصال بالخادم.',
      '-200': 'شهادة الأمان غير صالحة.',
      '-201': 'شهادة الأمان غير موثوقة.',
      '-202': 'شهادة الأمان منتهية أو لم تبدأ بعد.',
    };
    return (known[String(errorCode)] || 'حدث خطأ أثناء التحميل.') +
      ' (' + host + ' · ' + str(description, 80) + ' ' + errorCode + ')';
  }

  updateNavState(ctx, tab) {
    try {
      tab.canGoBack = tab.view.webContents.navigationHistory.canGoBack();
      tab.canGoForward = tab.view.webContents.navigationHistory.canGoForward();
    } catch (_) {
      try {
        tab.canGoBack = tab.view.webContents.canGoBack();
        tab.canGoForward = tab.view.webContents.canGoForward();
      } catch (_) {}
    }
  }

  navigateTab(ctx, tab, input) {
    if (ctx.closing && !ctx.opening) return;
    const decision = resolveAddressInput(input, ctx.library.searchEngine || 'google');
    this.clearFind(ctx, tab);
    if (decision.kind === 'blank') {
      tab.newTabPage = true;
      tab.error = null;
      tab.url = '';
      tab.pendingUrl = '';
      tab.title = tab.privateMode ? 'تبويب خاص' : 'تبويب جديد';
      try { tab.view.webContents.loadURL('about:blank').catch(() => {}); } catch (_) {}
      this.layout(ctx);
      this.pushState(ctx);
      this.saveOpenTabs(ctx);
      return;
    }
    if (decision.kind === 'error') {
      // Invalid addresses surface as an error page, never a silent search
      // or a no-op. The previous page stays loaded behind the overlay.
      tab.error = {
        title: 'عنوان غير صالح',
        message: decision.message,
        url: '',
      };
      this.layout(ctx);
      this.pushState(ctx);
      return;
    }
    if (decision.strippedCredentials) {
      ctx.toast = 'أزلنا بيانات الدخول من الرابط قبل فتحه؛ لن تُحفظ في السجل أو العنوان.';
    }
    tab.error = null;
    tab.newTabPage = false;
    tab.url = decision.url;
    tab.pendingUrl = '';
    tab.view.webContents.loadURL(decision.url).catch(() => {});
    this.layout(ctx);
    this.pushState(ctx);
  }

  /** Clears find highlight/counter for a tab (switch, navigate, close). */
  clearFind(ctx, tab) {
    if (!tab) return;
    tab.findResult = null;
    tab.findText = '';
    try { tab.view.webContents.stopFindInPage('clearSelection'); } catch (_) {}
  }

  async confirmExternal(ctx, url) {
    const result = await dialog.showMessageBox(ctx.win, {
      type: 'question',
      title: 'فتح تطبيق خارجي؟',
      message: 'سيُفتح هذا الرابط خارج privA ودون حماية البروكسي:',
      detail: str(url, 300),
      buttons: ['فتح خارجيًا', 'إلغاء'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (result.response === 0) shell.openExternal(url).catch(() => {});
  }

  handleDownload(ctx, item, webContents) {
    const tab = Array.from(ctx.tabs.values()).find((t) => t.view.webContents === webContents);
    const privateMode = Boolean(tab && tab.privateMode);
    const dir = path.join(this.downloadsDir, sanitizeDownloadName(ctx.profile.name));
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    const fileName = sanitizeDownloadName(item.getFilename());
    const savePath = uniquePath(dir, fileName);
    item.setSavePath(savePath);
    const record = {
      id: newId(),
      name: fileName,
      path: savePath,
      uri: savePath,
      url: stripUrlCredentials(String(item.getURL() || '').slice(0, MAX_URL_LENGTH)),
      mimeType: str(item.getMimeType ? item.getMimeType() : '', 120),
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      privateMode,
      startedAt: Date.now(),
      deleted: false,
      _item: item,
    };
    ctx.downloads.set(record.id, record);
    item.on('updated', (event, state) => {
      if (record.deleted) return;
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      this.pushState(ctx);
    });
    item.once('done', (event, state) => {
      record.receivedBytes = item.getReceivedBytes();
      record.state = state; // completed | cancelled | interrupted
      record.finishedAt = Date.now();
      record._item = null;
      // Deleted (or window closing) while in flight: the record must not
      // resurrect itself into the list/library when the item settles.
      if (record.deleted) return;
      if (!privateMode) {
        const saved = Object.assign({}, record);
        delete saved._item;
        delete saved.deleted;
        delete saved.privateMode;
        ctx.library.downloads = [saved]
          .concat(ctx.library.downloads || []).slice(0, 200);
        this.persistLibrary(ctx);
      }
      ctx.toast = state === 'completed'
        ? 'اكتمل تنزيل «' + fileName + '».'
        : state === 'cancelled'
          ? 'أُلغي تنزيل «' + fileName + '».'
          : 'لم يكتمل تنزيل «' + fileName + '».';
      this.pushState(ctx);
    });
    ctx.toast = 'بدأ تنزيل «' + fileName + '» إلى مجلد تنزيلات الملف.';
    this.pushState(ctx);
  }

  showContextMenu(ctx, tab, params) {
    const items = [];
    const link = stripUrlCredentials(String(params.linkURL || '').slice(0, MAX_URL_LENGTH));
    const src = stripUrlCredentials(String(params.srcURL || '').slice(0, MAX_URL_LENGTH));
    const selection = str(params.selectionText, 2000).trim();
    if (link && isSafeWebUrl(link)) {
      items.push(
        { label: 'فتح الرابط في تبويب جديد', click: () => this.createTab(ctx, { url: link, privateMode: tab.privateMode }).catch(() => {}) },
        { label: 'فتح الرابط في تبويب خاص', click: () => this.createTab(ctx, { url: link, privateMode: true }).catch(() => {}) },
        { label: 'نسخ عنوان الرابط', click: () => clipboard.writeText(link) },
        { label: 'تنزيل الرابط إلى مجلد تنزيلات الملف', click: () => this.downloadUrlToProfileFolder(ctx, tab, link) },
        { type: 'separator' },
      );
    }
    if (src && isSafeWebUrl(src) && params.mediaType === 'image') {
      items.push(
        { label: 'فتح الصورة في تبويب جديد', click: () => this.createTab(ctx, { url: src, privateMode: tab.privateMode }).catch(() => {}) },
        { label: 'نسخ عنوان الصورة', click: () => clipboard.writeText(src) },
        { label: 'تنزيل الصورة إلى مجلد تنزيلات الملف', click: () => this.downloadUrlToProfileFolder(ctx, tab, src) },
        { type: 'separator' },
      );
    }
    if (selection) {
      items.push(
        { label: 'بحث عن النص المحدد', click: () => this.createTab(ctx, { url: searchUrl(selection, ctx.library.searchEngine), privateMode: tab.privateMode }).catch(() => {}) },
        { label: 'نسخ', role: 'copy' },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push(
        { label: 'قص', role: 'cut' },
        { label: 'نسخ', role: 'copy' },
        { label: 'لصق', role: 'paste' },
        { label: 'تحديد الكل', role: 'selectAll' },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'video') {
      items.push(
        { label: 'صورة داخل صورة', click: () => this.pictureInPicture(ctx, tab).catch((e) => { ctx.toast = e.message; this.pushState(ctx); }) },
        { type: 'separator' },
      );
    }
    items.push(
      { label: 'رجوع', enabled: tab.canGoBack, click: () => this.goBack(ctx, tab) },
      { label: 'تقدم', enabled: tab.canGoForward, click: () => this.goForward(ctx, tab) },
      { label: 'تحديث', click: () => tab.view.webContents.reload() },
      { type: 'separator' },
      { label: 'حفظ الصفحة… (Ctrl+S)', click: () => this.savePage(ctx, tab).catch(() => {}) },
      { label: 'حفظ PDF في تنزيلات الملف', click: () => this.savePagePdf(ctx, tab).catch(() => {}) },
      { label: 'طباعة… (Ctrl+P)', click: () => this.printTab(ctx, tab) },
      { type: 'separator' },
      {
        label: tab.privateMode ? 'تبويب خاص جديد' : 'تبويب جديد',
        click: () => this.createTab(ctx, { privateMode: tab.privateMode }).catch(() => {}),
      },
    );
    Menu.buildFromTemplate(items).popup({ window: ctx.win });
  }

  /**
   * Downloads into the profile's downloads folder under the server's file
   * name. (Not a save-as dialog — the menu label says exactly this.)
   */
  async downloadUrlToProfileFolder(ctx, tab, url) {
    if (ctx.closing) return;
    const ses = tab.privateMode ? ctx.privateSession : ctx.session;
    ses.downloadURL(stripUrlCredentials(url));
  }

  goBack(ctx, tab) {
    try { tab.view.webContents.navigationHistory.goBack(); }
    catch (_) { try { tab.view.webContents.goBack(); } catch (_) {} }
  }

  goForward(ctx, tab) {
    try { tab.view.webContents.navigationHistory.goForward(); }
    catch (_) { try { tab.view.webContents.goForward(); } catch (_) {} }
  }

  handleShortcut(ctx, tab, input) {
    if (input.type === 'mouseWheel' && (input.control || input.meta)) {
      // Ctrl+wheel zoom, like every desktop browser.
      this.zoom(ctx, tab, input.deltaY < 0 ? 0.5 : -0.5);
      return true;
    }
    if (input.type !== 'keyDown') return false;
    if (ctx.closing) return true; // frozen while closing: swallow, don't act
    const key = String(input.key || '').toLowerCase();
    const ctrl = input.control || input.meta;
    const send = (action) => {
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('browser:shortcut', action);
    };
    // Standard browser shortcuts (Chrome muscle memory). Ctrl+Shift+T
    // reopens the last closed tab; private tab is Ctrl+Shift+N.
    if (ctrl && input.shift && key === 't') { this.reopenClosedTab(ctx); return true; }
    if (ctrl && input.shift && key === 'n') { this.createTab(ctx, { privateMode: true }).catch(() => {}); return true; }
    if (ctrl && key === 't') { this.createTab(ctx, {}).catch(() => {}); return true; }
    if (ctrl && key === 'n') { this.createTab(ctx, {}).catch(() => {}); return true; }
    if (ctrl && key === 'w') { this.closeTab(ctx, tab.id); return true; }
    if (ctrl && key === 'tab') { this.cycleTab(ctx, input.shift ? -1 : 1); return true; }
    if (ctrl && key === 'pagedown') { this.cycleTab(ctx, 1); return true; }
    if (ctrl && key === 'pageup') { this.cycleTab(ctx, -1); return true; }
    if (ctrl && /^[1-9]$/.test(key)) {
      const index = key === '9' ? ctx.tabOrder.length - 1 : Number(key) - 1;
      const target = ctx.tabOrder[index];
      if (target) this.selectTab(ctx, target);
      return true;
    }
    if (ctrl && key === 'l') { send('focus-address'); return true; }
    if ((ctrl && key === 'r') || key === 'f5') { tab.view.webContents.reload(); return true; }
    if (ctrl && input.shift && key === 'r') { tab.view.webContents.reloadIgnoringCache(); return true; }
    if (ctrl && key === 'f') { send('find'); return true; }
    if (ctrl && key === 'd') { this.toggleBookmark(ctx, tab); return true; }
    if (ctrl && key === 'h') { send('history'); return true; }
    if (ctrl && key === 'j') { send('downloads'); return true; }
    if (ctrl && key === 'p') { this.printTab(ctx, tab); return true; }
    if (ctrl && key === 's') { this.savePage(ctx, tab).catch(() => {}); return true; }
    if (key === 'f11') { this.toggleWindowFullscreen(ctx); return true; }
    if (input.alt && key === 'home') { this.action(ctx, 'home', {}).catch(() => {}); return true; }
    if (input.alt && key === 'arrowleft') { this.goBack(ctx, tab); return true; }
    if (input.alt && key === 'arrowright') { this.goForward(ctx, tab); return true; }
    if (ctrl && (key === '+' || key === '=')) { this.zoom(ctx, tab, 0.5); return true; }
    if (ctrl && key === '-') { this.zoom(ctx, tab, -0.5); return true; }
    if (ctrl && key === '0') { this.setZoom(ctx, tab, 0); return true; }
    return false;
  }

  zoom(ctx, tab, delta) {
    this.setZoom(ctx, tab, tab.view.webContents.getZoomLevel() + delta);
  }

  /** Zoom is remembered per site origin in this profile (local pref). */
  setZoom(ctx, tab, level) {
    const clamped = Math.max(-3, Math.min(5, Math.round(level * 2) / 2));
    tab.view.webContents.setZoomLevel(clamped);
    tab.zoomLevel = clamped;
    const origin = originOf(tab.url);
    if (origin && !tab.privateMode) {
      if (!ctx.library.zoomByOrigin) ctx.library.zoomByOrigin = {};
      if (clamped === 0) delete ctx.library.zoomByOrigin[origin];
      else ctx.library.zoomByOrigin[origin] = clamped;
      this.persistLibrary(ctx);
    }
    ctx.toast = 'تكبير الصفحة: ' + Math.round(Math.pow(1.2, clamped) * 100) + '%';
    this.pushState(ctx);
  }

  applyOriginZoom(ctx, tab) {
    const origin = originOf(tab.url);
    const level = origin && ctx.library.zoomByOrigin
      ? Number(ctx.library.zoomByOrigin[origin]) || 0
      : 0;
    tab.zoomLevel = level;
    try { tab.view.webContents.setZoomLevel(level); } catch (_) {}
  }

  /**
   * Favicon fetched through the PROFILE session only (proxy included) and
   * handed to the chrome as a data URL. The chrome renderer runs on the
   * default session; an <img src> there would leak the real connection.
   */
  async loadFavicon(ctx, tab, url) {
    try {
      const ses = tab.privateMode ? ctx.privateSession : ctx.session;
      const response = await ses.fetch(url, { credentials: 'omit' });
      if (!response.ok) return;
      const type = String(response.headers.get('content-type') || '');
      if (!/^image\//i.test(type)) return;
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > 128 * 1024) return;
      tab.favicon = 'data:' + type.split(';')[0] + ';base64,' + buffer.toString('base64');
      this.pushState(ctx);
    } catch (_) { /* favicon is decoration; never break browsing for it */ }
  }

  reopenClosedTab(ctx) {
    const entry = ctx.closedTabs.pop();
    if (!entry) {
      ctx.toast = 'لا توجد تبويبات مغلقة حديثًا لاستعادتها.';
      this.pushState(ctx);
      return;
    }
    this.createTab(ctx, {
      url: entry.url, privateMode: entry.privateMode, pinned: entry.pinned,
    }).catch(() => {});
  }

  togglePinTab(ctx, tabId) {
    const tab = ctx.tabs.get(tabId);
    if (!tab) return;
    tab.pinned = !tab.pinned;
    ctx.tabOrder = ctx.tabOrder.filter((id) => id !== tabId);
    if (tab.pinned) {
      const pinnedCount = ctx.tabOrder
        .filter((id) => ctx.tabs.get(id) && ctx.tabs.get(id).pinned).length;
      ctx.tabOrder.splice(pinnedCount, 0, tabId);
    } else {
      const pinnedCount = ctx.tabOrder
        .filter((id) => ctx.tabs.get(id) && ctx.tabs.get(id).pinned).length;
      ctx.tabOrder.splice(pinnedCount, 0, tabId);
    }
    this.pushState(ctx);
    this.saveOpenTabs(ctx);
  }

  moveTab(ctx, tabId, toIndex) {
    const from = ctx.tabOrder.indexOf(tabId);
    if (from < 0) return;
    const tab = ctx.tabs.get(tabId);
    const pinnedCount = ctx.tabOrder
      .filter((id) => ctx.tabs.get(id) && ctx.tabs.get(id).pinned).length;
    let target = Math.max(0, Math.min(ctx.tabOrder.length - 1, Math.round(toIndex)));
    // Pinned tabs stay in the pinned block, others after it.
    if (tab && tab.pinned) target = Math.min(target, Math.max(0, pinnedCount - 1));
    else target = Math.max(target, pinnedCount);
    ctx.tabOrder.splice(from, 1);
    ctx.tabOrder.splice(target, 0, tabId);
    this.pushState(ctx);
    this.saveOpenTabs(ctx);
  }

  closeOtherTabs(ctx, keepId) {
    for (const id of ctx.tabOrder.slice()) {
      const tab = ctx.tabs.get(id);
      if (id !== keepId && tab && !tab.pinned) this.closeTab(ctx, id);
    }
  }

  closeTabsToRight(ctx, fromId) {
    const index = ctx.tabOrder.indexOf(fromId);
    if (index < 0) return;
    for (const id of ctx.tabOrder.slice(index + 1)) {
      const tab = ctx.tabs.get(id);
      if (tab && !tab.pinned) this.closeTab(ctx, id);
    }
  }

  toggleMuteTab(ctx, tabId) {
    const tab = ctx.tabs.get(tabId);
    if (!tab) return;
    const muted = !tab.view.webContents.isAudioMuted();
    tab.view.webContents.setAudioMuted(muted);
    tab.muted = muted;
    this.pushState(ctx);
  }

  toggleWindowFullscreen(ctx) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    ctx.win.setFullScreen(!ctx.win.isFullScreen());
  }

  printTab(ctx, tab) {
    if (!tab || tab.newTabPage) {
      ctx.toast = 'لا توجد صفحة للطباعة في هذا التبويب.';
      this.pushState(ctx);
      return;
    }
    tab.view.webContents.print({ printBackground: true }, (success, reason) => {
      if (!success && reason && reason !== 'cancelled') {
        ctx.toast = 'تعذّرت الطباعة: ' + str(reason, 120);
        this.pushState(ctx);
      }
    });
  }

  async savePagePdf(ctx, tab) {
    if (!tab || tab.newTabPage) throw new Error('لا توجد صفحة لحفظها.');
    const dir = path.join(this.downloadsDir, sanitizeDownloadName(ctx.profile.name));
    fs.mkdirSync(dir, { recursive: true });
    const name = sanitizeDownloadName((tab.title || hostOf(tab.url) || 'page') + '.pdf');
    const target = uniquePath(dir, name);
    const data = await tab.view.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
    });
    fs.writeFileSync(target, data);
    ctx.toast = 'حُفظت الصفحة PDF في مجلد تنزيلات الملف: ' + path.basename(target);
    this.pushState(ctx);
    return target;
  }

  async savePage(ctx, tab) {
    if (!tab || tab.newTabPage) {
      ctx.toast = 'لا توجد صفحة لحفظها في هذا التبويب.';
      this.pushState(ctx);
      return;
    }
    const dir = path.join(this.downloadsDir, sanitizeDownloadName(ctx.profile.name));
    fs.mkdirSync(dir, { recursive: true });
    const base = sanitizeDownloadName(tab.title || hostOf(tab.url) || 'page');
    const target = uniquePath(dir, base + '.html');
    await tab.view.webContents.savePage(target, 'HTMLComplete');
    ctx.toast = 'حُفظت الصفحة في مجلد تنزيلات الملف: ' + path.basename(target);
    this.pushState(ctx);
  }

  async pictureInPicture(ctx, tab) {
    if (!tab || tab.newTabPage) throw new Error('لا يوجد فيديو في هذا التبويب.');
    const result = await tab.view.webContents.executeJavaScript(
      '(async () => {' +
      '  if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return "closed"; }' +
      '  const videos = Array.from(document.querySelectorAll("video"))' +
      '    .filter((v) => v.readyState >= 2 && !v.disablePictureInPicture);' +
      '  const video = videos.find((v) => !v.paused) || videos[0];' +
      '  if (!video) return "none";' +
      '  await video.requestPictureInPicture(); return "opened";' +
      '})()', true);
    if (result === 'none') throw new Error('لا يوجد فيديو جاهز لصورة داخل صورة في هذه الصفحة.');
    ctx.toast = result === 'closed' ? 'أُغلقت صورة داخل صورة.' : 'فُتح الفيديو صورة داخل صورة.';
    this.pushState(ctx);
  }

  cycleTab(ctx, direction) {
    const index = ctx.tabOrder.indexOf(ctx.activeTabId);
    if (index < 0 || !ctx.tabOrder.length) return;
    const next = ctx.tabOrder[(index + direction + ctx.tabOrder.length) % ctx.tabOrder.length];
    this.selectTab(ctx, next);
  }

  selectTab(ctx, tabId) {
    const tab = ctx.tabs.get(tabId);
    if (!tab || ctx.closing) return;
    // Find highlight/counter belong to one tab only: leaving a tab clears
    // both, so nothing stale paints the next tab.
    const previous = ctx.tabs.get(ctx.activeTabId);
    if (previous && previous.id !== tabId) this.clearFind(ctx, previous);
    this.clearFind(ctx, tab);
    ctx.activeTabId = tabId;
    if (tab.pendingUrl) this.navigateTab(ctx, tab, tab.pendingUrl);
    this.layout(ctx);
    this.pushState(ctx);
    if (!tab.newTabPage && !tab.error) tab.view.webContents.focus();
  }

  closeTab(ctx, tabId) {
    const tab = ctx.tabs.get(tabId);
    if (!tab || ctx.closing) return;
    this.clearFind(ctx, tab);
    const closedUrl = stripUrlCredentials(tab.pendingUrl || tab.url || '');
    if (!Array.isArray(ctx.closedTabs)) ctx.closedTabs = [];
    if (isSafeWebUrl(closedUrl)) {
      ctx.closedTabs.push({
        url: closedUrl, privateMode: tab.privateMode, pinned: tab.pinned,
      });
      ctx.closedTabs = ctx.closedTabs.slice(-25);
    }
    ctx.tabs.delete(tabId);
    const index = ctx.tabOrder.indexOf(tabId);
    ctx.tabOrder = ctx.tabOrder.filter((id) => id !== tabId);
    try { ctx.win.contentView.removeChildView(tab.view); } catch (_) {}
    try { tab.view.webContents.close(); } catch (_) {}
    if (tab.privateMode &&
        !Array.from(ctx.tabs.values()).some((other) => other.privateMode)) {
      // Last private tab gone: wipe the private session now, not only at
      // window close, so a later private tab starts truly clean.
      this.resetPrivateSession(ctx);
    }
    if (!ctx.tabOrder.length) {
      // Same restore behaviour as the window X: closing the last tab
      // closes the window but keeps the restore list for next open.
      ctx.preserveRestoreTabs = true;
      this.closeContext(ctx).catch(() => {});
      return;
    }
    if (ctx.activeTabId === tabId) {
      const next = ctx.tabOrder[Math.min(index, ctx.tabOrder.length - 1)];
      this.selectTab(ctx, next);
    }
    this.layout(ctx);
    this.pushState(ctx);
    this.saveOpenTabs(ctx);
  }

  resetPrivateSession(ctx) {
    for (const [id, record] of Array.from(ctx.downloads.entries())) {
      if (record.privateMode) ctx.downloads.delete(id);
    }
    const ses = ctx.privateSession;
    const wipe = (async () => {
      if (!ses) return;
      try { await ses.clearStorageData(); } catch (_) {}
      try { await ses.clearCache(); } catch (_) {}
      try { if (ses.clearAuthCache) await ses.clearAuthCache(); } catch (_) {}
    })();
    // Kept (even once settled) so the next private tab awaits the wipe
    // instead of racing it; awaiting a settled promise is free.
    ctx.privateResetPromise = wipe;
    return wipe;
  }

  /** Revokes every remembered site permission for this profile. */
  clearSavedPermissions(ctx) {
    let count = 0;
    try {
      const permissions = this.store.getPermissions(ctx.email, ctx.profile.id);
      count = Object.keys(permissions).length;
      // Same object reference the live session handler reads, so revocation
      // takes effect immediately, not only on reopen.
      for (const origin of Object.keys(permissions)) delete permissions[origin];
      if (this.store.saveData) this.store.saveData();
    } catch (_) {}
    return count;
  }

  recordHistory(ctx, url, title) {
    if (ctx.library.rememberHistory === false) return;
    const clean = stripUrlCredentials(String(url || ''));
    if (!isSafeWebUrl(clean) || clean.length > MAX_URL_LENGTH) return;
    const history = (ctx.library.history || [])
      .filter((entry) => stripUrlCredentials(entry.url) !== clean);
    history.unshift({ url: clean, title: str(title, 300) || hostOf(clean), time: Date.now() });
    ctx.library.history = history.slice(0, 500);
    this.persistLibrary(ctx);
  }

  toggleBookmark(ctx, tab) {
    if (!tab || tab.privateMode || !isSafeWebUrl(tab.url)) {
      ctx.toast = 'لا يمكن حفظ إشارة لهذه الصفحة.';
      this.pushState(ctx);
      return;
    }
    tab.url = stripUrlCredentials(tab.url);
    const bookmarks = (ctx.library.bookmarks || [])
      .map((entry) => Object.assign({}, entry, { url: stripUrlCredentials(entry.url) }));
    const index = bookmarks.findIndex((entry) => entry.url === tab.url);
    if (index >= 0) {
      bookmarks.splice(index, 1);
      ctx.toast = 'أزيلت الإشارة.';
    } else {
      bookmarks.unshift({ url: tab.url, title: tab.title || hostOf(tab.url), time: Date.now() });
      ctx.toast = 'حُفظت الإشارة.';
    }
    ctx.library.bookmarks = bookmarks.slice(0, 500);
    this.persistLibrary(ctx);
    this.pushState(ctx);
  }

  saveOpenTabs(ctx) {
    const open = ctx.tabOrder
      .map((id) => ctx.tabs.get(id))
      .filter((tab) => tab && !tab.privateMode &&
        isSafeWebUrl(stripUrlCredentials(tab.pendingUrl || tab.url)));
    ctx.library.tabs = open.map((tab) => {
      const entry = {
        url: stripUrlCredentials(tab.pendingUrl || tab.url),
        title: tab.title,
      };
      if (tab.pinned) entry.pinned = true;
      return entry;
    });
    const activeIndex = open.findIndex((tab) => tab.id === ctx.activeTabId);
    ctx.library.selectedTab = activeIndex >= 0 ? activeIndex : 0;
    this.persistLibrary(ctx);
  }

  persistLibrary(ctx, immediate) {
    ctx.library.updatedAt = Date.now();
    const save = () => {
      try { this.store.setLibrary(ctx.email, ctx.profile.id, ctx.library); } catch (_) {}
    };
    if (immediate) {
      if (ctx.libraryTimer) clearTimeout(ctx.libraryTimer);
      save();
    } else {
      if (ctx.libraryTimer) clearTimeout(ctx.libraryTimer);
      ctx.libraryTimer = setTimeout(save, 400);
    }
    // Debounced E2E library upload while browsing; state upload on close
    // remains the authoritative cookie+library sync. Once closing starts the
    // close-time upload owns syncing — a late timer must not re-upload (or
    // resurrect a deleted profile's library) after the window is gone.
    if (ctx.closing) return;
    if (ctx.stateDownloadFailed) {
      // Same guard as close/sync-now: a stale local library must not be
      // uploaded over a possibly-newer cloud copy.
      try {
        // No pendingProfileUpload flag: that would make a later account
        // sync upload this stale library anyway.
        this.store.saveSyncMeta(ctx.email, ctx.profile.id, {
          lastError: STATE_DOWNLOAD_FAILED_MESSAGE,
        });
      } catch (_) {}
      return;
    }
    if (ctx.cloudLibraryTimer) clearTimeout(ctx.cloudLibraryTimer);
    ctx.cloudLibraryTimer = setTimeout(() => {
      this.sync.uploadProfile(ctx.profile, ctx.library).catch((error) => {
        this.store.saveSyncMeta(ctx.email, ctx.profile.id, {
          pendingProfileUpload: true,
          lastError: arabicError(error, 'تعذّرت مزامنة المكتبة الآن.'),
        });
      });
    }, 20000);
  }

  publicState(ctx) {
    const tabs = ctx.tabOrder.map((id) => ctx.tabs.get(id)).filter(Boolean).map((tab) => ({
      id: tab.id,
      title: tab.title,
      url: stripUrlCredentials(tab.url),
      privateMode: tab.privateMode,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      error: tab.error
        ? Object.assign({}, tab.error, { url: stripUrlCredentials(tab.error.url || '') })
        : null,
      newTabPage: tab.newTabPage,
      desktopMode: tab.desktopMode,
      pinned: Boolean(tab.pinned),
      favicon: tab.favicon || '',
      audible: Boolean(tab.audible),
      muted: Boolean(tab.muted),
      zoomPercent: Math.round(Math.pow(1.2, tab.zoomLevel || 0) * 100),
      findResult: tab.findResult || null,
      bookmarked: (ctx.library.bookmarks || [])
        .some((entry) => stripUrlCredentials(entry.url) === stripUrlCredentials(tab.url)),
    }));
    const downloads = Array.from(ctx.downloads.values())
      .concat((ctx.library.downloads || []).filter(
        (saved) => !ctx.downloads.has(saved.id),
      ))
      .filter((record) => !record.deleted)
      .slice(0, 100)
      .map((record) => ({
        id: record.id,
        name: record.name,
        path: record.path || '',
        url: stripUrlCredentials(record.url || record.sourceUrl || ''),
        totalBytes: record.totalBytes || 0,
        receivedBytes: record.receivedBytes || 0,
        state: record.state,
        privateMode: Boolean(record.privateMode),
        receivedLabel: formatBytes(record.receivedBytes),
        totalLabel: record.totalBytes > 0 ? formatBytes(record.totalBytes) : '',
        percent: record.totalBytes > 0
          ? Math.min(100, Math.round((record.receivedBytes / record.totalBytes) * 100))
          : null,
      }));
    return {
      profile: {
        id: ctx.profile.id,
        name: ctx.profile.name,
        direct: ctx.profile.protocol === 'direct',
        proxyLabel: ctx.profile.protocol === 'direct'
          ? 'اتصال مباشر · بدون بروكسي'
          : ctx.profile.protocol.toUpperCase() + ' · ' + ctx.profile.host + ':' + ctx.profile.port,
        language: ctx.env.language,
        timeZone: ctx.env.timeZone,
        locationMode: ctx.env.locationMode,
        webrtcMode: ctx.env.webrtcMode,
        networkType: ctx.env.networkType,
        highProtectionNoIsolation: ctx.env.highProtectionNoIsolation,
        detectedIp: ctx.env.detectedIp || '',
        detectedCity: ctx.env.detectedCity || '',
        countryCode: ctx.env.countryCode || '',
      },
      tabs,
      activeTabId: ctx.activeTabId,
      closing: Boolean(ctx.closing),
      stateDownloadFailed: Boolean(ctx.stateDownloadFailed),
      bookmarks: (ctx.library.bookmarks || []).map((entry) => Object.assign({}, entry, {
        url: stripUrlCredentials(entry.url),
      })),
      history: (ctx.library.history || []).map((entry) => Object.assign({}, entry, {
        url: stripUrlCredentials(entry.url),
      })),
      downloads,
      settings: {
        searchEngine: ctx.library.searchEngine || 'google',
        theme: ctx.library.theme || 'system',
        desktopMode: ctx.library.desktopMode !== false,
        homePage: stripUrlCredentials(ctx.library.homePage || ''),
        permissionsCount: (() => {
          try {
            return Object.keys(this.store.getPermissions(ctx.email, ctx.profile.id)).length;
          } catch (_) { return 0; }
        })(),
        restoreTabs: ctx.library.restoreTabs !== false,
        rememberHistory: ctx.library.rememberHistory !== false,
      },
      sitePermissions: ctx.sitePermissions || { origin: '', permissions: {} },
      permissionLabels: sessionPolicy.PERMISSION_LABELS,
      closedTabsCount: (ctx.closedTabs || []).length,
      toast: ctx.toast || '',
    };
  }

  pushState(ctx, immediate) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    // Coalesce bursts (download progress, title/favicon/loading events):
    // full state carries history/bookmarks, so sending it per event made
    // the chrome renderer rebuild everything constantly.
    const now = Date.now();
    if (!immediate && !ctx.toast && ctx.lastPushAt && now - ctx.lastPushAt < 70) {
      if (!ctx.pushTimer) {
        ctx.pushTimer = setTimeout(() => {
          ctx.pushTimer = null;
          this.pushState(ctx, true);
        }, 75);
      }
      return;
    }
    ctx.lastPushAt = now;
    ctx.win.webContents.send('browser:state', this.publicState(ctx));
    if (ctx.toast) {
      const toast = ctx.toast;
      ctx.toast = '';
      setTimeout(() => {
        if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('browser:toast', toast);
      }, 30);
    }
  }

  /** IPC actions from the chrome renderer. Input is validated by caller. */
  async action(ctx, action, payload) {
    const data = isObject(payload) ? payload : {};
    if (ctx.closing && action !== 'layout') {
      throw new Error('جارٍ إغلاق نافذة هذا الملف ومزامنة حالته؛ لم يُنفّذ الإجراء.');
    }
    const tab = ctx.tabs.get(str(data.tabId, 128)) || ctx.tabs.get(ctx.activeTabId);
    switch (action) {
      case 'new-tab':
        await this.createTab(ctx, {
          privateMode: Boolean(data.privateMode),
          url: String(data.url || '').slice(0, MAX_URL_LENGTH),
        });
        break;
      case 'close-tab':
        this.closeTab(ctx, str(data.tabId, 128));
        break;
      case 'select-tab':
        this.selectTab(ctx, str(data.tabId, 128));
        break;
      case 'navigate':
        if (tab) this.navigateTab(ctx, tab, String(data.input || ''));
        break;
      case 'back':
        if (tab) this.goBack(ctx, tab);
        break;
      case 'forward':
        if (tab) this.goForward(ctx, tab);
        break;
      case 'reload':
        if (tab) {
          // Error-page retry reloads the failed URL first; an invalid-
          // address error (no failed URL) just dismisses back to the page.
          const failedUrl = tab.error && isSafeWebUrl(tab.error.url)
            ? stripUrlCredentials(tab.error.url) : '';
          tab.error = null;
          if (failedUrl) this.navigateTab(ctx, tab, failedUrl);
          else if (tab.url) this.navigateTab(ctx, tab, stripUrlCredentials(tab.url));
          else {
            tab.newTabPage = true;
            this.layout(ctx);
            this.pushState(ctx);
          }
        }
        break;
      case 'stop':
        if (tab) tab.view.webContents.stop();
        break;
      case 'home':
        if (tab) {
          const home = stripUrlCredentials(String(ctx.library.homePage || ''));
          this.navigateTab(ctx, tab, home || '');
        }
        break;
      case 'find':
        if (tab && str(data.text, 500)) {
          tab.findText = str(data.text, 500);
          tab.view.webContents.findInPage(tab.findText, {
            forward: data.forward !== false,
            findNext: Boolean(data.findNext),
          });
        } else if (tab) {
          this.clearFind(ctx, tab);
          this.pushState(ctx);
        }
        break;
      case 'stop-find':
        if (tab) {
          this.clearFind(ctx, tab);
          this.pushState(ctx);
        }
        break;
      case 'toggle-bookmark':
        this.toggleBookmark(ctx, tab);
        break;
      case 'remove-bookmark':
        ctx.library.bookmarks = (ctx.library.bookmarks || [])
          .filter((entry) => stripUrlCredentials(entry.url) !== stripUrlCredentials(String(data.url || '')));
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      case 'clear-history':
        ctx.library.history = [];
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      case 'remove-history':
        ctx.library.history = (ctx.library.history || [])
          .filter((entry) => stripUrlCredentials(entry.url) !== stripUrlCredentials(String(data.url || '')));
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      case 'open-download': {
        const record = this.findDownload(ctx, data.id);
        if (!record || !record.path) {
          ctx.toast = 'هذا التنزيل غير موجود على الجهاز.';
        } else if (record.state === 'progressing' || record.state === 'paused') {
          ctx.toast = 'التنزيل لم يكتمل بعد.';
        } else if (record.state !== 'completed') {
          ctx.toast = 'هذا التنزيل لم يكتمل؛ الملف جزئي ولن يُفتح.';
        } else if (/\.(exe|msi|bat|cmd|com|scr|ps1|vbs|js|jar|dmg|pkg|deb|rpm|appimage|sh)$/i
          .test(record.name || '')) {
          const result = await dialog.showMessageBox(ctx.win, {
            type: 'warning',
            title: 'ملف قابل للتشغيل',
            message: '«' + record.name + '» برنامج أو سكربت سيعمل على جهازك الحقيقي خارج حماية البروفايل.',
            detail: 'افتحه فقط إن كنت تثق بمصدره تمامًا.',
            buttons: ['تشغيل رغم ذلك', 'إلغاء'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          });
          if (result.response === 0) {
            const failure = await shell.openPath(record.path);
            if (failure) ctx.toast = 'تعذّر فتح الملف؛ ربما نُقل أو حُذف.';
          }
        } else {
          const failure = await shell.openPath(record.path);
          if (failure) ctx.toast = 'تعذّر فتح الملف؛ ربما نُقل أو حُذف من مجلد التنزيلات.';
        }
        this.pushState(ctx);
        break;
      }
      case 'show-download': {
        const record = this.findDownload(ctx, data.id);
        if (record && record.path && fs.existsSync(record.path)) {
          shell.showItemInFolder(record.path);
        } else {
          ctx.toast = 'الملف غير موجود في مجلد التنزيلات؛ ربما نُقل أو حُذف.';
          this.pushState(ctx);
        }
        break;
      }
      case 'cancel-download': {
        const record = this.findDownload(ctx, data.id);
        if (record && record.state === 'progressing' && record._item) {
          try { record._item.cancel(); } catch (_) {}
          record.state = 'cancelled';
          ctx.toast = 'جارٍ إلغاء تنزيل «' + record.name + '»…';
        } else {
          ctx.toast = 'لا يوجد تنزيل جارٍ بهذا الاسم لإلغائه.';
        }
        this.pushState(ctx);
        break;
      }
      case 'delete-download': {
        const record = this.findDownload(ctx, data.id);
        if (record) {
          // Deleting an in-flight download cancels it first and marks the
          // record so its late 'done' cannot resurrect it.
          record.deleted = true;
          if (record.state === 'progressing' && record._item) {
            try { record._item.cancel(); } catch (_) {}
          }
          ctx.downloads.delete(record.id);
          ctx.library.downloads = (ctx.library.downloads || []).filter((entry) => entry.id !== record.id);
          if (data.deleteFile && record.path) {
            // shell.trashItem is cross-platform (Recycle Bin / freedesktop
            // trash via gio on Linux); surface failure instead of silently
            // leaving the file behind while the record disappears.
            try {
              await shell.trashItem(record.path);
            } catch (_) {
              ctx.toast = 'حُذف التنزيل من القائمة، لكن تعذّر نقل الملف إلى سلة المهملات؛ احذفه يدويًا من مجلد التنزيلات.';
            }
          }
          this.persistLibrary(ctx);
          this.pushState(ctx);
        }
        break;
      }
      case 'open-downloads-folder': {
        const dir = path.join(this.downloadsDir, sanitizeDownloadName(ctx.profile.name));
        try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
        const failure = await shell.openPath(dir);
        if (failure) {
          ctx.toast = 'تعذّر فتح مجلد تنزيلات هذا البروفايل.';
          this.pushState(ctx);
        }
        break;
      }
      case 'copy-link':
        if (tab && tab.url) {
          clipboard.writeText(stripUrlCredentials(tab.url));
          ctx.toast = 'نُسخ الرابط.';
        } else {
          ctx.toast = 'لا يوجد رابط لنسخه في هذا التبويب بعد.';
        }
        this.pushState(ctx);
        break;
      case 'share-email':
        if (tab && tab.url) {
          const subject = encodeURIComponent(tab.title || 'رابط');
          const body = encodeURIComponent(stripUrlCredentials(tab.url));
          try {
            await shell.openExternal('mailto:?subject=' + subject + '&body=' + body);
          } catch (_) {
            ctx.toast = 'تعذّر فتح تطبيق البريد للمشاركة.';
            this.pushState(ctx);
          }
        } else {
          ctx.toast = 'لا يوجد رابط لمشاركته في هذا التبويب بعد.';
          this.pushState(ctx);
        }
        break;
      case 'set-desktop-mode': {
        const desktopMode = Boolean(data.desktopMode);
        ctx.library.desktopMode = desktopMode;
        this.persistLibrary(ctx);
        if (tab) {
          tab.desktopMode = desktopMode;
          await sessionPolicy.attachInjection(tab.view.webContents, ctx.env, {
            desktopMode,
            androidUserAgent: androidUserAgent(),
          });
          if (tab.url) tab.view.webContents.reload();
        }
        this.pushState(ctx);
        break;
      }
      case 'set-settings': {
        const settings = isObject(data.settings) ? data.settings : {};
        if (['google', 'duckduckgo', 'brave'].includes(settings.searchEngine)) {
          ctx.library.searchEngine = settings.searchEngine;
        }
        if (['light', 'dark', 'system'].includes(settings.theme)) {
          ctx.library.theme = settings.theme;
        }
        if (settings.homePage !== undefined) {
          const rawHome = String(settings.homePage || '').trim();
          const home = stripUrlCredentials(rawHome);
          if (rawHome.length > MAX_URL_LENGTH) {
            ctx.toast = 'الصفحة الرئيسية أطول من الحد المدعوم؛ لم تُحفظ ولم تُقتطع.';
          } else if (home && !isSafeWebUrl(home)) {
            ctx.toast = 'الصفحة الرئيسية يجب أن تكون عنوان http أو https كاملًا؛ لم تُحفظ.';
          } else {
            ctx.library.homePage = home;
            if (home !== rawHome) {
              ctx.toast = 'حُفظت الصفحة الرئيسية بعد إزالة بيانات الدخول من رابطها.';
            }
          }
        }
        if (settings.restoreTabs !== undefined) ctx.library.restoreTabs = Boolean(settings.restoreTabs);
        if (settings.rememberHistory !== undefined) {
          ctx.library.rememberHistory = Boolean(settings.rememberHistory);
          if (!ctx.library.rememberHistory) ctx.library.history = [];
        }
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      }
      case 'layout': {
        const height = Number(data.chromeHeight);
        if (Number.isFinite(height) && height >= 60 && height <= 600) ctx.chromeHeight = Math.round(height);
        ctx.contentHidden = Boolean(data.contentHidden);
        this.layout(ctx);
        break;
      }
      case 'sync-now': {
        if (ctx.stateDownloadFailed) {
          ctx.toast = STATE_DOWNLOAD_FAILED_MESSAGE;
          this.pushState(ctx);
          break;
        }
        const result = await this.sync.uploadState(ctx.profile, ctx.session, ctx.library, { force: true });
        ctx.toast = result.uploaded
          ? 'زومنت الكوكيز والمكتبة إلى السحابة (' + result.cookieCount + ' كوكي).'
          : 'الحالة محدّثة أصلًا على السحابة.';
        this.pushState(ctx);
        break;
      }
      case 'clear-site-data': {
        await ctx.session.clearStorageData();
        await ctx.session.clearCache();
        try { if (ctx.session.clearAuthCache) await ctx.session.clearAuthCache(); } catch (_) {}
        this.clearSavedPermissions(ctx);
        // Library (bookmarks/history/tabs/downloads/settings) is kept.
        ctx.toast = 'مُسحت كوكيز وبيانات مواقع وأذونات هذا الملف محليًا؛ بقيت مكتبته ' +
          '(الإشارات والسجل والتبويبات والتنزيلات). لن تُرفع الحالة الفارغة إلا عند المزامنة/الإغلاق.';
        this.pushState(ctx);
        break;
      }
      case 'clear-permissions': {
        const count = this.clearSavedPermissions(ctx);
        ctx.toast = count
          ? 'أُلغيت أذونات المواقع المحفوظة لهذا الملف (' + count + ' موقع)؛ ستُطلب من جديد عند الحاجة.'
          : 'لا توجد أذونات مواقع محفوظة لهذا الملف.';
        this.pushState(ctx);
        break;
      }
      case 'reopen-closed-tab':
        this.reopenClosedTab(ctx);
        break;
      case 'toggle-pin-tab':
        this.togglePinTab(ctx, str(data.tabId, 128));
        break;
      case 'move-tab':
        this.moveTab(ctx, str(data.tabId, 128), Number(data.toIndex) || 0);
        break;
      case 'duplicate-tab': {
        const source = ctx.tabs.get(str(data.tabId, 128)) || tab;
        if (source) {
          await this.createTab(ctx, {
            url: stripUrlCredentials(source.pendingUrl || source.url || ''),
            privateMode: source.privateMode,
            desktopMode: source.desktopMode,
          });
        }
        break;
      }
      case 'close-other-tabs':
        this.closeOtherTabs(ctx, str(data.tabId, 128));
        break;
      case 'close-tabs-right':
        this.closeTabsToRight(ctx, str(data.tabId, 128));
        break;
      case 'toggle-mute-tab':
        this.toggleMuteTab(ctx, str(data.tabId, 128));
        break;
      case 'zoom-in':
        if (tab) this.zoom(ctx, tab, 0.5);
        break;
      case 'zoom-out':
        if (tab) this.zoom(ctx, tab, -0.5);
        break;
      case 'zoom-reset':
        if (tab) this.setZoom(ctx, tab, 0);
        break;
      case 'print':
        this.printTab(ctx, tab);
        break;
      case 'save-pdf':
        await this.savePagePdf(ctx, tab);
        break;
      case 'save-page':
        await this.savePage(ctx, tab);
        break;
      case 'picture-in-picture':
        await this.pictureInPicture(ctx, tab);
        break;
      case 'toggle-fullscreen':
        this.toggleWindowFullscreen(ctx);
        break;
      case 'pause-download': {
        const record = this.findDownload(ctx, data.id);
        if (record && record._item && record.state === 'progressing') {
          record._item.pause();
          record.state = 'paused';
          ctx.toast = 'أُوقف التنزيل مؤقتًا.';
        }
        this.pushState(ctx);
        break;
      }
      case 'resume-download': {
        const record = this.findDownload(ctx, data.id);
        if (record && record._item && record._item.canResume()) {
          record._item.resume();
          record.state = 'progressing';
          ctx.toast = 'استُؤنف التنزيل.';
        } else {
          ctx.toast = 'لا يمكن استئناف هذا التنزيل؛ أعد تنزيله من الصفحة.';
        }
        this.pushState(ctx);
        break;
      }
      case 'site-permissions': {
        const origin = originOf(tab ? tab.url : '');
        const all = this.store.getPermissions(ctx.email, ctx.profile.id);
        ctx.sitePermissions = {
          origin,
          permissions: origin && isObject(all[origin]) ? Object.assign({}, all[origin]) : {},
        };
        this.pushState(ctx, true);
        break;
      }
      case 'set-site-permission': {
        const origin = originOf(tab ? tab.url : '');
        const permission = str(data.permission, 64);
        if (origin && sessionPolicy.PERMISSION_LABELS[permission]) {
          const all = this.store.getPermissions(ctx.email, ctx.profile.id);
          if (data.value === 'default') {
            if (isObject(all[origin])) delete all[origin][permission];
            if (this.store.saveData) this.store.saveData();
          } else {
            this.store.setPermission(ctx.email, ctx.profile.id, origin, permission,
              data.value === 'allow');
          }
          ctx.sitePermissions = {
            origin,
            permissions: isObject(all[origin]) ? Object.assign({}, all[origin]) : {},
          };
          ctx.toast = 'حُفظ إذن الموقع؛ قد تحتاج الصفحة تحديثًا لتطبيقه.';
        }
        this.pushState(ctx, true);
        break;
      }
      default:
        throw new Error('إجراء غير معروف.');
    }
    return this.publicState(ctx);
  }

  findDownload(ctx, id) {
    const key = str(id, 128);
    return ctx.downloads.get(key) ||
      (ctx.library.downloads || []).find((entry) => entry.id === key) || null;
  }
}

module.exports = {
  BrowserManager,
  sanitizeDownloadName,
  stripUrlCredentials,
  hasUrlCredentials,
  resolveAddressInput,
  discardPermissions,
  planTabRestore,
  MAX_URL_LENGTH,
  STATE_DOWNLOAD_FAILED_MESSAGE,
};
