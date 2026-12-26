'use strict';
/**
 * Builds the main-world injection script for a profile (run before page
 * scripts, e.g. via CDP Page.addScriptToEvaluateOnNewDocument).
 *
 * Modes:
 * - highProtectionNoIsolation (desktop only): NO device spoofing at all.
 *   The generated script does not even contain the isolation code or the
 *   device identity; only language, timezone, network type, WebRTC mode,
 *   and matching permission states are applied. Sites see the real machine.
 *   Mobile mode + no-isolation is refused: a real desktop identity inside
 *   a mobile viewport is a hybrid no real device produces.
 * - Isolation desktop: spoofs the Windows device identity (navigator,
 *   screen geometry, UA-CH from the single lib/fingerprint source),
 *   deterministic per-profile Canvas/WebGL/Audio noise, generic
 *   mediaDevices, a stable desktop battery, WebGPU adapter info, a
 *   Windows-core font whitelist for document.fonts.check, and renamed
 *   generic speech voices.
 * - Isolation mobile (desktopMode=false): the same surfaces describe one
 *   consistent Chrome-on-Android phone (UA/platform/screen/cores/UA-CH/
 *   WebGL all from the profile's Android preset) — never Windows values
 *   in a mobile viewport.
 *
 * Geolocation is deliberately NOT faked in JS: CDP
 * Emulation.setGeolocationOverride (sessionPolicy, accuracy
 * GEO_ACCURACY_METERS) plus the session permission handler are the single
 * source, so a user denial is a real native PERMISSION_DENIED with real
 * GeolocationPosition/Coordinates prototypes, and accuracy can never
 * disagree between a JS hook and CDP.
 *
 * Honest limits (JS main-world injection cannot do better; exported as
 * INJECTION_LIMITS for any UI that wants to state them):
 * - Workers/ServiceWorkers are not covered by this script; the main
 *   process sets the session User-Agent/Accept-Language and CDP overrides
 *   so headers agree, but a worker's navigator values are Chromium's.
 * - WebRTC 'proxy'/'public' cannot be enforced from JS; the main process
 *   sets Electron's webRTC IP handling policy (and treats 'public' with a
 *   TCP proxy as 'proxy' — see sessionPolicy.webrtcPolicy). 'disabled'
 *   removes RTCPeerConnection, which is functional but detectable as
 *   absence.
 * - Date.prototype.toString() zone abbreviation/name is not spoofed;
 *   Intl.DateTimeFormat (incl. resolvedOptions) and getTimezoneOffset are.
 * - Fonts: document.fonts.check is whitelisted to the claimed OS core
 *   fonts, but canvas measureText metrics and text rendering still use
 *   locally installed fonts (canvas readback noise perturbs the hash, not
 *   the metrics). A site measuring text widths can still infer fonts.
 * - Voices: speechSynthesis voices are renamed/filtered to a generic set
 *   for the claimed OS, but the underlying TTS engine is the host's.
 * - WebGPU: adapter.info is spoofed to the claimed GPU family, but
 *   adapter features/limits are the real adapter's (faking them would
 *   break WebGPU sites); they can narrow down the real GPU class.
 * - navigator.plugins/mimeTypes, media codecs (canPlayType /
 *   MediaSource.isTypeSupported / WebCodecs), and keyboard layout are
 *   Chromium's real values.
 * - Network downlink is capped at 10 Mbps like real Chrome.
 * Everything is wrapped so a failure in one hook never breaks the page.
 */
const {
  noiseSeeds,
  desktopIdentityFromWindows,
  mobileIdentityFromAndroid,
  screenGeometry,
} = require('./fingerprint');
const { expandLanguages, formatAcceptLanguage } = require('./profile');

const LOCATION_MODES = ['auto', 'off', 'custom', 'resolved'];
const NETWORK_TYPES = ['cellular', 'wifi', 'auto'];
const WEBRTC_MODES = ['proxy', 'disabled', 'public'];

// Single geolocation accuracy for the CDP override (sessionPolicy imports
// this). City-level exit coordinates claiming 50 m would itself be a tell;
// 500 m is a plausible desktop Wi-Fi fix.
const GEO_ACCURACY_METERS = 500;

const INJECTION_LIMITS = Object.freeze([
  'workers: navigator values inside Workers/ServiceWorkers are not spoofed by the injection script',
  'fonts: canvas text metrics still use locally installed fonts; only document.fonts.check is whitelisted',
  'voices: speechSynthesis voices are renamed to a generic set; the TTS engine remains the host one',
  'webgpu: adapter.info is spoofed, adapter features/limits remain the real adapter values',
  'plugins/codecs/keyboard-layout: navigator.plugins, media codec support and keyboard layout are Chromium real values',
  'date-tostring: Date.prototype.toString() zone name is not spoofed (Intl and getTimezoneOffset are)',
]);

// Core fonts shipped with each claimed OS. document.fonts.check answers
// true only for these (plus fonts actually loaded via @font-face, which
// are checked natively), so probing for host-only fonts (e.g. Linux
// families on a Windows identity) finds nothing.
const DESKTOP_CORE_FONTS = [
  'arial', 'arial black', 'calibri', 'cambria', 'candara', 'comic sans ms',
  'consolas', 'constantia', 'corbel', 'courier new', 'georgia', 'impact',
  'lucida console', 'lucida sans unicode', 'microsoft sans serif',
  'palatino linotype', 'segoe ui', 'segoe ui emoji', 'segoe ui symbol',
  'symbol', 'tahoma', 'times new roman', 'trebuchet ms', 'verdana',
  'webdings', 'wingdings', 'ms gothic', 'ms pgothic', 'microsoft yahei',
  'simsun', 'malgun gothic',
];
const MOBILE_CORE_FONTS = [
  'roboto', 'noto sans', 'noto sans arabic', 'noto color emoji',
  'droid sans', 'sans-serif', 'serif', 'monospace',
];
const GENERIC_FONT_FAMILIES = [
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji',
  'fangsong',
];

// --- Script fragments --------------------------------------------------------
// These functions are serialized with Function.prototype.toString and run in
// the page. They must be fully self-contained: no closure references.

