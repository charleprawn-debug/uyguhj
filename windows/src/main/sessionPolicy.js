'use strict';
const { session, dialog, desktopCapturer } = require('electron');
const injectLib = require('../lib/inject');
const proxyLib = require('../lib/proxy');
const profileLib = require('../lib/profile');
const fingerprintLib = require('../lib/fingerprint');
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
// Harmless permissions that stock Chrome grants without asking. A saved refusal still wins.
const AUTO_ALLOW = new Set(['screen-wake-lock', 'wakeLock', 'fullscreen', 'clipboard-sanitized-write']);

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

function runningChromeVersion(env) {
  // The running Chromium build is the truth; env.chromeVersion is only a
  // fallback for non-Electron contexts (tests).
  const running = (process.versions && process.versions.chrome) || '';
  if (/^\d+(?:\.\d+){1,3}$/.test(running)) return running;
  const fromEnv = env && typeof env.chromeVersion === 'string' ? env.chromeVersion : '';
  return /^\d+(?:\.\d+){1,3}$/.test(fromEnv) ? fromEnv : '';
}

function windowsUserAgent(env) {
  const fp = isObject(env.windowsFingerprint) ? env.windowsFingerprint : {};
  return str(pick(fp, ['userAgent', 'ua'], ''), 512);
}

/**
 * The one device identity for this env+mode (lib/inject resolves it):
 * refreshed Windows identity for isolated desktop, consistent
 * Chrome-on-Android identity for isolated mobile, null for desktop
 * no-isolation. Throws Arabic on mobile+no-isolation (hybrid) and on a
 * missing/incoherent stored fingerprint in isolation.
 */
function deviceIdentity(env, desktopMode) {
  try {
    return injectLib.resolveDeviceIdentity(Object.assign({}, env, {
      desktopMode,
      chromeVersion: runningChromeVersion(env) || undefined,
    }));
  } catch (error) {
    if (error && /[\u0600-\u06FF]/.test(error.message || '')) throw error;
    const wrapped = new Error(
      'بصمة هذا الملف غير صالحة أو غير متسقة؛ لن يُفتح دون هوية كاملة. أعد إنشاء البصمة من إعدادات الملف.');
    wrapped.code = 'FINGERPRINT_INVALID';
    wrapped.cause = error;
    throw wrapped;
  }
}

