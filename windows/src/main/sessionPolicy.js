'use strict';
const { session, dialog } = require('electron');
const injectLib = require('../lib/inject');
const proxyLib = require('../lib/proxy');
const { electronProxyConfig } = proxyLib;
const { assertSessionProxyApplied, prepareEffectiveProxy } = require('./proxyCheck');
const {
  isObject, str, pick, originOf, hostOf, withTimeout,
  realDesktopUserAgent, realWindowsUserAgent, realNavigatorPlatform,
} = require('./util');

// Hard deadlines for every external step in the open path: a step that
// never answers must surface as a named Arabic error, never as a profile
// stuck on «جارٍ الفتح…» forever.
const SET_PROXY_TIMEOUT_MS = 10000;
const FORWARDER_VERIFY_TIMEOUT_MS = 15000;
const CDP_COMMAND_TIMEOUT_MS = 5000;
const BLANK_LOAD_TIMEOUT_MS = 10000;

const PERMISSION_LABELS = {
  geolocation: 'معرفة موقعك',
  notifications: 'إرسال إشعارات',
  media: 'استخدام الكاميرا والميكروفون',
  'mediaKeySystem': 'تشغيل محتوى محمي (DRM)',
  midi: 'الوصول إلى أجهزة MIDI',
  midiSysex: 'الوصول الكامل إلى أجهزة MIDI',
  pointerLock: 'قفل مؤشر الفأرة',
  fullscreen: 'العرض بملء الشاشة',
  openExternal: 'فتح تطبيق خارجي',
  'clipboard-read': 'قراءة الحافظة',
  'clipboard-sanitized-write': 'الكتابة في الحافظة',
  'display-capture': 'مشاركة الشاشة',
  'window-management': 'إدارة النوافذ',
  idleDetection: 'كشف خمول الجهاز',
  fileSystem: 'الوصول إلى ملفاتك',
  hid: 'الوصول إلى أجهزة HID',
  serial: 'الوصول إلى المنافذ التسلسلية',
  usb: 'الوصول إلى أجهزة USB',
  bluetooth: 'الوصول إلى البلوتوث',
  keyboardLock: 'قفل لوحة المفاتيح',
  wakeLock: 'منع إطفاء الشاشة',
  'storage-access': 'الوصول إلى تخزين موقع آخر',
  'top-level-storage-access': 'الوصول إلى تخزين موقع آخر',
};

// Permissions that are never granted silently and never remembered as allowed
// without an explicit prompt each time.
const ALWAYS_PROMPT = new Set(['media', 'display-capture', 'fileSystem', 'hid', 'serial', 'usb', 'bluetooth']);
const ALWAYS_DENY = new Set(['openExternal', 'idleDetection', 'window-management', 'keyboardLock']);

const configuredSessions = new WeakMap();
const injectionScripts = new WeakMap(); // webContents -> CDP script identifier

function profilePartition(profileId, privateMode, nonce) {
  const safe = String(profileId).replace(/[^A-Za-z0-9._-]/g, '_');
  if (privateMode) return 'profile-' + safe + '-private-' + (nonce || 'window');
  return 'persist:profile-' + safe;
}

function getProfileSession(profileId, privateMode, nonce) {
  return session.fromPartition(profilePartition(profileId, privateMode, nonce), { cache: true });
}

function windowsUserAgent(env) {
  const fp = isObject(env.windowsFingerprint) ? env.windowsFingerprint : {};
  return str(pick(fp, ['userAgent', 'ua'], ''), 512);
}

function effectiveUserAgent(env, desktopMode, androidUa, hostOptions) {
  if (!desktopMode && androidUa) return androidUa;
  // No-isolation shows the real device, so the UA follows the host OS
  // (Linux: "X11; Linux x86_64"). Isolation keeps the profile's Windows
  // identity on every host — that identity is intentional, not host data.
  if (env.highProtectionNoIsolation) return realDesktopUserAgent(hostOptions);
  return windowsUserAgent(env) || realWindowsUserAgent();
}

/** navigator.platform matching effectiveUserAgent for the same mode. */
function effectiveNavigatorPlatform(env, desktopMode, hostOptions) {
  if (!desktopMode) return 'Linux armv8l';
  if (env.highProtectionNoIsolation) return realNavigatorPlatform(hostOptions);
  return 'Win32';
}

/**
 * Configures a profile session: proxy (fail-closed, no direct fallback),
 * Accept-Language, request scheme blocking, site permissions with Arabic
 * prompts remembered per profile, and the download delegate.
 */
