'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  BrowserWindow, WebContentsView, Menu, clipboard, shell, dialog, nativeTheme,
} = require('electron');
const libraryLib = require('../lib/library');
const proxyLib = require('../lib/proxy');
const sessionPolicy = require('./sessionPolicy');
const { normalizeLibrary } = require('./sync');
const {
  isObject, str, newId, isSafeWebUrl, webAddress, searchUrl, hostOf,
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
    if (this.focus(profile.id)) return { alreadyOpen: true };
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
      toast: '',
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
    try {
      await withTimeout(sessionPolicy.configureSession(Object.assign({
        session: ses, profile, env,
      }, permissionState)), CONFIGURE_SESSION_TIMEOUT_MS,
      'انتهت مهلة تجهيز جلسة الملف؛ لم يُفتح الملف. حاول مجددًا.');
      ctx.sessionForwarder = sessionPolicy.getSessionForwarder(ses);
      await withTimeout(sessionPolicy.configureSession(Object.assign({
        session: privateSes, profile, env,
      }, permissionState)), CONFIGURE_SESSION_TIMEOUT_MS,
      'انتهت مهلة تجهيز جلسة الملف الخاصة؛ لم يُفتح الملف. حاول مجددًا.');
      ctx.privateForwarder = sessionPolicy.getSessionForwarder(privateSes);
    } catch (error) {
      // No window will open: neither session may keep a live forwarder.
      await this.releaseForwarders(ctx);
      settleOpening();
      throw error;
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

    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 900,
      minHeight: 600,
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
      },
    });
    ctx.win = win;
    this.windows.set(profile.id, ctx);
    win.setMenuBarVisibility(false);
    win.on('resize', () => this.layout(ctx));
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
        .map((tab) => (isObject(tab) ? str(tab.url, 4096) : str(tab, 4096)))
        .filter((url) => isSafeWebUrl(url))
        .slice(0, MAX_TABS);
      if (restored.length) {
        for (let i = 0; i < restored.length; i += 1) {
          await withTimeout(this.createTab(ctx, { url: restored[i], lazy: i !== 0, select: i === 0 }),
            CREATE_TAB_TIMEOUT_MS, 'انتهت مهلة إنشاء تبويب الملف؛ لم يُفتح الملف. حاول مجددًا.');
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
    win.show();
    win.focus();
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
    this.saveOpenTabs(ctx);
    this.persistLibrary(ctx, true);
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

  layout(ctx) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    const bounds = ctx.win.getContentBounds();
    for (const tab of ctx.tabs.values()) {
      const active = tab.id === ctx.activeTabId;
      tab.view.setVisible(active && !ctx.contentHidden && !tab.error && !tab.newTabPage);
      tab.view.setBounds({
        x: 0,
        y: ctx.chromeHeight,
        width: bounds.width,
        height: Math.max(0, bounds.height - ctx.chromeHeight),
      });
    }
  }

  async createTab(ctx, options) {
    const opts = options || {};
    if (ctx.tabs.size >= MAX_TABS) {
      ctx.toast = 'وصلت إلى الحد الأقصى للتبويبات (' + MAX_TABS + ').';
      this.pushState(ctx);
      return null;
    }
    const privateMode = Boolean(opts.privateMode);
    const view = new WebContentsView({
      webPreferences: {
        session: privateMode ? ctx.privateSession : ctx.session,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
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
      desktopMode: ctx.library.desktopMode !== false,
      loginAttempts: 0,
      findText: '',
    };
    ctx.tabs.set(tab.id, tab);
    ctx.tabOrder.push(tab.id);
    ctx.win.contentView.addChildView(view);
    this.wireTab(ctx, tab);

    const url = str(opts.url, 4096);
    try {
      await sessionPolicy.attachInjection(view.webContents, ctx.env, {
        desktopMode: tab.desktopMode,
        androidUserAgent: androidUserAgent(),
      });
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
    return tab;
  }

  wireTab(ctx, tab) {
    const wc = tab.view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (isSafeWebUrl(url)) {
        this.createTab(ctx, { url, privateMode: tab.privateMode }).catch(() => {});
      } else if (/^(mailto|tel):/i.test(url)) {
        this.confirmExternal(ctx, url);
      }
      return { action: 'deny' };
    });
    const guardNavigation = (event, url) => {
      if (isSafeWebUrl(url) || url === 'about:blank') return;
      event.preventDefault();
      if (/^(mailto|tel):/i.test(url)) this.confirmExternal(ctx, url);
      else {
        tab.error = {
          title: 'لم يُفتح الرابط',
          message: 'نوع الرابط غير مدعوم أو غير آمن (' + str(url, 80) + ').',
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
    wc.on('certificate-error', (event, url, error) => {
      event.preventDefault();
      tab.loading = false;
      tab.error = {
        title: 'شهادة أمان غير صالحة',
        message: 'أوقفنا فتح «' + (hostOf(url) || url) + '» لأن شهادته غير موثوقة (' + str(error, 80) +
          '). لا يوجد تجاوز لهذا التحذير في ملفات الحماية.',
        url,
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
      if (url && url !== 'about:blank') {
        tab.url = url;
        tab.newTabPage = false;
        if (!tab.privateMode && isSafeWebUrl(url)) this.recordHistory(ctx, url, tab.title);
      }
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
    wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // -3 = aborted by user/navigation
      tab.loading = false;
      tab.error = {
        title: 'تعذّر فتح الصفحة',
        message: this.loadErrorMessage(errorCode, errorDescription, validatedURL),
        url: validatedURL || tab.url,
        code: errorCode,
      };
      this.layout(ctx);
      this.pushState(ctx);
    });
    wc.on('found-in-page', (event, result) => {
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
    const engine = ctx.library.searchEngine || 'google';
    let url = str(input, 4096).trim();
    if (!url) {
      tab.newTabPage = true;
      tab.error = null;
      this.layout(ctx);
      this.pushState(ctx);
      return;
    }
    if (!isSafeWebUrl(url) && url !== 'about:blank') {
      let addressed = '';
      try { addressed = libraryLib.webAddress(url, engine); } catch (_) { addressed = ''; }
      url = addressed && (isSafeWebUrl(addressed) || addressed === 'about:blank')
        ? addressed
        : webAddress(url, engine);
    }
    tab.error = null;
    tab.newTabPage = url === 'about:blank';
    tab.url = url === 'about:blank' ? '' : url;
    tab.pendingUrl = '';
    tab.view.webContents.loadURL(url).catch(() => {});
    this.layout(ctx);
    this.pushState(ctx);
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
      url: str(item.getURL(), 4096),
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      privateMode,
      startedAt: Date.now(),
    };
    ctx.downloads.set(record.id, record);
    item.on('updated', (event, state) => {
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      this.pushState(ctx);
    });
    item.once('done', (event, state) => {
      record.receivedBytes = item.getReceivedBytes();
      record.state = state; // completed | cancelled | interrupted
      record.finishedAt = Date.now();
      if (!privateMode) {
        ctx.library.downloads = [Object.assign({}, record, { privateMode: undefined })]
          .concat(ctx.library.downloads || []).slice(0, 200);
        this.persistLibrary(ctx);
      }
      ctx.toast = state === 'completed'
        ? 'اكتمل تنزيل «' + fileName + '».'
        : 'لم يكتمل تنزيل «' + fileName + '».';
      this.pushState(ctx);
    });
    ctx.toast = 'بدأ تنزيل «' + fileName + '» إلى مجلد تنزيلات الملف.';
    this.pushState(ctx);
  }

  showContextMenu(ctx, tab, params) {
    const items = [];
    const link = str(params.linkURL, 4096);
    const src = str(params.srcURL, 4096);
    const selection = str(params.selectionText, 2000).trim();
    if (link && isSafeWebUrl(link)) {
      items.push(
        { label: 'فتح الرابط في تبويب جديد', click: () => this.createTab(ctx, { url: link, privateMode: tab.privateMode }).catch(() => {}) },
        { label: 'فتح الرابط في تبويب خاص', click: () => this.createTab(ctx, { url: link, privateMode: true }).catch(() => {}) },
        { label: 'نسخ عنوان الرابط', click: () => clipboard.writeText(link) },
        { label: 'حفظ الرابط باسم…', click: () => this.saveUrlAs(ctx, tab, link) },
        { type: 'separator' },
      );
    }
    if (src && isSafeWebUrl(src) && params.mediaType === 'image') {
      items.push(
        { label: 'فتح الصورة في تبويب جديد', click: () => this.createTab(ctx, { url: src, privateMode: tab.privateMode }).catch(() => {}) },
        { label: 'نسخ عنوان الصورة', click: () => clipboard.writeText(src) },
        { label: 'حفظ الصورة باسم…', click: () => this.saveUrlAs(ctx, tab, src) },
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
    items.push(
      { label: 'رجوع', enabled: tab.canGoBack, click: () => this.goBack(ctx, tab) },
      { label: 'تقدم', enabled: tab.canGoForward, click: () => this.goForward(ctx, tab) },
      { label: 'تحديث', click: () => tab.view.webContents.reload() },
      { type: 'separator' },
      {
        label: tab.privateMode ? 'تبويب خاص جديد' : 'تبويب جديد',
        click: () => this.createTab(ctx, { privateMode: tab.privateMode }).catch(() => {}),
      },
    );
    Menu.buildFromTemplate(items).popup({ window: ctx.win });
  }

  async saveUrlAs(ctx, tab, url) {
    const ses = tab.privateMode ? ctx.privateSession : ctx.session;
    ses.downloadURL(url);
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
    if (input.type !== 'keyDown') return false;
    const key = String(input.key || '').toLowerCase();
    const ctrl = input.control || input.meta;
    const send = (action) => {
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('browser:shortcut', action);
    };
    if (ctrl && key === 't') { this.createTab(ctx, { privateMode: Boolean(input.shift) }).catch(() => {}); return true; }
    if (ctrl && key === 'w') { this.closeTab(ctx, tab.id); return true; }
    if (ctrl && key === 'tab') { this.cycleTab(ctx, input.shift ? -1 : 1); return true; }
    if (ctrl && /^[1-9]$/.test(key)) {
      const target = ctx.tabOrder[Number(key) - 1];
      if (target) this.selectTab(ctx, target);
      return true;
    }
    if (ctrl && key === 'l') { send('focus-address'); return true; }
    if ((ctrl && key === 'r') || key === 'f5') { tab.view.webContents.reload(); return true; }
    if (ctrl && key === 'f') { send('find'); return true; }
    if (ctrl && key === 'd') { this.toggleBookmark(ctx, tab); return true; }
    if (ctrl && key === 'h') { send('history'); return true; }
    if (ctrl && key === 'j') { send('downloads'); return true; }
    if (input.alt && key === 'arrowleft') { this.goBack(ctx, tab); return true; }
    if (input.alt && key === 'arrowright') { this.goForward(ctx, tab); return true; }
    if (ctrl && (key === '+' || key === '=')) { this.zoom(ctx, tab, 0.5); return true; }
    if (ctrl && key === '-') { this.zoom(ctx, tab, -0.5); return true; }
    if (ctrl && key === '0') { tab.view.webContents.setZoomLevel(0); return true; }
    return false;
  }

  zoom(ctx, tab, delta) {
    const level = Math.max(-3, Math.min(5, tab.view.webContents.getZoomLevel() + delta));
    tab.view.webContents.setZoomLevel(level);
  }

  cycleTab(ctx, direction) {
    const index = ctx.tabOrder.indexOf(ctx.activeTabId);
    if (index < 0 || !ctx.tabOrder.length) return;
    const next = ctx.tabOrder[(index + direction + ctx.tabOrder.length) % ctx.tabOrder.length];
    this.selectTab(ctx, next);
  }

  selectTab(ctx, tabId) {
    const tab = ctx.tabs.get(tabId);
    if (!tab) return;
    ctx.activeTabId = tabId;
    if (tab.pendingUrl) this.navigateTab(ctx, tab, tab.pendingUrl);
    this.layout(ctx);
    this.pushState(ctx);
    if (!tab.newTabPage && !tab.error) tab.view.webContents.focus();
  }

  closeTab(ctx, tabId) {
    const tab = ctx.tabs.get(tabId);
    if (!tab) return;
    ctx.tabs.delete(tabId);
    const index = ctx.tabOrder.indexOf(tabId);
    ctx.tabOrder = ctx.tabOrder.filter((id) => id !== tabId);
    try { ctx.win.contentView.removeChildView(tab.view); } catch (_) {}
    try { tab.view.webContents.close(); } catch (_) {}
    if (!ctx.tabOrder.length) {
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

  recordHistory(ctx, url, title) {
    if (ctx.library.rememberHistory === false) return;
    const history = (ctx.library.history || []).filter((entry) => entry.url !== url);
    history.unshift({ url, title: str(title, 300) || hostOf(url), time: Date.now() });
    ctx.library.history = history.slice(0, 500);
    this.persistLibrary(ctx);
  }

  toggleBookmark(ctx, tab) {
    if (!tab || tab.privateMode || !isSafeWebUrl(tab.url)) {
      ctx.toast = 'لا يمكن حفظ إشارة لهذه الصفحة.';
      this.pushState(ctx);
      return;
    }
    const bookmarks = ctx.library.bookmarks || [];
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
      .filter((tab) => tab && !tab.privateMode && isSafeWebUrl(tab.pendingUrl || tab.url));
    ctx.library.tabs = open.map((tab) => ({ url: tab.pendingUrl || tab.url, title: tab.title }));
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
      url: tab.url,
      privateMode: tab.privateMode,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      error: tab.error,
      newTabPage: tab.newTabPage,
      desktopMode: tab.desktopMode,
      findResult: tab.findResult || null,
      bookmarked: (ctx.library.bookmarks || []).some((entry) => entry.url === tab.url),
    }));
    const downloads = Array.from(ctx.downloads.values())
      .concat((ctx.library.downloads || []).filter(
        (saved) => !ctx.downloads.has(saved.id),
      ))
      .slice(0, 100)
      .map((record) => Object.assign({}, record, {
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
        direct: ctx.profile.proxyId === 'direct',
        proxyLabel: ctx.profile.proxyId === 'direct'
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
      bookmarks: ctx.library.bookmarks || [],
      history: ctx.library.history || [],
      downloads,
      settings: {
        searchEngine: ctx.library.searchEngine || 'google',
        theme: ctx.library.theme || 'system',
        desktopMode: ctx.library.desktopMode !== false,
        homePage: ctx.library.homePage || '',
        restoreTabs: ctx.library.restoreTabs !== false,
        rememberHistory: ctx.library.rememberHistory !== false,
      },
      toast: ctx.toast || '',
    };
  }

  pushState(ctx) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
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
    const tab = ctx.tabs.get(str(data.tabId, 128)) || ctx.tabs.get(ctx.activeTabId);
    switch (action) {
      case 'new-tab':
        await this.createTab(ctx, { privateMode: Boolean(data.privateMode), url: str(data.url, 4096) });
        break;
      case 'close-tab':
        this.closeTab(ctx, str(data.tabId, 128));
        break;
      case 'select-tab':
        this.selectTab(ctx, str(data.tabId, 128));
        break;
      case 'navigate':
        if (tab) this.navigateTab(ctx, tab, str(data.input, 4096));
        break;
      case 'back':
        if (tab) this.goBack(ctx, tab);
        break;
      case 'forward':
        if (tab) this.goForward(ctx, tab);
        break;
      case 'reload':
        if (tab) {
          tab.error = null;
          if (tab.url) this.navigateTab(ctx, tab, tab.url);
          else tab.view.webContents.reload();
        }
        break;
      case 'stop':
        if (tab) tab.view.webContents.stop();
        break;
      case 'home':
        if (tab) {
          const home = str(ctx.library.homePage, 4096);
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
        }
        break;
      case 'stop-find':
        if (tab) {
          tab.findResult = null;
          tab.view.webContents.stopFindInPage('clearSelection');
          this.pushState(ctx);
        }
        break;
      case 'toggle-bookmark':
        this.toggleBookmark(ctx, tab);
        break;
      case 'remove-bookmark':
        ctx.library.bookmarks = (ctx.library.bookmarks || []).filter((entry) => entry.url !== str(data.url, 4096));
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      case 'clear-history':
        ctx.library.history = [];
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      case 'remove-history':
        ctx.library.history = (ctx.library.history || []).filter((entry) => entry.url !== str(data.url, 4096));
        this.persistLibrary(ctx);
        this.pushState(ctx);
        break;
      case 'open-download': {
        const record = this.findDownload(ctx, data.id);
        if (!record || !record.path) {
          ctx.toast = 'هذا التنزيل غير موجود على الجهاز.';
        } else if (record.state === 'progressing') {
          ctx.toast = 'التنزيل لم يكتمل بعد.';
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
      case 'delete-download': {
        const record = this.findDownload(ctx, data.id);
        if (record) {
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
          clipboard.writeText(tab.url);
          ctx.toast = 'نُسخ الرابط.';
          this.pushState(ctx);
        }
        break;
      case 'share-email':
        if (tab && tab.url) {
          const subject = encodeURIComponent(tab.title || 'رابط');
          const body = encodeURIComponent(tab.url);
          await shell.openExternal('mailto:?subject=' + subject + '&body=' + body);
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
          const home = str(settings.homePage, 4096).trim();
          if (home && !isSafeWebUrl(home)) {
            ctx.toast = 'الصفحة الرئيسية يجب أن تكون عنوان http أو https كاملًا؛ لم تُحفظ.';
          } else {
            ctx.library.homePage = home;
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
        ctx.toast = 'مُسحت كوكيز وبيانات مواقع هذا الملف محليًا. لن تُرفع الحالة الفارغة إلا عند المزامنة/الإغلاق.';
        this.pushState(ctx);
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

module.exports = { BrowserManager, sanitizeDownloadName };
