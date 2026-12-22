'use strict';
/**
 * Builds the main-world injection script for a profile (run before page
 * scripts, e.g. via CDP Page.addScriptToEvaluateOnNewDocument or an
 * Electron preload with contextIsolation off for the page world).
 *
 * Modes:
 * - highProtectionNoIsolation: NO device spoofing at all. The generated
 *   script does not even contain the isolation code or the Windows identity;
 *   only language, timezone, geolocation, network type, WebRTC mode, and
 *   matching permission states are applied. Sites see the real machine.
 * - Isolation: additionally spoofs the Windows device identity (navigator,
 *   screen, UA-CH), deterministic per-profile Canvas/WebGL/Audio noise
 *   (same philosophy as Android profile.js: +-1 LSB on a sparse pixel set,
 *   tiny/blank canvases untouched, stable across calls), generic
 *   mediaDevices, and a stable desktop battery.
 *
 * Honest limits (JS main-world injection cannot do better):
 * - Workers/ServiceWorkers are not covered; the main process must set the
 *   session User-Agent (and Accept-Language) so headers, workers, and this
 *   script agree.
 * - WebRTC 'proxy'/'public' cannot be enforced from JS; the main process
 *   must set Electron's webRTC IP handling policy. 'disabled' removes
 *   RTCPeerConnection, which is functional but detectable as absence.
 * - Date.prototype.toString() zone abbreviation/name is not spoofed;
 *   Intl.DateTimeFormat (incl. resolvedOptions) and getTimezoneOffset are.
 * - permissions.query returns a plain status object, not a real
 *   PermissionStatus instance; UA-CH GREASE brand is approximated.
 * - Network downlink is capped at 10 Mbps like real Chrome (Android's
 *   cellular values exceed the Chrome cap and are not copied).
 * Everything is wrapped so a failure in one hook never breaks the page.
 */
const { noiseSeeds } = require('./fingerprint');