async function configureSession(options) {
  const ses = options.session;
  const profile = options.profile;
  const env = options.env;
  // Throws a clear Arabic error for an invalid proxied profile before any
  // session state is touched; only protocol 'direct' yields mode 'direct'.
  const directConfig = electronProxyConfig(profile);
  const existing = configuredSessions.get(ses);
  if (existing) {
    existing.profile = profile;
    existing.env = env;
    existing.getParentWindow = options.getParentWindow;
    existing.onDownload = options.onDownload;
    existing.permissions = options.permissions;
    existing.savePermission = options.savePermission;
  }
  const state = existing || {
    profile,
    env,
    getParentWindow: options.getParentWindow,
    onDownload: options.onDownload,
    permissions: options.permissions || {},
    savePermission: options.savePermission || (() => {}),
    forwarder: null,
  };
  configuredSessions.set(ses, state);

  // Reconfiguring a session (reopen, proxy change) must not leak the old
  // forwarder or leave the old authenticated upstream reachable: close it
  // first, so during setup the session points at a dead loopback port
  // (fail-closed) rather than at the previous proxy.
  if (state.forwarder) {
    const stale = state.forwarder;
    state.forwarder = null;
    await stale.close().catch(() => {});
  }
  // Authenticated SOCKS5: start this session's local forwarder (Chromium
  // cannot do SOCKS5 username/password); the session will point at
  // 127.0.0.1:<ephemeral>. Everything else keeps the direct Chromium path.
  let prepared = null;
  try {
    prepared = directConfig.mode === 'direct'
      ? { forwarder: null, effectiveProfile: profile, config: directConfig }
      : await prepareEffectiveProxy(profile);
    state.forwarder = prepared.forwarder;
    await withTimeout(ses.setProxy(prepared.config), SET_PROXY_TIMEOUT_MS,
      'انتهت مهلة تطبيق البروكسي على الجلسة؛ لن يُفتح الملف دون بروكسي.');
    if (prepared.config.mode !== 'direct') {
      // Fail-closed: Chromium must report exactly the expected proxy for an
      // https URL (type/host/port, never DIRECT) — the profile's own proxy,
      // or the local forwarder for authenticated SOCKS5.
      await assertSessionProxyApplied(ses, profile, prepared.effectiveProfile);
    }
    if (prepared.forwarder) {
      // resolveProxy only proves Chromium points at the forwarder; prove
      // the upstream itself with a real CONNECT through it (auth included)
      // before any tab can load. Failure closes the forwarder below,
      // leaving the session aimed at a dead loopback port: fail-closed.
      const probeUrl = new URL(proxyLib.RESOLVE_PROXY_URL);
      await withTimeout(prepared.forwarder.verify({
        host: probeUrl.hostname,
        port: Number(probeUrl.port) || 443,
      }), FORWARDER_VERIFY_TIMEOUT_MS,
      'انتهت مهلة التحقق من اتصال البروكسي؛ لن يُفتح الملف دون بروكسي موثّق.');
    }
  } catch (error) {
    if (prepared && prepared.forwarder) {
      if (state.forwarder === prepared.forwarder) state.forwarder = null;
      await prepared.forwarder.close().catch(() => {});
    }
    if (error && /[\u0600-\u06FF]/.test(error.message || '')) throw error;
    const wrapped = new Error('تعذّر تطبيق بروكسي الملف على الجلسة؛ لن يُفتح الملف دون بروكسي. تحقق من إعدادات البروكسي ثم حاول مجددًا.');
    wrapped.code = 'PROXY_NOT_APPLIED';
    throw wrapped;
  }
  const ua = effectiveUserAgent(env, true, '');
  try { ses.setUserAgent(ua, env.acceptLanguage || env.language || 'en-US'); } catch (_) {}

  if (!existing) {
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = Object.assign({}, details.requestHeaders);
      headers['Accept-Language'] = state.env.acceptLanguage || state.env.language || 'en-US';
      callback({ requestHeaders: headers });
    });
    ses.webRequest.onBeforeRequest((details, callback) => {
      const url = String(details.url || '');
      const blocked = /^(file|javascript|chrome|devtools|view-source):/i.test(url);
      callback({ cancel: blocked });
    });
    ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      if (ALWAYS_DENY.has(permission)) return false;
      if (permission === 'geolocation' && state.env.locationMode === 'off') return false;
      const origin = originOf(requestingOrigin) || requestingOrigin || '';
      const remembered = state.permissions[origin] && state.permissions[origin][permission];
      if (remembered !== undefined) return Boolean(remembered);
      // Notification.permission and friends read as "default" until granted.
      return false;
    });
    ses.setPermissionRequestHandler(async (webContents, permission, callback, details) => {
      const finish = (allowed) => callback(Boolean(allowed));
      try {
        if (ALWAYS_DENY.has(permission)) return finish(false);
        if (permission === 'geolocation' && state.env.locationMode === 'off') return finish(false);
        const origin = originOf(details && details.requestingUrl) || '';
        const remembered = state.permissions[origin] && state.permissions[origin][permission];
        if (remembered !== undefined && !ALWAYS_PROMPT.has(permission)) return finish(remembered);
        const label = PERMISSION_LABELS[permission] || permission;
        const host = hostOf(details && details.requestingUrl) || origin || 'هذا الموقع';
        const parent = state.getParentWindow ? state.getParentWindow() : null;
        const result = await dialog.showMessageBox(parent, {
          type: 'question',
          title: 'طلب إذن — ' + state.profile.name,
          message: 'يطلب «' + host + '» إذن: ' + label,
          detail: permission === 'geolocation'
            ? 'سيحصل الموقع على إحداثيات ملف التصفح المختارة فقط، لا موقع جهازك الحقيقي.'
            : 'يمكنك تغيير هذا القرار لاحقًا من إعدادات أذونات الملف.',
          buttons: ['سماح', 'حظر'],
          defaultId: 1,
          cancelId: 1,
          checkboxLabel: 'تذكّر اختياري لهذا الملف',
          checkboxChecked: true,
          noLink: true,
        });
        const allowed = result.response === 0;
        if (result.checkboxChecked && origin && !ALWAYS_PROMPT.has(permission)) {
          if (!isObject(state.permissions[origin])) state.permissions[origin] = {};
          state.permissions[origin][permission] = allowed;
          state.savePermission(origin, permission, allowed);
        }
        return finish(allowed);
      } catch (_) {
        return finish(false);
      }
    });
    ses.on('will-download', (event, item, webContents) => {
      if (state.onDownload) state.onDownload(event, item, webContents);
    });
  }
  return ses;
}

