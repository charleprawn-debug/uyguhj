'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { buildInjectionScript } = require('../src/lib/inject');
const { generateWindowsFingerprint, seedFromProfileId } = require('../src/lib/fingerprint');

const seed = seedFromProfileId('profile-42');
const windows = generateWindowsFingerprint({
  seed, presetId: 'win11-rtx4060-1440p', chromeVersion: '130.0.6723.91',
});
const baseEnv = {
  seed,
  windows,
  languages: ['de-DE', 'en-US'],
  timeZone: 'Europe/Berlin',
  latitude: 52.52,
  longitude: 13.405,
  locationMode: 'custom',
  networkType: 'cellular',
  webrtcMode: 'proxy',
};

test('isolation script contains device hooks and parses', () => {
  const script = buildInjectionScript({ ...baseEnv, highProtectionNoIsolation: false });
  assert.doesNotThrow(() => new Function(script));
  for (const marker of [
    'hardwareConcurrency', 'deviceMemory', 'maxTouchPoints', 'webdriver',
    'userAgentData', 'devicePixelRatio', 'toDataURL', 'toBlob', 'getImageData',
    'convertToBlob', 'getParameter', '37445', '37446', 'readPixels',
    'getChannelData', 'enumerateDevices', 'getBattery',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060',
  ]) {
    assert.ok(script.includes(marker), `missing ${marker}`);
  }
});

test('no-isolation script contains no device spoofing at all', () => {
  const script = buildInjectionScript({ ...baseEnv, highProtectionNoIsolation: true });
  assert.doesNotThrow(() => new Function(script));
  for (const marker of [
    'hardwareConcurrency', 'deviceMemory', 'maxTouchPoints', 'webdriver',
    'userAgentData', 'devicePixelRatio', 'toDataURL', 'toBlob', 'getImageData',
    'convertToBlob', 'getParameter', 'readPixels', 'getChannelData',
    'enumerateDevices', 'getBattery', 'Win32', 'RTX 4060', 'platform',
  ]) {
    assert.ok(!script.includes(marker), `leaked ${marker} into no-isolation script`);
  }
  // But exit matching is still applied. (Geolocation is CDP + permission
  // handler, not script, in both modes.)
  for (const marker of ['language', 'Europe/Berlin', 'effectiveType']) {
    assert.ok(script.includes(marker), `missing ${marker}`);
  }
});

test('buildInjectionScript validates its env', () => {
  assert.throws(() => buildInjectionScript({ ...baseEnv, seed: 'nope' }));
  assert.throws(() => buildInjectionScript({ ...baseEnv, timeZone: 'Mars/Olympus' }));
  assert.throws(() => buildInjectionScript({ ...baseEnv, latitude: null }));
  assert.throws(() => buildInjectionScript({ ...baseEnv, networkType: 'dialup' }));
  assert.throws(() => buildInjectionScript({ ...baseEnv, windows: { userAgent: 'x' } }));
});