const LOCATION_MODES = ['auto', 'off', 'custom', 'resolved'];
const NETWORK_TYPES = ['cellular', 'wifi', 'auto'];
const WEBRTC_MODES = ['proxy', 'disabled', 'public'];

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
    if (!found || typeof found.desc.get !== 'function') return;
    var origGet = found.desc.get;
    var wrapped = function () {
      // Validate receiver natively so proto[prop] throws the WebIDL TypeError.
      Reflect.apply(origGet, this, []);
      return getter.call(this);
    };
    markNative(wrapped, origGet.name || ('get ' + prop));
    try {
      Object.defineProperty(found.owner, prop, {
        configurable: found.desc.configurable,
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
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // +-1 LSB on a sparse deterministic set of non-transparent pixels.
  // Tiny (<16x16) probe canvases and blank canvases are never touched.
  function perturbRgba(data, width, height, baseSeed) {
    if (!data || !data.length || !baseSeed) return;
    if ((width | 0) < 16 || (height | 0) < 16) return;
    var pixelCount = Math.floor(data.length / 4);
    if (pixelCount <= 0) return;
    var rng = mulberry32((baseSeed ^ Math.imul(width | 0, 374761393) ^ Math.imul(height | 0, 668265263)) >>> 0);
    var samples = Math.min(16, pixelCount);
    var touched = 0;
    for (var attempt = 0; attempt < samples * 4 && touched < samples; attempt++) {
      var idx = Math.floor(rng() * pixelCount) * 4;
      if (data[idx + 3] === 0 && (data[idx] | data[idx + 1] | data[idx + 2]) === 0) continue;
      var channel = Math.floor(rng() * 3);
      var next = data[idx + channel] + (rng() < 0.5 ? -1 : 1);
      data[idx + channel] = next < 0 ? 1 : next > 255 ? 254 : next;
      touched++;
    }
  }
  return {
    markNative: markNative, safe: safe, defineGetter: defineGetter,
    defineValue: defineValue, wrapMethod: wrapMethod,
    mulberry32: mulberry32, perturbRgba: perturbRgba,
  };
}

function kunBase(cfg, H) {
  var nav = globalThis.navigator;
  // Language (both modes: part of exit matching, not device spoofing).
  H.safe(function () {
    var languages = Object.freeze(cfg.languages.slice());
    H.defineGetter(nav, 'language', function () { return languages[0]; });
    H.defineGetter(nav, 'languages', function () { return languages; });
  });
  // Timezone via Intl + getTimezoneOffset (both modes).
  H.safe(function () {
    function patchIntl(name, isDate) {
      var Orig = globalThis.Intl && globalThis.Intl[name];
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
      H.markNative(Wrapped, name);
      try {
        Object.defineProperty(globalThis.Intl, name, { value: Wrapped, writable: true, configurable: true });
      } catch (e) {}
    }
    patchIntl('DateTimeFormat', true);
    patchIntl('NumberFormat', false);
    patchIntl('Collator', false);
  });
  H.safe(function () {
    function tzOffsetMinutes(date) {
      var parts = new globalThis.Intl.DateTimeFormat('en-US', {
        timeZone: cfg.timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(date);
      var m = {};
      parts.forEach(function (p) { m[p.type] = p.value; });
      var asUTC = Date.UTC(+m.year, +m.month - 1, +m.day, (+m.hour) % 24, +m.minute, +m.second);
      return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
    }
    H.wrapMethod(Date.prototype, 'getTimezoneOffset', function (orig, args) {
      if (!(this instanceof Date) || isNaN(this.getTime())) return Reflect.apply(orig, this, args);
      try { return -tzOffsetMinutes(this); } catch (e) { return Reflect.apply(orig, this, args); }
    });
  });
  // Geolocation per locationMode; 'auto' leaves the native implementation.
  H.safe(function () {
    if (cfg.locationMode === 'auto') return;
    var Geo = globalThis.Geolocation;
    if (!Geo || !Geo.prototype) return;
    if (cfg.locationMode === 'off') {
      var deny = function (success, failure) {
        if (typeof success !== 'function') throw new TypeError('A callback is required.');
        if (typeof failure === 'function') {
          var error = {
            code: 1, message: 'User denied geolocation prompt',
            PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3,
          };
          setTimeout(function () { failure(error); }, 0);
        }
      };
      H.wrapMethod(Geo.prototype, 'getCurrentPosition', function (orig, args) {
        if (!(this instanceof Geo)) return Reflect.apply(orig, this, args);
        return deny(args[0], args[1]);
      });
      H.wrapMethod(Geo.prototype, 'watchPosition', function (orig, args) {
        if (!(this instanceof Geo)) return Reflect.apply(orig, this, args);
        deny(args[0], args[1]);
        return 0;
      });
      return;
    }
    // custom / resolved: deliver the configured coordinates.
    var nextWatch = 1;
    var watchers = new Set();
    function deliver(callback, id) {
      setTimeout(function () {
        if (id !== undefined && !watchers.has(id)) return;
        var coords = {
          latitude: cfg.latitude, longitude: cfg.longitude, accuracy: 500,
          altitude: null, altitudeAccuracy: null, heading: null, speed: null,
        };
        coords.toJSON = function () {
          return {
            latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy,
            altitude: null, altitudeAccuracy: null, heading: null, speed: null,
          };
        };
        callback({ coords: coords, timestamp: Date.now() });
      }, 0);
    }
    H.wrapMethod(Geo.prototype, 'getCurrentPosition', function (orig, args) {
      if (!(this instanceof Geo)) return Reflect.apply(orig, this, args);
      if (typeof args[0] !== 'function') throw new TypeError('A callback is required.');
      deliver(args[0]);
    });
    H.wrapMethod(Geo.prototype, 'watchPosition', function (orig, args) {
      if (!(this instanceof Geo)) return Reflect.apply(orig, this, args);
      if (typeof args[0] !== 'function') throw new TypeError('A callback is required.');
      var id = nextWatch++;
      watchers.add(id);
      deliver(args[0], id);
      return id;
    });
    H.wrapMethod(Geo.prototype, 'clearWatch', function (orig, args) {
      if (!(this instanceof Geo)) return Reflect.apply(orig, this, args);
      watchers.delete(args[0]);
    });
  });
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
    H.defineValue(globalThis, 'RTCPeerConnection', undefined);
    if ('webkitRTCPeerConnection' in globalThis) {
      H.defineValue(globalThis, 'webkitRTCPeerConnection', undefined);
    }
  });
  // permissions.query coherence for geolocation / notifications.
  H.safe(function () {
    if (!nav || !nav.permissions) return;
    function status(name, state) {
      return {
        name: name, state: state, onchange: null,
        addEventListener: function () {}, removeEventListener: function () {},
        dispatchEvent: function () { return true; },
      };
    }
    H.wrapMethod(nav.permissions, 'query', function (orig, args) {
      var name = args[0] && args[0].name;
      if (name === 'geolocation' && cfg.locationMode !== 'auto') {
        return Promise.resolve(status(name, cfg.locationMode === 'off' ? 'denied' : 'granted'));
      }
      if (name === 'notifications' && typeof globalThis.Notification !== 'undefined') {
        var p = globalThis.Notification.permission;
        return Promise.resolve(status(name, p === 'granted' ? 'granted' : p === 'denied' ? 'denied' : 'prompt'));
      }
      return Reflect.apply(orig, this, args);
    });
  });
}

function kunIsolation(cfg, H) {
  var nav = globalThis.navigator;
  var win = cfg.windows;
  // Navigator / screen device identity (only with a Windows fingerprint).
  if (win) {
    H.safe(function () {
      H.defineGetter(nav, 'platform', function () { return win.platform; });
      H.defineGetter(nav, 'userAgent', function () { return win.userAgent; });
      H.defineGetter(nav, 'appVersion', function () { return win.userAgent.replace(/^Mozilla\//, ''); });
      H.defineGetter(nav, 'vendor', function () { return 'Google Inc.'; });
      H.defineGetter(nav, 'hardwareConcurrency', function () { return win.hardwareConcurrency; });
      H.defineGetter(nav, 'deviceMemory', function () { return win.deviceMemory; });
      H.defineGetter(nav, 'maxTouchPoints', function () { return win.maxTouchPoints; });
      H.defineGetter(nav, 'webdriver', function () { return false; });
      H.defineGetter(nav, 'productSub', function () { return '20030107'; });
    });
    H.safe(function () {
      var major = String(win.chromeVersion).split('.')[0];
      var brands = [
        { brand: 'Chromium', version: major },
        { brand: 'Google Chrome', version: major },
        { brand: 'Not-A.Brand', version: '99' },
      ];
      var fullVersionList = brands.map(function (b) {
        return { brand: b.brand, version: b.brand === 'Not-A.Brand' ? '99.0.0.0' : win.chromeVersion };
      });
      var uaData = {
        brands: brands, mobile: false, platform: 'Windows',
        getHighEntropyValues: function () {
          return Promise.resolve({
            architecture: 'x86', bitness: '64', brands: brands, fullVersionList: fullVersionList,
            mobile: false, model: '', platform: 'Windows',
            platformVersion: win.os === 'Windows 11' ? '15.0.0' : '10.0.0',
            uaFullVersion: win.chromeVersion, wow64: false,
          });
        },
        toJSON: function () { return { brands: brands, mobile: false, platform: 'Windows' }; },
      };
      H.defineGetter(nav, 'userAgentData', function () { return uaData; });
    });
    H.safe(function () {
      var scr = globalThis.screen;
      H.defineGetter(scr, 'width', function () { return win.width; });
      H.defineGetter(scr, 'height', function () { return win.height; });
      H.defineGetter(scr, 'availWidth', function () { return win.width; });
      H.defineGetter(scr, 'availHeight', function () { return win.availHeight; });
      H.defineGetter(scr, 'availLeft', function () { return 0; });
      H.defineGetter(scr, 'availTop', function () { return 0; });
      H.defineGetter(scr, 'colorDepth', function () { return 24; });
      H.defineGetter(scr, 'pixelDepth', function () { return 24; });
      H.defineGetter(globalThis, 'devicePixelRatio', function () { return win.pixelRatio; });
      if (scr && scr.orientation) {
        H.defineGetter(scr.orientation, 'type', function () { return 'landscape-primary'; });
        H.defineGetter(scr.orientation, 'angle', function () { return 0; });
      }
    });
  }
  // Canvas 2D noise: getImageData, toDataURL, toBlob, OffscreenCanvas.
  H.safe(function () {
    var seed = cfg.noise.canvas;
    if (!seed) return;
    var ctxProto = globalThis.CanvasRenderingContext2D && globalThis.CanvasRenderingContext2D.prototype;
    H.wrapMethod(ctxProto, 'getImageData', function (orig, args) {
      var imageData = Reflect.apply(orig, this, args);
      try { H.perturbRgba(imageData.data, imageData.width, imageData.height, seed); } catch (e) {}
      return imageData;
    });
    var offCtxProto = globalThis.OffscreenCanvasRenderingContext2D &&
      globalThis.OffscreenCanvasRenderingContext2D.prototype;
    H.wrapMethod(offCtxProto, 'getImageData', function (orig, args) {
      var imageData = Reflect.apply(orig, this, args);
      try { H.perturbRgba(imageData.data, imageData.width, imageData.height, seed); } catch (e) {}
      return imageData;
    });
    function cloneWithNoise(source) {
      var w = source.width | 0;
      var h = source.height | 0;
      if (w < 16 || h < 16) return null;
      var doc = globalThis.document;
      if (!doc || typeof doc.createElement !== 'function') return null;
      var clone = doc.createElement('canvas');
      clone.width = w;
      clone.height = h;
      var ctx = clone.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(source, 0, 0);
      var imageData = ctx.getImageData(0, 0, w, h); // already noised by the hook above
      ctx.putImageData(imageData, 0, 0);
      return clone;
    }
    var canvasProto = globalThis.HTMLCanvasElement && globalThis.HTMLCanvasElement.prototype;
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
    var offProto = globalThis.OffscreenCanvas && globalThis.OffscreenCanvas.prototype;
    H.wrapMethod(offProto, 'convertToBlob', function (orig, args) {
      try {
        var w = this.width | 0;
        var h = this.height | 0;
        if (w >= 16 && h >= 16 && typeof globalThis.OffscreenCanvas === 'function') {
          var clone = new globalThis.OffscreenCanvas(w, h);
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
    [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext].forEach(function (Ctor) {
      if (!Ctor || !Ctor.prototype) return;
      if (win) {
        H.wrapMethod(Ctor.prototype, 'getParameter', function (orig, args) {
          if (args[0] === 37445) return win.vendor;   // UNMASKED_VENDOR_WEBGL
          if (args[0] === 37446) return win.renderer; // UNMASKED_RENDERER_WEBGL
          return Reflect.apply(orig, this, args);
        });
      }
      if (cfg.noise.webgl) {
        H.wrapMethod(Ctor.prototype, 'readPixels', function (orig, args) {
          var result = Reflect.apply(orig, this, args);
          try {
            var pixels = args[6];
            if (pixels && typeof pixels.length === 'number' && pixels.BYTES_PER_ELEMENT === 1) {
              H.perturbRgba(pixels, args[2] || 0, args[3] || 0, cfg.noise.webgl);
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
    var proto = globalThis.AudioBuffer && globalThis.AudioBuffer.prototype;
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
      return {
        deviceId: '', kind: kind, label: '', groupId: '',
        toJSON: function () { return { deviceId: '', kind: kind, label: '', groupId: '' }; },
      };
    }
    var devices = [device('audioinput'), device('videoinput'), device('audiooutput')];
    H.wrapMethod(nav.mediaDevices, 'enumerateDevices', function () {
      return Promise.resolve(devices.slice());
    });
  });
  // Stable desktop battery (plugged in, full).
  H.safe(function () {
    var battery = {
      charging: true, chargingTime: 0, dischargingTime: Infinity, level: 1,
      onchargingchange: null, onchargingtimechange: null,
      ondischargingtimechange: null, onlevelchange: null,
      addEventListener: function () {}, removeEventListener: function () {},
      dispatchEvent: function () { return true; },
    };
    H.wrapMethod(nav, 'getBattery', function () { return Promise.resolve(battery); });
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
 * env: { seed, highProtectionNoIsolation, windows|null, languages, timeZone,
 * latitude, longitude, locationMode, networkType, webrtcMode }
 * Returns the script string to evaluate in the page main world.
 */
function buildInjectionScript(env) {
  if (!env || typeof env !== 'object') throw new TypeError('env object is required');
  const noise = noiseSeeds(env.seed); // validates the 64-hex seed
  const isolation = env.highProtectionNoIsolation !== true;

  const languages =
    Array.isArray(env.languages) && env.languages.length > 0
      ? env.languages.map((l) => String(l))
      : ['en-US'];
  const timeZone = typeof env.timeZone === 'string' && env.timeZone !== '' ? env.timeZone : 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new TypeError(`invalid timeZone: ${timeZone}`);
  }
  const locationMode = choice(env.locationMode, LOCATION_MODES, 'auto', 'locationMode');
  const networkType = choice(env.networkType, NETWORK_TYPES, 'cellular', 'networkType');
  const webrtcMode = choice(env.webrtcMode, WEBRTC_MODES, 'proxy', 'webrtcMode');

  let latitude = null;
  let longitude = null;
  if (locationMode === 'custom' || locationMode === 'resolved') {
    const coord = (v) =>
      typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    latitude = coord(env.latitude);
    longitude = coord(env.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new TypeError('custom/resolved locationMode requires valid latitude/longitude');
    }
  }

  let windows = null;
  if (isolation && env.windows) {
    const w = env.windows;
    const chromeMatch = /Chrome\/(\d+(?:\.\d+){1,3})/.exec(String(w.userAgent || ''));
    if (!chromeMatch || typeof w.vendor !== 'string' || typeof w.renderer !== 'string' ||
        !(w.width > 0) || !(w.height > 0) || !(w.pixelRatio > 0) ||
        !Number.isInteger(w.hardwareConcurrency) || !(w.deviceMemory > 0) ||
        !Number.isInteger(w.maxTouchPoints)) {
      throw new TypeError('windows fingerprint is incomplete');
    }
    windows = {
      os: w.os === 'Windows 10' ? 'Windows 10' : 'Windows 11',
      platform: 'Win32',
      userAgent: w.userAgent,
      chromeVersion: chromeMatch[1],
      vendor: w.vendor,
      renderer: w.renderer,
      width: w.width,
      height: w.height,
      // Windows 11 taskbar is 48 physical px; availHeight is in CSS px.
      availHeight: w.height - Math.round(48 / w.pixelRatio),
      pixelRatio: w.pixelRatio,
      hardwareConcurrency: w.hardwareConcurrency,
      deviceMemory: w.deviceMemory,
      maxTouchPoints: w.maxTouchPoints,
    };
  }

  const cfg = {
    noise,
    languages,
    timeZone,
    latitude,
    longitude,
    locationMode,
    network: networkValues(networkType, noise.network),
    webrtcMode,
    windows, // null in no-isolation mode: identity never enters the script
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
    `try { (${kunBase.toString()})(cfg, H); } catch (e) {}`,
  ];
  if (isolation) {
    parts.push(`try { (${kunIsolation.toString()})(cfg, H); } catch (e) {}`);
  }
  parts.push(`})();`);
  return parts.join('\n');
}

module.exports = { buildInjectionScript };