function kunHelpers() {
  var nativeStrings = new WeakMap();
  var origToString = Function.prototype.toString;
  function markNative(fn, name) {
    try { Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch (e) {}
    nativeStrings.set(fn, 'function ' + name + '() { [native code] }');
    return fn;
  }
  try {
    var patchedToString = function toString() {
      if (nativeStrings.has(this)) return nativeStrings.get(this);
      return Reflect.apply(origToString, this, arguments);
    };
    markNative(patchedToString, 'toString');
    Object.defineProperty(Function.prototype, 'toString', {
      value: patchedToString, writable: true, configurable: true,
    });
  } catch (e) {}
  function safe(fn) { try { return fn(); } catch (e) { return undefined; } }
  function findDescriptor(obj, prop) {
    var o = obj;
    while (o) {
      var desc = Object.getOwnPropertyDescriptor(o, prop);
      if (desc) return { owner: o, desc: desc };
      o = Object.getPrototypeOf(o);
    }
    return null;
  }
  function defineGetter(obj, prop, getter) {
    if (!obj) return;
    var found = findDescriptor(obj, prop);
    if (!found) return;
    var wrapped = function () { return getter.call(this); };
    if (typeof found.desc.get === 'function') {
      var origGet = found.desc.get;
      wrapped = function () {
        // Validate receiver natively so proto[prop] throws the WebIDL TypeError.
        Reflect.apply(origGet, this, []);
        return getter.call(this);
      };
      markNative(wrapped, origGet.name || ('get ' + prop));
    } else {
      // Data property (only in non-browser realms; real WebIDL surfaces
      // are accessors): convert to a getter with the same enumerability.
      markNative(wrapped, 'get ' + prop);
    }
    try {
      Object.defineProperty(found.owner, prop, {
        configurable: true,
        enumerable: found.desc.enumerable,
        get: wrapped,
        set: found.desc.set,
      });
    } catch (e) {}
  }
  function defineValue(obj, prop, value) {
    if (!obj) return;
    var found = findDescriptor(obj, prop);
    try {
      Object.defineProperty(found ? found.owner : obj, prop, {
        configurable: true,
        enumerable: found ? found.desc.enumerable : true,
        writable: true,
        value: value,
      });
    } catch (e) {
      try { obj[prop] = value; } catch (e2) {}
    }
  }
  function wrapMethod(obj, prop, impl) {
    if (!obj) return null;
    var found = findDescriptor(obj, prop);
    if (!found || typeof found.desc.value !== 'function') return null;
    var orig = found.desc.value;
    var wrapped = function () { return impl.call(this, orig, arguments); };
    try { Object.defineProperty(wrapped, 'length', { value: orig.length, configurable: true }); } catch (e) {}
    markNative(wrapped, orig.name || prop);
    try {
      Object.defineProperty(found.owner, prop, {
        configurable: found.desc.configurable,
        enumerable: found.desc.enumerable,
        writable: found.desc.writable,
        value: wrapped,
      });
    } catch (e) { return null; }
    return orig;
  }
  // Object with the real WebIDL prototype (instanceof / proto chain hold)
  // and own data properties shadowing the native getters.
  function fakeInstance(Ctor, props) {
    var obj = Ctor && Ctor.prototype ? Object.create(Ctor.prototype) : {};
    Object.keys(props).forEach(function (key) {
      try {
        Object.defineProperty(obj, key, {
          value: props[key], writable: true, enumerable: true, configurable: true,
        });
      } catch (e) { obj[key] = props[key]; }
    });
    return obj;
  }
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash32(seed, x, y) {
    var h = (seed ^ Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }
  // Per-pixel LSB noise that is IDEMPOTENT and position-absolute: a sparse
  // deterministic set of pixels (hash of seed+absolute x/y) has one
  // channel's least-significant bit SET to a seed-derived bit. Setting
  // (not flipping/adding) means:
  // - partial sub-rect reads agree with full reads pixel-for-pixel;
  // - round-trips (read -> write back -> read/encode) do not accumulate
  //   or revert: f(f(v)) === f(v);
  // - encoded clones agree with direct reads.
  // Fully transparent pixels are untouched, so a blank canvas stays blank.
  // Any size >= 2x2 is noised (small probe canvases included); a 1x1 read
  // is left exact because sites legitimately read single-pixel colours.
  function perturbRgba(data, width, height, baseSeed, offsetX, offsetY, stride) {
    if (!data || !data.length || !baseSeed) return;
    var w = width | 0;
    var h = height | 0;
    if (w < 2 || h < 2) return;
    var step = stride === 3 ? 3 : 4;
    var ox = offsetX | 0;
    var oy = offsetY | 0;
    var pixelCount = Math.min(w * h, Math.floor(data.length / step));
    for (var i = 0; i < pixelCount; i++) {
      var x = ox + (i % w);
      var y = oy + Math.floor(i / w);
      var hash = hash32(baseSeed, x, y);
      if (hash % 8 !== 0) continue; // ~1/8 of pixels, ~half visibly change (even 8x8 probes move)
      var idx = i * step;
      if (step === 4 && data[idx + 3] === 0 &&
          (data[idx] | data[idx + 1] | data[idx + 2]) === 0) continue;
      var channel = (hash >>> 4) % 3;
      var bit = (hash >>> 8) & 1;
      data[idx + channel] = (data[idx + channel] & 0xfe) | bit;
    }
  }
  return {
    markNative: markNative, safe: safe, defineGetter: defineGetter,
    defineValue: defineValue, wrapMethod: wrapMethod,
    fakeInstance: fakeInstance, mulberry32: mulberry32,
    perturbRgba: perturbRgba,
  };
}

function kunBase(cfg, H, win) {
  var root = win || globalThis;
  var nav = root.navigator;
  // Realistic window.chrome object: standard Google Chrome desktop exposes
  // chrome.app, chrome.csi, chrome.loadTimes, and chrome.runtime constants.
  // Electron omits window.chrome, which is a primary signal used by Google
  // Sign-In ("This browser or app may not be secure") to reject the browser.
  H.safe(function () {
    if (!root.chrome || typeof root.chrome !== 'object') {
      var chromeObj = {};
      Object.defineProperty(root, 'chrome', {
        value: chromeObj, writable: true, enumerable: true, configurable: true,
      });
    }
    var ch = root.chrome;
    if (!ch.app) {
      var getDetails = H.markNative(function getDetails() { return null; }, 'getDetails');
      var getIsInstalled = H.markNative(function getIsInstalled() { return false; }, 'getIsInstalled');
      var runningState = H.markNative(function runningState() { return 'cannot_run'; }, 'runningState');
      ch.app = {
        isInstalled: false,
        InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        getDetails: getDetails,
        getIsInstalled: getIsInstalled,
        runningState: runningState,
      };
    }
    if (typeof ch.csi !== 'function') {
      ch.csi = H.markNative(function csi() {
        var startE = Date.now() - Math.floor((root.performance && root.performance.now ? root.performance.now() : 100));
        return { startE: startE, onloadT: startE + 120, pageT: 180.5, tran: 15 };
      }, 'csi');
    }
    if (typeof ch.loadTimes !== 'function') {
      ch.loadTimes = H.markNative(function loadTimes() {
        var nowSec = Date.now() / 1000;
        return {
          commitLoadTime: nowSec - 0.12,
          connectionInfo: 'h2',
          finishDocumentLoadTime: nowSec - 0.04,
          finishLoadTime: nowSec - 0.01,
          firstPaintAfterLoadTime: 0,
          firstPaintTime: nowSec - 0.08,
          navigationType: 'Other',
          npnNegotiatedProtocol: 'h2',
          requestTime: nowSec - 0.2,
          startLoadTime: nowSec - 0.18,
          wasAlternateProtocolAvailable: false,
          wasFetchedViaSpdy: true,
          wasNpnNegotiated: true,
        };
      }, 'loadTimes');
    }
    if (!ch.runtime) {
      ch.runtime = {
        OnInstalledReason: {
          CHROME_UPDATE: 'chrome_update', INSTALL: 'install',
          SHARED_MODULE_UPDATE: 'shared_module_update', UPDATE: 'update',
        },
        OnRestartRequiredReason: { APP_UPDATE: 'app_update', OS_UPDATE: 'os_update', PERIODIC: 'periodic' },
        PlatformArch: {
          ARM: 'arm', ARM64: 'arm64', MIPS: 'mips', MIPS64: 'mips64',
          X86_32: 'x86-32', X86_64: 'x86-64',
        },
        PlatformNaclArch: {
          ARM: 'arm', MIPS: 'mips', MIPS64: 'mips64', X86_32: 'x86-32', X86_64: 'x86-64',
        },
        PlatformOs: {
          ANDROID: 'android', CROS: 'cros', FUCHSIA: 'fuchsia',
          LINUX: 'linux', MAC: 'mac', OPENBSD: 'openbsd', WIN: 'win',
        },
        RequestUpdateCheckStatus: {
          NO_UPDATE: 'no_update', THROTTLED: 'throttled', UPDATE_AVAILABLE: 'update_available',
        },
      };
    }
  });
  // Standard Chrome PDF Viewer plugins/mimeTypes when Electron reports none.
  H.safe(function () {
    if (!nav || (cfg.device && cfg.device.kind === 'mobile')) return;
    if (nav.plugins && nav.plugins.length > 0) return;
    var mimeSpecs = [
      { type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
      { type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
    ];
    var pluginNames = [
      'PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer',
      'Microsoft Edge PDF Viewer', 'WebKit built-in PDF',
    ];
    var pluginsList = pluginNames.map(function (name) {
      var plugin = H.fakeInstance(root.Plugin, {
        name: name,
        filename: 'internal-pdf-viewer',
        description: 'Portable Document Format',
        length: mimeSpecs.length,
      });
      mimeSpecs.forEach(function (spec, idx) {
        var mt = H.fakeInstance(root.MimeType, {
          type: spec.type,
          suffixes: spec.suffixes,
          description: spec.description,
          enabledPlugin: plugin,
        });
        plugin[idx] = mt;
        plugin[spec.type] = mt;
      });
      plugin.item = H.markNative(function item(i) { return plugin[i] || null; }, 'item');
      plugin.namedItem = H.markNative(function namedItem(n) { return plugin[n] || null; }, 'namedItem');
      plugin[Symbol.iterator] = function () {
        var i = 0;
        return { next: function () { return i < plugin.length ? { value: plugin[i++], done: false } : { done: true }; } };
      };
      return plugin;
    });
    var pluginArray = H.fakeInstance(root.PluginArray, { length: pluginsList.length });
    pluginsList.forEach(function (p, i) {
      pluginArray[i] = p;
      pluginArray[p.name] = p;
    });
    pluginArray.item = H.markNative(function item(i) { return pluginsList[i] || null; }, 'item');
    pluginArray.namedItem = H.markNative(function namedItem(n) {
      return pluginsList.find(function (p) { return p.name === n; }) || null;
    }, 'namedItem');
    pluginArray.refresh = H.markNative(function refresh() {}, 'refresh');
    pluginArray[Symbol.iterator] = function () {
      var i = 0;
      return { next: function () { return i < pluginsList.length ? { value: pluginsList[i++], done: false } : { done: true }; } };
    };
    var mimeList = mimeSpecs.map(function (spec) {
      return H.fakeInstance(root.MimeType, {
        type: spec.type,
        suffixes: spec.suffixes,
        description: spec.description,
        enabledPlugin: pluginsList[0],
      });
    });
    var mimeArray = H.fakeInstance(root.MimeTypeArray, { length: mimeList.length });
    mimeList.forEach(function (m, i) {
      mimeArray[i] = m;
      mimeArray[m.type] = m;
    });
    mimeArray.item = H.markNative(function item(i) { return mimeList[i] || null; }, 'item');
    mimeArray.namedItem = H.markNative(function namedItem(n) {
      return mimeList.find(function (m) { return m.type === n; }) || null;
    }, 'namedItem');
    mimeArray[Symbol.iterator] = function () {
      var i = 0;
      return { next: function () { return i < mimeList.length ? { value: mimeList[i++], done: false } : { done: true }; } };
    };
    H.defineGetter(nav, 'plugins', function () { return pluginArray; });
    H.defineGetter(nav, 'mimeTypes', function () { return mimeArray; });
    H.defineGetter(nav, 'pdfViewerEnabled', function () { return true; });
  });
  // Language (both modes: part of exit matching, not device spoofing).
  H.safe(function () {
    var languages = Object.freeze(cfg.languages.slice());
    H.defineGetter(nav, 'language', function () { return languages[0]; });
    H.defineGetter(nav, 'languages', function () { return languages; });
  });
  // Timezone + locale via Intl (both modes). Every Intl constructor gets
  // the spoofed default locale; DateTimeFormat also the spoofed zone.
  // Wrapper length/name/prototype match the native constructor (length 0
  // for most, 2 for DisplayNames — copied from the original, not guessed).
  H.safe(function () {
    function patchIntl(name, isDate) {
      var Orig = root.Intl && root.Intl[name];
      if (typeof Orig !== 'function') return;
      var Wrapped = function (locales, options) {
        var opts = options;
        if (isDate) {
          opts = Object.assign({}, options);
          if (!opts.timeZone) opts.timeZone = cfg.timeZone;
        }
        return new Orig(locales === undefined ? cfg.languages[0] : locales, opts);
      };
      Wrapped.prototype = Orig.prototype;
      if (Orig.supportedLocalesOf) Wrapped.supportedLocalesOf = Orig.supportedLocalesOf;
      try { Object.defineProperty(Wrapped, 'length', { value: Orig.length, configurable: true }); } catch (e) {}
      H.markNative(Wrapped, name);
      try {
        Object.defineProperty(root.Intl, name, { value: Wrapped, writable: true, configurable: true });
      } catch (e) {}
    }
    ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules',
      'ListFormat', 'RelativeTimeFormat', 'DisplayNames', 'Segmenter',
      'DurationFormat'].forEach(function (name) {
      patchIntl(name, name === 'DateTimeFormat');
    });
  });
  H.safe(function () {
    function tzOffsetMinutes(date) {
      var parts = new root.Intl.DateTimeFormat('en-US', {
        timeZone: cfg.timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(date);
      var m = {};
      parts.forEach(function (p) { m[p.type] = p.value; });
      var asUTC = Date.UTC(+m.year, +m.month - 1, +m.day, (+m.hour) % 24, +m.minute, +m.second);
      return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
    }
    H.wrapMethod(root.Date.prototype, 'getTimezoneOffset', function (orig, args) {
      if (!(this instanceof root.Date) || isNaN(this.getTime())) return Reflect.apply(orig, this, args);
      try { return -tzOffsetMinutes(this); } catch (e) { return Reflect.apply(orig, this, args); }
    });
  });
  // Geolocation: intentionally no JS hook (see header). CDP override +
  // session permission handler decide; denial is native and respected.
  // NetworkInformation per networkType; 'auto' leaves native values.
  H.safe(function () {
    if (!cfg.network || !nav || !nav.connection) return;
    var conn = nav.connection;
    ['type', 'effectiveType', 'downlink', 'rtt', 'saveData'].forEach(function (prop) {
      H.defineGetter(conn, prop, function () { return cfg.network[prop]; });
    });
  });
  // WebRTC: only 'disabled' is enforceable from JS (see header limits).
  H.safe(function () {
    if (cfg.webrtcMode !== 'disabled') return;
    H.defineValue(root, 'RTCPeerConnection', undefined);
    if ('webkitRTCPeerConnection' in root) {
      H.defineValue(root, 'webkitRTCPeerConnection', undefined);
    }
  });
  // permissions.query coherence. Geolocation delegates to the native query
  // (real prompt/granted/denied from the session permission handler),
  // except locationMode 'off' where the handler always denies. The
  // notifications shortcut returns a real-prototype status object.
  H.safe(function () {
    if (!nav || !nav.permissions) return;
    function status(name, state) {
      var obj = H.fakeInstance(root.PermissionStatus, {
        name: name, state: state, onchange: null,
      });
      if (!root.PermissionStatus) {
        obj.addEventListener = function () {};
        obj.removeEventListener = function () {};
        obj.dispatchEvent = function () { return true; };
      }
      return obj;
    }
    H.wrapMethod(nav.permissions, 'query', function (orig, args) {
      var name = args[0] && args[0].name;
      if (name === 'geolocation' && cfg.locationMode === 'off') {
        return Promise.resolve(status(name, 'denied'));
      }
      if (name === 'notifications' && typeof root.Notification !== 'undefined') {
        var p = root.Notification.permission;
        return Promise.resolve(status(name, p === 'granted' ? 'granted' : p === 'denied' ? 'denied' : 'prompt'));
      }
      return Reflect.apply(orig, this, args);
    });
  });
}

function kunIsolation(cfg, H, win) {
  var root = win || globalThis;
  var nav = root.navigator;
  var dev = cfg.device;
  if (dev) {
    H.safe(function () {
      H.defineGetter(nav, 'platform', function () { return dev.platform; });
      H.defineGetter(nav, 'userAgent', function () { return dev.userAgent; });
      H.defineGetter(nav, 'appVersion', function () { return dev.userAgent.replace(/^Mozilla\//, ''); });
      H.defineGetter(nav, 'vendor', function () { return 'Google Inc.'; });
      H.defineGetter(nav, 'hardwareConcurrency', function () { return dev.hardwareConcurrency; });
      H.defineGetter(nav, 'deviceMemory', function () { return dev.deviceMemory; });
      H.defineGetter(nav, 'maxTouchPoints', function () { return dev.maxTouchPoints; });
      H.defineGetter(nav, 'webdriver', function () { return false; });
      H.defineGetter(nav, 'productSub', function () { return '20030107'; });
    });
    // UA-CH from the single lib/fingerprint source: identical brands
    // (GREASE included), platformVersion, model and mobile flag to the
    // Sec-CH-UA* headers the main process sets via CDP.
    H.safe(function () {
      var hints = dev.uaCh;
      function frozenBrands(list) {
        return Object.freeze(list.map(function (b) {
          return Object.freeze({ brand: b.brand, version: b.version });
        }));
      }
      var getHighEntropyValues = function (requested) {
        if (!requested || typeof requested !== 'object' ||
            typeof requested[Symbol.iterator] !== 'function') {
          throw new TypeError('Failed to execute \'getHighEntropyValues\' on \'NavigatorUAData\': The provided value cannot be converted to a sequence.');
        }
        var wanted = {};
        Array.prototype.forEach.call(requested, function (hint) { wanted[String(hint)] = true; });
        var result = {
          brands: frozenBrands(hints.brands),
          mobile: hints.mobile,
          platform: hints.platform,
        };
        if (wanted.architecture) result.architecture = hints.architecture;
        if (wanted.bitness) result.bitness = hints.bitness;
        if (wanted.formFactors) result.formFactors = hints.formFactors.slice();
        if (wanted.fullVersionList) result.fullVersionList = frozenBrands(hints.fullVersionList);
        if (wanted.model) result.model = hints.model;
        if (wanted.platformVersion) result.platformVersion = hints.platformVersion;
        if (wanted.uaFullVersion) result.uaFullVersion = hints.fullVersion;
        if (wanted.wow64) result.wow64 = hints.wow64;
        return Promise.resolve(result);
      };
      try { Object.defineProperty(getHighEntropyValues, 'length', { value: 1, configurable: true }); } catch (e) {}
      H.markNative(getHighEntropyValues, 'getHighEntropyValues');
      var uaData = H.fakeInstance(root.NavigatorUAData, {
        brands: frozenBrands(hints.brands),
        mobile: hints.mobile,
        platform: hints.platform,
        getHighEntropyValues: getHighEntropyValues,
      });
      if (!root.NavigatorUAData) {
        uaData.toJSON = function () {
          return { brands: frozenBrands(hints.brands), mobile: hints.mobile, platform: hints.platform };
        };
      }
      H.defineGetter(nav, 'userAgentData', function () { return uaData; });
    });
    H.safe(function () {
      var scr = root.screen;
      var geo = dev.geometry;
      H.defineGetter(scr, 'width', function () { return dev.width; });
      H.defineGetter(scr, 'height', function () { return dev.height; });
      H.defineGetter(scr, 'availWidth', function () { return geo.availWidth; });
      H.defineGetter(scr, 'availHeight', function () { return geo.availHeight; });
      H.defineGetter(scr, 'availLeft', function () { return geo.availLeft; });
      H.defineGetter(scr, 'availTop', function () { return geo.availTop; });
      H.defineGetter(scr, 'colorDepth', function () { return 24; });
      H.defineGetter(scr, 'pixelDepth', function () { return 24; });
      // devicePixelRatio stays NATIVE: CDP deviceScaleFactor sets the claimed ratio.
      H.defineGetter(root, 'screenX', function () { return geo.screenX; });
      H.defineGetter(root, 'screenY', function () { return geo.screenY; });
      H.defineGetter(root, 'screenLeft', function () { return geo.screenX; });
      H.defineGetter(root, 'screenTop', function () { return geo.screenY; });
      if (scr && scr.orientation) {
        var mobile = dev.kind === 'mobile';
        H.defineGetter(scr.orientation, 'type', function () {
          return mobile ? 'portrait-primary' : 'landscape-primary';
        });
        H.defineGetter(scr.orientation, 'angle', function () { return 0; });
      }
    });
    H.safe(function () {
      var gpu = nav && nav.gpu;
      if (!gpu || !dev.webgpu) return;
      H.wrapMethod(gpu, 'requestAdapter', function (orig, args) {
        var promise = Reflect.apply(orig, this, args);
        if (!promise || typeof promise.then !== 'function') return promise;
        return promise.then(function (adapter) {
          if (!adapter) return adapter;
          H.safe(function () {
            var info = H.fakeInstance(root.GPUAdapterInfo, {
              vendor: dev.webgpu.vendor,
              architecture: dev.webgpu.architecture,
              device: dev.webgpu.device,
              description: dev.webgpu.description,
            });
            H.defineGetter(adapter, 'info', function () { return info; });
            if (typeof adapter.requestAdapterInfo === 'function') {
              H.wrapMethod(adapter, 'requestAdapterInfo', function () {
                return Promise.resolve(info);
              });
            }
          });
          return adapter;
        });
      });
    });
    H.safe(function () {
      var doc = root.document;
      if (!doc || !doc.fonts || typeof doc.fonts.check !== 'function') return;
      var whitelist = {};
      dev.coreFonts.forEach(function (f) { whitelist[f] = true; });
      function familiesOf(font) {
        var text = String(font || '');
        var match = /(?:^|\s)(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%|vw|vh|vmin|vmax|cm|mm|in|pc|ex|ch|q)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)(?:\/\S+)?\s+(.+)$/i.exec(text);
        var familyPart = match ? match[1] : text;
        return familyPart.split(',').map(function (part) {
          return part.trim().replace(/^["']|["']$/g, '').toLowerCase();
        }).filter(Boolean);
      }
      H.wrapMethod(doc.fonts, 'check', function (orig, args) {
        var families = familiesOf(args[0]);
        if (!families.length) return Reflect.apply(orig, this, args);
        var loaded = {};
        H.safe(function () {
          doc.fonts.forEach(function (face) {
            if (face && face.family) {
              loaded[String(face.family).replace(/^["']|["']$/g, '').toLowerCase()] = true;
            }
          });
        });
        var first = families[0];
        if (loaded[first]) return Reflect.apply(orig, this, args);
        return whitelist[first] === true;
      });
    });
    H.safe(function () {
      var synth = root.speechSynthesis;
      if (!synth || typeof synth.getVoices !== 'function') return;
      var renamed = new WeakMap();
      var genericNames = dev.kind === 'mobile'
        ? ['Google US English', 'Google UK English Female']
        : ['Microsoft David - English (United States)',
          'Microsoft Zira - English (United States)',
          'Microsoft Mark - English (United States)'];
      H.wrapMethod(synth, 'getVoices', function (orig, args) {
        var voices = Reflect.apply(orig, this, args) || [];
        if (!voices.length) return voices;
        var langBase = String(cfg.languages[0] || 'en').split('-')[0].toLowerCase();
        var sorted = voices.slice().sort(function (a, b) {
          var score = function (v) {
            var lang = String(v.lang || '').toLowerCase();
            if (lang.indexOf(langBase) === 0) return 0;
            if (lang.indexOf('en') === 0) return 1;
            return 2;
          };
          return score(a) - score(b);
        });
        return sorted.slice(0, genericNames.length).map(function (voice, index) {
          if (!renamed.has(voice)) {
            var name = genericNames[index] || genericNames[0];
            H.safe(function () {
              H.defineGetter(voice, 'name', function () { return name; });
              H.defineGetter(voice, 'lang', function () { return 'en-US'; });
              H.defineGetter(voice, 'voiceURI', function () { return name; });
              H.defineGetter(voice, 'default', function () { return index === 0; });
              H.defineGetter(voice, 'localService', function () { return true; });
            });
            renamed.set(voice, voice);
          }
          return voice;
        });
      });
    });
  }
  // Canvas 2D noise: getImageData, toDataURL, toBlob, OffscreenCanvas.
  H.safe(function () {
    var seed = cfg.noise.canvas;
    if (!seed) return;
    function hookGetImageData(proto) {
      H.wrapMethod(proto, 'getImageData', function (orig, args) {
        var imageData = Reflect.apply(orig, this, args);
        try {
          var sx = args.length >= 4 ? Math.min(args[0] | 0, (args[0] | 0) + (args[2] | 0)) : 0;
          var sy = args.length >= 4 ? Math.min(args[1] | 0, (args[1] | 0) + (args[3] | 0)) : 0;
          H.perturbRgba(imageData.data, imageData.width, imageData.height, seed, sx, sy, 4);
        } catch (e) {}
        return imageData;
      });
    }
    hookGetImageData(root.CanvasRenderingContext2D &&
      root.CanvasRenderingContext2D.prototype);
    hookGetImageData(root.OffscreenCanvasRenderingContext2D &&
      root.OffscreenCanvasRenderingContext2D.prototype);
    function cloneWithNoise(source) {
      var w = source.width | 0;
      var h = source.height | 0;
      if (w < 2 || h < 2) return null;
      var doc = root.document;
      if (!doc || typeof doc.createElement !== 'function') return null;
      var clone = doc.createElement('canvas');
      clone.width = w;
      clone.height = h;
      var ctx = clone.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(source, 0, 0);
      var imageData = ctx.getImageData(0, 0, w, h);
      ctx.putImageData(imageData, 0, 0);
      return clone;
    }
    var canvasProto = root.HTMLCanvasElement && root.HTMLCanvasElement.prototype;
    H.wrapMethod(canvasProto, 'toDataURL', function (orig, args) {
      try {
        var noisy = cloneWithNoise(this);
        if (noisy) return Reflect.apply(orig, noisy, args);
      } catch (e) {}
      return Reflect.apply(orig, this, args);
    });
    H.wrapMethod(canvasProto, 'toBlob', function (orig, args) {
      try {
        var noisy = cloneWithNoise(this);
        if (noisy) return Reflect.apply(orig, noisy, args);
      } catch (e) {}
      return Reflect.apply(orig, this, args);
    });
    var offProto = root.OffscreenCanvas && root.OffscreenCanvas.prototype;
    H.wrapMethod(offProto, 'convertToBlob', function (orig, args) {
      try {
        var w = this.width | 0;
        var h = this.height | 0;
        if (w >= 2 && h >= 2 && typeof root.OffscreenCanvas === 'function') {
          var clone = new root.OffscreenCanvas(w, h);
          var ctx = clone.getContext('2d');
          if (ctx) {
            ctx.drawImage(this, 0, 0);
            var imageData = ctx.getImageData(0, 0, w, h);
            ctx.putImageData(imageData, 0, 0);
            return Reflect.apply(orig, clone, args);
          }
        }
      } catch (e) {}
      return Reflect.apply(orig, this, args);
    });
  });
  // WebGL vendor/renderer + readPixels noise.
  H.safe(function () {
    [root.WebGLRenderingContext, root.WebGL2RenderingContext].forEach(function (Ctor) {
      if (!Ctor || !Ctor.prototype) return;
      if (dev) {
        H.wrapMethod(Ctor.prototype, 'getParameter', function (orig, args) {
          if (args[0] === 37445) return dev.vendor;   // UNMASKED_VENDOR_WEBGL
          if (args[0] === 37446) return dev.renderer; // UNMASKED_RENDERER_WEBGL
          return Reflect.apply(orig, this, args);
        });
      }
      if (cfg.noise.webgl) {
        H.wrapMethod(Ctor.prototype, 'readPixels', function (orig, args) {
          var result = Reflect.apply(orig, this, args);
          try {
            var pixels = args[6];
            var format = args[4];
            var type = args[5];
            var stride = format === 6407 ? 3 : format === 6408 ? 4 : 0;
            if (stride && type === 5121 && pixels &&
                typeof pixels.length === 'number' && pixels.BYTES_PER_ELEMENT === 1) {
              H.perturbRgba(pixels, args[2] || 0, args[3] || 0, cfg.noise.webgl,
                args[0] | 0, args[1] | 0, stride);
            }
          } catch (e) {}
          return result;
        });
      }
    });
  });
  // AudioBuffer noise on both readback paths, identical deltas.
  H.safe(function () {
    var seed = cfg.noise.audio;
    if (!seed) return;
    var proto = root.AudioBuffer && root.AudioBuffer.prototype;
    if (!proto) return;
    var perturbed = new WeakSet();
    function perturbSamples(samples, channel, seedLength) {
      if (!samples || typeof samples.length !== 'number' || samples.length < 128) return;
      var hasSignal = false;
      for (var i = 0; i < samples.length; i += 17) {
        if (samples[i] !== 0) { hasSignal = true; break; }
      }
      if (!hasSignal) return;
      var length = seedLength || samples.length;
      var rng = H.mulberry32((seed ^ Math.imul((channel | 0) + 1, 2654435761) ^ length) >>> 0);
      var count = Math.min(8, length);
      for (var k = 0; k < count; k++) {
        var idx = Math.floor(rng() * length);
        if (idx >= samples.length) { rng(); continue; }
        var val = samples[idx];
        if (val !== 0 && isFinite(val)) {
          samples[idx] = val + (rng() < 0.5 ? -1 : 1) * 1e-7;
        }
      }
    }
    var origGetChannelData = proto.getChannelData;
    H.wrapMethod(proto, 'getChannelData', function (orig, args) {
      var samples = Reflect.apply(orig, this, args);
      try {
        if (samples && !perturbed.has(samples)) {
          perturbSamples(samples, args[0]);
          perturbed.add(samples);
        }
      } catch (e) {}
      return samples;
    });
    H.wrapMethod(proto, 'copyFromChannel', function (orig, args) {
      var result = Reflect.apply(orig, this, args);
      try {
        var source = Reflect.apply(origGetChannelData, this, [args[1]]);
        if (args[0] && (args[2] | 0) === 0 && source && !perturbed.has(source)) {
          perturbSamples(args[0], args[1], source.length);
        }
      } catch (e) {}
      return result;
    });
  });
  // Generic media devices: no real device labels/ids in isolation.
  H.safe(function () {
    if (!nav || !nav.mediaDevices) return;
    function device(kind) {
      var obj = H.fakeInstance(root.MediaDeviceInfo, {
        deviceId: '', kind: kind, label: '', groupId: '',
      });
      if (!root.MediaDeviceInfo) {
        obj.toJSON = function () { return { deviceId: '', kind: kind, label: '', groupId: '' }; };
      }
      return obj;
    }
    var kinds = ['audioinput', 'videoinput', 'audiooutput'];
    var devices = kinds.map(device);
    H.wrapMethod(nav.mediaDevices, 'enumerateDevices', function () {
      return Promise.resolve(devices.slice());
    });
  });
  // Stable battery: plugged-in desktop / typical phone charge.
  H.safe(function () {
    var mobile = dev && dev.kind === 'mobile';
    var battery = H.fakeInstance(root.BatteryManager, {
      charging: !mobile,
      chargingTime: mobile ? Infinity : 0,
      dischargingTime: mobile ? 28800 : Infinity,
      level: mobile ? 0.87 : 1,
      onchargingchange: null, onchargingtimechange: null,
      ondischargingtimechange: null, onlevelchange: null,
    });
    if (!root.BatteryManager) {
      battery.addEventListener = function () {};
      battery.removeEventListener = function () {};
      battery.dispatchEvent = function () { return true; };
    }
    H.wrapMethod(nav, 'getBattery', function () { return Promise.resolve(battery); });
  });
  // Blob Web Worker coherence: when a page spawns a blob: Worker to probe
  // self.navigator (CreepJS / BrowserLeaks / anti-bot scripts), bootstrap the
  // worker with matching navigator properties before executing the blob.
  H.safe(function () {
    if (!dev || typeof root.Worker !== 'function' || typeof root.Blob !== 'function' ||
        !root.URL || typeof root.URL.createObjectURL !== 'function') return;
    var OrigWorker = root.Worker;
    var workerCfg = JSON.stringify({
      userAgent: dev.userAgent,
      appVersion: dev.userAgent.replace(/^Mozilla\//, ''),
      platform: dev.platform,
      hardwareConcurrency: dev.hardwareConcurrency,
      deviceMemory: dev.deviceMemory,
      languages: cfg.languages,
      uaCh: dev.uaCh,
    });
    function buildWorkerBootstrap(targetUrl, isModule) {
      var shim = 'try{(function(c){' +
        'var n=self.navigator;if(!n)return;' +
        'var def=function(p,v){try{var o=Object.getPrototypeOf(n)||n;var d=Object.getOwnPropertyDescriptor(o,p);' +
        'if(d&&d.configurable)Object.defineProperty(o,p,{configurable:true,enumerable:d.enumerable,get:function(){return v;}});}catch(e){}};' +
        'def("userAgent",c.userAgent);def("appVersion",c.appVersion);def("platform",c.platform);' +
        'def("hardwareConcurrency",c.hardwareConcurrency);def("deviceMemory",c.deviceMemory);' +
        'def("language",c.languages[0]);def("languages",Object.freeze(c.languages.slice()));def("webdriver",false);' +
        'if(c.uaCh&&n.userAgentData){try{var u=c.uaCh;def("userAgentData",{' +
        'brands:Object.freeze(u.brands.map(function(b){return Object.freeze({brand:b.brand,version:b.version});})),' +
        'mobile:u.mobile,platform:u.platform,' +
        'getHighEntropyValues:function(req){var r={brands:u.brands,mobile:u.mobile,platform:u.platform};' +
        'if(Array.isArray(req)){req.forEach(function(k){if(k in u)r[k]=u[k];if(k==="uaFullVersion")r.uaFullVersion=u.fullVersion;});}' +
        'return Promise.resolve(r);},toJSON:function(){return{brands:u.brands,mobile:u.mobile,platform:u.platform};}});' +
        '}catch(e){}}' +
        '})(' + workerCfg + ');}catch(e){}\n';
      var loader = isModule
        ? 'import(' + JSON.stringify(targetUrl) + ');'
        : 'importScripts(' + JSON.stringify(targetUrl) + ');';
      return root.URL.createObjectURL(new root.Blob([shim + loader], { type: 'application/javascript' }));
    }
    var WrappedWorker = function Worker(scriptURL, options) {
      var urlStr = String(scriptURL || '');
      if (urlStr.indexOf('blob:') === 0) {
        try {
          var isModule = Boolean(options && options.type === 'module');
          var wrappedUrl = buildWorkerBootstrap(urlStr, isModule);
          return new OrigWorker(wrappedUrl, options);
        } catch (e) {}
      }
      return new OrigWorker(scriptURL, options);
    };
    WrappedWorker.prototype = OrigWorker.prototype;
    try { Object.defineProperty(WrappedWorker, 'length', { value: OrigWorker.length, configurable: true }); } catch (e) {}
    H.markNative(WrappedWorker, 'Worker');
    H.defineValue(root, 'Worker', WrappedWorker);
  });
}

function kunPatchIframes(H, applyToWindow, win) {
  var root = win || globalThis;
  H.safe(function () {
    var proto = root.HTMLIFrameElement && root.HTMLIFrameElement.prototype;
    if (!proto) return;
    var cwDesc = Object.getOwnPropertyDescriptor(proto, 'contentWindow');
    if (cwDesc && typeof cwDesc.get === 'function') {
      var origCw = cwDesc.get;
      var wrappedCw = H.markNative(function () {
        var child = Reflect.apply(origCw, this, []);
        if (child) { try { applyToWindow(child); } catch (e) {} }
        return child;
      }, origCw.name || 'get contentWindow');
      Object.defineProperty(proto, 'contentWindow', {
        configurable: true, enumerable: cwDesc.enumerable, get: wrappedCw, set: cwDesc.set,
      });
    }
    var cdDesc = Object.getOwnPropertyDescriptor(proto, 'contentDocument');
    if (cdDesc && typeof cdDesc.get === 'function') {
      var origCd = cdDesc.get;
      var wrappedCd = H.markNative(function () {
        var doc = Reflect.apply(origCd, this, []);
        if (doc && doc.defaultView) { try { applyToWindow(doc.defaultView); } catch (e) {} }
        return doc;
      }, origCd.name || 'get contentDocument');
      Object.defineProperty(proto, 'contentDocument', {
        configurable: true, enumerable: cdDesc.enumerable, get: wrappedCd, set: cdDesc.set,
      });
    }
  });
}

// --- Node side ----------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function networkValues(networkType, networkSeed) {
  if (networkType === 'auto') return null;
  if (networkType === 'wifi') {
    return { type: 'wifi', effectiveType: '4g', downlink: 10, rtt: 50, saveData: false };
  }
  // cellular: deterministic per profile, within Chrome's 10 Mbps cap.
  const rng = mulberry32((networkSeed ^ 0x4e455431) >>> 0);
  const downlink = Math.round((6 + rng() * 3.9) * 10) / 10; // 6.0 - 9.9
  const rtt = rng() < 0.6 ? 50 : 100;
  return { type: 'cellular', effectiveType: '4g', downlink, rtt, saveData: false };
}

function choice(value, allowed, fallback, name) {
  const v = value === undefined || value === null ? fallback : String(value).toLowerCase();
  if (!allowed.includes(v)) throw new TypeError(`${name} must be one of ${allowed.join('/')}`);
  return v;
}

/**
 * Resolves the single device identity for an env, or null in desktop
 * no-isolation mode. Throws on mobile+no-isolation (hybrid) and on a
 * missing/incoherent stored fingerprint in isolation — the caller must
 * fail closed instead of browsing with a half-spoofed identity.
 * env: { seed, highProtectionNoIsolation, desktopMode, windows,
 * androidFingerprint, chromeVersion }
 */
function resolveDeviceIdentity(env) {
  const desktopMode = !env || env.desktopMode !== false;
  const isolation = !env || env.highProtectionNoIsolation !== true;
  if (!isolation) {
    if (!desktopMode) {
      const error = new TypeError(
        'وضع الجوال غير متاح مع «حماية عالية بدون عزل»؛ فعّل العزل أو عد إلى وضع سطح المكتب.');
      error.code = 'MOBILE_NO_ISOLATION_HYBRID';
      throw error;
    }
    return null;
  }
  if (!desktopMode) {
    if (env.mobile && env.mobile.kind === 'mobile' && env.mobile.uaCh) return env.mobile;
    return mobileIdentityFromAndroid(env.androidFingerprint || null, {
      seed: env.seed,
      chromeVersion: env.chromeVersion,
    });
  }
  const windows = env.windows || env.windowsFingerprint || env.fingerprint;
  if (!windows) {
    const error = new TypeError('لا توجد بصمة سطح مكتب لهذا الملف؛ لن يُفتح دون هوية معزولة كاملة.');
    error.code = 'FINGERPRINT_INVALID';
    throw error;
  }
  return desktopIdentityFromWindows(windows, env.chromeVersion);
}

/**
 * env: { seed, highProtectionNoIsolation, desktopMode, windows,
 * androidFingerprint, chromeVersion, languages, timeZone, latitude,
 * longitude, locationMode, networkType, webrtcMode }
 * Returns the script string to evaluate in the page main world.
 */
function buildInjectionScript(env) {
  if (!env || typeof env !== 'object') throw new TypeError('env object is required');
  const noise = noiseSeeds(env.seed); // validates the 64-hex seed
  const isolation = env.highProtectionNoIsolation !== true;
  const desktopMode = env.desktopMode !== false;

  // Expanded Chrome language list: navigator.languages here and the
  // Accept-Language header (formatAcceptLanguage) always agree.
  const rawLanguages =
    Array.isArray(env.languages) && env.languages.length > 0
      ? env.languages
      : typeof env.language === 'string' && env.language
        ? env.language.split(',')
        : ['en-US'];
  const languages = expandLanguages(rawLanguages);
  const timeZone = typeof env.timeZone === 'string' && env.timeZone !== '' ? env.timeZone : 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new TypeError(`invalid timeZone: ${timeZone}`);
  }
  const locationMode = choice(env.locationMode, LOCATION_MODES, 'auto', 'locationMode');
  const networkType = choice(env.networkType, NETWORK_TYPES, 'cellular', 'networkType');
  const webrtcMode = choice(env.webrtcMode, WEBRTC_MODES, 'proxy', 'webrtcMode');

  if (locationMode === 'custom' || locationMode === 'resolved') {
    const coord = (v) =>
      typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    const latitude = coord(env.latitude);
    const longitude = coord(env.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new TypeError('custom/resolved locationMode requires valid latitude/longitude');
    }
  }

  const identity = resolveDeviceIdentity(env); // throws on hybrid/missing fp
  let device = null;
  if (identity) {
    device = {
      kind: identity.kind,
      os: identity.os,
      platform: identity.platform,
      userAgent: identity.userAgent,
      vendor: identity.vendor,
      renderer: identity.renderer,
      width: identity.width,
      height: identity.height,
      pixelRatio: identity.pixelRatio,
      hardwareConcurrency: identity.hardwareConcurrency,
      deviceMemory: identity.deviceMemory,
      maxTouchPoints: identity.maxTouchPoints,
      webgpu: identity.webgpu,
      uaCh: identity.uaCh,
      geometry: screenGeometry(identity),
      coreFonts: (identity.kind === 'mobile' ? MOBILE_CORE_FONTS : DESKTOP_CORE_FONTS)
        .concat(GENERIC_FONT_FAMILIES),
    };
  }

  const cfg = {
    noise,
    languages,
    timeZone,
    locationMode,
    network: networkValues(networkType, noise.network),
    webrtcMode,
    device, // null in no-isolation mode: identity never enters the script
  };
  const cfgJson = JSON.stringify(cfg)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const parts = [
    `'use strict';`,
    `(() => {`,
    `const H = (${kunHelpers.toString()})();`,
    `const cfg = ${cfgJson};`,
    `const applyBase = ${kunBase.toString()};`,
    isolation ? `const applyIsolation = ${kunIsolation.toString()};` : `const applyIsolation = null;`,
    `const patchIframes = ${kunPatchIframes.toString()};`,
    `const patchedWindows = new WeakSet();`,
    `function applyToWindow(win) {`,
    `  if (!win || patchedWindows.has(win)) return;`,
    `  patchedWindows.add(win);`,
    `  try { applyBase(cfg, H, win); } catch (e) {}`,
    `  if (applyIsolation) { try { applyIsolation(cfg, H, win); } catch (e) {} }`,
    `  try { patchIframes(H, applyToWindow, win); } catch (e) {}`,
    `}`,
    `applyToWindow(globalThis);`,
    `})();`,
  ];
  return parts.join('\n');
}

module.exports = {
  buildInjectionScript,
  resolveDeviceIdentity,
  GEO_ACCURACY_METERS,
  INJECTION_LIMITS,
  // Re-exported so header/JS language formatting has one home.
  formatAcceptLanguage,
  expandLanguages,
  desktopModeOf: (env) => !env || env.desktopMode !== false,
};