// Minimal fake page realm to execute the generated script against.
function fakePage() {
  class FakeNavigator {
    get language() { return 'en-US'; }
    get languages() { return ['en-US']; }
    get platform() { return 'Linux x86_64'; }
    get userAgent() { return 'RealUA'; }
    get appVersion() { return 'RealAppVersion'; }
    get vendor() { return ''; }
    get hardwareConcurrency() { return 32; }
    get deviceMemory() { return 8; }
    get maxTouchPoints() { return 0; }
    get webdriver() { return true; }
    get productSub() { return '20030107'; }
    get userAgentData() { return undefined; }
    getBattery() { return Promise.resolve({ level: 0.5 }); }
  }
  class FakeScreen {
    get width() { return 800; }
    get height() { return 600; }
    get availWidth() { return 800; }
    get availHeight() { return 560; }
    get availLeft() { return 0; }
    get availTop() { return 0; }
    get colorDepth() { return 24; }
    get pixelDepth() { return 24; }
  }
  class FakeGeolocation {
    getCurrentPosition(success) { success({ coords: { latitude: 0, longitude: 0 } }); }
    watchPosition(success) { success({ coords: { latitude: 0, longitude: 0 } }); return 7; }
    clearWatch() {}
  }
  class FakeNetworkInformation {
    get type() { return 'ethernet'; }
    get effectiveType() { return '4g'; }
    get downlink() { return 10; }
    get rtt() { return 0; }
    get saveData() { return false; }
  }
  class FakePermissions {
    query() { return Promise.resolve({ state: 'prompt' }); }
  }
  class FakeMediaDevices {
    enumerateDevices() {
      return Promise.resolve([{ deviceId: 'real-id', kind: 'videoinput', label: 'Real Cam' }]);
    }
  }
  const navigator = new FakeNavigator();
  navigator.connection = new FakeNetworkInformation();
  navigator.permissions = new FakePermissions();
  navigator.mediaDevices = new FakeMediaDevices();
  const sandbox = {
    navigator,
    screen: new FakeScreen(),
    Geolocation: FakeGeolocation,
    devicePixelRatio: 1,
    RTCPeerConnection: function RTCPeerConnection() {},
    setTimeout,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

test('executed isolation script spoofs device, language, timezone, geo, network', async () => {
  const sandbox = fakePage();
  vm.runInContext(buildInjectionScript({ ...baseEnv, highProtectionNoIsolation: false }), sandbox);
  const out = vm.runInContext(`({
    language: navigator.language,
    languages: navigator.languages,
    platform: navigator.platform,
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    webdriver: navigator.webdriver,
    width: screen.width,
    height: screen.height,
    availHeight: screen.availHeight,
    dpr: devicePixelRatio,
    tz: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: new Intl.NumberFormat().resolvedOptions().locale,
    uaPlatform: navigator.userAgentData.platform,
    connectionType: navigator.connection.type,
    effectiveType: navigator.connection.effectiveType,
    downlink: navigator.connection.downlink,
    langGetterString: Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'language').get.toString(),
  })`, sandbox);
  assert.equal(out.language, 'de-DE');
  assert.deepEqual([...out.languages], ['de-DE', 'de', 'en-US', 'en']);
  assert.equal(out.platform, 'Win32');
  assert.ok(out.userAgent.includes('Chrome/130.0.6723.91'));
  assert.equal(out.hardwareConcurrency, 16);
  assert.equal(out.webdriver, false);
  assert.equal(out.width, 2560);
  assert.equal(out.height, 1440);
  assert.equal(out.availHeight, 1440 - 48);
  assert.equal(out.dpr, 1);
  assert.equal(out.tz, 'Europe/Berlin');
  assert.equal(out.locale, 'de-DE');
  assert.equal(out.uaPlatform, 'Windows');
  assert.equal(out.connectionType, 'cellular');
  assert.equal(out.effectiveType, '4g');
  assert.ok(out.downlink >= 6 && out.downlink <= 10);
  assert.equal(out.langGetterString, 'function get language() { [native code] }');

  // Geolocation is NOT faked in JS: CDP override + session permission
  // handler are the single source, so the fake native implementation is
  // reached untouched (in Electron it returns the CDP coordinates after
  // a real permission decision).
  const position = await vm.runInContext(
    `new Promise((resolve) => { const g = new Geolocation(); g.getCurrentPosition(resolve); })`,
    sandbox);
  assert.equal(position.coords.latitude, 0);
  // Permissions query for geolocation delegates natively (real state).
  const perm = await vm.runInContext(
    `navigator.permissions.query({ name: 'geolocation' })`, sandbox);
  assert.equal(perm.state, 'prompt');
  const devices = await vm.runInContext(`navigator.mediaDevices.enumerateDevices()`, sandbox);
  assert.ok(devices.every((d) => d.label === '' && d.deviceId === ''));
  const battery = await vm.runInContext(`navigator.getBattery()`, sandbox);
  assert.equal(battery.level, 1);
  assert.equal(battery.charging, true);
});

test('executed no-isolation script leaves the real device visible', () => {
  const sandbox = fakePage();
  vm.runInContext(buildInjectionScript({ ...baseEnv, highProtectionNoIsolation: true }), sandbox);
  const out = vm.runInContext(`({
    language: navigator.language,
    platform: navigator.platform,
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    width: screen.width,
    tz: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    connectionType: navigator.connection.type,
  })`, sandbox);
  assert.equal(out.language, 'de-DE'); // exit matching still on
  assert.equal(out.tz, 'Europe/Berlin');
  assert.equal(out.connectionType, 'cellular');
  assert.equal(out.platform, 'Linux x86_64'); // real device untouched
  assert.equal(out.userAgent, 'RealUA');
  assert.equal(out.hardwareConcurrency, 32);
  assert.equal(out.width, 800);
});

test('location off reports denied permission, webrtc disabled removes RTCPeerConnection', async () => {
  const sandbox = fakePage();
  vm.runInContext(buildInjectionScript({
    ...baseEnv, locationMode: 'off', latitude: null, longitude: null, webrtcMode: 'disabled',
  }), sandbox);
  // Denial itself is native (session permission handler + no CDP
  // override); the script only keeps permissions.query coherent.
  assert.equal(vm.runInContext(`typeof RTCPeerConnection`, sandbox), 'undefined');
  const perm = await vm.runInContext(
    `navigator.permissions.query({ name: 'geolocation' })`, sandbox);
  assert.equal(perm.state, 'denied');
});

test('getTimezoneOffset follows the spoofed zone', () => {
  const sandbox = fakePage();
  vm.runInContext(buildInjectionScript({ ...baseEnv, timeZone: 'Asia/Damascus' }), sandbox);
  // Damascus is UTC+3 year-round since 2022: offset -180.
  assert.equal(vm.runInContext(`new Date('2026-06-15T12:00:00Z').getTimezoneOffset()`, sandbox), -180);
});