/** This session's live SOCKS5 forwarder, or null. */
function getSessionForwarder(ses) {
  const state = configuredSessions.get(ses);
  return state ? state.forwarder || null : null;
}

/**
 * Closes a session's SOCKS5 forwarder (profile window closed / open
 * failed). With `expected`, only closes when that exact forwarder is
 * still the session's current one, so a late cleanup from a previous
 * window can never kill a reopened profile's fresh forwarder on the same
 * persisted session. Idempotent; the session keeps pointing at the dead
 * loopback port until reconfigured, which fails closed.
 */
async function releaseSessionProxy(ses, expected) {
  const state = configuredSessions.get(ses);
  if (!state || !state.forwarder) return false;
  if (expected !== undefined && state.forwarder !== expected) return false;
  const forwarder = state.forwarder;
  state.forwarder = null;
  await forwarder.close().catch(() => {});
  return true;
}

function webrtcPolicy(env) {
  // Electron/Chromium ICE policy mapping (documented in docs/WINDOWS_BROWSER.md):
  // - proxy:    disable_non_proxied_udp  (UDP only via the proxy path)
  // - disabled: disable_non_proxied_udp + injected RTC block (see inject env)
  // - public:   default_public_interface_only (no host/LAN candidates)
  if (env.webrtcMode === 'public') return 'default_public_interface_only';
  return 'disable_non_proxied_udp';
}

function userAgentMetadata(env, userAgent) {
  const fp = isObject(env.windowsFingerprint) ? env.windowsFingerprint : {};
  const chrome = str(pick(fp, ['chromeVersion', 'browserVersion'], ''), 40) ||
    (process.versions && process.versions.chrome) || '130.0.0.0';
  const major = chrome.split('.')[0];
  const brands = [
    { brand: 'Chromium', version: major },
    { brand: 'Google Chrome', version: major },
    { brand: 'Not?A_Brand', version: '99' },
  ];
  return {
    brands,
    fullVersionList: brands.map((entry) => ({
      brand: entry.brand,
      version: entry.brand === 'Not?A_Brand' ? '99.0.0.0' : chrome,
    })),
    fullVersion: chrome,
    platform: 'Windows',
    platformVersion: str(pick(fp, ['platformVersion', 'osVersion'], '15.0.0'), 40),
    architecture: 'x86',
    bitness: '64',
    model: '',
    mobile: false,
    wow64: false,
  };
}

/**
 * Attaches CDP to a tab: fingerprint injection on every new document/frame,
 * timezone + locale + geolocation overrides, UA/Client-Hints override, and
 * (isolation only) device-metrics override for screen size and DPR.
 * Throws on failure so the caller can fail closed instead of browsing bare.
 */
