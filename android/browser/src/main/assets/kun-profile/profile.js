/* global kunProfileEnvironment, exportFunction */
/* Per-profile deterministic Canvas/WebGL noise, NetworkInformation, and Geolocation.
 * WebGL vendor/renderer, UA, platform, locale, and timezone are applied natively in Gecko C++
 * so window, iframes, Dedicated/Shared Workers, and ServiceWorkerGlobalScope stay identical. */
(() => {
  "use strict";
  const cfg = kunProfileEnvironment;
  const page = window.wrappedJSObject;
  if (!page || !cfg || cfg.version !== 1) return;

  const exportNative = (fn, name) => {
    const holder = new page.Object();
    return exportFunction(fn, holder, { defineAs: name });
  };

  const defineMethod = (target, name, fn) => {
    if (!target) return;
    const desc = Object.getOwnPropertyDescriptor(target, name);
    if (!desc || typeof desc.value !== "function") return;
    try {
      Object.defineProperty(target, name, {
        configurable: desc.configurable,
        enumerable: desc.enumerable,
        writable: desc.writable,
        value: exportNative(fn, desc.value.name || name),
      });
    } catch (_) {
      // Ignore non-configurable properties on restricted realms.
    }
  };

  const defineGetter = (target, name, getter) => {
    if (!target) return;
    const desc = Object.getOwnPropertyDescriptor(target, name);
    if (!desc || typeof desc.get !== "function") return;
    const origGet = desc.get;
    const getterName = origGet.name || ("get " + name);
    try {
      Object.defineProperty(target, name, {
        configurable: desc.configurable,
        enumerable: desc.enumerable,
        get: exportNative(function () {
          // Validate receiver natively so proto[prop] or getter.call({}) throws the exact WebIDL TypeError.
          origGet.call(this);
          return getter.call(this);
        }, getterName),
        set: desc.set,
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

  // Imperceptible +-1 LSB perturbation on a deterministic sparse set of non-transparent pixels.
  // Never mutates tiny known-pixel probe canvases (<16x16) or blank/transparent canvases.
  const perturbRgbaBytes = (data, width, height, baseSeed) => {
    if (!data || !data.length || !baseSeed) return;
    if ((width | 0) < 16 || (height | 0) < 16) return;
    const pixelCount = Math.floor(data.length / 4);
    if (pixelCount <= 0) return;
    const rng = mulberry32((baseSeed ^ Math.imul(width | 0, 374761393) ^ Math.imul(height | 0, 668265263)) >>> 0);
    // Touch up to 16 deterministic non-transparent pixel positions so visual output is indistinguishable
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
  };

  // 1. Deterministic Per-Profile WebGL readPixels Noise
  // GPU vendor/renderer strings are set natively via Gecko C++ prefs so window and Workers match.
  const webglSeed = typeof cfg.webglNoiseSeed === "number" ? (cfg.webglNoiseSeed | 0) : 0;
  const patchWebGLReadPixels = (ctor) => {
    const proto = ctor && ctor.prototype;
    if (!proto || webglSeed === 0) return;
    const origReadPixels = proto.readPixels;
    if (typeof origReadPixels !== "function") return;
    defineMethod(proto, "readPixels", function (x, y, width, height, format, type, pixels) {
      const res = origReadPixels.apply(this, arguments);
      try {
        if (pixels && typeof pixels.length === "number" && pixels.BYTES_PER_ELEMENT === 1) {
          perturbRgbaBytes(pixels, width || 0, height || 0, webglSeed);
        }
      } catch (_) {
        // Never break WebGL rendering on unsupported pixel formats.
      }
      return res;
    });
  };

  patchWebGLReadPixels(page.WebGLRenderingContext);
  patchWebGLReadPixels(page.WebGL2RenderingContext);

  // 2. Deterministic Per-Profile Canvas 2D Noise (getImageData, toDataURL, toBlob)
  const canvasSeed = typeof cfg.canvasNoiseSeed === "number" ? (cfg.canvasNoiseSeed | 0) : 0;
  if (canvasSeed !== 0) {
    const ctx2dProto = page.CanvasRenderingContext2D && page.CanvasRenderingContext2D.prototype;
    const origGetImageData = ctx2dProto && ctx2dProto.getImageData;
    if (ctx2dProto && typeof origGetImageData === "function") {
      defineMethod(ctx2dProto, "getImageData", function (sx, sy, sw, sh) {
        const imageData = origGetImageData.apply(this, arguments);
        try {
          if (imageData && imageData.data) {
            perturbRgbaBytes(imageData.data, imageData.width || sw || 0, imageData.height || sh || 0, canvasSeed);
          }
        } catch (_) {}
        return imageData;
      });
    }

    const canvasProto = page.HTMLCanvasElement && page.HTMLCanvasElement.prototype;
    const cloneWithNoise = (sourceCanvas) => {
      if (!(sourceCanvas instanceof page.HTMLCanvasElement)) return null;
      const w = sourceCanvas.width | 0;
      const h = sourceCanvas.height | 0;
      if (w < 16 || h < 16 || !page.document || typeof page.document.createElement !== "function") return null;
      const clone = page.document.createElement("canvas");
      clone.width = w;
      clone.height = h;
      const ctx = clone.getContext && clone.getContext("2d");
      if (!ctx || typeof origGetImageData !== "function") return null;
      ctx.drawImage(sourceCanvas, 0, 0);
      const imageData = origGetImageData.call(ctx, 0, 0, w, h);
      if (imageData && imageData.data) {
        perturbRgbaBytes(imageData.data, w, h, canvasSeed);
        ctx.putImageData(imageData, 0, 0);
      }
      return clone;
    };

    if (canvasProto && typeof canvasProto.toDataURL === "function") {
      const origToDataURL = canvasProto.toDataURL;
      defineMethod(canvasProto, "toDataURL", function () {
        if (!(this instanceof page.HTMLCanvasElement)) return origToDataURL.apply(this, arguments);
        try {
          const noisy = cloneWithNoise(this);
          if (noisy) return origToDataURL.apply(noisy, arguments);
        } catch (_) {}
        return origToDataURL.apply(this, arguments);
      });
    }

    if (canvasProto && typeof canvasProto.toBlob === "function") {
      const origToBlob = canvasProto.toBlob;
      defineMethod(canvasProto, "toBlob", function (callback) {
        if (!(this instanceof page.HTMLCanvasElement)) return origToBlob.apply(this, arguments);
        try {
          const noisy = cloneWithNoise(this);
          if (noisy) return origToBlob.apply(noisy, arguments);
        } catch (_) {}
        return origToBlob.apply(this, arguments);
      });
    }
  }

  // 3. Hardware Concurrency alignment (matches selected device preset)
  const hwCores = typeof cfg.hardwareConcurrency === "number" ? (cfg.hardwareConcurrency | 0) : 0;
  if (hwCores >= 2 && hwCores <= 16) {
    const navProto = page.Navigator && page.Navigator.prototype;
    if (navProto) {
      defineGetter(navProto, "hardwareConcurrency", () => hwCores);
    }
  }

  // 4. Deterministic Per-Profile AudioBuffer Noise (getChannelData)
  const audioSeed = typeof cfg.audioNoiseSeed === "number" ? (cfg.audioNoiseSeed | 0) : 0;
  if (audioSeed !== 0) {
    const audioBufProto = page.AudioBuffer && page.AudioBuffer.prototype;
    const origGetChannelData = audioBufProto && audioBufProto.getChannelData;
    if (audioBufProto && typeof origGetChannelData === "function") {
      const perturbedBuffers = new WeakSet();
      defineMethod(audioBufProto, "getChannelData", function (channel) {
        const samples = origGetChannelData.apply(this, arguments);
        try {
          if (samples && typeof samples.length === "number" && samples.length >= 128 && !perturbedBuffers.has(samples)) {
            let hasSignal = false;
            for (let i = 0; i < samples.length; i += 17) {
              if (samples[i] !== 0) { hasSignal = true; break; }
            }
            if (hasSignal) {
              const rng = mulberry32((audioSeed ^ Math.imul((channel | 0) + 1, 2654435761) ^ samples.length) >>> 0);
              const count = Math.min(8, samples.length);
              for (let k = 0; k < count; k++) {
                const idx = Math.floor(rng() * samples.length);
                const val = samples[idx];
                if (val !== 0 && Number.isFinite(val)) {
                  const delta = (rng() < 0.5 ? -1 : 1) * 1e-7;
                  samples[idx] = val + delta;
                }
              }
              perturbedBuffers.add(samples);
            }
          }
        } catch (_) {}
        return samples;
      });
    }
  }

  // 5. Deterministic Per-Profile ClientRects Sub-Pixel Offset (getBoundingClientRect)
  const rectSeed = typeof cfg.rectNoiseSeed === "number" ? (cfg.rectNoiseSeed | 0) : 0;
  if (rectSeed !== 0) {
    const elemProto = page.Element && page.Element.prototype;
    const origGetBCR = elemProto && elemProto.getBoundingClientRect;
    if (elemProto && typeof origGetBCR === "function") {
      const rectRng = mulberry32(rectSeed >>> 0);
      const dx = (rectRng() - 0.5) * 2e-5; // +-0.00001 px, imperceptible visually
      const dy = (rectRng() - 0.5) * 2e-5;
      defineMethod(elemProto, "getBoundingClientRect", function () {
        const rect = origGetBCR.apply(this, arguments);
        try {
          if (rect && rect.width > 0 && rect.height > 0 && typeof page.DOMRect === "function") {
            return new page.DOMRect(rect.x + dx, rect.y + dy, rect.width, rect.height);
          }
        } catch (_) {}
        return rect;
      });
    }
  }

  // 6. Per-Profile MediaDevices ID Isolation (enumerateDevices)
  const mediaSeed = typeof cfg.mediaDeviceSeed === "number" ? (cfg.mediaDeviceSeed | 0) : 0;
  if (mediaSeed !== 0) {
    const mdProto = page.MediaDevices && page.MediaDevices.prototype;
    const origEnumerate = mdProto && mdProto.enumerateDevices;
    if (mdProto && typeof origEnumerate === "function") {
      const deriveHexId = (input, salt) => {
        let h = (mediaSeed ^ salt) >>> 0;
        for (let i = 0; i < input.length; i++) {
          h = Math.imul(h ^ input.charCodeAt(i), 2654435761) >>> 0;
        }
        const rng = mulberry32(h);
        let out = "";
        for (let i = 0; i < 8; i++) {
          out += ((rng() * 0x100000000) >>> 0).toString(16).padStart(8, "0");
        }
        return out;
      };
      defineMethod(mdProto, "enumerateDevices", function () {
        const promise = origEnumerate.apply(this, arguments);
        if (!promise || typeof promise.then !== "function") return promise;
        const onFulfilled = exportNative((devices) => {
          try {
            if (!devices || typeof devices.length !== "number") return devices;
            const out = new page.Array();
            for (let i = 0; i < devices.length; i++) {
              const dev = devices[i];
              if (!dev) continue;
              const kind = typeof dev.kind === "string" ? dev.kind : "";
              const label = typeof dev.label === "string" ? dev.label : "";
              const rawId = typeof dev.deviceId === "string" ? dev.deviceId : "";
              const rawGroup = typeof dev.groupId === "string" ? dev.groupId : "";
              const entry = new page.Object();
              entry.deviceId = rawId ? deriveHexId(rawId + ":" + kind + ":" + i, 0x11223344) : "";
              entry.groupId = rawGroup ? deriveHexId(rawGroup + ":" + kind, 0x55667788) : "";
              entry.kind = kind;
              entry.label = label;
              out.push(entry);
            }
            return out;
          } catch (_) {
            return devices;
          }
        }, "onFulfilled");
        return promise.then(onFulfilled);
      });
    }
  }

  // 6b. Proxy-Matched WebRTC Public IP (Altered srflx candidate; Gecko proxy_only prevents real-IP leaks)
  const webrtcIp = typeof cfg.webrtcPublicIp === "string" ? cfg.webrtcPublicIp.trim() : "";
  const isValidIpv4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(webrtcIp);
  if (isValidIpv4) {
    const rtcProto = page.RTCPeerConnection && page.RTCPeerConnection.prototype;
    if (rtcProto) {
      const rtcRng = mulberry32(((canvasSeed || 0x13579bdf) ^ 0x57454252) >>> 0);
      const foundation = String(1000000000 + Math.floor(rtcRng() * 2000000000));
      const basePort = 49152 + Math.floor(rtcRng() * 14000);
      const buildCandidate = (sdp) => {
        const ufragMatch = typeof sdp === "string" ? /a=ice-ufrag:([^\r\n]+)/.exec(sdp) : null;
        const ufragPart = ufragMatch && ufragMatch[1] ? (" ufrag " + ufragMatch[1]) : "";
        return "candidate:" + foundation + " 1 udp 1686052607 " + webrtcIp + " " + basePort +
          " typ srflx raddr 0.0.0.0 rport 0 generation 0" + ufragPart + " network-cost 999";
      };
      const injectCandidateIntoSdp = (sdp) => {
        if (typeof sdp !== "string" || sdp.includes(webrtcIp)) return sdp;
        const line = "a=" + buildCandidate(sdp) + "\r\n";
        const eocIdx = sdp.indexOf("a=end-of-candidates");
        if (eocIdx !== -1) {
          return sdp.slice(0, eocIdx) + line + sdp.slice(eocIdx);
        }
        return sdp.endsWith("\r\n") ? (sdp + line) : (sdp + "\r\n" + line);
      };

      const dispatchedPcs = new WeakSet();
      const origSetLocal = rtcProto.setLocalDescription;
      if (typeof origSetLocal === "function") {
        defineMethod(rtcProto, "setLocalDescription", function (description) {
          const pc = this;
          const descSdp = description && typeof description.sdp === "string" ? description.sdp : "";
          const result = origSetLocal.apply(this, arguments);
          const scheduleDispatch = () => {
            if (dispatchedPcs.has(pc)) return;
            dispatchedPcs.add(pc);
            setTimeout(() => {
              try {
                const liveSdp = descSdp || (pc.localDescription && pc.localDescription.sdp) || "";
                const candStr = buildCandidate(liveSdp);
                const candInit = new page.Object();
                candInit.candidate = candStr;
                candInit.sdpMid = "0";
                candInit.sdpMLineIndex = 0;
                const iceCandidate = typeof page.RTCIceCandidate === "function"
                  ? new page.RTCIceCandidate(candInit)
                  : candInit;
                if (typeof page.RTCPeerConnectionIceEvent === "function" && typeof pc.dispatchEvent === "function") {
                  const evInit = new page.Object();
                  evInit.candidate = iceCandidate;
                  pc.dispatchEvent(new page.RTCPeerConnectionIceEvent("icecandidate", evInit));
                }
              } catch (_) {}
            }, 15);
          };
          if (result && typeof result.then === "function") {
            return result.then(exportNative((val) => {
              scheduleDispatch();
              return val;
            }, "onFulfilled"));
          }
          scheduleDispatch();
          return result;
        });
      }

      for (const prop of ["localDescription", "currentLocalDescription", "pendingLocalDescription"]) {
        const desc = Object.getOwnPropertyDescriptor(rtcProto, prop);
        if (desc && typeof desc.get === "function") {
          const origGet = desc.get;
          defineGetter(rtcProto, prop, function () {
            const val = origGet.call(this);
            try {
              if (val && typeof val.sdp === "string" && !val.sdp.includes(webrtcIp)) {
                const patched = injectCandidateIntoSdp(val.sdp);
                const init = new page.Object();
                init.type = val.type;
                init.sdp = patched;
                return typeof page.RTCSessionDescription === "function"
                  ? new page.RTCSessionDescription(init)
                  : init;
              }
            } catch (_) {}
            return val;
          });
        }
      }
    }
  }

  // 7. Network Information API alignment (cellular 4G/5G vs wifi)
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
  if (!geo) return;
  const origGetPos = geo.getCurrentPosition;
  const origWatchPos = geo.watchPosition;
  const origClearWatch = geo.clearWatch;

  if (cfg.locationMode === "off") {
    // Deny on the native side as well; this supplies a standard Firefox permission error.
    defineMethod(geo, "getCurrentPosition", function (success) {
      if (!(this instanceof page.Geolocation)) return origGetPos.apply(this, arguments);
      const failure = arguments[1];
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      if (typeof failure === "function") {
        const error = new page.Object();
        error.code = 1;
        error.message = "User denied geolocation prompt";
        setTimeout(() => failure(error), 0);
      }
    });
    defineMethod(geo, "watchPosition", function (success) {
      if (!(this instanceof page.Geolocation)) return origWatchPos.apply(this, arguments);
      const failure = arguments[1];
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      if (typeof failure === "function") {
        const error = new page.Object();
        error.code = 1;
        error.message = "User denied geolocation prompt";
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
      if (!(this instanceof page.Geolocation)) return origGetPos.apply(this, arguments);
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      deliver(success);
    });
    defineMethod(geo, "watchPosition", function (success) {
      if (!(this instanceof page.Geolocation)) return origWatchPos.apply(this, arguments);
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      const id = nextWatch++;
      watchers.add(id);
      deliver(success, id);
      return id;
    });
    defineMethod(geo, "clearWatch", function (id) {
      if (!(this instanceof page.Geolocation)) return origClearWatch.apply(this, arguments);
      watchers.delete(id);
    });
  }
})();
