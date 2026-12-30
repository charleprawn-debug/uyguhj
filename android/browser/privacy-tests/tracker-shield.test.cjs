const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const fs = require("node:fs");
const shield = require("../src/main/assets/kun-profile/tracker-shield.js");
const background = fs.readFileSync(path.join(__dirname, "../src/main/assets/kun-profile/background.js"), "utf8");
const asset = path.join(__dirname, "../src/main/assets/kun-profile/tracker-rules.txt");

const fixture = [
  "core", "tracker.core.test",
  "block", "tracker.block.test",
  "cloak", "tracker.cloak.test",
  "rules", "||path-rule.test/pixel^\t2",
  "allow", "||tracker.block.test/allowed^\t2\tshop.example",
].join("\n");
const request = (url, type = "xmlhttprequest", documentUrl = "https://shop.example/", method = "GET") =>
  ({ url, type, documentUrl, method });

test("the packaged rules asset is byte-for-byte the supplied five-section list", () => {
  const raw = fs.readFileSync(asset, "utf8");
  const parsed = shield.parseList(raw);
  assert.ok(parsed.core.size > 0);
  assert.ok(parsed.block.size > 0);
  assert.ok(parsed.cloak.size > 0);
  assert.ok(parsed.rules.length > 0);
  assert.ok(parsed.allow.length > 0);
  assert.equal(crypto.createHash("sha256").update(raw).digest("hex"), "cde08221a31b950062c59f46b703bf4112083a1fa37199aad01a16e0adb75a14");
});

test("core and block domains are blocked only cross-site; cloak blocks first-party too", () => {
  const match = shield.createMatcher(shield.parseList(fixture));
  assert.equal(match(request("https://tracker.core.test/pixel")), true);
  assert.equal(match(request("https://tracker.core.test/pixel", "xmlhttprequest", "https://sub.tracker.core.test/")), false);
  assert.equal(match(request("https://tracker.block.test/pixel")), true);
  assert.equal(match(request("https://tracker.cloak.test/pixel", "image", "https://tracker.cloak.test/")), true);
});

test("allow rules override blocking and preserve optional initiator and resource constraints", () => {
  const match = shield.createMatcher(shield.parseList(fixture));
  assert.equal(match(request("https://tracker.block.test/allowed?id=1", "image", "https://shop.example/")), false);
  assert.equal(match(request("https://tracker.block.test/allowed?id=1", "image", "https://other.example/")), true);
  assert.equal(match(request("https://path-rule.test/pixel?x=1", "image")), true);
  assert.equal(match(request("https://path-rule.test/pixel?x=1", "script")), false);
});

test("main-frame navigation and non-HTTP schemes are not blocked", () => {
  const match = shield.createMatcher(shield.parseList(fixture));
  assert.equal(match(request("https://tracker.cloak.test/", "main_frame")), false);
  assert.equal(match(request("data:text/plain,tracker.cloak.test", "other")), false);
});

test("blocking enabled initializes local rules and installs the request listener before ready", async () => {
  const actions = [];
  let listener;
  const response = { ok: true, text: async () => fixture };
  const browser = {
    runtime: {
      getURL: name => `moz-extension://unit/${name}`,
      sendNativeMessage: async (_nativeApp, message) => {
        actions.push(message.action);
        if (message.action === "profile-environment") return { version: 1, trackerBlockingEnabled: true };
        return { ready: true };
      },
    },
    webRequest: {
      onBeforeRequest: {
        addListener(fn, filter, extras) { listener = fn; actions.push(["listener", filter, extras]); },
        removeListener() {},
      },
    },
    contentScripts: { register: async () => { actions.push("content-script"); return { unregister: async () => {} }; } },
  };
  const waits = [];
  vm.runInNewContext(background, {
    browser,
    KunTrackerShield: shield,
    fetch: async () => response,
    setTimeout: fn => waits.push(fn),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof listener, "function");
  assert.ok(actions.findIndex(x => Array.isArray(x)) < actions.indexOf("content-script"));
  assert.ok(actions.indexOf("privacy-ready") > actions.indexOf("content-script"));
  assert.deepEqual(listener(request("https://tracker.core.test/pixel")), { cancel: true });
});

test("enabled blocking fails closed when the GeckoView blocking API is unavailable", async () => {
  const actions = [];
  const browser = {
    runtime: { getURL: name => name, sendNativeMessage: async (_id, message) => {
      actions.push(message.action);
      if (message.action === "profile-environment") return { version: 1, trackerBlockingEnabled: true };
      return { received: true };
    } },
    contentScripts: { register: async () => { actions.push("content-script"); return { unregister: async () => {} }; } },
  };
  const retries = [];
  vm.runInNewContext(background, {
    browser,
    KunTrackerShield: shield,
    fetch: async () => ({ ok: true, text: async () => fixture }),
    setTimeout: fn => retries.push(fn),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions.includes("privacy-ready"), false);
  assert.equal(actions.includes("content-script"), false);
  assert.equal(actions.includes("privacy-startup-error"), true);
  assert.equal(retries.length, 1);
});