async function attachInjection(webContents, env, options) {
  const opts = options || {};
  const desktopMode = opts.desktopMode !== false;
  const userAgent = opts.userAgent || effectiveUserAgent(env, desktopMode, opts.androidUserAgent || '');
  let script = '';
  try {
    script = injectLib.buildInjectionScript(env);
  } catch (error) {
    throw new Error('تعذّر بناء سكربت حماية البصمة؛ لن يُفتح التبويب دون حماية.');
  }
  // Chromium's CDP domains do not answer until the WebContents has a
  // committed document: Page.enable on a fresh WebContentsView that never
  // navigated hangs forever (observed on Linux/Zorin: profile stuck on
  // «جارٍ الفتح…», no window). Commit about:blank first — it carries no
  // web content and the session proxy is already configured, so nothing
  // leaks — then attach; addScriptToEvaluateOnNewDocument still applies
  // to every subsequent real navigation.
  if (!webContents.getURL()) {
    await withTimeout(webContents.loadURL('about:blank'), BLANK_LOAD_TIMEOUT_MS,
      'انتهت مهلة تجهيز التبويب؛ لم يُفتح الملف. حاول مجددًا.');
  }
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  const send = (method, params) => withTimeout(
    dbg.sendCommand(method, params || {}), CDP_COMMAND_TIMEOUT_MS,
    'انتهت مهلة خطوة حماية البصمة (' + method + ')؛ لن يُفتح التبويب دون حماية.');
  await send('Page.enable');
  await send('Network.enable');
  const previousScript = injectionScripts.get(webContents);
  if (previousScript) {
    try {
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: previousScript });
    } catch (_) {}
    injectionScripts.delete(webContents);
  }
  if (script) {
    const added = await send('Page.addScriptToEvaluateOnNewDocument', { source: String(script) });
    if (added && added.identifier) injectionScripts.set(webContents, added.identifier);
  }
  try {
    await send('Emulation.setTimezoneOverride', { timezoneId: env.timeZone || 'UTC' });
  } catch (_) {}
  try {
    const locale = (env.languages && env.languages[0]) || 'en-US';
    await send('Emulation.setLocaleOverride', { locale });
  } catch (_) {}
  try {
    if (['custom', 'resolved'].includes(env.locationMode) &&
        Number.isFinite(Number(env.latitude)) && Number.isFinite(Number(env.longitude))) {
      await send('Emulation.setGeolocationOverride', {
        latitude: Number(env.latitude),
        longitude: Number(env.longitude),
        accuracy: 50,
      });
    } else {
      await send('Emulation.clearGeolocationOverride');
    }
  } catch (_) {}
  try {
    const params = {
      userAgent,
      acceptLanguage: env.acceptLanguage || env.language || 'en-US',
      platform: effectiveNavigatorPlatform(env, desktopMode),
    };
    // UA-CH metadata is only overridden for the isolated Windows identity.
    // In no-isolation mode Chromium's native metadata already describes the
    // real host (Linux on Linux), which is exactly what must be shown.
    if (desktopMode && !env.highProtectionNoIsolation) {
      params.userAgentMetadata = userAgentMetadata(env, userAgent);
    }
    await send('Network.setUserAgentOverride', params);
  } catch (_) {}
  await applyDeviceMetrics(webContents, env, desktopMode);
  try { webContents.setWebRTCIPHandlingPolicy(webrtcPolicy(env)); } catch (_) {}
  try { webContents.setUserAgent(userAgent); } catch (_) {}
  return { userAgent };
}

async function applyDeviceMetrics(webContents, env, desktopMode) {
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) return;
  const send = (method, params) => withTimeout(
    dbg.sendCommand(method, params || {}), CDP_COMMAND_TIMEOUT_MS,
    'انتهت مهلة ضبط أبعاد الشاشة (' + method + ').');
  try {
    if (!desktopMode) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: 412,
        height: 915,
        deviceScaleFactor: 2.625,
        mobile: true,
      });
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      return;
    }
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    if (env.highProtectionNoIsolation) {
      await send('Emulation.clearDeviceMetricsOverride');
      return;
    }
    const fp = isObject(env.windowsFingerprint) ? env.windowsFingerprint : {};
    const screen = isObject(fp.screen) ? fp.screen : fp;
    const width = Number(pick(screen, ['width', 'screenWidth', 'availWidth'], 0));
    const height = Number(pick(screen, ['height', 'screenHeight', 'availHeight'], 0));
    const dpr = Number(pick(screen, ['devicePixelRatio', 'pixelRatio', 'dpr'], 1)) || 1;
    if (width >= 320 && height >= 320) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: Math.round(width),
        height: Math.round(height),
        deviceScaleFactor: dpr,
        mobile: false,
      });
    } else {
      await send('Emulation.clearDeviceMetricsOverride');
    }
  } catch (_) {}
}

module.exports = {
  PERMISSION_LABELS,
  profilePartition,
  getProfileSession,
  configureSession,
  getSessionForwarder,
  releaseSessionProxy,
  attachInjection,
  applyDeviceMetrics,
  effectiveUserAgent,
  effectiveNavigatorPlatform,
  windowsUserAgent,
  webrtcPolicy,
};
