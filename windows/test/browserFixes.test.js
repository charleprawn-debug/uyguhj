'use strict';
/**
 * Regression tests for the browser-window/portal fix batch: logout/quit
 * during open, open-while-closing, stateDownloadFailed guards, credential
 * stripping, private permissions/session, error retry, closing freeze,
 * download cancel/delete, restore selection, find clearing, honest
 * success messages, and settings-panel preservation.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  BrowserManager,
  stripUrlCredentials,
  hasUrlCredentials,
  resolveAddressInput,
  discardPermissions,
  planTabRestore,
  MAX_URL_LENGTH,
  STATE_DOWNLOAD_FAILED_MESSAGE,
} = require('../src/main/browserWindow');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function makeManager(overrides = {}) {
  const permissions = overrides.permissions || {
    'https://example.com': { geolocation: true },
  };
  const calls = { uploadState: 0, uploadProfile: 0, saveData: 0 };
  const manager = new BrowserManager({
    store: {
      getPermissions: () => permissions,
      setPermission: () => {},
      saveData: () => { calls.saveData += 1; },
      setLibrary: () => {},
      saveSyncMeta: () => {},
      getLibrary: () => null,
    },
    sync: {
      uploadState: async () => {
        calls.uploadState += 1;
        return { uploaded: true, cookieCount: 3 };
      },
      uploadProfile: async () => { calls.uploadProfile += 1; },
    },
    getEmail: () => 'user@example.com',
    downloadsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'priva-dl-')),
    preloadPath: 'preload.js',
    chromeHtmlPath: 'browser.html',
  });
  manager.persistLibrary = () => {};
  return { manager, permissions, calls };
}

function makeTab(id, options = {}) {
  const loaded = [];
  const tab = {
    id,
    privateMode: Boolean(options.privateMode),
    title: options.title || 'تبويب',
    url: options.url || '',
    pendingUrl: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: options.error || null,
    newTabPage: Boolean(options.newTabPage),
    desktopMode: true,
    findText: options.findText || '',
    findResult: options.findResult || null,
    loaded,
    findCleared: 0,
    view: {
      setVisible: () => {},
      setBounds: () => {},
      webContents: {
        loadURL: async (url) => { loaded.push(url); },
        reload: () => { loaded.push('reload:'); },
        stop: () => {},
        close: () => {},
        focus: () => {},
        stopFindInPage: () => { tab.findCleared += 1; },
        findInPage: () => {},
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      },
    },
  };
  return tab;
}

function makeCtx(manager, tabs = []) {
  const cleared = { storage: 0, cache: 0, auth: 0 };
  const ctx = {
    profile: {
      id: 'p1', name: 'P', proxyId: 'direct', protocol: 'direct', host: '', port: 0,
    },
    env: {
      language: 'ar', timeZone: 'Asia/Damascus', locationMode: 'off',
      webrtcMode: 'disabled', networkType: 'wifi',
      highProtectionNoIsolation: false,
    },
    email: 'user@example.com',
    session: {
      clearStorageData: async () => { cleared.storage += 1; },
      clearCache: async () => { cleared.cache += 1; },
      clearAuthCache: async () => { cleared.auth += 1; },
    },
    privateSession: {
      clearStorageData: async () => { cleared.storage += 10; },
      clearCache: async () => { cleared.cache += 10; },
      clearAuthCache: async () => { cleared.auth += 10; },
    },
    win: {
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      hide: () => { ctx.hidden = true; },
      show: () => {},
      focus: () => {},
      destroy: () => {},
      getContentBounds: () => ({ width: 1000, height: 800 }),
      contentView: { removeChildView: () => {}, addChildView: () => {} },
      webContents: { id: 1, send: (channel, payload) => { ctx.sent.push({ channel, payload }); } },
    },
    tabs: new Map(tabs.map((tab) => [tab.id, tab])),
    tabOrder: tabs.map((tab) => tab.id),
    activeTabId: tabs.length ? tabs[0].id : null,
    library: {
      bookmarks: [{ url: 'https://user:pass@bm.example/', title: 'BM' }],
      history: [],
      tabs: [{ url: 'https://keep.example/', title: 'Keep' }],
      selectedTab: 0,
      downloads: [],
      searchEngine: 'google',
      theme: 'system',
      desktopMode: true,
      homePage: '',
      restoreTabs: true,
      rememberHistory: true,
    },
    downloads: new Map(),
    chromeHeight: 104,
    contentHidden: false,
    closing: false,
    opening: false,
    cancelled: false,
    stateDownloadFailed: false,
    preserveRestoreTabs: false,
    privateResetPromise: null,
    toast: '',
    sent: [],
    cleared,
  };
  manager.windows.set(ctx.profile.id, ctx);
  return ctx;
}

function sentToasts(ctx) {
  return ctx.sent
    .filter((entry) => entry.channel === 'browser:state' && entry.payload.toast)
    .map((entry) => entry.payload.toast);
}

test('resolveAddressInput strips credentials and never builds credential URLs', () => {
  assert.deepEqual(resolveAddressInput('user:secret@example.com/path', 'google'), {
    kind: 'url', url: 'https://example.com/path', strippedCredentials: true,
  });
  assert.deepEqual(resolveAddressInput('https://user:pass@example.com/x', 'google'), {
    kind: 'url', url: 'https://example.com/x', strippedCredentials: true,
  });
  assert.equal(stripUrlCredentials('https://u:p@h.example/a?b=1'), 'https://h.example/a?b=1');
  assert.equal(hasUrlCredentials('user:secret@h.example'), true);
  assert.equal(hasUrlCredentials('https://h.example/'), false);
});

test('resolveAddressInput: invalid is an error, words search, blank is blank, long is not truncated', () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'http://exa mple.com',
    'https://example.com:bad/']) {
    const decision = resolveAddressInput(bad, 'google');
    assert.equal(decision.kind, 'error', bad);
    assert.ok(!decision.message.includes('secret'));
  }
  assert.equal(resolveAddressInput('', 'google').kind, 'blank');
  assert.equal(resolveAddressInput('about:blank', 'google').kind, 'blank');
  assert.match(resolveAddressInput('hello world', 'google').url, /google\.com\/search/);
  const long = 'https://example.com/' + 'a'.repeat(MAX_URL_LENGTH);
  const decision = resolveAddressInput(long, 'google');
  assert.equal(decision.kind, 'error');
  assert.match(decision.message, /لم يُقتطع/);
  const okLong = 'https://example.com/' + 'a'.repeat(5000);
  assert.equal(resolveAddressInput(okLong, 'google').url, okLong);
});

test('discardPermissions remembers nothing (private-tab decisions)', () => {
  const perms = discardPermissions();
  perms['https://example.com'] = { geolocation: true };
  assert.equal(perms['https://example.com'], undefined);
  assert.deepEqual(Object.keys(perms), []);
});

test('planTabRestore honours selectedTab with clamping', () => {
  assert.equal(planTabRestore(['a', 'b', 'c'], 2).selectedIndex, 2);
  assert.equal(planTabRestore(['a', 'b'], 9).selectedIndex, 1);
  assert.equal(planTabRestore(['a', 'b'], -3).selectedIndex, 0);
  assert.equal(planTabRestore([], 0).selectedIndex, -1);
});

test('waitForExistingWindow waits out closing and opening windows', async () => {
  const { manager } = makeManager();
  const ctx = makeCtx(manager, []);
  ctx.closing = true;
  let release;
  ctx.closePromise = new Promise((resolve) => { release = resolve; })
    .then(() => manager.windows.delete('p1'));
  let settled = false;
  const waiting = manager.waitForExistingWindow('p1').then((live) => {
    settled = true;
    return live;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'must not proceed while closing');
  release();
  assert.equal(await waiting, false);
  assert.equal(manager.isClosing('p1'), false);
});

test('navigateTab: invalid shows error, blank zeroes url, credentials stripped', () => {
  const { manager } = makeManager();
  const tab = makeTab('t1', { url: 'https://old.example/' });
  const ctx = makeCtx(manager, [tab]);

  manager.navigateTab(ctx, tab, 'javascript:alert(1)');
  assert.equal(tab.error.title, 'عنوان غير صالح');
  assert.equal(tab.url, 'https://old.example/');
  assert.deepEqual(tab.loaded, []);

  manager.navigateTab(ctx, tab, 'user:secret@new.example/page');
  assert.equal(tab.url, 'https://new.example/page');
  assert.deepEqual(tab.loaded, ['https://new.example/page']);
  assert.ok(sentToasts(ctx).some((toast) => /أزلنا بيانات الدخول/.test(toast)));

  manager.navigateTab(ctx, tab, '');
  assert.equal(tab.url, '');
  assert.equal(tab.newTabPage, true);
  assert.equal(tab.loaded[tab.loaded.length - 1], 'about:blank');

  manager.navigateTab(ctx, tab, 'about:blank');
  assert.equal(tab.url, '');
});

test('reload retries the failed URL, not the previous page', async () => {
  const { manager } = makeManager();
  const tab = makeTab('t1', {
    url: 'https://old.example/',
    error: { title: 'x', message: 'y', url: 'https://failed.example/page' },
  });
  const ctx = makeCtx(manager, [tab]);
  await manager.action(ctx, 'reload', {});
  assert.deepEqual(tab.loaded, ['https://failed.example/page']);
  assert.equal(tab.error, null);
});

test('closing window freezes actions', async () => {
  const { manager } = makeManager();
  const tab = makeTab('t1', { url: 'https://a.example/' });
  const ctx = makeCtx(manager, [tab]);
  ctx.closing = true;
  await assert.rejects(manager.action(ctx, 'navigate', { input: 'b.example' }),
    /جارٍ إغلاق/);
  await assert.rejects(manager.action(ctx, 'new-tab', {}), /جارٍ إغلاق/);
  await manager.action(ctx, 'layout', { chromeHeight: 120 }); // layout still allowed
  assert.equal(manager.handleShortcut(ctx, tab, { type: 'keyDown', key: 't', control: true }), true);
  assert.deepEqual(tab.loaded, []);
});

test('sync-now respects stateDownloadFailed; clear-permissions revokes; clear-site-data keeps library', async () => {
  const { manager, permissions, calls } = makeManager();
  const tab = makeTab('t1', { url: 'https://a.example/' });
  const ctx = makeCtx(manager, [tab]);
  ctx.stateDownloadFailed = true;
  await manager.action(ctx, 'sync-now', {});
  assert.equal(calls.uploadState, 0);
  assert.ok(sentToasts(ctx).includes(STATE_DOWNLOAD_FAILED_MESSAGE));

  await manager.action(ctx, 'clear-permissions', {});
  assert.deepEqual(permissions, {});
  assert.ok(sentToasts(ctx).some((toast) => /لا توجد أذونات|أُلغيت/.test(toast)));

  permissions['https://x.example'] = { notifications: true };
  const bookmarksBefore = ctx.library.bookmarks;
  await manager.action(ctx, 'clear-site-data', {});
  assert.deepEqual(permissions, {}, 'site-data clear also revokes permissions');
  assert.equal(ctx.library.bookmarks, bookmarksBefore, 'library kept');
  assert.ok(sentToasts(ctx).some((toast) => /بقيت مكتبته/.test(toast)));
});

test('copy/share without URL warn instead of silence', async () => {
  const { manager } = makeManager();
  const tab = makeTab('t1', { url: '', newTabPage: true });
  const ctx = makeCtx(manager, [tab]);
  await manager.action(ctx, 'copy-link', {});
  assert.ok(sentToasts(ctx).some((toast) => /لا يوجد رابط لنسخه/.test(toast)));
  await manager.action(ctx, 'share-email', {});
  assert.ok(sentToasts(ctx).some((toast) => /لا يوجد رابط لمشاركته/.test(toast)));
});

function fakeDownloadItem(url) {
  const item = new EventEmitter();
  item.getFilename = () => 'file.bin';
  item.getURL = () => url;
  item.getTotalBytes = () => 100;
  item.getReceivedBytes = () => 40;
  item.setSavePath = () => {};
  item.cancelled = 0;
  item.cancel = () => { item.cancelled += 1; };
  return item;
}

test('download cancel is real; delete while progressing cancels and never resurrects', async () => {
  const { manager } = makeManager();
  const tab = makeTab('t1', { url: 'https://a.example/' });
  const ctx = makeCtx(manager, [tab]);

  const item1 = fakeDownloadItem('https://user:pass@dl.example/file.bin');
  manager.handleDownload(ctx, item1, tab.view.webContents);
  const [record1] = Array.from(ctx.downloads.values());
  assert.equal(record1.url, 'https://dl.example/file.bin', 'credentials stripped');
  const pub = manager.publicState(ctx).downloads[0];
  assert.equal(pub._item, undefined);
  assert.equal(pub.url, 'https://dl.example/file.bin');

  await manager.action(ctx, 'cancel-download', { id: record1.id });
  assert.equal(item1.cancelled, 1);
  assert.equal(record1.state, 'cancelled');
  item1.emit('done', {}, 'cancelled');

  const item2 = fakeDownloadItem('https://dl.example/other.bin');
  manager.handleDownload(ctx, item2, tab.view.webContents);
  const record2 = Array.from(ctx.downloads.values())
    .find((record) => record.id !== record1.id);
  await manager.action(ctx, 'delete-download', { id: record2.id, deleteFile: false });
  assert.equal(item2.cancelled, 1, 'delete cancels in-flight download');
  item2.emit('done', {}, 'cancelled');
  assert.equal(ctx.downloads.has(record2.id), false);
  assert.ok(!(ctx.library.downloads || []).some((entry) => entry.id === record2.id),
    'deleted record must not resurrect into the library');
});

test('last private tab close wipes the private session', async () => {
  const { manager } = makeManager();
  const normal = makeTab('t1', { url: 'https://a.example/' });
  const priv1 = makeTab('t2', { privateMode: true, url: 'https://b.example/' });
  const priv2 = makeTab('t3', { privateMode: true, url: 'https://c.example/' });
  const ctx = makeCtx(manager, [normal, priv1, priv2]);
  ctx.downloads.set('d1', { id: 'd1', privateMode: true, state: 'completed' });

  manager.closeTab(ctx, 't2');
  assert.equal(ctx.cleared.storage, 0, 'one private tab remains: no wipe yet');
  manager.closeTab(ctx, 't3');
  await ctx.privateResetPromise;
  assert.equal(ctx.cleared.storage, 10, 'private storage wiped');
  assert.equal(ctx.cleared.cache, 10);
  assert.equal(ctx.downloads.has('d1'), false, 'private download records dropped');
});

test('closing last tab preserves restore list; selectTab clears find', () => {
  const { manager } = makeManager();
  const tab1 = makeTab('t1', {
    url: 'https://a.example/', findText: 'x', findResult: { active: 1, total: 2 },
  });
  const tab2 = makeTab('t2', { url: 'https://b.example/' });
  const ctx = makeCtx(manager, [tab1, tab2]);
  manager.selectTab(ctx, 't2');
  assert.equal(tab1.findResult, null);
  assert.equal(tab1.findText, '');
  assert.ok(tab1.findCleared >= 1);

  manager.closeTab(ctx, 't2');
  let closed = false;
  manager.closeContext = async () => { closed = true; };
  manager.closeTab(ctx, 't1');
  assert.equal(closed, true);
  assert.equal(ctx.preserveRestoreTabs, true);
  // Closing t2 saved [t1] as the open set; closing the last tab (t1) must
  // preserve that list instead of wiping it to [] (same as the window X).
  assert.deepEqual(ctx.library.tabs, [{ url: 'https://a.example/', title: 'تبويب' }]);
});

test('history/bookmarks/open-tabs never store credentials', () => {
  const { manager } = makeManager();
  const tab = makeTab('t1', { url: 'https://user:pass@a.example/page' });
  const ctx = makeCtx(manager, [tab]);
  manager.recordHistory(ctx, 'https://user:pass@a.example/page', 'A');
  assert.equal(ctx.library.history[0].url, 'https://a.example/page');
  manager.toggleBookmark(ctx, tab);
  assert.ok(ctx.library.bookmarks.every((entry) => !entry.url.includes('pass')));
  manager.saveOpenTabs(ctx);
  assert.equal(ctx.library.tabs[0].url, 'https://a.example/page');
  assert.equal(ctx.library.selectedTab, 0);
});

test('main: logout/quit gate opens, Alt menu removed, honest sync, expiry state', () => {
  const main = read('src/main/main.js');
  assert.match(main, /Menu\.setApplicationMenu\(null\)/);
  // Logout gates before dialog and clears session only after opens settle.
  const logoutAt = main.indexOf("handlePortal('portal:logout'");
  const gateAt = main.indexOf('logoutInProgress = true;', logoutAt);
  const dialogAt = main.indexOf('dialog.showMessageBox', logoutAt);
  const clearAt = main.indexOf('store.clearSession()', logoutAt);
  assert.ok(gateAt > logoutAt && gateAt < dialogAt && dialogAt < clearAt);
  assert.match(main, /await browserManager\.closeAll\(\);\s*\n\s*await waitForAllOpensToSettle\(\);\s*\n\s*await browserManager\.closeAll\(\);\s*\n\s*store\.clearSession\(\);/);
  // Quit waits/cancels opening profiles too.
  assert.match(main, /browserManager\.windows\.size === 0 && openingProfiles\.size === 0/);
  assert.match(main, /if \(quitting\) throw new Error\('جارٍ إغلاق التطبيق/);
  // Open-while-closing waits.
  assert.match(main, /browserManager\.isClosing\(id\)/);
  // sync-profile guard + honest closed result.
  assert.match(main, /ctx\.stateDownloadFailed[\s\S]{0,200}STATE_DOWNLOAD_FAILED_MESSAGE/);
  assert.match(main, /المزامنة جارية أصلًا؛ لم تُزامن/);
  // Clear profile data keeps library, clears permissions.
  const clearBlock = main.slice(main.indexOf("handlePortal('portal:clear-profile-data'"));
  assert.ok(!clearBlock.slice(0, 900).includes('setLibrary'));
  assert.match(clearBlock.slice(0, 900), /delete permissions\[origin\]/);
  // Session expiry is a first-class state.
  assert.match(main, /authExpired = true;/);
  assert.match(main, /sessionExpiredMessage/);
  // Refresh proxies reports the real outcome.
  assert.match(main, /proxiesOk: proxies\.ok/);
});

test('browserWindow: ctx registered before configure, private permissions discarded', () => {
  const source = read('src/main/browserWindow.js');
  const registerAt = source.indexOf('this.windows.set(profile.id, ctx);');
  const configureAt = source.indexOf('sessionPolicy.configureSession');
  assert.ok(registerAt > 0 && registerAt < configureAt);
  assert.match(source, /permissions: discardPermissions\(\)/);
  assert.match(source, /win\.hide\(\)/);
  assert.match(source, /case 'cancel-download'/);
  assert.match(source, /تنزيل الرابط إلى مجلد تنزيلات الملف/);
  assert.ok(!source.includes('حفظ الرابط باسم'));
});

test('renderers: panel preservation, cancel button, honest toasts, auth guard', () => {
  const browser = read('src/renderer/browser.js');
  assert.match(browser, /preservePanelState\(renderPanel\)/);
  assert.match(browser, /data-preserve|dataset\.preserve/);
  assert.match(browser, /cancel-download/);
  assert.match(browser, /clear-permissions/);
  assert.match(browser, /state\.closing/);
  assert.match(browser, /لا يوجد رابط لنسخه/);
  const portal = read('src/renderer/portal.js');
  assert.match(portal, /if \(authInFlight\) return;/);
  assert.match(portal, /proxiesOk === false/);
  assert.match(portal, /state\.authExpired/);
  assert.match(portal, /ستبقى المكتبة كما هي دون مسح/);
  assert.ok(!portal.includes("showToast('حُدّثت قائمة بروكسيات الحساب.');\n    } catch"),
    'proxy success toast must be conditional');
});
