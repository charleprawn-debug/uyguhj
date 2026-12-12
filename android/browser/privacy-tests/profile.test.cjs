/* Contract tests; engine isolation and rendering require Android instrumentation too. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const assets = path.join(root, "src/main/assets/kun-profile");
const script = fs.readFileSync(path.join(assets, "profile.js"), "utf8");
const background = fs.readFileSync(path.join(assets, "background.js"), "utf8");
const activity = fs.readFileSync(path.join(root, "src/main/java/com/proxyplatform/browser/BrowserActivity.kt"), "utf8");
const environment = fs.readFileSync(path.join(root, "src/main/java/com/proxyplatform/browser/BrowserEnvironment.kt"), "utf8");
const config = { version: 1, locationEnabled: false };
const tick = () => new Promise(resolve => setImmediate(resolve));

function realm(override = {}) {
  class Navigator {
    get userAgent() { return "native UA"; }
    get platform() { return "native platform"; }
  }
  class Screen { get width() { return 393; } get height() { return 873; } }
  class NetworkInformation {
    get type() { return "wifi"; }
    get effectiveType() { return "4g"; }
    get downlink() { return 10; }
    get rtt() { return 50; }
    get saveData() { return false; }
  }
  class WebGL {
    getParameter(pname) {
      if (pname === 0x9246 || pname === 0x1f01) return "Mali-G51, or similar";
      if (pname === 0x9245 || pname === 0x1f00) return "ARM";
      return "native GPU";
    }
    getExtension() { return null; }
    readPixels(_x, _y, _w, _h, _fmt, _type, pixels) {
      if (pixels) pixels.fill(120);
    }
  }
  class CanvasRenderingContext2D {
    getImageData(_sx, _sy, sw, sh) {
      const data = new Uint8ClampedArray(sw * sh * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = (i / 4) % 256;
        data[i + 1] = 128;
        data[i + 2] = 200;
        data[i + 3] = 255;
      }
      return { width: sw, height: sh, data };
    }
  }
  class HTMLCanvasElement {
    constructor() { this.width = 16; this.height = 16; }
    toDataURL() { return "data:image/png;base64,native"; }
    toBlob(cb) { cb("blob"); }
  }
  class AudioBuffer { getChannelData() { return this.samples; } copyFromChannel() {} }
  class BaseAudioContext { createOscillator() { return { detune: { value: 0 } }; } }
  class Geolocation { getCurrentPosition() {} watchPosition() {} clearWatch() {} }
  class RTCPeerConnection {}
  const navInstance = new Navigator();
  navInstance.connection = new NetworkInformation();
  const page = {
    Navigator, Screen, NetworkInformation, navigator: navInstance,
    WebGLRenderingContext: WebGL, WebGL2RenderingContext: WebGL,
    CanvasRenderingContext2D, HTMLCanvasElement,
    AudioBuffer, BaseAudioContext, Geolocation, RTCPeerConnection,
    Object, TypeError, devicePixelRatio: 2.75,
  };
  const originals = {
    nav: Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent").get,
    width: Object.getOwnPropertyDescriptor(Screen.prototype, "width").get,
    audio: AudioBuffer.prototype.getChannelData,
    oscillator: BaseAudioContext.prototype.createOscillator,
  };
  vm.runInNewContext(script, {
    window: { wrappedJSObject: page },
    kunProfileEnvironment: { ...config, ...override },
    exportFunction: fn => fn,
    setTimeout,
  });
  return { page, originals };
}

test("page identity, screen and DPR remain native", () => {
  const { page, originals } = realm({
    userAgent: "fake UA", platform: "fake platform", width: 999, pixelRatio: 99, seed: "secret",
  });
  assert.equal(new page.Navigator().userAgent, "native UA");
  assert.equal(new page.Navigator().platform, "native platform");
  assert.equal(new page.Screen().width, 393);
  assert.equal(page.devicePixelRatio, 2.75);
  assert.equal(Object.getOwnPropertyDescriptor(page.Navigator.prototype, "userAgent").get, originals.nav);
  assert.equal(Object.getOwnPropertyDescriptor(page.Screen.prototype, "width").get, originals.width);
  assert.equal(page.kunProfileEnvironment, undefined);
});

test("WebGL returns modern profile GPU without 'Mali-G51, or similar'", () => {
  const { page } = realm({ gpuVendor: "Qualcomm", gpuRenderer: "Adreno (TM) 740", webglNoiseSeed: 123456 });
  const gl = new page.WebGLRenderingContext();
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  assert.ok(ext);
  assert.equal(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), "Qualcomm");
  assert.equal(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL), "Adreno (TM) 740");
  assert.equal(gl.getParameter(0x1f01), "Adreno (TM) 740");
  assert.equal(gl.getParameter(0x1f01).includes("or similar"), false);
  assert.equal(gl.getParameter(0x1f01).includes("Mali-G51"), false);
});

test("Canvas and WebGL noise are deterministic per profile and distinct across profiles", () => {
  const { page: pageA } = realm({ canvasNoiseSeed: 111111, webglNoiseSeed: 222222 });
  const { page: pageB } = realm({ canvasNoiseSeed: 999999, webglNoiseSeed: 888888 });

  const ctxA = new pageA.CanvasRenderingContext2D();
  const ctxB = new pageB.CanvasRenderingContext2D();
  const imgA1 = Array.from(ctxA.getImageData(0, 0, 16, 16).data);
  const imgA2 = Array.from(ctxA.getImageData(0, 0, 16, 16).data);
  const imgB1 = Array.from(ctxB.getImageData(0, 0, 16, 16).data);
  assert.deepEqual(imgA1, imgA2, "Same profile must produce identical Canvas data");
  assert.notDeepEqual(imgA1, imgB1, "Different profiles must produce distinct Canvas data");

  const glA = new pageA.WebGLRenderingContext();
  const glB = new pageB.WebGLRenderingContext();
  const pxA1 = new Uint8Array(16 * 16 * 4);
  const pxA2 = new Uint8Array(16 * 16 * 4);
  const pxB1 = new Uint8Array(16 * 16 * 4);
  glA.readPixels(0, 0, 16, 16, 0x1908, 0x1401, pxA1);
  glA.readPixels(0, 0, 16, 16, 0x1908, 0x1401, pxA2);
  glB.readPixels(0, 0, 16, 16, 0x1908, 0x1401, pxB1);
  assert.deepEqual(Array.from(pxA1), Array.from(pxA2), "Same profile must produce identical WebGL readPixels");
  assert.notDeepEqual(Array.from(pxA1), Array.from(pxB1), "Different profiles must produce distinct WebGL readPixels");
});

test("GeckoView Xray compartment: toDataURL, toBlob, getImageData, WebGL1 & WebGL2 work without Permission denied and preserve native toString", async () => {
  function runXrayRealm(override = {}) {
    const exportedDefs = [];
    const makePageMethod = (impl) => {
      const fn = function (...args) { return impl.apply(this, args); };
      // Simulate SpiderMonkey's cross-compartment Permission denied when a content-script
      // calls pageFn.apply(this, contentScriptArguments).
      fn.apply = () => { throw new Error('Permission denied to access property "length"'); };
      return fn;
    };

    class WebGL1 {
      getParameter(pname) {
        if (pname === 0x0d33) return 16384; // MAX_TEXTURE_SIZE
        if (pname === 0x0d3a) {
          const arr = new Int32Array([16384, 16384]);
          arr._realm = "xray";
          return arr;
        }
        if (pname === 0x1f02) return "WebGL 1.0";
        if (pname === 0x1f01) return "Adreno (TM) 750";
        if (pname === 0x1f00) return "Qualcomm";
        return null;
      }
      getExtension(name) {
        return name === "WEBGL_debug_renderer_info"
          ? { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446, _realm: "xray" }
          : null;
      }
      readPixels(_x, _y, _w, _h, _fmt, _type, pixels) {
        if (pixels && typeof pixels === "object") pixels.fill(90);
      }
    }
    class WebGL2 extends WebGL1 {
      getParameter(pname) {
        if (pname === 0x1f02) return "WebGL 2.0";
        return super.getParameter(pname);
      }
    }

    class Canvas2D {
      constructor(canvas) { this.canvas = canvas; }
      drawImage(src) {
        this.canvas._pixels = new Uint8ClampedArray(src._pixels);
      }
      getImageData(_sx, _sy, sw, sh) {
        // Content-script Xray getImageData allocates data in the content-script realm:
        // accessing .buffer from the page must fail just like SpiderMonkey.
        const data = new Uint8ClampedArray(this.canvas._pixels);
        Object.defineProperty(data, "buffer", {
          get() { throw new Error('Permission denied to access property "buffer"'); },
        });
        return { width: sw, height: sh, data, _realm: "xray" };
      }
      putImageData(imageData) {
        this.canvas._pixels = new Uint8ClampedArray(imageData.data);
      }
    }

    class CanvasEl {
      constructor(w = 16, h = 16, solid = false) {
        this.width = w;
        this.height = h;
        this._pixels = new Uint8ClampedArray(w * h * 4);
        if (solid) {
          for (let i = 0; i < this._pixels.length; i += 4) {
            this._pixels[i] = 255;
            this._pixels[i + 1] = 0;
            this._pixels[i + 2] = 0;
            this._pixels[i + 3] = 255;
          }
        } else {
          for (let i = 0; i < this._pixels.length; i += 4) {
            this._pixels[i] = (i / 4) % 256;
            this._pixels[i + 1] = 150;
            this._pixels[i + 2] = 90;
            this._pixels[i + 3] = 255;
          }
        }
      }
      getContext(kind) {
        if (kind === "2d") return new Canvas2D(this);
        return null;
      }
      toDataURL(type = "image/png") {
        return `data:${type};base64,${Buffer.from(this._pixels).toString("base64")}`;
      }
      toBlob(cb, type = "image/png") {
        cb({ type, data: Buffer.from(this._pixels).toString("base64"), _realm: "xray" });
      }
    }

    // Wrap page prototypes with strict .apply trap to simulate waived-Xray page functions,
    // returning page-realm objects (accessible .buffer).
    const pageWebGL1Proto = {
      getParameter: makePageMethod(function (pname) {
        const res = WebGL1.prototype.getParameter.call(this, pname);
        if (res && typeof res === "object") res._realm = "page";
        return res;
      }),
      getExtension: makePageMethod(function (name) {
        const res = WebGL1.prototype.getExtension.call(this, name);
        if (res && typeof res === "object") res._realm = "page";
        return res;
      }),
      readPixels: makePageMethod(WebGL1.prototype.readPixels),
    };
    const pageWebGL2Proto = {
      getParameter: makePageMethod(function (pname) {
        const res = WebGL2.prototype.getParameter.call(this, pname);
        if (res && typeof res === "object") res._realm = "page";
        return res;
      }),
      getExtension: makePageMethod(function (name) {
        const res = WebGL2.prototype.getExtension.call(this, name);
        if (res && typeof res === "object") res._realm = "page";
        return res;
      }),
      readPixels: makePageMethod(WebGL2.prototype.readPixels),
    };
    const pageCtx2dProto = {
      drawImage: makePageMethod(Canvas2D.prototype.drawImage),
      getImageData: makePageMethod(function (_sx, _sy, sw, sh) {
        return { width: sw, height: sh, data: new Uint8ClampedArray(this.canvas._pixels), _realm: "page" };
      }),
      putImageData: makePageMethod(Canvas2D.prototype.putImageData),
    };
    const pageCanvasProto = {
      getContext: makePageMethod(CanvasEl.prototype.getContext),
      toDataURL: makePageMethod(CanvasEl.prototype.toDataURL),
      toBlob: makePageMethod(function (cb, type = "image/png") {
        cb({ type, data: Buffer.from(this._pixels).toString("base64"), _realm: "page" });
      }),
    };

    const page = {
      WebGLRenderingContext: { prototype: pageWebGL1Proto },
      WebGL2RenderingContext: { prototype: pageWebGL2Proto },
      CanvasRenderingContext2D: { prototype: pageCtx2dProto },
      HTMLCanvasElement: { prototype: pageCanvasProto },
      document: { createElement: () => new CanvasEl() },
      Object, TypeError,
    };

    const xrayWindow = {
      wrappedJSObject: page,
      WebGLRenderingContext: WebGL1,
      WebGL2RenderingContext: WebGL2,
      CanvasRenderingContext2D: Canvas2D,
      HTMLCanvasElement: CanvasEl,
      document: { createElement: () => new CanvasEl() },
    };

    const exportFunction = (fn, target, opts = {}) => {
      const name = opts.defineAs || "";
      exportedDefs.push({ name, target, fnLength: fn.length });
      const wrapped = function (...args) { return fn.apply(this, args); };
      Object.defineProperty(wrapped, "name", { value: name, configurable: true });
      Object.defineProperty(wrapped, "length", { value: fn.length, configurable: true });
      wrapped.toString = () => `function ${name}() {\n    [native code]\n}`;
      if (name && target) {
        Object.defineProperty(target, name, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: wrapped,
        });
      }
      return wrapped;
    };

    vm.runInNewContext(script, {
      window: xrayWindow,
      kunProfileEnvironment: { ...config, ...override },
      exportFunction,
      setTimeout,
    });

    return { page, WebGL1, WebGL2, CanvasEl, exportedDefs };
  }

  const realmA = runXrayRealm({
    gpuVendor: "Qualcomm",
    gpuRenderer: "Adreno (TM) 750, or similar",
    canvasNoiseSeed: 101010,
    webglNoiseSeed: 202020,
  });
  const realmB = runXrayRealm({
    gpuVendor: "Qualcomm",
    gpuRenderer: "Adreno (TM) 750",
    canvasNoiseSeed: 909090,
    webglNoiseSeed: 808080,
  });

  // 1. Native function appearance & exact WebIDL arity preserved via defineAs
  assert.equal(realmA.page.HTMLCanvasElement.prototype.toDataURL.name, "toDataURL");
  assert.equal(realmA.page.HTMLCanvasElement.prototype.toDataURL.length, 0);
  assert.equal(realmA.page.HTMLCanvasElement.prototype.toBlob.length, 1);
  assert.equal(realmA.page.CanvasRenderingContext2D.prototype.getImageData.length, 4);
  assert.equal(
    realmA.page.HTMLCanvasElement.prototype.toDataURL.toString(),
    "function toDataURL() {\n    [native code]\n}",
  );
  assert.equal(realmA.page.WebGLRenderingContext.prototype.getParameter.name, "getParameter");
  assert.equal(realmA.page.WebGLRenderingContext.prototype.getParameter.length, 1);
  assert.equal(realmA.page.WebGLRenderingContext.prototype.readPixels.length, 7);
  assert.equal(realmA.page.WebGL2RenderingContext.prototype.getParameter.name, "getParameter");
  assert.equal(realmA.page.WebGL2RenderingContext.prototype.readPixels.length, 7);

  // 2c. Solid single-color or tiny anti-bot probe canvases are NOT poisoned (zero Canvas Lies)
  const solidCanvasA = new realmA.CanvasEl(32, 32, true);
  const solidCanvasB = new realmB.CanvasEl(32, 32, true);
  const solidUrlA = realmA.page.HTMLCanvasElement.prototype.toDataURL.call(solidCanvasA, "image/png");
  const solidUrlB = realmB.page.HTMLCanvasElement.prototype.toDataURL.call(solidCanvasB, "image/png");
  assert.equal(solidUrlA, solidUrlB, "Solid single-color canvases must remain unperturbed");
  const tinyCanvasA = new realmA.CanvasEl(8, 8, false);
  const tinyCanvasB = new realmB.CanvasEl(8, 8, false);
  assert.equal(
    realmA.page.HTMLCanvasElement.prototype.toDataURL.call(tinyCanvasA, "image/png"),
    realmB.page.HTMLCanvasElement.prototype.toDataURL.call(tinyCanvasB, "image/png"),
    "Tiny probe canvases (<16px) must remain unperturbed",
  );

  // 2. Canvas toDataURL & toBlob succeed without throwing, are deterministic per profile,
  //    do not mutate the source canvas, and differ across profiles.
  const canvasA = new realmA.CanvasEl(16, 16);
  const originalPixels = Array.from(canvasA._pixels);
  const urlA1 = realmA.page.HTMLCanvasElement.prototype.toDataURL.call(canvasA, "image/png");
  const urlA2 = realmA.page.HTMLCanvasElement.prototype.toDataURL.call(canvasA, "image/png");
  const canvasB = new realmB.CanvasEl(16, 16);
  const urlB1 = realmB.page.HTMLCanvasElement.prototype.toDataURL.call(canvasB, "image/png");
  assert.ok(urlA1.startsWith("data:image/png;base64,"));
  assert.equal(urlA1, urlA2);
  assert.notEqual(urlA1, urlB1);
  assert.deepEqual(Array.from(canvasA._pixels), originalPixels);

  const blobA = await new Promise(resolve =>
    realmA.page.HTMLCanvasElement.prototype.toBlob.call(canvasA, resolve, "image/png"),
  );
  const blobB = await new Promise(resolve =>
    realmB.page.HTMLCanvasElement.prototype.toBlob.call(canvasB, resolve, "image/png"),
  );
  assert.equal(blobA._realm, "page");
  assert.notEqual(blobA.data, blobB.data);

  // 2b. getImageData returns page-realm ImageData so imageData.data.buffer is accessible
  //     (prevents BrowserLeaks "Permission denied to access property 'buffer'" error).
  const ctxA = canvasA.getContext("2d");
  const imgDataA = realmA.page.CanvasRenderingContext2D.prototype.getImageData.call(ctxA, 0, 0, 16, 16);
  assert.equal(imgDataA._realm, "page");
  assert.doesNotThrow(() => new Uint32Array(imgDataA.data.buffer));

  // 3. WebGL1 & WebGL2 getParameter intercept 37445/37446 cleanly (stripping ", or similar")
  //    and forward all other parameters (numbers, TypedArrays, strings, null) in the page realm.
  for (const [proto, gl, version] of [
    [realmA.page.WebGLRenderingContext.prototype, new realmA.WebGL1(), "WebGL 1.0"],
    [realmA.page.WebGL2RenderingContext.prototype, new realmA.WebGL2(), "WebGL 2.0"],
  ]) {
    assert.equal(proto.getParameter.call(gl, 37445), "Qualcomm");
    assert.equal(proto.getParameter.call(gl, 37446), "Adreno (TM) 750");
    assert.equal(proto.getParameter.call(gl, 0x0d33), 16384);
    const viewportDims = proto.getParameter.call(gl, 0x0d3a);
    assert.equal(viewportDims._realm, "page");
    assert.deepEqual(Array.from(viewportDims), [16384, 16384]);
    assert.equal(proto.getParameter.call(gl, 0x1f02), version);
    assert.equal(proto.getParameter.call(gl, 0xffff), null);
    // Numeric PBO offset overload on readPixels must not throw
    assert.doesNotThrow(() => proto.readPixels.call(gl, 0, 0, 16, 16, 0x1908, 0x1401, 0));
  }
});

test("navigator.connection.type reports cellular for 4G/5G proxies and native when auto", () => {
  const { page: cellPage } = realm({ networkType: "cellular", canvasNoiseSeed: 424242 });
  assert.equal(cellPage.navigator.connection.type, "cellular");
  assert.equal(cellPage.navigator.connection.effectiveType, "4g");
  assert.equal(cellPage.navigator.connection.saveData, false);
  assert.ok(cellPage.navigator.connection.downlink >= 18);

  const { page: autoPage } = realm({ networkType: "auto" });
  assert.equal(autoPage.navigator.connection.type, "wifi");
});

test("audio and oscillator methods are not replaced or perturbed", () => {
  const { page, originals } = realm({ locationEnabled: true, locationMode: "off" });
  assert.equal(page.AudioBuffer.prototype.getChannelData, originals.audio);
  assert.equal(page.BaseAudioContext.prototype.createOscillator, originals.oscillator);
  assert.equal(new page.BaseAudioContext().createOscillator().detune.value, 0);
});

test("does not fabricate WebRTC, UA client hints or dynamic script elements", () => {
  const { page } = realm();
  assert.equal(page.RTCPeerConnection.name, "RTCPeerConnection");
  for (const text of ["eval(", 'createElement("script")', "userAgentData"]) {
    assert.equal(script.includes(text), false, text);
  }
});

test("native Gecko fingerprint protection disables WebGLRenderCapability and applies per-profile prefs", () => {
  assert.ok(activity.includes("settings.setFingerprintingProtection(true)"));
  assert.ok(activity.includes("settings.setFingerprintingProtectionPrivateBrowsing(true)"));
  assert.ok(activity.includes("settings.setBaselineFingerprintingProtection(true)"));
  assert.equal(activity.includes(".userAgentOverride("), false);
  assert.ok(activity.includes("general.useragent.override:"));
  assert.ok(activity.includes("general.appversion.override:"));
  assert.ok(activity.includes("general.platform.override:"));
  assert.ok(activity.includes("general.oscpu.override:"));
  assert.ok(activity.includes("webgl.vendor-string-override:"));
  assert.ok(activity.includes("webgl.renderer-string-override:"));
  assert.ok(environment.includes("-WebGLRenderCapability"));
  assert.ok(environment.includes("-WebGLRenderInfo"));
});

test("runtime configuration preserves authentic Android mobile browser defaults", () => {
  assert.ok(activity.includes(".globalPrivacyControlEnabled(false)"));
  assert.ok(activity.includes("privacy.globalprivacycontrol.enabled: false"));
  assert.ok(activity.includes("pdfjs.disabled: true"));
  assert.ok(activity.includes("general.buildID.override:"));
  assert.ok(activity.includes("dom.netinfo.enabled: true"));
});

test("custom geolocation returns page objects and canceled watches do not fire", async () => {
  const { page } = realm({ locationEnabled: true, locationMode: "custom", latitude: 49, longitude: 12 });
  const geo = new page.Geolocation();
  const position = await new Promise(resolve => geo.getCurrentPosition(resolve));
  assert.equal(position.coords.latitude, 49);
  assert.equal(position.coords.longitude, 12);
  let called = false;
  geo.clearWatch(geo.watchPosition(() => { called = true; }));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(called, false);
});

test("disabled geolocation returns permission denial asynchronously", async () => {
  const { page } = realm({ locationEnabled: true, locationMode: "off" });
  const error = await new Promise(resolve => new page.Geolocation().getCurrentPosition(() => {}, resolve));
  assert.equal(error.code, 1);
});

test("geolocation validates required callbacks", () => {
  for (const locationMode of ["off", "custom"]) {
    const { page } = realm({ locationEnabled: true, locationMode, latitude: 0, longitude: 0 });
    assert.throws(() => new page.Geolocation().getCurrentPosition(), TypeError);
    assert.throws(() => new page.Geolocation().watchPosition(), TypeError);
  }
});

test("invalid synthetic coordinates leave the native permission barrier in control", () => {
  const { page } = realm({ locationEnabled: true, locationMode: "custom", latitude: 1000, longitude: 0 });
  assert.equal(Object.getOwnPropertyDescriptor(page.Geolocation.prototype, "getCurrentPosition").writable, true);
  assert.equal(page.Geolocation.prototype.getCurrentPosition.toString().includes("deliver("), false);
});

test("startup acknowledges readiness only after all-frame document_start registration", async () => {
  const messages = [];
  let release, options;
  const registered = new Promise(resolve => { release = resolve; });
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) => {
        messages.push(message.action);
        return message.action === "profile-environment" ? config : { ready: true };
      } },
      contentScripts: { register: async value => { options = value; await registered; return {}; } },
    }, setTimeout,
  });
  await tick();
  assert.deepEqual(messages, ["profile-environment"]);
  assert.equal(options.runAt, "document_start");
  assert.equal(options.allFrames, true);
  assert.equal(options.matchAboutBlank, true);
  release();
  await tick();
  assert.deepEqual(messages, ["profile-environment", "privacy-ready"]);
});

test("registration failure reports stage/type only and never enables browsing", async () => {
  const messages = [], retries = [];
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) => {
        messages.push(message);
        return message.action === "profile-environment" ? config : { received: true };
      } },
      contentScripts: { register: async () => { throw new TypeError("private configuration"); } },
    }, setTimeout: fn => retries.push(fn),
  });
  await tick();
  assert.equal(messages[1].stage, "registration");
  assert.equal(messages[1].reason, "TypeError");
  assert.equal(JSON.stringify(messages).includes("private configuration"), false);
  assert.equal(messages.some(m => m.action === "privacy-ready"), false);
  assert.equal(retries.length, 1);
});

test("refused native readiness unregisters the script and retries fail-closed", async () => {
  let removed = 0;
  const retries = [];
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) =>
        message.action === "profile-environment" ? config : { ready: false } },
      contentScripts: { register: async () => ({ unregister: async () => { removed++; } }) },
    }, setTimeout: fn => retries.push(fn),
  });
  await tick();
  assert.equal(removed, 1);
  assert.equal(retries.length, 1);
});

test("native startup failure exhausts a bounded budget without signaling readiness", async () => {
  const retries = [], messages = [];
  vm.runInNewContext(background, {
    browser: { runtime: { sendNativeMessage: async (_, message) => {
      messages.push(message.action);
      throw new Error("native unavailable");
    } } },
    setTimeout: fn => retries.push(fn),
  });
  await tick();
  while (retries.length) {
    assert.ok(messages.length <= 60);
    retries.shift()();
    await tick();
  }
  assert.equal(messages.length, 60);
  assert.equal(messages.includes("privacy-ready"), false);
});

test("content documents cannot call native environment messaging", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(assets, "manifest.json"), "utf8"));
  assert.equal(manifest.permissions.includes("nativeMessagingFromContent"), false);
  assert.ok(activity.includes('nativeApp != "kun.browser" || sender.session != null'));
});

test("discarded sessions cannot repopulate history or open new sessions", () => {
  assert.ok(activity.includes("private fun isLiveTab(tab: BrowserTab)"));
  assert.ok(activity.includes("tabs.any { it === tab }"));
  assert.ok(activity.includes("if (!isLiveTab(tab)) return"));
});