function effectiveUserAgent(env, desktopMode, androidUa, hostOptions) {
  if (!desktopMode) {
    // Mobile identity is built from the profile's Android preset; the
    // caller-supplied generic Android UA is only a last resort when the
    // env carries neither preset nor seed (attachInjection fails closed
    // before that point in isolation).
    try {
      const identity = deviceIdentity(env, false);
      if (identity) return identity.userAgent;
    } catch (_) {}
    if (androidUa) return androidUa;
    throw new Error('تعذّر بناء هوية الجوال لهذا الملف؛ لن يُفتح بهوية هجينة.');
  }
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

/** Expanded Chrome language list for an env (single source: lib/profile). */
function languagesOf(env) {
  const raw = Array.isArray(env.languages) && env.languages.length
    ? env.languages
    : String(env.acceptLanguage || env.language || 'en-US').split(',');
  return profileLib.expandLanguages(raw);
}

/** q-valued Accept-Language header for an env, matching navigator.languages. */
function acceptLanguageOf(env) {
  return profileLib.formatAcceptLanguage(languagesOf(env));
}

/**
 * Normalizes the shared env object in place from the validated profile:
 * protocol/direct come from protocol alone (never proxyId), languages are
 * the expanded Chrome list, and a stored Windows fingerprint is refreshed
 * to the running Chromium version so a stale Chrome version is never
 * advertised. Throws before any session state is touched when the
 * identity is unusable in isolation.
 */
function normalizeEnvForProfile(env, profile) {
  const proxy = proxyLib.normalizeProxyProfile(profile); // throws on mismatch
  env.protocol = proxy.protocol;
  env.proxyId = profile.proxyId || (proxy.protocol === 'direct' ? 'direct' : 'manual');
  env.direct = proxy.protocol === 'direct';
  env.languages = languagesOf(env);
  env.language = env.languages.join(',');
  env.acceptLanguage = acceptLanguageOf(env);
  if (!env.highProtectionNoIsolation) {
    const identity = deviceIdentity(env, true);
    if (identity && identity.windowsFingerprint) {
      env.windowsFingerprint = identity.windowsFingerprint;
      env.windows = identity.windowsFingerprint;
      env.fingerprint = identity.windowsFingerprint;
    }
  }
  return env;
}

/**
 * Builds sanitized, coherent HTTP request headers for a profile session.
 * Guarantees every request (main frame, subframes, workers, service workers,
 * redirects) carries matching User-Agent, Accept-Language, and Sec-CH-UA*
 * headers and NEVER leaks Electron or app tokens (critical for Google Sign-In
 * and anti-detect consistency).
 */
function buildRequestHeaders(requestHeaders, env, hostOptions) {
  const headers = Object.assign({}, requestHeaders || {});
  const findKey = (targetLower) =>
    Object.keys(headers).find((k) => k.toLowerCase() === targetLower);
  const setHeader = (canonical, value) => {
    const existing = findKey(canonical.toLowerCase());
    if (existing && existing !== canonical) delete headers[existing];
    headers[canonical] = value;
  };
  const hasHeader = (nameLower) => Boolean(findKey(nameLower));

  setHeader('Accept-Language', acceptLanguageOf(env));

  if (env && env.highProtectionNoIsolation) {
    // No-isolation: real host Chrome UA, never leaking Electron/privA tokens.
    const uaKey = findKey('user-agent');
    const curUa = uaKey ? String(headers[uaKey] || '') : '';
    if (!curUa || /\b(Electron|privA|uyguhj)\//i.test(curUa)) {
      setHeader('User-Agent', realDesktopUserAgent(hostOptions));
    }
    // Strip any Electron brand from Sec-CH-UA headers if Chromium added one.
    const chKey = findKey('sec-ch-ua');
    if (chKey && /Electron/i.test(String(headers[chKey] || ''))) {
      const chromeVer = runningChromeVersion(env) || '130.0.0.0';
      const ch = fingerprintLib.userAgentClientHints({
        chromeVersion: chromeVer,
        os: process.platform === 'win32' ? 'Windows 11' : 'Linux',
        platform: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
        mobile: false,
      });
      const map = fingerprintLib.secChUaHeaders(ch);
      setHeader('Sec-CH-UA', map['Sec-CH-UA']);
      if (hasHeader('sec-ch-ua-full-version-list')) {
        setHeader('Sec-CH-UA-Full-Version-List', map['Sec-CH-UA-Full-Version-List']);
      }
    }
    return headers;
  }

  let identity = null;
  try {
    identity = deviceIdentity(env, true);
  } catch (_) {
    identity = null;
  }
  if (identity) {
    const uaKey = findKey('user-agent');
    const curUa = uaKey ? String(headers[uaKey] || '') : '';
    // Keep per-tab mobile UA if CDP already set a valid Mobile Chrome UA;
    // otherwise enforce the profile's desktop UA and strip Electron/privA.
    if (!curUa || /\b(Electron|privA|uyguhj)\//i.test(curUa) || (!/Mobile Safari/.test(curUa) && curUa !== identity.userAgent)) {
      setHeader('User-Agent', identity.userAgent);
    }
    const isMobileReq = /Mobile Safari/.test(String(headers['User-Agent'] || ''));
    let activeHints = identity.uaCh;
    if (isMobileReq) {
      try {
        const mob = deviceIdentity(env, false);
        if (mob && mob.uaCh) activeHints = mob.uaCh;
      } catch (_) {}
    }
    const chHeaders = fingerprintLib.secChUaHeaders(activeHints);
    if (hasHeader('sec-ch-ua') || hasHeader('sec-ch-ua-platform') || hasHeader('sec-ch-ua-mobile')) {
      setHeader('Sec-CH-UA', chHeaders['Sec-CH-UA']);
      setHeader('Sec-CH-UA-Mobile', chHeaders['Sec-CH-UA-Mobile']);
      setHeader('Sec-CH-UA-Platform', chHeaders['Sec-CH-UA-Platform']);
    }
    const highEntropy = [
      'Sec-CH-UA-Full-Version-List',
      'Sec-CH-UA-Full-Version',
      'Sec-CH-UA-Platform-Version',
      'Sec-CH-UA-Arch',
      'Sec-CH-UA-Bitness',
      'Sec-CH-UA-Model',
      'Sec-CH-UA-WoW64',
    ];
    for (const name of highEntropy) {
      if (hasHeader(name.toLowerCase())) {
        setHeader(name, chHeaders[name]);
      }
    }
  }
  return headers;
}
async function configureSession(options) {
  const ses = options.session;
  const profile = options.profile;
  const env = options.env;
  // Throws a clear Arabic error for an invalid or self-contradictory
  // (proxyId/protocol mismatch) profile before any session state is
  // touched; only protocol 'direct' yields mode 'direct'.
  const directConfig = electronProxyConfig(profile);
  normalizeEnvForProfile(env, profile);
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
  // Session UA is the desktop identity (mobile tabs override per-tab in
  // attachInjection). Failure here is fatal: browsing with Chromium's
  // real UA/Accept-Language would leak the host.
  const ua = effectiveUserAgent(env, true, '');
  try {
    ses.setUserAgent(ua, acceptLanguageOf(env));
    // Spellcheck follows the profile language, not the host OS language.
    if (ses.setSpellCheckerLanguages) {
      ses.setSpellCheckerLanguages(languagesOf(env).slice(0, 3));
    }
  } catch (error) {
    const wrapped = new Error('تعذّر تطبيق هوية المتصفح على الجلسة؛ لن يُفتح الملف بهوية الجهاز الحقيقية.');
    wrapped.code = 'SESSION_UA_NOT_APPLIED';
    wrapped.cause = error;
    throw wrapped;
  }

  if (!existing) {
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = buildRequestHeaders(details.requestHeaders, state.env);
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
      if (AUTO_ALLOW.has(permission)) return true;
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
        // A remembered DENY is honoured even for always-prompt permissions
        // (camera/mic/screen): re-asking after an explicit remembered
        // refusal is harassment, and the user can clear saved permissions
        // in settings to be asked again. A remembered ALLOW for those
        // still prompts every time.
        if (remembered === false) return finish(false);
        if (AUTO_ALLOW.has(permission)) return finish(true);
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
        if (result.checkboxChecked && origin && (!ALWAYS_PROMPT.has(permission) || !allowed)) {
          if (!isObject(state.permissions[origin])) state.permissions[origin] = {};
          state.permissions[origin][permission] = allowed;
          state.savePermission(origin, permission, allowed);
        }
        return finish(allowed);
      } catch (_) {
        return finish(false);
      }
    });
    // Screen sharing (Meet/Zoom web): without a display-media handler
    // getDisplayMedia always fails. The user picks a screen/window from
    // an Arabic list; cancelling grants nothing. Audio loopback is never
    // granted implicitly.
    if (ses.setDisplayMediaRequestHandler) {
      ses.setDisplayMediaRequestHandler(async (request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({
            types: ['screen', 'window'],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false,
          });
          const usable = sources.slice(0, 12);
          if (!usable.length) return callback({});
          const parent = state.getParentWindow ? state.getParentWindow() : null;
          const labels = usable.map((source, index) =>
            (index + 1) + '. ' + str(source.name, 60));
          const result = await dialog.showMessageBox(parent, {
            type: 'question',
            title: 'مشاركة الشاشة — ' + state.profile.name,
            message: 'اختر ما ستشاركه مع هذا الموقع:',
            detail: labels.join('\n'),
            buttons: usable.map((_, index) => String(index + 1)).concat(['إلغاء']),
            defaultId: usable.length,
            cancelId: usable.length,
            noLink: true,
          });
          if (result.response >= usable.length) return callback({});
          return callback({ video: usable[result.response] });
        } catch (_) {
          return callback({});
        }
      });
    }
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
  // Electron/Chromium ICE policy mapping:
  // - proxy:    disable_non_proxied_udp (UDP only via the proxy path)
  // - disabled: disable_non_proxied_udp + injected RTC block
  // - public:   default_public_interface_only — ONLY for a proven direct
  //             profile. With any TCP proxy (HTTP CONNECT, SOCKS5 via the
  //             local forwarder, or Chromium SOCKS5) WebRTC UDP cannot be
  //             proven to traverse the proxy: HTTP proxies carry no UDP at
  //             all, our forwarder rejects UDP ASSOCIATE, and Chromium's
  //             SOCKS5 UDP support is not something we verify. Under
  //             default_public_interface_only Chromium would gather srflx
  //             candidates on the real public interface and leak the real
  //             IP next to the proxy exit. So 'public' + proxied is
  //             treated exactly as 'proxy' until UDP-through-proxy is
  //             proven end-to-end for that profile.
  // Direct is decided by protocol alone (env.protocol, set from the
  // validated profile in configureSession / lib/profile). Anything that
  // does not positively prove direct is treated as proxied: fail-closed.
  const protocol = env && typeof env.protocol === 'string'
    ? env.protocol.trim().toLowerCase()
    : (env && isObject(env.proxy) && typeof env.proxy.protocol === 'string'
      ? env.proxy.protocol.trim().toLowerCase()
      : '');
  const provenDirect = protocol === 'direct';
  if (env && env.webrtcMode === 'public' && provenDirect) {
    return 'default_public_interface_only';
  }
  return 'disable_non_proxied_udp';
}

