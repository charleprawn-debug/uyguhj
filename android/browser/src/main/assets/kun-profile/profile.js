/* global kunProfileEnvironment, exportFunction */
/* Gecko content realm: exported closures retain privileged access to immutable configuration.
 * No inline script, eval, page-visible seed, or native messaging round trip at document_start.
 */
(() => {
  "use strict";
  const cfg = kunProfileEnvironment;
  const page = window.wrappedJSObject;
  if (!page || !cfg || cfg.version !== 1) return;
  const expose = (fn) => exportFunction(fn, page);
  const define = (target, name, descriptor) => {
    if (target) Object.defineProperty(target, name, { configurable: true, ...descriptor });
  };
  const getter = (target, name, value) =>
    define(target, name, { enumerable: true, get: expose(function () { return value; }) });
  const wrap = (target, name, make) => {
    if (!target || typeof target[name] !== "function") return;
    const original = target[name];
    define(target, name, { writable: true, value: expose(make(original)) });
  };
  // Domain-separated stateless noise; never advance an RNG on reads or accumulate perturbations.
  const mix = (value) => {
    let h = value;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  };
  const hash = (text) => {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return mix(h);
  };
  const domainSeeds = new Map();
  const bit = (domain, index) => {
    if (!domainSeeds.has(domain)) domainSeeds.set(domain, hash(`${cfg.seed}/${domain}`));
    return mix(domainSeeds.get(domain) ^ index) & 1;
  };
  const webglSeed = hash(`${cfg.seed}/webgl`);

  const nav = page.Navigator && page.Navigator.prototype;
  getter(nav, "userAgent", cfg.userAgent);
  getter(nav, "appVersion", cfg.appVersion);
  getter(nav, "platform", cfg.platform);
  const screen = page.Screen && page.Screen.prototype;
  const landscape = () => page.innerWidth > page.innerHeight;
  for (const [name, portrait, rotated] of [
    ["width", cfg.width, cfg.height], ["height", cfg.height, cfg.width],
    ["availWidth", cfg.width, cfg.height], ["availHeight", cfg.height, cfg.width],
  ]) {
    define(screen, name, {
      enumerable: true,
      get: expose(function () { return landscape() ? rotated : portrait; }),
    });
  }
  getter(screen, "colorDepth", 24);
  getter(screen, "pixelDepth", 24);
  getter(page, "devicePixelRatio", cfg.pixelRatio);

  for (const Context of [page.WebGLRenderingContext, page.WebGL2RenderingContext]) {
    if (!Context) continue;
    const proto = Context.prototype;
    wrap(proto, "getParameter", (original) => function (pname) {
      // Invoke Gecko first to retain receiver validation, errors and context-loss behavior.
      const actual = Reflect.apply(original, this, arguments);
      if (actual == null) return actual;
      if (pname === 0x9245) return cfg.vendor; // UNMASKED_VENDOR_WEBGL
      if (pname === 0x9246) return cfg.renderer; // UNMASKED_RENDERER_WEBGL
      return actual;
    });
    wrap(proto, "readPixels", (original) => function (x, y, width, height, format, type, pixels, dstOffset) {
      const result = Reflect.apply(original, this, arguments);
      // Only the well-defined RGBA/UNSIGNED_BYTE CPU overload is transformed.
      // Leave float/packed formats and WebGL2 PBO offsets untouched, not corrupted.
      if (format !== 0x1908 || type !== 0x1401 || !pixels ||
          Object.prototype.toString.call(pixels) !== "[object Uint8Array]" ||
          !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
          !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) return result;
      const get = Context.prototype.getParameter;
      if (this.isContextLost() || x + width > this.drawingBufferWidth ||
          y + height > this.drawingBufferHeight) return result;
      const framebufferTarget = Context === page.WebGL2RenderingContext ? 0x8CA8 : 0x8D40;
      if (this.checkFramebufferStatus(framebufferTarget) !== 0x8CD5) return result;
      // Preserve WebGL2 packing semantics. Non-default pack state is deliberately not modified.
      if (Context === page.WebGL2RenderingContext &&
          (Reflect.apply(get, this, [0x88ED]) || // PIXEL_PACK_BUFFER_BINDING
           Reflect.apply(get, this, [0x0D02]) || // PACK_ROW_LENGTH
           Reflect.apply(get, this, [0x0D03]) || // PACK_SKIP_ROWS
           Reflect.apply(get, this, [0x0D04]))) return result; // PACK_SKIP_PIXELS
      const offset = Context === page.WebGL2RenderingContext && dstOffset !== undefined ? dstOffset : 0;
      if (!Number.isInteger(offset) || offset < 0 || offset + width * height * 4 > pixels.length) return result;
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const index = offset + (row * width + col) * 4;
          // Quantization is idempotent. Change one color LSB, never alpha.
          const noise = mix(webglSeed ^ Math.imul(x + col, 0x9e3779b1) ^
            Math.imul(y + row, 0x85ebca6b)) & 1;
          pixels[index] = (pixels[index] & 0xfe) | noise;
        }
      }
      return result;
    });
  }

  const quantizeAudio = (samples, channel, start = 0) => {
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i];
      if (!Number.isFinite(value) || value === 0 || Math.abs(value) > 1) continue;
      // 2^-20 grid, with a seeded half-grid bit. Repeated reads do not add noise.
      const cell = Math.floor(value * 1048576);
      samples[i] = Math.max(-1, Math.min(1,
        (cell + bit(`audio/${channel}`, start + i) * 0.5) / 1048576));
    }
  };
  const audio = page.AudioBuffer && page.AudioBuffer.prototype;
  // Save originals before wrapping; copyFromChannel must match getChannelData.
  const originalGetChannelData = audio && audio.getChannelData;
  wrap(audio, "getChannelData", (original) => function (channel) {
    const samples = Reflect.apply(original, this, arguments);
    quantizeAudio(samples, Number(channel) >>> 0);
    return samples; // Preserve the native live-array contract.
  });
  wrap(audio, "copyFromChannel", (original) => function (destination, channel, start) {
    // Quantize the native backing data first, so live reads and copies stay identical.
    const samples = Reflect.apply(originalGetChannelData, this, [channel]);
    quantizeAudio(samples, Number(channel) >>> 0);
    return Reflect.apply(original, this, arguments);
  });
  const oscillatorNoise = (hash(`${cfg.seed}/oscillator`) / 0xffffffff - 0.5) * 0.002;
  // OfflineAudioContext inherits createOscillator from BaseAudioContext, too.
  wrap(page.BaseAudioContext && page.BaseAudioContext.prototype, "createOscillator", (original) => function () {
    const oscillator = Reflect.apply(original, this, arguments);
    oscillator.detune.value += oscillatorNoise;
    return oscillator;
  });

  // The real network barrier is media.peerconnection.enabled=false in Gecko's proxied modes.
  // Do not replace RTCPeerConnection with a cosmetic JavaScript stub.
  if (cfg.locationEnabled && cfg.locationMode === "off") {
    const geo = page.Geolocation && page.Geolocation.prototype;
    for (const name of ["getCurrentPosition", "watchPosition"]) {
      wrap(geo, name, () => function (success, failure) {
        if (typeof failure === "function") {
          const error = new page.Object();
          error.code = 1;
          error.message = "Geolocation is disabled for this KUN profile.";
          setTimeout(() => failure(error), 0);
        }
        return name === "watchPosition" ? 0 : undefined;
      });
    }
  } else if (cfg.locationEnabled && ["custom", "resolved"].includes(cfg.locationMode) &&
             Number.isFinite(cfg.latitude) && Number.isFinite(cfg.longitude) &&
             Math.abs(cfg.latitude) <= 90 && Math.abs(cfg.longitude) <= 180) {
    const geo = page.Geolocation && page.Geolocation.prototype;
    let nextWatch = 1;
    const watchers = new Set();
    const deliver = (callback, id) => setTimeout(() => {
      if (typeof callback !== "function" || (id !== undefined && !watchers.has(id))) return;
      const coords = new page.Object();
      Object.assign(coords, {
        latitude: cfg.latitude, longitude: cfg.longitude, accuracy: 500,
        altitude: null, altitudeAccuracy: null, heading: null, speed: null,
      });
      const position = new page.Object();
      position.coords = coords;
      position.timestamp = Date.now();
      callback(position);
    }, 0);
    wrap(geo, "getCurrentPosition", () => function (success) { deliver(success); });
    wrap(geo, "watchPosition", () => function (success) {
      const id = nextWatch++;
      watchers.add(id);
      deliver(success, id);
      return id;
    });
    wrap(geo, "clearWatch", () => function (id) { watchers.delete(id); });
  }
})();
