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
const config = { version: 1, locationEnabled: false };
const tick = () => new Promise(resolve => setImmediate(resolve));

function realm(override = {}) {
  class Navigator { get userAgent() { return "native UA"; } get platform() { return "native platform"; } }
  class Screen { get width() { return 393; } get height() { return 873; } }
  class WebGL { getParameter() { return "native GPU"; } readPixels() {} }
  class AudioBuffer { getChannelData() { return this.samples; } copyFromChannel() {} }
  class BaseAudioContext { createOscillator() { return { detune: { value: 0 } }; } }
  class Geolocation { getCurrentPosition() {} watchPosition() {} clearWatch() {} }
  class RTCPeerConnection {}
  const page = { Navigator, Screen, WebGLRenderingContext: WebGL, AudioBuffer,
    BaseAudioContext, Geolocation, RTCPeerConnection, Object, TypeError, devicePixelRatio: 2.75 };
  const originals = {
    nav: Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent").get,
    width: Object.getOwnPropertyDescriptor(Screen.prototype, "width").get,
    gpu: WebGL.prototype.getParameter, pixels: WebGL.prototype.readPixels,
    audio: AudioBuffer.prototype.getChannelData, oscillator: BaseAudioContext.prototype.createOscillator,
  };
  vm.runInNewContext(script, {
    window: { wrappedJSObject: page }, kunProfileEnvironment: { ...config, ...override },
    exportFunction: fn => fn, setTimeout,
  });
  return { page, originals };
}

test("page identity, screen and DPR remain native even with legacy synthetic configuration", () => {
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

test("WebGL, audio and oscillator methods are not replaced or perturbed", () => {
  const { page, originals } = realm({ locationEnabled: true, locationMode: "off" });
  assert.equal(page.WebGLRenderingContext.prototype.getParameter, originals.gpu);
  assert.equal(page.WebGLRenderingContext.prototype.readPixels, originals.pixels);
  assert.equal(page.AudioBuffer.prototype.getChannelData, originals.audio);
  assert.equal(page.BaseAudioContext.prototype.createOscillator, originals.oscillator);
  assert.equal(new page.BaseAudioContext().createOscillator().detune.value, 0);
});

test("does not fabricate WebRTC, Canvas, UA client hints or dynamic script elements", () => {
  const { page } = realm();
  assert.equal(page.RTCPeerConnection.name, "RTCPeerConnection");
  for (const text of ["eval(", 'createElement("script")', "userAgentData", "toDataURL", "readPixels"]) {
    assert.equal(script.includes(text), false, text);
  }
});

test("native Gecko fingerprint protection applies per-profile engine prefs without session-only UA overrides", () => {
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
});

test("runtime configuration preserves authentic Android mobile browser defaults", () => {
  assert.ok(activity.includes(".globalPrivacyControlEnabled(false)"));
  assert.ok(activity.includes("privacy.globalprivacycontrol.enabled: false"));
  assert.ok(activity.includes("pdfjs.disabled: true"));
  assert.ok(activity.includes("general.buildID.override:"));
  assert.ok(activity.includes("dom.netinfo.enabled: true"));
});

test("profile seed and synthetic hardware are not sent to content scripts", () => {
  for (const name of ["seed", "userAgent", "appVersion", "platform", "renderer", "vendor", "pixelRatio", "width", "height"]) {
    assert.equal(activity.includes(`.put("${name}",`), false, name);
  }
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