/**
 * UA-CH metadata for CDP from the single lib/fingerprint source — the same
 * object the injection script exposes as navigator.userAgentData, so
 * GREASE brand/order and platformVersion match header vs JS exactly.
 * Returns null in no-isolation mode (Chromium's native metadata already
 * describes the real host, which is exactly what must be shown).
 */
function userAgentMetadata(env, desktopMode) {
  const identity = deviceIdentity(env, desktopMode !== false);
  return identity ? identity.uaCh : null;
}

function protectionError(step, cause) {
  const error = new Error(
    'تعذّرت خطوة حماية (' + step + ')؛ لن يُفتح التبويب دون حماية كاملة. حاول مجددًا.');
  error.code = 'PROTECTION_STEP_FAILED';
  error.step = step;
  if (cause) error.cause = cause;
  return error;
}

/**
 * Attaches CDP to a tab: fingerprint injection on every new document/frame,
 * timezone + locale + geolocation overrides, UA/Client-Hints override,
 * device-metrics override for the claimed screen/viewport geometry, and
 * the WebRTC IP handling policy. EVERY protection step throws on failure
 * so the caller fails closed instead of browsing half-protected; the only
 * tolerated failure is removing a previous injection script whose
 * identifier Chromium no longer knows (the subsequent addScript step
 * still proves the debugger works, and a stale script cannot survive a
 * debugger re-attach).
 */
