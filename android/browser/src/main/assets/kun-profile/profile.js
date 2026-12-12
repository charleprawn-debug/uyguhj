/* global kunProfileEnvironment, exportFunction */
/* Per-profile WebGL GPU, deterministic Canvas/WebGL noise, NetworkInformation, and Geolocation. */
(() => {
  "use strict";
  const cfg = kunProfileEnvironment;
  const page = window.wrappedJSObject;
  if (!page || !cfg || cfg.version !== 1) return;

  const defineMethod = (target, name, fn) => {
    if (!target || typeof target[name] !== "function") return;
    const exported = exportFunction(fn, target, { defineAs: name });
    if (target[name] !== exported) {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: exported,
      });
    }
  };

  const defineGetter = (target, name, getter) => {
    if (!target) return;
    try {
      let exportedGetter;
      try {
        const holder = new page.Object();
        exportedGetter = exportFunction(getter, holder, { defineAs: "get " + name });
      } catch (_) {
        exportedGetter = exportFunction(getter, page);
      }
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get: exportedGetter,
      });
    } catch (_) {
      // Ignore non-configurable properties on restricted realms.
    }
  };

  // Deterministic Mulberry32 PRNG for reproducible per-profile pixel perturbation.
  const mulberry32 = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // Returns true if a canvas buffer is a solid/uniform single-color surface (used by anti-bot
  // "Canvas Lies" detectors such as CreepJS/Cloudflare that verify known solid rectangles).
  const isUniformRgba = (data, pixelCount) => {
    if (pixelCount <= 1) return true;
    const r0 = data[0], g0 = data[1], b0 = data[2], a0 = data[3];
    const step = Math.max(1, Math.floor(pixelCount / 64));
    for (let p = step; p < pixelCount; p += step) {
      const i = p * 4;
      if (data[i] !== r0 || data[i + 1] !== g0 || data[i + 2] !== b0 || data[i + 3] !== a0) {
        return false;
      }
    }
    const last = (pixelCount - 1) * 4;
    return data[last] === r0 && data[last + 1] === g0 && data[last + 2] === b0 && data[last + 3] === a0;
  };

  // Imperceptible +-1 LSB perturbation on a deterministic sparse set of non-transparent pixels.
  const perturbRgbaBytes = (data, width, height, baseSeed, skipSolidOrTiny = false) => {
    if (!data || !data.length || !baseSeed) return;
    const pixelCount = Math.floor(data.length / 4);
    if (pixelCount <= 0) return;
    if (skipSolidOrTiny) {
      if ((width | 0) < 16 || (height | 0) < 16 || pixelCount < 64) return;
      if (isUniformRgba(data, pixelCount)) return;
    }
    const rng = mulberry32((baseSeed ^ Math.imul(width | 0, 374761393) ^ Math.imul(height | 0, 668265263)) >>> 0);
    // Touch up to 16 deterministic pixel positions so the visual output is indistinguishable
    // while every profile produces a distinct, stable fingerprint hash.
    const samples = Math.min(16, pixelCount);
    let touched = 0;
    for (let attempt = 0; attempt < samples * 4 && touched < samples; attempt++) {
      const idx = Math.floor(rng() * pixelCount) * 4;
      const alpha = data[idx + 3];
      if (alpha === 0 && (data[idx] | data[idx + 1] | data[idx + 2]) === 0) continue;
      const channel = Math.floor(rng() * 3);
      const delta = rng() < 0.5 ? -1 : 1;
      const current = data[idx + channel];
      const next = current + delta;
      data[idx + channel] = next < 0 ? 1 : next > 255 ? 254 : next;
      touched++;
    }
    // Fallback for non-Canvas2D (WebGL) uniform buffers so two profiles still differ deterministically.
    if (!skipSolidOrTiny && touched === 0 && data.length >= 4) {
      const pos = Math.floor(rng() * pixelCount) * 4;
      const ch = Math.floor(rng() * 3);
      const val = data[pos + ch];
      data[pos + ch] = val < 255 ? val + 1 : val - 1;
    }
  };

  // 1. WebGL GPU Vendor/Renderer & Deterministic readPixels Noise
  const sanitizeGpuString = (value) =>
    typeof value === "string" ? value.replace(/,?\s*or similar\b/gi, "").trim() : "";
  const gpuVendor = sanitizeGpuString(cfg.gpuVendor);
  const gpuRenderer = sanitizeGpuString(cfg.gpuRenderer);
  const webglSeed = typeof cfg.webglNoiseSeed === "number" ? (cfg.webglNoiseSeed | 0) : 0;

  const UNMASKED_VENDOR_WEBGL = 0x9245;
  const UNMASKED_RENDERER_WEBGL = 0x9246;
  const GL_VENDOR = 0x1f00;
  const GL_RENDERER = 0x1f01;
  const patchedWebGLProtos = new WeakSet();

  const patchWebGL = (pageCtor) => {
    const proto = pageCtor && pageCtor.prototype;
    if (!proto || patchedWebGLProtos.has(proto)) return;
    patchedWebGLProtos.add(proto);

    if (gpuVendor && gpuRenderer) {
      // Keep page-realm originals invoked via content-script Reflect.apply so returned
      // TypedArrays (e.g. MAX_VIEWPORT_DIMS) and extension objects belong to the page realm.
      const origGetParameter = proto.getParameter;
      if (typeof origGetParameter === "function") {
        defineMethod(proto, "getParameter", function (pname) {
          if (pname === UNMASKED_VENDOR_WEBGL) return gpuVendor;
          if (pname === UNMASKED_RENDERER_WEBGL) return gpuRenderer;
          const result = Reflect.apply(origGetParameter, this, arguments);
          if (pname === GL_VENDOR && typeof result === "string" && /or similar|mali-g51|mozilla/i.test(result)) {
            return gpuVendor;
          }
          if (pname === GL_RENDERER && typeof result === "string" && /or similar|mali-g51|mozilla/i.test(result)) {
            return gpuRenderer;
          }
          return result;
        });
      }
      const origGetExtension = proto.getExtension;
      if (typeof origGetExtension === "function") {
        defineMethod(proto, "getExtension", function (name) {
          const ext = Reflect.apply(origGetExtension, this, arguments);
          if (!ext && name === "WEBGL_debug_renderer_info") {
            const info = new page.Object();
            info.UNMASKED_VENDOR_WEBGL = UNMASKED_VENDOR_WEBGL;
            info.UNMASKED_RENDERER_WEBGL = UNMASKED_RENDERER_WEBGL;
            return info;
          }
          return ext;
        });
      }
    }

    if (webglSeed !== 0) {
      const origReadPixels = proto.readPixels;
      if (typeof origReadPixels === "function") {
        // Keep exact WebIDL arity (length === 7); optional WebGL2 dstOffset is read from arguments[7].
        defineMethod(proto, "readPixels", function (x, y, width, height, format, type, pixels) {
          const res = Reflect.apply(origReadPixels, this, arguments);
          try {
            if (pixels && typeof pixels === "object" && typeof pixels.length === "number" && pixels.BYTES_PER_ELEMENT === 1) {
              const dstOffset = arguments.length > 7 ? arguments[7] : 0;
              const offset = typeof dstOffset === "number" && dstOffset > 0 ? dstOffset : 0;
              const target = offset > 0 && typeof pixels.subarray === "function" ? pixels.subarray(offset) : pixels;
              perturbRgbaBytes(target, width || 0, height || 0, webglSeed, false);
            }
          } catch (_) {
            // Never break WebGL rendering on unsupported pixel formats.
          }
          return res;
        });
      }
    }
  };

  patchWebGL(page.WebGLRenderingContext);
  patchWebGL(page.WebGL2RenderingContext);

  // 2. Deterministic Per-Profile Canvas 2D Noise (getImageData, toDataURL, toBlob)
  const canvasSeed = typeof cfg.canvasNoiseSeed === "number" ? (cfg.canvasNoiseSeed | 0) : 0;
  if (canvasSeed !== 0) {
    const ctx2dProto = page.CanvasRenderingContext2D && page.CanvasRenderingContext2D.prototype;
    const xrayCtx2dProto = (window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype) || ctx2dProto;
    // Use the page-realm getImageData so returned ImageData + Uint8ClampedArray.buffer belong
    // to the page compartment (avoiding SpiderMonkey "Permission denied to access property 'buffer'").
    const pageOrigGetImageData = ctx2dProto && ctx2dProto.getImageData;
    const xrayOrigGetImageData = xrayCtx2dProto && xrayCtx2dProto.getImageData;
    const xrayOrigPutImageData = xrayCtx2dProto && xrayCtx2dProto.putImageData;
    const xrayOrigDrawImage = xrayCtx2dProto && xrayCtx2dProto.drawImage;

    if (ctx2dProto && typeof pageOrigGetImageData === "function") {
      defineMethod(ctx2dProto, "getImageData", function (sx, sy, sw, sh) {
        const imageData = Reflect.apply(pageOrigGetImageData, this, arguments);
        try {
          if (imageData && imageData.data) {
            perturbRgbaBytes(imageData.data, imageData.width || sw || 0, imageData.height || sh || 0, canvasSeed, true);
          }
        } catch (_) {}
        return imageData;
      });
    }

    const canvasProto = page.HTMLCanvasElement && page.HTMLCanvasElement.prototype;
    const xrayCanvasProto = (window.HTMLCanvasElement && window.HTMLCanvasElement.prototype) || canvasProto;
    const xrayOrigGetContext = xrayCanvasProto && xrayCanvasProto.getContext;
    const xrayDoc = window.document || page.document;

    const cloneWithNoise = (sourceCanvas) => {
      if (!sourceCanvas) return null;
      const w = sourceCanvas.width | 0;
      const h = sourceCanvas.height | 0;
      if (w <= 0 || h <= 0 || !xrayDoc || typeof xrayDoc.createElement !== "function") return null;
      const clone = xrayDoc.createElement("canvas");
      clone.width = w;
      clone.height = h;
      const ctx = typeof xrayOrigGetContext === "function"
        ? Reflect.apply(xrayOrigGetContext, clone, ["2d"])
        : (clone.getContext && clone.getContext("2d"));
      if (!ctx || typeof xrayOrigGetImageData !== "function" || typeof xrayOrigDrawImage !== "function" || typeof xrayOrigPutImageData !== "function") {
        return null;
      }
      Reflect.apply(xrayOrigDrawImage, ctx, [sourceCanvas, 0, 0]);
      const imageData = Reflect.apply(xrayOrigGetImageData, ctx, [0, 0, w, h]);
      if (imageData && imageData.data) {
        perturbRgbaBytes(imageData.data, w, h, canvasSeed, true);
        Reflect.apply(xrayOrigPutImageData, ctx, [imageData, 0, 0]);
      }
      return clone.wrappedJSObject || clone;
    };

    const pageOrigToDataURL = canvasProto && canvasProto.toDataURL;
    if (canvasProto && typeof pageOrigToDataURL === "function") {
      defineMethod(canvasProto, "toDataURL", function () {
        try {
          const noisy = cloneWithNoise(this);
          if (noisy) return Reflect.apply(pageOrigToDataURL, noisy, arguments);
        } catch (_) {}
        return Reflect.apply(pageOrigToDataURL, this, arguments);
      });
    }

    const pageOrigToBlob = canvasProto && canvasProto.toBlob;
    if (canvasProto && typeof pageOrigToBlob === "function") {
      // Keep exact WebIDL arity (length === 1).
      defineMethod(canvasProto, "toBlob", function (callback) {
        try {
          const noisy = cloneWithNoise(this);
          if (noisy) return Reflect.apply(pageOrigToBlob, noisy, arguments);
        } catch (_) {}
        return Reflect.apply(pageOrigToBlob, this, arguments);
      });
    }
  }

  // 3. Network Information API alignment (cellular 4G/5G vs wifi)
  const netType = typeof cfg.networkType === "string" ? cfg.networkType.toLowerCase() : "auto";
  if (netType === "cellular" || netType === "wifi") {
    const netRng = mulberry32((canvasSeed ^ 0x4e455431) >>> 0);
    const cellularDownlink = Math.round((18 + netRng() * 24) * 10) / 10; // 18.0 - 42.0 Mbps
    const cellularRtt = netRng() < 0.6 ? 50 : 100;
    const values = netType === "cellular"
      ? { type: "cellular", effectiveType: "4g", downlink: cellularDownlink, rtt: cellularRtt, saveData: false }
      : { type: "wifi", effectiveType: "4g", downlink: 10, rtt: 50, saveData: false };

    const netInfoProto = page.NetworkInformation && page.NetworkInformation.prototype;
    const connObj = page.navigator && page.navigator.connection;
    const target = netInfoProto || (connObj && Object.getPrototypeOf(connObj)) || connObj;
    if (target) {
      defineGetter(target, "type", () => values.type);
      defineGetter(target, "effectiveType", () => values.effectiveType);
      defineGetter(target, "downlink", () => values.downlink);
      defineGetter(target, "rtt", () => values.rtt);
      defineGetter(target, "saveData", () => values.saveData);
    }
  }

  // 4. Geolocation policy
  if (!cfg.locationEnabled) return;
  const geo = page.Geolocation && page.Geolocation.prototype;
  if (cfg.locationMode === "off") {
    // Deny on the native side as well; this supplies a consistent page error.
    defineMethod(geo, "getCurrentPosition", function (success, failure) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      if (typeof failure === "function") {
        const error = new page.Object();
        error.code = 1;
        error.message = "Geolocation is disabled for this KUN profile.";
        setTimeout(() => failure(error), 0);
      }
    });
    defineMethod(geo, "watchPosition", function (success, failure) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      if (typeof failure === "function") {
        const error = new page.Object();
        error.code = 1;
        error.message = "Geolocation is disabled for this KUN profile.";
        setTimeout(() => failure(error), 0);
      }
      return 0;
    });
  } else if (["custom", "resolved"].includes(cfg.locationMode) &&
             Number.isFinite(cfg.latitude) && Number.isFinite(cfg.longitude) &&
             Math.abs(cfg.latitude) <= 90 && Math.abs(cfg.longitude) <= 180) {
    let nextWatch = 1;
    const watchers = new Set();
    const deliver = (callback, id) => setTimeout(() => {
      if (id !== undefined && !watchers.has(id)) return;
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
    defineMethod(geo, "getCurrentPosition", function (success) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      deliver(success);
    });
    defineMethod(geo, "watchPosition", function (success) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      const id = nextWatch++;
      watchers.add(id);
      deliver(success, id);
      return id;
    });
    defineMethod(geo, "clearWatch", function (id) { watchers.delete(id); });
  }
})();
