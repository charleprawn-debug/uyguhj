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
    get hardwareConcurrency() {
      if (!(this instanceof Navigator)) throw new TypeError("Illegal invocation");
      return 4;
    }
  }
  class DOMRect {
    constructor(x, y, width, height) {
      this.x = x; this.y = y; this.width = width; this.height = height;
      this.left = x; this.top = y; this.right = x + width; this.bottom = y + height;
    }
  }
  class Element {
    getBoundingClientRect() { return new DOMRect(10, 20, 120, 40); }
  }
  const exportedFns = new WeakSet();
  class XrayPromise extends Promise {
    then(onFulfilled, onRejected) {
      if (typeof onFulfilled === "function" && !(onFulfilled instanceof Function) && !exportedFns.has(onFulfilled)) {
        throw new Error("Permission denied to access object (unexported onFulfilled)");
      }
      if (typeof onRejected === "function" && !(onRejected instanceof Function) && !exportedFns.has(onRejected)) {
        throw new Error("Permission denied to access object (unexported onRejected)");
      }
      return super.then(onFulfilled, onRejected);
    }
  }
  class MediaDevices {
    enumerateDevices() {
      return XrayPromise.resolve([
        { deviceId: "hw-mic-1", groupId: "hw-grp-1", kind: "audioinput", label: "" },
        { deviceId: "hw-cam-1", groupId: "hw-grp-2", kind: "videoinput", label: "" },
      ]);
    }
  }
  class Screen { get width() { return 393; } get height() { return 873; } }
  class NetworkInformation {
    get type() {
      if (!(this instanceof NetworkInformation)) throw new TypeError("Illegal invocation");
      return "wifi";
    }
    get effectiveType() {
      if (!(this instanceof NetworkInformation)) throw new TypeError("Illegal invocation");
      return "4g";
    }
    get downlink() {
      if (!(this instanceof NetworkInformation)) throw new TypeError("Illegal invocation");
      return 10;
    }
    get rtt() {
      if (!(this instanceof NetworkInformation)) throw new TypeError("Illegal invocation");
      return 50;
    }
    get saveData() {
      if (!(this instanceof NetworkInformation)) throw new TypeError("Illegal invocation");
      return false;
    }
  }
  class WebGL {
    getParameter(pname) {
      if (pname === 0x9246) return "Adreno (TM) 740";
      if (pname === 0x9245) return "Qualcomm";
      if (pname === 0x1f00 || pname === 0x1f01) return "Mozilla";
      return "native GPU";
    }
    getExtension() { return null; }
    readPixels(_x, _y, _w, _h, _fmt, _type, pixels) {
      if (pixels) pixels.fill(120);
    }
  }
  class CanvasRenderingContext2D {
    constructor(canvas) { this.canvas = canvas || null; }
    getImageData(_sx, _sy, sw, sh) {
      if (this.canvas && this.canvas._pixels && sw === this.canvas.width && sh === this.canvas.height) {
        return { width: sw, height: sh, data: new Uint8ClampedArray(this.canvas._pixels) };
      }
      const data = new Uint8ClampedArray(sw * sh * 4).fill(128);
      return { width: sw, height: sh, data };
    }
    putImageData(imageData) {
      if (this.canvas) this.canvas._pixels = new Uint8ClampedArray(imageData.data);
    }
    drawImage(source) {
      if (this.canvas && source && source._pixels) {
        this.canvas._pixels = new Uint8ClampedArray(source._pixels);
      }
    }
  }
  class HTMLCanvasElement {
    constructor() {
      this.width = 16; this.height = 16;
      this._pixels = new Uint8ClampedArray(16 * 16 * 4).fill(128);
    }
    getContext() { return new CanvasRenderingContext2D(this); }
    _encode() {
      const px = this._pixels || new Uint8ClampedArray(this.width * this.height * 4).fill(128);
      return Buffer.from(px).toString("base64");
    }
    toDataURL(type) {
      if (!(this instanceof HTMLCanvasElement)) throw new TypeError("Illegal invocation");
      return "data:" + (type || "image/png") + ";base64," + this._encode();
    }
    toBlob(cb) {
      if (!(this instanceof HTMLCanvasElement)) throw new TypeError("Illegal invocation");
      cb({ bytes: this._encode() });
    }
  }
  class AudioBuffer {
    getChannelData() { return this.samples; }
    copyFromChannel(destination, _channel, start = 0) {
      destination.set(this.samples.subarray(start, start + destination.length));
    }
  }
  class OffscreenCanvasRenderingContext2D {
    getImageData(_sx, _sy, sw, sh) {
      const data = new Uint8ClampedArray(sw * sh * 4).fill(128);
      return { width: sw, height: sh, data };
    }
  }
  class BaseAudioContext { createOscillator() { return { detune: { value: 0 } }; } }
  class Geolocation { getCurrentPosition() {} watchPosition() {} clearWatch() {} }
  class RTCIceCandidate {
    constructor(init) { Object.assign(this, init); }
  }
  class RTCPeerConnectionIceEvent {
    constructor(type, init) { this.type = type; this.candidate = init && init.candidate; }
  }
  class RTCSessionDescription {
    constructor(init) { this.type = init.type; this.sdp = init.sdp; }
  }
  class RTCPeerConnection {
    constructor() { this._local = null; this._events = []; }
    setLocalDescription(desc) {
      this._local = new RTCSessionDescription(desc);
      return XrayPromise.resolve();
    }
    get localDescription() {
      if (!(this instanceof RTCPeerConnection)) throw new TypeError("Illegal invocation");
      return this._local;
    }
    dispatchEvent(ev) {
      // Like Gecko: a synthetic event never reaches the onicecandidate attribute.
      this._events.push(ev);
      return true;
    }
  }
  const navInstance = new Navigator();
  navInstance.connection = new NetworkInformation();
  const page = {
    Navigator, Screen, NetworkInformation, navigator: navInstance,
    WebGLRenderingContext: WebGL, WebGL2RenderingContext: WebGL,
    CanvasRenderingContext2D, HTMLCanvasElement, OffscreenCanvasRenderingContext2D,
    AudioBuffer, BaseAudioContext, Element, DOMRect, MediaDevices,
    Geolocation, RTCPeerConnection, RTCIceCandidate, RTCPeerConnectionIceEvent, RTCSessionDescription,
    Object, Array, Promise: XrayPromise, TypeError, devicePixelRatio: 2.75,
    document: { createElement: () => new HTMLCanvasElement() },
  };
  const originals = {
    nav: Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent").get,
    width: Object.getOwnPropertyDescriptor(Screen.prototype, "width").get,
    webglGetParameter: WebGL.prototype.getParameter,
    webglGetExtension: WebGL.prototype.getExtension,
    audio: AudioBuffer.prototype.getChannelData,
    oscillator: BaseAudioContext.prototype.createOscillator,
  };
  vm.runInNewContext(script, {
    window: {
      wrappedJSObject: page,
      document: page.document,
      HTMLCanvasElement, CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D,
      WebGLRenderingContext: WebGL, WebGL2RenderingContext: WebGL,
      AudioBuffer, RTCPeerConnection, Geolocation,
    },
    kunProfileEnvironment: { ...config, ...override },
    exportFunction: (fn, scope, opts) => {
      exportedFns.add(fn);
      if (opts && opts.defineAs) {
        Object.defineProperty(fn, "name", { value: opts.defineAs, configurable: true });
        if (scope && typeof scope === "object") scope[opts.defineAs] = fn;
      }
      return fn;
    },
    cloneInto: value => value,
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

test("WebGL getParameter and getExtension remain native so window and ServiceWorkers match via Gecko C++ prefs", () => {
  const { page, originals } = realm({ gpuVendor: "Qualcomm", gpuRenderer: "Adreno (TM) 740", webglNoiseSeed: 123456 });
  assert.equal(page.WebGLRenderingContext.prototype.getParameter, originals.webglGetParameter);
  assert.equal(page.WebGLRenderingContext.prototype.getExtension, originals.webglGetExtension);
  assert.equal(page.readPixels, undefined, "exportFunction must not leak methods onto window");
  assert.equal(page.WebGLRenderingContext.prototype.readPixels.name, "readPixels");
  assert.equal(page.WebGLRenderingContext.prototype.readPixels.length, 7);
});

test("Canvas and WebGL noise are deterministic per profile, distinct across profiles, and skip tiny/blank canvases", () => {
  const { page: pageA } = realm({ canvasNoiseSeed: 111111, webglNoiseSeed: 222222 });
  const { page: pageB } = realm({ canvasNoiseSeed: 999999, webglNoiseSeed: 888888 });

  const ctxA = new pageA.CanvasRenderingContext2D();
  const ctxB = new pageB.CanvasRenderingContext2D();
  const imgA1 = Array.from(ctxA.getImageData(0, 0, 16, 16).data);
  const imgA2 = Array.from(ctxA.getImageData(0, 0, 16, 16).data);
  const imgB1 = Array.from(ctxB.getImageData(0, 0, 16, 16).data);
  assert.deepEqual(imgA1, imgA2, "Same profile must produce identical Canvas data");
  assert.notDeepEqual(imgA1, imgB1, "Different profiles must produce distinct Canvas data");

  // Tiny known-pixel probe canvases (<16x16) must never be mutated (prevents CreepJS canvas lie detection).
  const tinyA = Array.from(ctxA.getImageData(0, 0, 4, 4).data);
  assert.ok(tinyA.every(v => v === 128), "Tiny known-pixel canvas must remain untouched");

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

test("navigator.connection.type reports cellular for 4G/5G proxies, throws on invalid receiver, and stays native when auto", () => {
  const { page: cellPage } = realm({ networkType: "cellular", canvasNoiseSeed: 424242 });
  assert.equal(cellPage.navigator.connection.type, "cellular");
  assert.equal(cellPage.navigator.connection.effectiveType, "4g");
  assert.equal(cellPage.navigator.connection.saveData, false);
  assert.ok(cellPage.navigator.connection.downlink >= 18);
  const desc = Object.getOwnPropertyDescriptor(cellPage.NetworkInformation.prototype, "type");
  assert.equal(desc.get.name, "get type");
  assert.throws(() => desc.get.call({}), TypeError);
  assert.throws(() => cellPage.NetworkInformation.prototype.type, TypeError);

  const { page: autoPage } = realm({ networkType: "auto" });
  assert.equal(autoPage.navigator.connection.type, "wifi");
});

test("no-isolation env: chosen network type applies while device noise stays off", () => {
  // Shape BrowserActivity sends for highProtectionNoIsolation profiles:
  // zero noise seeds, but the user's chosen networkType + networkSeed.
  const { page } = realm({
    canvasNoiseSeed: 0, webglNoiseSeed: 0, audioNoiseSeed: 0,
    networkType: "cellular", networkSeed: 987654,
  });
  assert.equal(page.navigator.connection.type, "cellular");
  assert.equal(page.navigator.connection.effectiveType, "4g");
  assert.ok(page.navigator.connection.downlink >= 18);
  const { page: wifiPage } = realm({
    canvasNoiseSeed: 0, webglNoiseSeed: 0, audioNoiseSeed: 0,
    networkType: "wifi", networkSeed: 987654,
  });
  assert.equal(wifiPage.navigator.connection.type, "wifi");
  // Env generation must not force auto in no-isolation mode, and the editor
  // must keep the network chooser visible in that mode.
  assert.equal(activity.includes('if (noIsolation) "auto"'), false);
  const portal = fs.readFileSync(
    path.join(root, "src/main/java/com/proxyplatform/browser/BrowserPortal.kt"), "utf8");
  assert.equal(portal.includes("if (!fingerprint.highProtectionNoIsolation) {\n            SectionRule(\"نوع اتصال الشبكة"), false);
});

test("hardwareConcurrency stays native in JS and is capped by Gecko pref so workers match", () => {
  const { page } = realm({ hardwareConcurrency: 9 });
  // No JS getter override: the realm value is untouched even if a stale config
  // still carries the field; dom.maxHardwareConcurrency does the capping.
  assert.equal(new page.Navigator().hardwareConcurrency, 4);
  assert.ok(activity.includes("dom.maxHardwareConcurrency:"));
  assert.equal(script.includes("\"hardwareConcurrency\""), false);
  assert.equal(activity.includes('.put("hardwareConcurrency"'), false);
  assert.equal(activity.includes('.put("gpuVendor"'), false);
  assert.equal(activity.includes('.put("rectNoiseSeed"'), false);
  assert.equal(activity.includes('.put("mediaDeviceSeed"'), false);
});

test("audio copyFromChannel matches getChannelData noise and cannot reveal a clean copy", () => {
  const { page } = realm({ audioNoiseSeed: 12345 });
  const make = () => {
    const buf = new page.AudioBuffer();
    buf.samples = new Float32Array(256).fill(0.5);
    return buf;
  };
  const viaCopy = new Float32Array(256);
  make().copyFromChannel(viaCopy, 0);
  const viaGet = Array.from(make().getChannelData(0));
  assert.deepEqual(Array.from(viaCopy), viaGet);
  assert.ok(viaGet.some(v => v !== 0.5), "noise must actually be applied");
  // Copying after getChannelData must not double-apply the delta.
  const buf = make();
  buf.getChannelData(0);
  const after = new Float32Array(256);
  buf.copyFromChannel(after, 0);
  assert.deepEqual(Array.from(after), viaGet);
});

test("canvas toDataURL/toBlob return natural PNG data with stable per-profile noise (BrowserLeaks shape)", () => {
  const make = (seed) => {
    const { page } = realm({ canvasNoiseSeed: seed });
    const canvas = page.document.createElement("canvas");
    canvas.width = 220; canvas.height = 30;
    canvas._pixels = new Uint8ClampedArray(220 * 30 * 4).fill(128);
    return { page, canvas };
  };
  const a = make(111111);
  const b = make(999999);
  const urlA1 = a.canvas.toDataURL("image/png");
  const urlA2 = a.canvas.toDataURL("image/png");
  const urlB = b.canvas.toDataURL("image/png");
  // BrowserLeaks marks Canvas toDataURL False unless this prefix is returned.
  assert.ok(urlA1.startsWith("data:image/png"), urlA1.slice(0, 32));
  assert.equal(urlA1, urlA2, "repeated extraction must be stable within a profile");
  assert.notEqual(urlA1, urlB, "different profiles must produce different signatures");
  const raw = "data:image/png;base64," + Buffer.from(new Uint8ClampedArray(220 * 30 * 4).fill(128)).toString("base64");
  assert.notEqual(urlA1, raw, "signature must not be the raw device canvas");
  // toBlob agrees with toDataURL, and getImageData carries the same noise.
  let blobBytes = null;
  a.canvas.toBlob((blob) => { blobBytes = blob.bytes; });
  assert.equal("data:image/png;base64," + blobBytes, urlA1);
  const viaPixels = Buffer.from(a.canvas.getContext("2d").getImageData(0, 0, 220, 30).data).toString("base64");
  assert.equal("data:image/png;base64," + viaPixels, urlA1);
  // Invalid receiver still throws the native-style TypeError.
  assert.throws(() => a.page.HTMLCanvasElement.prototype.toDataURL.call({}), TypeError);
  // Native appearance: name/arity preserved, no page-realm .apply from content script.
  assert.equal(a.page.HTMLCanvasElement.prototype.toDataURL.name, "toDataURL");
  assert.equal(a.page.HTMLCanvasElement.prototype.toDataURL.length, 0);
  assert.equal(script.includes(".apply(this"), false);
  assert.equal(script.includes("page.document.createElement"), false);
  assert.ok(script.includes("Reflect.apply(origToDataURL"));
});

test("offscreen canvas readback shares canvas noise", () => {
  const { page } = realm({ canvasNoiseSeed: 111111 });
  const off = Array.from(new page.OffscreenCanvasRenderingContext2D().getImageData(0, 0, 16, 16).data);
  const on = Array.from(new page.CanvasRenderingContext2D().getImageData(0, 0, 16, 16).data);
  assert.deepEqual(off, on);
  assert.ok(off.some(v => v !== 128));
});

test("unresolved auto geolocation denies instead of exposing the real position", async () => {
  const { page } = realm({ locationEnabled: true, locationMode: "auto" });
  const error = await new Promise(resolve => new page.Geolocation().getCurrentPosition(() => {}, resolve));
  assert.equal(error.code, 1);
});

test("AudioBuffer noise is deterministic per profile, distinct across profiles, and skips silent buffers", () => {
  const { page: pageA } = realm({ audioNoiseSeed: 12345 });
  const { page: pageB } = realm({ audioNoiseSeed: 67890 });
  const mkBuf = (Page, fillVal) => {
    const b = new Page.AudioBuffer();
    b.samples = new Float32Array(256).fill(fillVal);
    return b;
  };
  const a1 = Array.from(mkBuf(pageA, 0.5).getChannelData(0));
  const a2 = Array.from(mkBuf(pageA, 0.5).getChannelData(0));
  const b1 = Array.from(mkBuf(pageB, 0.5).getChannelData(0));
  assert.deepEqual(a1, a2, "Same profile must produce identical AudioBuffer output");
  assert.notDeepEqual(a1, b1, "Different profiles must produce distinct AudioBuffer output");

  const silent = Array.from(mkBuf(pageA, 0).getChannelData(0));
  assert.ok(silent.every(v => v === 0), "Silent AudioBuffer must remain untouched");
});

test("oscillator methods remain native when audioNoiseSeed is unset", () => {
  const { page, originals } = realm({ locationEnabled: true, locationMode: "off" });
  assert.equal(page.AudioBuffer.prototype.getChannelData, originals.audio);
  assert.equal(page.BaseAudioContext.prototype.createOscillator, originals.oscillator);
  assert.equal(new page.BaseAudioContext().createOscillator().detune.value, 0);
});

test("webrtcPublicIp surfaces verified proxy srflx candidate immediately before end-of-candidates", async () => {
  const { page } = realm({ canvasNoiseSeed: 424242, webrtcPublicIp: "198.51.100.77" });
  assert.equal(page.RTCPeerConnection.name, "RTCPeerConnection");
  const pc = new page.RTCPeerConnection();
  let received = null;
  pc.onicecandidate = (ev) => { received = ev.candidate; };
  await pc.setLocalDescription({ type: "offer", sdp: "v=0\r\na=ice-ufrag:abcd\r\na=end-of-candidates\r\n" });
  assert.ok(received && received.candidate.includes("198.51.100.77"));
  assert.ok(received.candidate.includes("typ srflx"));
  assert.ok(received.candidate.includes("ufrag abcd"));
  assert.ok(pc.localDescription.sdp.includes("198.51.100.77"));
  assert.equal(page.RTCPeerConnection.prototype.setLocalDescription.length, 0);
});

test("does not fabricate WebRTC, UA client hints or dynamic script elements", () => {
  const { page } = realm();
  assert.equal(page.RTCPeerConnection.name, "RTCPeerConnection");
  for (const text of ["eval(", 'createElement("script")', "userAgentData"]) {
    assert.equal(script.includes(text), false, text);
  }
});

test("native Gecko runtime disables global FPP (no Mali-G51 Worker leak or Resistance) and applies per-profile prefs", () => {
  assert.ok(activity.includes("settings.setFingerprintingProtection(false)"));
  assert.ok(activity.includes("settings.setFingerprintingProtectionPrivateBrowsing(false)"));
  assert.ok(activity.includes("settings.setBaselineFingerprintingProtection(false)"));
  assert.ok(activity.includes("privacy.fingerprintingProtection: false"));
  assert.ok(activity.includes("privacy.baselineFingerprintingProtection: false"));
  assert.ok(activity.includes("privacy.resistFingerprinting: false"));
  assert.ok(activity.includes("setFingerprintingProtectionOverrides(CANVAS_EXTRACTION_OVERRIDES)"));
  assert.ok(activity.includes("setBaselineFingerprintingProtectionOverrides(CANVAS_EXTRACTION_OVERRIDES)"));
  assert.ok(activity.includes("privacy.fingerprintingProtection.overrides:"));
  assert.ok(activity.includes("privacy.baselineFingerprintingProtection.overrides:"));
  assert.ok(activity.includes("-CanvasImageExtractionPrompt"));
  assert.ok(activity.includes("-CanvasExtractionBeforeUserInputIsBlocked"));
  assert.equal(activity.includes(".userAgentOverride("), false);
  assert.ok(activity.includes("general.useragent.override:"));
  assert.ok(activity.includes("general.appversion.override:"));
  assert.ok(activity.includes("general.platform.override:"));
  assert.ok(activity.includes("general.oscpu.override:"));
  assert.ok(activity.includes("webgl.enable-debug-renderer-info: true"));
  assert.ok(activity.includes("webgl.vendor-string-override:"));
  assert.ok(activity.includes("webgl.renderer-string-override:"));
  assert.ok(activity.includes("fun onTabViewReady("));
  assert.ok(activity.includes("private fun loadWhenViewReady("));
  assert.ok(environment.includes('GECKO_BUILD_ID = "20181001000000"'));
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

test("disabled geolocation returns standard Firefox permission denial asynchronously without KUN leak", async () => {
  const { page } = realm({ locationEnabled: true, locationMode: "off" });
  const error = await new Promise(resolve => new page.Geolocation().getCurrentPosition(() => {}, resolve));
  assert.equal(error.code, 1);
  assert.equal(error.message.includes("KUN"), false);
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
