/* Unit contract tests; these mocks do NOT prove Gecko integration or network leak resistance. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assets = path.join(__dirname, "../src/main/assets/kun-profile");
const script = fs.readFileSync(path.join(assets, "profile.js"), "utf8");
const background = fs.readFileSync(path.join(assets, "background.js"), "utf8");
const config = {
  version: 1, seed: "a".repeat(64), userAgent: "Mozilla/5.0 (Android 13; Mobile; rv:157.0) Gecko/157.0 Firefox/157.0",
  appVersion: "5.0 (Android 13; Mobile; rv:157.0) Gecko/157.0 Firefox/157.0",
  platform: "Linux armv8l", vendor: "ARM", renderer: "Mali-G710",
  width: 412, height: 915, pixelRatio: 2.625, locationEnabled: false,
};

function realm(seed = config.seed, override = {}) {
  class Navigator {}
  class Screen {}
  class WebGL {
    constructor() {
      this.drawingBufferWidth = 64;
      this.drawingBufferHeight = 64;
      this.pack = {};
      this.lost = false;
    }
    getParameter(p) {
      if (!(this instanceof WebGL)) throw new TypeError("Illegal receiver");
      if (this.lost) return null;
      return p === 0x9245 ? "real vendor" : p === 0x9246 ? "real GPU" : (this.pack[p] || 0);
    }
    isContextLost() { return this.lost; }
    checkFramebufferStatus() { return this.incomplete ? 0x8CD6 : 0x8CD5; }
    readPixels(x, y, w, h, f, t, pixels, offset = 0) {
      if (!(this instanceof WebGL)) throw new TypeError("Illegal receiver");
      if (f !== 0x1908 || t !== 0x1401 || typeof pixels === "number" || this.lost) return;
      pixels.fill(128, offset, Math.min(pixels.length, offset + w * h * 4));
      return undefined;
    }
  }
  class WebGL2 extends WebGL {}
  // Distinct native methods, like Gecko, not an already wrapped WebGL1 superclass.
  WebGL2.prototype.getParameter = WebGL.prototype.getParameter;
  WebGL2.prototype.readPixels = WebGL.prototype.readPixels;
  class AudioBuffer {
    constructor() { this.samples = Float32Array.from([0, 0.1, -0.1, 0.3, -0.5, 1, -1, NaN, Infinity]); }
    getChannelData(channel) {
      if (!(this instanceof AudioBuffer)) throw new TypeError("Illegal receiver");
      if (channel !== 0) throw new RangeError("Invalid channel");
      return this.samples;
    }
    copyFromChannel(destination, channel, start = 0) {
      if (channel !== 0) throw new RangeError("Invalid channel");
      destination.set(this.samples.subarray(start, start + destination.length));
    }
  }
  class BaseAudioContext {
    createOscillator() {
      if (!(this instanceof BaseAudioContext)) throw new TypeError("Illegal receiver");
      return { detune: { value: 0 }, frequency: { value: 440 } };
    }
  }
  class Geolocation {
    getCurrentPosition() {}
    watchPosition() {}
    clearWatch() {}
  }
  const page = {
    Navigator, Screen, WebGLRenderingContext: WebGL, WebGL2RenderingContext: WebGL2,
    AudioBuffer, BaseAudioContext, Geolocation, Object, innerWidth: 412, innerHeight: 800,
  };
  vm.runInNewContext(script, {
    window: { wrappedJSObject: page }, kunProfileEnvironment: { ...config, seed, ...override },
    exportFunction: (fn) => fn, setTimeout,
  });
  return page;
}
function pixels(page, Context = page.WebGLRenderingContext, offset) {
  const gl = new Context();
  const values = new Uint8Array(16 * 16 * 4 + (offset || 0));
  gl.readPixels(0, 0, 16, 16, 0x1908, 0x1401, values, offset);
  return values;
}

test("navigator is coherent and seed is not exposed on the page", () => {
  const page = realm();
  const nav = new page.Navigator();
  assert.equal(nav.userAgent, config.userAgent);
  assert.equal(nav.appVersion, config.appVersion);
  assert.equal(nav.platform, config.platform);
  assert.equal(page.kunProfileEnvironment, undefined);
  assert.equal(page.seed, undefined);
});
test("screen and DPR have configured values and rotate coherently", () => {
  const page = realm();
  const screen = new page.Screen();
  assert.equal(screen.width, config.width);
  assert.equal(screen.height, config.height);
  assert.equal(screen.availWidth, screen.width);
  assert.equal(page.devicePixelRatio, config.pixelRatio);
  page.innerWidth = 915; page.innerHeight = 412;
  assert.equal(screen.width, config.height);
  assert.equal(screen.height, config.width);
});
test("both WebGL versions mask debug vendor and renderer, preserving other values", () => {
  const page = realm();
  for (const Context of [page.WebGLRenderingContext, page.WebGL2RenderingContext]) {
    const gl = new Context();
    assert.equal(gl.getParameter(0x9245), config.vendor);
    assert.equal(gl.getParameter(0x9246), config.renderer);
    assert.equal(gl.getParameter(0x1234), 0);
    assert.throws(() => gl.getParameter.call({}, 0x9245), TypeError);
    gl.lost = true;
    assert.equal(gl.getParameter(0x9245), null);
  }
});
test("WebGL output repeats after reload and differs for other profiles", () => {
  assert.deepEqual(pixels(realm()), pixels(realm()));
  assert.notDeepEqual(pixels(realm()), pixels(realm("b".repeat(64))));
  const page = realm();
  assert.deepEqual(pixels(page), pixels(page, page.WebGL2RenderingContext));
});
test("readPixels preserves alpha and changes at most one LSB", () => {
  const values = pixels(realm());
  values.forEach((v, i) => assert.ok(i % 4 === 0 ? v === 128 || v === 129 : v === 128));
});
test("WebGL2 dstOffset leaves preceding bytes untouched", () => {
  const page = realm();
  const values = pixels(page, page.WebGL2RenderingContext, 8);
  assert.deepEqual([...values.subarray(0, 8)], Array(8).fill(0));
  assert.deepEqual(values.subarray(8), pixels(page, page.WebGL2RenderingContext));
});
test("incomplete framebuffers and lost contexts do not get fabricated pixels", () => {
  const page = realm();
  const gl = new page.WebGLRenderingContext();
  const out = new Uint8Array(16);
  gl.incomplete = true;
  gl.readPixels(0, 0, 2, 2, 0x1908, 0x1401, out);
  assert.ok(out.every(v => v === 128)); // mock native fill, with no synthetic changes
  out.fill(0);
  gl.lost = true;
  gl.readPixels(0, 0, 2, 2, 0x1908, 0x1401, out);
  assert.ok(out.every(v => v === 0));
});
test("WebGL2 PBO, nondefault packing and unsupported types are not rewritten", () => {
  const page = realm();
  const gl = new page.WebGL2RenderingContext();
  for (const key of [0x88ED, 0x0D02, 0x0D03, 0x0D04]) {
    gl.pack[key] = 1;
    const out = new Uint8Array(16);
    gl.readPixels(0, 0, 2, 2, 0x1908, 0x1401, out);
    assert.ok(out.every(v => v === 128));
    gl.pack[key] = 0;
  }
  gl.readPixels(0, 0, 2, 2, 0x1908, 0x1401, 0);
  const floats = new Float32Array(16);
  gl.readPixels(0, 0, 2, 2, 0x1908, 0x1406, floats);
  assert.ok(floats.every(v => v === 0));
});
test("audio is idempotent, bounded, and retains native array identity", () => {
  const page = realm();
  const buffer = new page.AudioBuffer();
  const before = [...buffer.samples];
  const first = buffer.getChannelData(0);
  assert.equal(first, buffer.samples);
  const copy = [...first];
  for (let i = 0; i < 10; i++) assert.deepEqual([...buffer.getChannelData(0)], copy);
  for (let i = 0; i < 7; i++) assert.ok(Math.abs(first[i] - before[i]) <= 1 / 1048576);
  for (let i = 0; i < 7; i++) assert.ok(first[i] >= -1 && first[i] <= 1);
  assert.equal(first[0], 0);
  assert.ok(Number.isNaN(first[7]));
  assert.equal(first[8], Infinity);
  assert.throws(() => buffer.getChannelData(1), RangeError);
});
test("audio is stable across reloads and separated across profiles", () => {
  const a = realm(), a2 = realm(), b = realm("b".repeat(64));
  assert.deepEqual([...new a.AudioBuffer().getChannelData(0)], [...new a2.AudioBuffer().getChannelData(0)]);
  assert.notDeepEqual([...new a.AudioBuffer().getChannelData(0)], [...new b.AudioBuffer().getChannelData(0)]);
});
test("audio copyFromChannel agrees with live reads and reflects caller edits", () => {
  const page = realm();
  const buffer = new page.AudioBuffer();
  const copy = new Float32Array(3);
  buffer.copyFromChannel(copy, 0, 2);
  assert.deepEqual([...copy], [...buffer.getChannelData(0).subarray(2, 5)]);
  buffer.samples[2] = 0.8;
  buffer.copyFromChannel(copy, 0, 2);
  assert.equal(copy[0], buffer.getChannelData(0)[2]);
});
test("oscillator noise is stable and small", () => {
  const a = realm(), b = realm("b".repeat(64));
  const ctx = new a.BaseAudioContext();
  const first = ctx.createOscillator();
  assert.equal(first.detune.value, ctx.createOscillator().detune.value);
  assert.ok(Math.abs(first.detune.value) < 0.0011);
  assert.notEqual(first.detune.value, new b.BaseAudioContext().createOscillator().detune.value);
  assert.equal(first.frequency.value, 440);
});
test("does not interfere with Canvas or pretend JavaScript enforces WebRTC routing", () => {
  const page = realm();
  assert.equal(page.HTMLCanvasElement, undefined);
  assert.equal(page.RTCPeerConnection, undefined);
  assert.equal(script.includes('createElement("script")'), false);
  assert.equal(script.includes("eval("), false);
});
test("custom geolocation uses page objects and canceled watches do not fire", async () => {
  const page = realm(config.seed, { locationEnabled: true, locationMode: "custom", latitude: 49, longitude: 12 });
  const geo = new page.Geolocation();
  const position = await new Promise(resolve => geo.getCurrentPosition(resolve));
  assert.equal(position.coords.latitude, 49);
  assert.equal(position.coords.longitude, 12);
  let called = false;
  geo.clearWatch(geo.watchPosition(() => { called = true; }));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(called, false);
});
test("disabled geolocation produces permission error", async () => {
  const page = realm(config.seed, { locationEnabled: true, locationMode: "off" });
  const error = await new Promise(resolve => new page.Geolocation().getCurrentPosition(() => {}, resolve));
  assert.equal(error.code, 1);
});
test("startup acknowledges readiness only after document_start registration resolves", async () => {
  const messages = [];
  let release;
  let options;
  const registered = new Promise(resolve => { release = resolve; });
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) => {
        messages.push(message.action);
        return message.action === "profile-environment" ? config : { ready: true };
      } },
      contentScripts: { register: async (value) => { options = value; await registered; return {}; } },
    }, setTimeout,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ["profile-environment"]);
  assert.equal(options.runAt, "document_start");
  assert.equal(options.allFrames, true);
  assert.equal(options.matchAboutBlank, true);
  assert.equal(options.js[1].file, "/profile.js");
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ["profile-environment", "privacy-ready"]);
});
test("startup failure retries without signaling readiness", async () => {
  const messages = [], retries = [];
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) => { messages.push(message.action); throw new Error("not ready"); } },
    }, setTimeout: (fn) => retries.push(fn),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ["profile-environment"]);
  assert.equal(retries.length, 1);
});
test("registration failure reports only the stage and error type, never configuration", async () => {
  const messages = [], retries = [];
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) => {
        messages.push(message);
        return message.action === "profile-environment" ? config : { received: true };
      } },
      contentScripts: { register: async () => { throw new TypeError("sensitive details must not be reported"); } },
    }, setTimeout: fn => retries.push(fn),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages[1].action, "privacy-startup-error");
  assert.equal(messages[1].stage, "registration");
  assert.equal(messages[1].reason, "TypeError");
  assert.equal(JSON.stringify(messages).includes(config.seed), false);
  assert.equal(JSON.stringify(messages).includes("sensitive"), false);
  assert.equal(messages.some(m => m.action === "privacy-ready"), false);
  assert.equal(retries.length, 1);
});
test("refused native readiness unregisters the script and retries fail-closed", async () => {
  const messages = [], retries = [];
  let removed = 0;
  vm.runInNewContext(background, {
    browser: {
      runtime: { sendNativeMessage: async (_, message) => {
        messages.push(message.action);
        return message.action === "profile-environment" ? config : { ready: false };
      } },
      contentScripts: { register: async () => ({ unregister: async () => { removed++; } }) },
    }, setTimeout: fn => retries.push(fn),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ["profile-environment", "privacy-ready", "privacy-startup-error"]);
  assert.equal(removed, 1);
  assert.equal(retries.length, 1);
});

test("native startup retries are bounded and never enable unprotected browsing", async () => {
  const retries = [], messages = [];
  vm.runInNewContext(background, {
    browser: { runtime: { sendNativeMessage: async (_, message) => {
      messages.push(message.action);
      throw new Error("native unavailable");
    } } },
    setTimeout: fn => retries.push(fn),
  });
  await new Promise(resolve => setImmediate(resolve));
  while (retries.length) {
    assert.ok(messages.length <= 60, "retry loop exceeded its budget");
    retries.shift()();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(messages.length, 60);
  assert.equal(messages.includes("privacy-ready"), false);
});

test("content documents do not have native messaging permission", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(assets, "manifest.json"), "utf8"));
  assert.equal(manifest.permissions.includes("nativeMessagingFromContent"), false);
  assert.equal(manifest.permissions.includes("nativeMessaging"), true);
});

test("UA engine major stays aligned with the pinned GeckoView dependency", () => {
  const root = path.join(__dirname, "..");
  const gradle = fs.readFileSync(path.join(root, "build.gradle.kts"), "utf8");
  const identity = fs.readFileSync(path.join(root, "src/main/java/com/proxyplatform/browser/BrowserIdentity.kt"), "utf8");
  const engineMajor = /geckoview:geckoview:(\d+)\./.exec(gradle)?.[1];
  const uaMajor = /GECKO_MAJOR = (\d+)/.exec(identity)?.[1];
  assert.ok(engineMajor);
  assert.equal(uaMajor, engineMajor);
});