async function attachInjection(webContents, env, options) {
  const opts = options || {};
  const desktopMode = opts.desktopMode !== false;
  // proxyId/protocol contradiction in the env is rejected, never guessed.
  proxyLib.assertProxyIdProtocolConsistent(env);
  const identity = deviceIdentity(env, desktopMode); // throws on hybrid/bad fp
  const languages = languagesOf(env);
  const effectiveEnv = Object.assign({}, env, {
    desktopMode,
    languages,
    language: languages.join(','),
    acceptLanguage: profileLib.formatAcceptLanguage(languages),
    chromeVersion: runningChromeVersion(env) || undefined,
    windows: identity && identity.windowsFingerprint
      ? identity.windowsFingerprint
      : env.windows,
    windowsFingerprint: identity && identity.windowsFingerprint
      ? identity.windowsFingerprint
      : env.windowsFingerprint,
    mobile: identity && identity.kind === 'mobile' ? identity : undefined,
  });
  const userAgent = identity
    ? identity.userAgent
    : realDesktopUserAgent(opts.hostOptions);
  let script = '';
  try {
    script = injectLib.buildInjectionScript(effectiveEnv);
  } catch (error) {
    if (error && /[\u0600-\u06FF]/.test(error.message || '')) throw error;
    throw protectionError('بناء سكربت الحماية', error);
  }
  // WebRTC policy first, before any document can gather ICE candidates.
  try {
    webContents.setWebRTCIPHandlingPolicy(webrtcPolicy(effectiveEnv));
  } catch (error) {
    throw protectionError('سياسة WebRTC', error);
  }
  try {
    webContents.setUserAgent(userAgent);
  } catch (error) {
    throw protectionError('هوية المتصفح (User-Agent)', error);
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
  try {
    if (!dbg.isAttached()) dbg.attach('1.3');
  } catch (error) {
    throw protectionError('إرفاق CDP', error);
  }
  const send = async (method, params, step) => {
    try {
      return await withTimeout(
        dbg.sendCommand(method, params || {}), CDP_COMMAND_TIMEOUT_MS,
        'انتهت مهلة خطوة حماية البصمة (' + method + ')؛ لن يُفتح التبويب دون حماية.');
    } catch (error) {
      if (error && error.code === 'TIMEOUT') throw error;
      throw protectionError(step || method, error);
    }
  };
  await send('Page.enable');
  await send('Network.enable');
  const previousScript = injectionScripts.get(webContents);
  if (previousScript) {
    try {
      await send('Page.removeScriptToEvaluateOnNewDocument',
        { identifier: previousScript }, 'إزالة سكربت الحماية السابق');
    } catch (error) {
      // Justified exception: Chromium forgets script identifiers across a
      // debugger detach/re-attach; that specific "unknown identifier"
      // failure is harmless because the old script died with the old
      // attachment. Any other removal failure still aborts the open.
      const causeMessage = String((error && error.cause && error.cause.message) || '');
      if (!/no script|not found|invalid.*identifier|unknown.*identifier/i.test(causeMessage)) {
        throw error;
      }
    }
    injectionScripts.delete(webContents);
  }
  const added = await send('Page.addScriptToEvaluateOnNewDocument',
    { source: String(script) }, 'حقن سكربت الحماية');
  if (!added || !added.identifier) {
    throw protectionError('حقن سكربت الحماية');
  }
  injectionScripts.set(webContents, added.identifier);
  await send('Emulation.setTimezoneOverride',
    { timezoneId: env.timeZone || 'UTC' }, 'المنطقة الزمنية');
  await send('Emulation.setLocaleOverride',
    { locale: languages[0] || 'en-US' }, 'اللغة');
  if (['custom', 'resolved'].includes(env.locationMode)) {
    const latitude = Number(env.latitude);
    const longitude = Number(env.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw protectionError('إحداثيات الموقع');
    }
    // Single accuracy source (lib/inject GEO_ACCURACY_METERS); there is
    // no JS geolocation hook to disagree with it, and the session
    // permission handler still decides grant/deny natively.
    await send('Emulation.setGeolocationOverride', {
      latitude,
      longitude,
      accuracy: injectLib.GEO_ACCURACY_METERS,
    }, 'الموقع الجغرافي');
  } else {
    await send('Emulation.clearGeolocationOverride', {}, 'مسح الموقع الجغرافي');
  }
  const uaParams = {
    userAgent,
    acceptLanguage: effectiveEnv.acceptLanguage,
    platform: identity ? identity.platform : realNavigatorPlatform(opts.hostOptions),
  };
  if (identity) uaParams.userAgentMetadata = identity.uaCh;
  await send('Network.setUserAgentOverride', uaParams, 'هوية المتصفح وUA-CH');
  await applyDeviceMetrics(webContents, effectiveEnv, desktopMode, identity, opts.viewport);
  return { userAgent, identity };
}

/**
 * The layout viewport for a tab whose on-screen view is `bounds` CSS px.
 * Desktop identity: the viewport IS the view — sites lay out, scroll and
 * answer media queries for the window the user actually has, while
 * screenWidth/screenHeight keep claiming the fingerprint panel. Mobile
 * identity: the viewport is the phone, capped by the view (the window
 * centres a phone-sized view, so bounds already match). No usable bounds
 * (unit tests, pre-layout): fall back to the preset's plausible viewport.
 */
function viewportForBounds(identity, bounds) {
  const geometry = fingerprintLib.screenGeometry(identity);
  const width = Math.round(Number(bounds && bounds.width));
  const height = Math.round(Number(bounds && bounds.height));
  if (!(width >= 200) || !(height >= 200)) {
    return { width: geometry.viewportWidth, height: geometry.viewportHeight };
  }
  if (identity.kind === 'mobile') {
    return {
      width: Math.min(width, geometry.viewportWidth),
      height: Math.min(height, geometry.viewportHeight),
    };
  }
  return { width, height };
}

async function applyDeviceMetrics(webContents, env, desktopMode, identityArg, viewport) {
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) {
    throw protectionError('أبعاد الشاشة (CDP غير مرفق)');
  }
  const send = async (method, params, step) => {
    try {
      return await withTimeout(
        dbg.sendCommand(method, params || {}), CDP_COMMAND_TIMEOUT_MS,
        'انتهت مهلة ضبط أبعاد الشاشة (' + method + ').');
    } catch (error) {
      if (error && error.code === 'TIMEOUT') throw error;
      throw protectionError(step || method, error);
    }
  };
  const identity = identityArg !== undefined
    ? identityArg
    : deviceIdentity(env, desktopMode !== false);
  if (!identity) {
    // No-isolation desktop: real screen, no touch emulation.
    await send('Emulation.setTouchEmulationEnabled', { enabled: false }, 'محاكاة اللمس');
    await send('Emulation.clearDeviceMetricsOverride', {}, 'مسح أبعاد الشاشة');
    return;
  }
  const geometry = fingerprintLib.screenGeometry(identity);
  // Viewport follows the real window (viewportForBounds); only the claimed
  // panel (screenWidth/screenHeight) comes from the fingerprint. Pinning
  // the viewport to the preset rendered every site at the preset size
  // inside whatever window the user had — clipped/squeezed layout and
  // scrolling against a phantom page, unchanged by resizing.
  const view = viewportForBounds(identity, viewport);
  await send('Emulation.setDeviceMetricsOverride', {
    width: view.width,
    height: view.height,
    deviceScaleFactor: identity.pixelRatio,
    mobile: identity.kind === 'mobile',
    screenWidth: identity.width,
    screenHeight: identity.height,
    positionX: geometry.screenX,
    positionY: geometry.screenY,
  }, 'أبعاد الشاشة');
  // Chromium rejects maxTouchPoints outside 1..16 even when disabling
  // (desktop identity carries 0), so only send it when enabling touch.
  await send('Emulation.setTouchEmulationEnabled', identity.kind === 'mobile'
    ? { enabled: true, maxTouchPoints: Math.min(16, Math.max(1, identity.maxTouchPoints || 5)) }
    : { enabled: false }, 'محاكاة اللمس');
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
  viewportForBounds,
  effectiveUserAgent,
  effectiveNavigatorPlatform,
  windowsUserAgent,
  webrtcPolicy,
  userAgentMetadata,
  deviceIdentity,
  languagesOf,
  acceptLanguageOf,
  buildRequestHeaders,
};
