'use strict';
/**
 * Regression tests for the protection-hardening fixes: WebRTC public mode
 * with a TCP proxy, CDP step failures failing closed, proxyId/protocol
 * mismatch rejection, consistent mobile identity, single-source UA-CH,
 * screen geometry, SOCKS forwarder handshake deadline/buffer cap, preset
 * physical consistency, Chrome-form languages, injection prototypes /
 * canvas idempotence, neutral geo probe, and WebGPU/fonts/voices handling.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const vm = require('node:vm');

const sessionPolicy = require('../src/main/sessionPolicy');
const proxyCheck = require('../src/main/proxyCheck');
const fingerprint = require('../src/lib/fingerprint');
const inject = require('../src/lib/inject');
const profileLib = require('../src/lib/profile');
const { startSocksForwarder, MAX_HANDSHAKE_BUFFER_BYTES } = require('../src/lib/socksForwarder');

const CHROME = '131.0.6778.86';
const seed = fingerprint.seedFromProfileId('protection-profile');
const windowsFp = fingerprint.generateWindowsFingerprint({
  seed, presetId: 'win11-rtx4060-1440p', chromeVersion: '130.0.6723.91',
});

function baseEnv(overrides = {}) {
  return {
    seed,
    windows: windowsFp,
    windowsFingerprint: windowsFp,
    androidFingerprint: fingerprint.generateAndroidFingerprint({
      seed, presetId: 'pixel-8',
    }),
    chromeVersion: CHROME,
    languages: ['de-DE'],
    timeZone: 'Europe/Berlin',
    latitude: 52.52,
    longitude: 13.405,
    locationMode: 'custom',
    networkType: 'cellular',
    webrtcMode: 'proxy',
    highProtectionNoIsolation: false,
    protocol: 'socks5',
    proxyId: 'manual',
    ...overrides,
  };
}

function fakeWebContents({ failOn = {}, scriptIdentifier = 'script-1' } = {}) {
  const calls = [];
  const wc = {
    calls,
    url: '',
    webrtcPolicy: null,
    userAgent: null,
    getURL() { return this.url; },
    async loadURL(url) { calls.push(['loadURL', url]); this.url = url; },
    setWebRTCIPHandlingPolicy(policy) {
      if (failOn.webrtc) throw new Error('webrtc boom');
      this.webrtcPolicy = policy;
      calls.push(['setWebRTCIPHandlingPolicy', policy]);
    },
    setUserAgent(ua) {
      if (failOn.setUserAgent) throw new Error('ua boom');
      this.userAgent = ua;
      calls.push(['setUserAgent', ua]);
    },
    debugger: {
      attached: false,
      isAttached() { return this.attached; },
      attach() { this.attached = true; calls.push(['debugger.attach']); },
      async sendCommand(method, params) {
        calls.push([method, params]);
        if (failOn[method]) throw failOn[method];
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          return scriptIdentifier ? { identifier: scriptIdentifier } : {};
        }
        return {};
      },
    },
  };
  return wc;
}

const callParams = (wc, method) => {
  const entry = wc.calls.find(([m]) => m === method);
  return entry ? entry[1] : undefined;
};

// --- 1. WebRTC public mode ---------------------------------------------------

test('webrtcPolicy: public + TCP proxy is treated as proxy, never exposed', () => {
  for (const protocol of ['http', 'socks5']) {
    assert.equal(
      sessionPolicy.webrtcPolicy({ webrtcMode: 'public', protocol }),
      'disable_non_proxied_udp', protocol);
  }
  // Unproven direct (no protocol) also fails closed.
  assert.equal(sessionPolicy.webrtcPolicy({ webrtcMode: 'public' }), 'disable_non_proxied_udp');
  assert.equal(
    sessionPolicy.webrtcPolicy({ webrtcMode: 'public', direct: true, proxyId: 'direct' }),
    'disable_non_proxied_udp');
  // Only proven direct may use the public-interface policy.
  assert.equal(
    sessionPolicy.webrtcPolicy({ webrtcMode: 'public', protocol: 'direct' }),
    'default_public_interface_only');
  assert.equal(
    sessionPolicy.webrtcPolicy({ webrtcMode: 'proxy', protocol: 'direct' }),
    'disable_non_proxied_udp');
  assert.equal(
    sessionPolicy.webrtcPolicy({ webrtcMode: 'disabled', protocol: 'direct' }),
    'disable_non_proxied_udp');
});

// --- 2/4/5/6. attachInjection ------------------------------------------------

test('attachInjection desktop: refreshed Chrome, UA-CH, geometry, geo accuracy', async () => {
  const wc = fakeWebContents();
  const env = baseEnv({ webrtcMode: 'public' }); // proxied: must not expose
  const { userAgent } = await sessionPolicy.attachInjection(wc, env, { desktopMode: true });
  assert.equal(wc.webrtcPolicy, 'disable_non_proxied_udp');
  // Stored fp was Chrome 130; running Chrome 131 wins everywhere (reduced UA format).
  assert.ok(userAgent.includes('Chrome/131.0.0.0'), userAgent);
  const uaOverride = callParams(wc, 'Network.setUserAgentOverride');
  assert.equal(uaOverride.userAgent, userAgent);
  assert.equal(uaOverride.platform, 'Win32');
  assert.equal(uaOverride.acceptLanguage, 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7');
  const expectedHints = fingerprint.userAgentClientHints({
    chromeVersion: CHROME, os: 'Windows 11', platform: 'Windows',
  });
  assert.deepEqual(uaOverride.userAgentMetadata, expectedHints);
  // Injection script carries the identical UA-CH object (single source).
  const script = callParams(wc, 'Page.addScriptToEvaluateOnNewDocument').source;
  assert.ok(script.includes(JSON.stringify(expectedHints.brands[0].brand)));
  assert.ok(script.includes('"platformVersion":"15.0.0"'));
  // Geometry: viewport is a maximized window, not the full panel.
  const metrics = callParams(wc, 'Emulation.setDeviceMetricsOverride');
  assert.equal(metrics.screenWidth, 2560);
  assert.equal(metrics.screenHeight, 1440);
  assert.equal(metrics.width, 2560);
  assert.ok(metrics.height < 1440 - 48, 'innerHeight below availHeight');
  assert.equal(metrics.mobile, false);
  // Geolocation: single accuracy source, coordinates validated.
  const geo = callParams(wc, 'Emulation.setGeolocationOverride');
  assert.deepEqual(geo, { latitude: 52.52, longitude: 13.405, accuracy: inject.GEO_ACCURACY_METERS });
  assert.equal(callParams(wc, 'Emulation.setTimezoneOverride').timezoneId, 'Europe/Berlin');
  assert.equal(callParams(wc, 'Emulation.setLocaleOverride').locale, 'de-DE');
});

test('attachInjection: every protection step failure aborts the open', async () => {
  const steps = [
    'Emulation.setTimezoneOverride',
    'Emulation.setLocaleOverride',
    'Emulation.setGeolocationOverride',
    'Network.setUserAgentOverride',
    'Emulation.setDeviceMetricsOverride',
    'Emulation.setTouchEmulationEnabled',
    'Page.enable',
    'Network.enable',
    'Page.addScriptToEvaluateOnNewDocument',
  ];
  for (const method of steps) {
    const wc = fakeWebContents({ failOn: { [method]: new Error('cdp boom') } });
    await assert.rejects(
      sessionPolicy.attachInjection(wc, baseEnv(), { desktopMode: true }),
      (error) => error.code === 'PROTECTION_STEP_FAILED' && /[\u0600-\u06FF]/.test(error.message),
      method);
  }
  // WebRTC policy + setUserAgent failures are fatal too.
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents({ failOn: { webrtc: true } }), baseEnv(), {}),
    (error) => error.code === 'PROTECTION_STEP_FAILED');
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents({ failOn: { setUserAgent: true } }), baseEnv(), {}),
    (error) => error.code === 'PROTECTION_STEP_FAILED');
  // Missing script identifier = injection not proven applied.
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents({ scriptIdentifier: null }), baseEnv(), {}),
    (error) => error.code === 'PROTECTION_STEP_FAILED');
  // Invalid coordinates never reach CDP.
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents(), baseEnv({ latitude: 123 }), {}),
    (error) => error.code === 'PROTECTION_STEP_FAILED');
});

test('attachInjection: stale script removal tolerated only for unknown identifier', async () => {
  const wc = fakeWebContents();
  await sessionPolicy.attachInjection(wc, baseEnv(), {});
  // Second attach: removal succeeds normally.
  await sessionPolicy.attachInjection(wc, baseEnv(), {});
  // Unknown identifier after debugger re-attach: tolerated.
  const wc2 = fakeWebContents({
    failOn: {
      'Page.removeScriptToEvaluateOnNewDocument': new Error('No script with given identifier'),
    },
  });
  await sessionPolicy.attachInjection(wc2, baseEnv(), {});
  await sessionPolicy.attachInjection(wc2, baseEnv(), {});
  // Any other removal failure aborts.
  const wc3 = fakeWebContents({
    failOn: { 'Page.removeScriptToEvaluateOnNewDocument': new Error('target crashed') },
  });
  await sessionPolicy.attachInjection(wc3, baseEnv(), {});
  await assert.rejects(sessionPolicy.attachInjection(wc3, baseEnv(), {}),
    (error) => error.code === 'PROTECTION_STEP_FAILED');
});

test('attachInjection mobile: one consistent Android identity, no Windows hybrid', async () => {
  const wc = fakeWebContents();
  const { userAgent } = await sessionPolicy.attachInjection(wc, baseEnv(), { desktopMode: false });
  assert.match(userAgent, /\(Linux; Android 14; Pixel 8\).*Chrome\/131\.0\.0\.0 Mobile Safari/);
  const uaOverride = callParams(wc, 'Network.setUserAgentOverride');
  assert.equal(uaOverride.platform, 'Linux armv8l');
  assert.equal(uaOverride.userAgentMetadata.platform, 'Android');
  assert.equal(uaOverride.userAgentMetadata.platformVersion, '14.0.0');
  assert.equal(uaOverride.userAgentMetadata.model, 'Pixel 8');
  assert.equal(uaOverride.userAgentMetadata.mobile, true);
  assert.equal(uaOverride.userAgentMetadata.architecture, 'arm');
  const metrics = callParams(wc, 'Emulation.setDeviceMetricsOverride');
  assert.deepEqual(
    [metrics.width, metrics.height, metrics.screenWidth, metrics.screenHeight, metrics.mobile],
    [412, 915 - 56, 412, 915, true]);
  assert.equal(callParams(wc, 'Emulation.setTouchEmulationEnabled').maxTouchPoints, 5);
  const script = callParams(wc, 'Page.addScriptToEvaluateOnNewDocument').source;
  assert.ok(script.includes('Pixel 8'));
  assert.ok(!script.includes('Win32'));
  assert.ok(!script.includes('Windows NT'));
});

test('mobile + no-isolation hybrid is refused; missing fp in isolation is refused', async () => {
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents(),
      baseEnv({ highProtectionNoIsolation: true }), { desktopMode: false }),
    /بدون عزل/);
  assert.throws(
    () => inject.buildInjectionScript(baseEnv({
      highProtectionNoIsolation: true, desktopMode: false,
    })), /بدون عزل/);
  const noFp = baseEnv();
  delete noFp.windows;
  delete noFp.windowsFingerprint;
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents(), noFp, { desktopMode: true }),
    (error) => error.code === 'FINGERPRINT_INVALID');
});

// --- 3. proxyId/protocol -----------------------------------------------------

test('proxyId/protocol mismatch rejected at normalization, validation, env, session', async () => {
  // Missing proxyId defaults coherently.
  assert.equal(profileLib.normalizeProfile({ name: 'x' }).proxyId, 'direct');
  assert.equal(profileLib.normalizeProfile({
    name: 'x', protocol: 'http', host: 'h.example', port: 8080,
  }).proxyId, 'manual');
  // Explicit mismatch is preserved by normalization, rejected by validation.
  const bad = profileLib.normalizeProfile({
    name: 'x', proxyId: 'direct', protocol: 'socks5', host: 'h.example', port: 1080,
  });
  assert.ok(profileLib.validateProfile(bad).includes('proxyIdProtocolMismatch'));
  assert.throws(() => profileLib.resolveEnvironment(bad),
    (error) => error.code === 'PROXY_ID_PROTOCOL_MISMATCH');
  assert.ok(profileLib.checkEnvironmentCoherence(bad).includes('proxyIdProtocolMismatch'));
  // configureSession refuses before touching the session.
  let setProxyCalled = false;
  const ses = { setProxy: async () => { setProxyCalled = true; } };
  await assert.rejects(
    sessionPolicy.configureSession({ session: ses, profile: bad, env: baseEnv() }),
    (error) => error.code === 'PROXY_ID_PROTOCOL_MISMATCH');
  assert.equal(setProxyCalled, false);
  // attachInjection refuses a contradictory env.
  await assert.rejects(
    sessionPolicy.attachInjection(fakeWebContents(),
      baseEnv({ proxyId: 'direct', protocol: 'socks5' }), {}),
    (error) => error.code === 'PROXY_ID_PROTOCOL_MISMATCH');
});

test('configureSession: protocol is the direct source, env normalized, UA failure fatal', async () => {
  const captured = {};
  const ses = {
    async setProxy(config) { captured.proxy = config; },
    setUserAgent(ua, langs) { captured.ua = ua; captured.langs = langs; },
    webRequest: { onBeforeSendHeaders() {}, onBeforeRequest() {} },
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
  };
  const env = baseEnv({ protocol: 'socks5', proxyId: 'manual' });
  const profile = {
    id: 'p1', name: 'Direct', proxyId: 'direct', protocol: 'direct', host: '', port: 0,
  };
  await sessionPolicy.configureSession({ session: ses, profile, env });
  assert.deepEqual(captured.proxy, { mode: 'direct' });
  assert.equal(env.protocol, 'direct');
  assert.equal(env.direct, true);
  assert.deepEqual(env.languages, ['de-DE', 'de', 'en-US', 'en']);
  assert.equal(captured.langs, 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7');
  assert.ok(captured.ua.includes('Chrome/131.0.0.0'), 'stale fp Chrome refreshed');
  assert.ok(env.windowsFingerprint.userAgent.includes('Chrome/131.0.0.0'));

  const failingSes = {
    ...ses,
    setUserAgent() { throw new Error('boom'); },
    webRequest: { onBeforeSendHeaders() {}, onBeforeRequest() {} },
    on() {},
  };
  await assert.rejects(
    sessionPolicy.configureSession({
      session: failingSes, profile, env: baseEnv(),
    }),
    (error) => error.code === 'SESSION_UA_NOT_APPLIED');
});

// --- 5. UA-CH single source + stale fingerprint ------------------------------

test('UA-CH GREASE derivation and platformVersion from OS', () => {
  assert.equal(fingerprint.greasedBrand(124), 'Not-A.Brand');
  assert.equal(fingerprint.greasedBrand(130), 'Not?A_Brand');
  assert.equal(fingerprint.platformVersionForOs('Windows 11'), '15.0.0');
  assert.equal(fingerprint.platformVersionForOs('Windows 10'), '10.0.0');
  assert.equal(fingerprint.platformVersionForOs('Android 14'), '14.0.0');
  const hints = fingerprint.userAgentClientHints({
    chromeVersion: '130.0.6723.91', os: 'Windows 10', platform: 'Windows',
  });
  assert.equal(hints.platformVersion, '10.0.0');
  assert.ok(hints.brands.some((b) => b.brand === 'Not?A_Brand' && b.version === '99'));
  assert.ok(hints.fullVersionList.every((b) =>
    b.brand === 'Not?A_Brand' ? b.version === '99.0.0.0' : b.version === '130.0.6723.91'));
  // sessionPolicy metadata === fingerprint source, header === JS object.
  assert.deepEqual(
    sessionPolicy.userAgentMetadata(baseEnv(), true),
    fingerprint.userAgentClientHints({
      chromeVersion: CHROME, os: 'Windows 11', platform: 'Windows',
    }));
});

test('refreshWindowsFingerprint heals stale Chrome and corrected preset, rejects unknown cohort', () => {
  const staleScaled = {
    ...fingerprint.generateWindowsFingerprint({
      seed, presetId: 'win11-rtx4060-1440p-scaled', chromeVersion: '120.0.0.0',
    }),
    width: 2560, height: 1440, // pre-fix stored dimensions
  };
  const refreshed = fingerprint.refreshWindowsFingerprint(staleScaled, CHROME);
  assert.equal(refreshed.width, 1707);
  assert.equal(refreshed.height, 960);
  assert.ok(refreshed.userAgent.includes('Chrome/131.0.0.0'));
  assert.deepEqual(fingerprint.validateWindowsFingerprint(refreshed, CHROME), []);
  assert.throws(() => fingerprint.refreshWindowsFingerprint(
    { ...windowsFp, presetId: 'nope', width: 1234, height: 777 }, CHROME));
  assert.throws(() => fingerprint.refreshWindowsFingerprint(null, CHROME));
});

// --- 6/8. Geometry + presets -------------------------------------------------

test('every preset: physical consistency and plausible geometry', () => {
  const standardPhysical = [
    [1920, 1080], [2560, 1440], [3840, 2160], [1366, 768],
  ];
  for (const preset of fingerprint.WINDOWS_PRESETS) {
    const fp = fingerprint.generateWindowsFingerprint({
      seed, presetId: preset.id, chromeVersion: CHROME,
    });
    assert.deepEqual(fingerprint.validateWindowsFingerprint(fp, CHROME), [], preset.id);
    const physical = fingerprint.presetPhysicalSize(preset);
    assert.ok(standardPhysical.some(([w, h]) =>
      Math.abs(physical.width - w) <= 1 && Math.abs(physical.height - h) <= 1),
    preset.id + ' physical ' + physical.width + 'x' + physical.height);
    const identity = fingerprint.desktopIdentityFromWindows(fp, CHROME);
    const geo = fingerprint.screenGeometry(identity);
    assert.ok(geo.availHeight < preset.height, preset.id);
    assert.ok(geo.viewportHeight < geo.availHeight, preset.id);
    assert.ok(geo.viewportHeight >= 320, preset.id);
    assert.equal(geo.outerHeight, geo.availHeight, preset.id);
    assert.equal(geo.viewportWidth, geo.availWidth, preset.id);
    assert.equal(identity.uaCh.platformVersion,
      preset.os === 'Windows 11' ? '15.0.0' : '10.0.0', preset.id);
  }
  const scaled = fingerprint.WINDOWS_PRESETS.find((p) => p.id === 'win11-rtx4060-1440p-scaled');
  assert.deepEqual([scaled.width, scaled.height, scaled.pixelRatio], [1707, 960, 1.5]);
  for (const preset of fingerprint.ANDROID_PRESETS) {
    const identity = fingerprint.mobileIdentityFromAndroid(
      fingerprint.generateAndroidFingerprint({ seed, presetId: preset.id }),
      { seed, chromeVersion: CHROME });
    const geo = fingerprint.screenGeometry(identity);
    assert.equal(geo.availHeight, preset.height, preset.id);
    assert.ok(geo.viewportHeight < preset.height, preset.id);
    assert.equal(identity.platform, 'Linux armv8l', preset.id);
    assert.equal(identity.uaCh.model, preset.model, preset.id);
    assert.equal(identity.uaCh.mobile, true, preset.id);
    assert.ok(identity.userAgent.includes(preset.model), preset.id);
  }
});

// --- 9. Languages ------------------------------------------------------------

test('expandLanguages/formatAcceptLanguage produce Chrome-form lists', () => {
  assert.deepEqual(profileLib.expandLanguages(['de-DE']), ['de-DE', 'de', 'en-US', 'en']);
  assert.deepEqual(profileLib.expandLanguages(['en-GB']), ['en-GB', 'en']);
  assert.deepEqual(profileLib.expandLanguages(['ar-SY'], { appendEnglish: false }), ['ar-SY', 'ar']);
  assert.equal(profileLib.formatAcceptLanguage(['de-DE', 'de', 'en-US', 'en']),
    'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7');
  assert.equal(profileLib.proxyAcceptLanguages('DE'), 'de-DE,de,en-US,en');
  assert.equal(profileLib.proxyAcceptLanguages('US'), 'en-US,en');
});

// --- 10/12. Injection execution: prototypes, hints, canvas, fonts/voices/gpu -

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
  class FakePermissions {
    query() { return Promise.resolve({ state: 'prompt' }); }
  }
  class PermissionStatus {}
  class BatteryManager {}
  class MediaDeviceInfo {}
  class NavigatorUAData {}
  class GPUAdapterInfo {}
  class FakeMediaDevices {
    enumerateDevices() {
      return Promise.resolve([{ deviceId: 'real', kind: 'videoinput', label: 'Real Cam' }]);
    }
  }
  const navigator = new FakeNavigator();
  navigator.permissions = new FakePermissions();
  navigator.mediaDevices = new FakeMediaDevices();
  navigator.gpu = {
    requestAdapter() {
      return Promise.resolve({
        info: { vendor: 'real-vendor', architecture: 'real-arch', device: 'real', description: 'real' },
        features: new Set(['real-feature']),
      });
    },
  };
  const realVoice = {
    name: 'Real Host Voice', lang: 'ar-SY', voiceURI: 'real-uri',
    default: true, localService: true,
  };
  const sandbox = {
    navigator,
    screen: new FakeScreen(),
    PermissionStatus,
    BatteryManager,
    MediaDeviceInfo,
    NavigatorUAData,
    GPUAdapterInfo,
    Notification: { permission: 'default' },
    devicePixelRatio: 1,
    innerWidth: 800,
    innerHeight: 600,
    outerWidth: 800,
    outerHeight: 600,
    screenX: 0,
    screenY: 0,
    screenLeft: 0,
    screenTop: 0,
    RTCPeerConnection: function RTCPeerConnection() {},
    document: {
      fonts: Object.assign(
        [{ family: '"My Web Font"' }],
        { check: () => true }),
    },
    speechSynthesis: { getVoices: () => [realVoice] },
    setTimeout,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

test('executed injection: prototypes, UA-CH hints, geometry, gpu, fonts, voices', async () => {
  const sandbox = fakePage();
  vm.runInContext(inject.buildInjectionScript(baseEnv()), sandbox);
  const out = vm.runInContext(`({
    innerWidth, innerHeight, outerWidth, outerHeight,
    availHeight: screen.availHeight, screenHeight: screen.height,
    uaDataProto: navigator.userAgentData instanceof NavigatorUAData,
    brands: navigator.userAgentData.brands.map(b => b.brand + '/' + b.version),
    intlLength: Intl.DateTimeFormat.length,
    displayNamesLength: Intl.DisplayNames.length,
    fontArial: document.fonts.check('12px Arial'),
    fontHostOnly: document.fonts.check('12px "DejaVu Sans"'),
    fontLoaded: document.fonts.check('12px "My Web Font"'),
    voices: speechSynthesis.getVoices().map(v => v.name + '|' + v.lang),
  })`, sandbox);
  // inner/outer stay native: the CDP viewport follows the real window, so
  // layout/scrolling/media queries match what the user sees. Only the
  // claimed panel (screen/avail) comes from the fingerprint.
  assert.equal(out.innerWidth, 800);
  assert.equal(out.innerHeight, 600);
  assert.equal(out.outerWidth, 800);
  assert.ok(out.availHeight < out.screenHeight);
  assert.equal(out.uaDataProto, true);
  const expectedBrands = fingerprint.userAgentClientHints({
    chromeVersion: CHROME, os: 'Windows 11', platform: 'Windows',
  }).brands.map((b) => b.brand + '/' + b.version);
  assert.deepEqual([...out.brands], expectedBrands);
  assert.equal(out.intlLength, 0);
  assert.equal(out.displayNamesLength, 2);
  assert.equal(out.fontArial, true);
  assert.equal(out.fontHostOnly, false);
  assert.equal(out.fontLoaded, true);
  assert.deepEqual([...out.voices], ['Microsoft David - English (United States)|en-US']);

  const hints = await vm.runInContext(
    `navigator.userAgentData.getHighEntropyValues(['platformVersion', 'model'])`, sandbox);
  assert.equal(hints.platformVersion, '15.0.0');
  assert.equal(hints.model, '');
  assert.equal('architecture' in hints, false, 'unrequested hints are not returned');
  assert.throws(
    () => vm.runInContext(`navigator.userAgentData.getHighEntropyValues('platformVersion')`, sandbox),
    /sequence/);

  const battery = await vm.runInContext(`navigator.getBattery()`, sandbox);
  assert.equal(vm.runInContext(`Object.getPrototypeOf(globalThis.__b) === BatteryManager.prototype`, Object.assign(sandbox, { __b: battery })), true);
  const devices = await vm.runInContext(`navigator.mediaDevices.enumerateDevices()`, sandbox);
  assert.ok(devices.every((d) => Object.getPrototypeOf(d) === sandbox.MediaDeviceInfo.prototype));
  const perm = await vm.runInContext(
    `navigator.permissions.query({ name: 'notifications' })`, sandbox);
  assert.equal(Object.getPrototypeOf(perm), sandbox.PermissionStatus.prototype);
  assert.equal(perm.state, 'prompt');
  const adapter = await vm.runInContext(`navigator.gpu.requestAdapter()`, sandbox);
  assert.equal(adapter.info.vendor, 'nvidia');
  assert.equal(adapter.info.architecture, 'ada');
  assert.equal(Object.getPrototypeOf(adapter.info), sandbox.GPUAdapterInfo.prototype);
  assert.ok(adapter.features.has('real-feature'), 'real adapter still works');
});

test('canvas noise: partial/full/round-trip consistent, small noised, blank and 1x1 exact', () => {
  // Execute the perturb logic through a fake 2d context.
  class FakeCtx {
    constructor(canvas) { this.canvas = canvas; }
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const src = ((y + row) * this.canvas.width + (x + col)) * 4;
          const dst = (row * w + col) * 4;
          data.set(this.canvas.pixels.subarray(src, src + 4), dst);
        }
      }
      return { data, width: w, height: h };
    }
    putImageData(imageData, x, y) {
      for (let row = 0; row < imageData.height; row++) {
        for (let col = 0; col < imageData.width; col++) {
          const src = (row * imageData.width + col) * 4;
          const dst = ((y + row) * this.canvas.width + (x + col)) * 4;
          this.canvas.pixels.set(imageData.data.subarray(src, src + 4), dst);
        }
      }
    }
  }
  function makeCanvas(w, h, fill) {
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      pixels.set(fill(i), i * 4);
    }
    return { width: w, height: h, pixels };
  }
  const sandbox = fakePage();
  sandbox.CanvasRenderingContext2D = FakeCtx;
  vm.createContext(sandbox);
  vm.runInContext(inject.buildInjectionScript(baseEnv()), sandbox);

  const canvas = makeCanvas(64, 64, (i) => [100 + (i % 50), 120, 140, 255]);
  const ctx = new FakeCtx(canvas);
  const full1 = ctx.getImageData(0, 0, 64, 64).data;
  const full2 = ctx.getImageData(0, 0, 64, 64).data;
  assert.deepEqual([...full1], [...full2], 'stable across calls');
  assert.notDeepEqual([...full1], [...canvas.pixels], 'actually noised');
  // Partial read agrees with the full read pixel-for-pixel.
  const partial = ctx.getImageData(10, 20, 16, 16).data;
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 16; col++) {
      const p = (row * 16 + col) * 4;
      const f = ((20 + row) * 64 + (10 + col)) * 4;
      assert.deepEqual([...partial.subarray(p, p + 4)], [...full1.subarray(f, f + 4)]);
    }
  }
  // Round-trip: put the noised data back, read again — unchanged.
  ctx.putImageData({ data: Uint8ClampedArray.from(full1), width: 64, height: 64 }, 0, 0);
  const roundTrip = ctx.getImageData(0, 0, 64, 64).data;
  assert.deepEqual([...roundTrip], [...full1]);
  // Small probe canvas (<16) is noised too.
  const small = makeCanvas(8, 8, () => [200, 210, 220, 255]);
  const smallCtx = new FakeCtx(small);
  assert.notDeepEqual([...smallCtx.getImageData(0, 0, 8, 8).data], [...small.pixels]);
  // Blank canvas stays blank; 1x1 stays exact.
  const blank = makeCanvas(32, 32, () => [0, 0, 0, 0]);
  assert.deepEqual([...new FakeCtx(blank).getImageData(0, 0, 32, 32).data], [...blank.pixels]);
  const one = makeCanvas(1, 1, () => [10, 20, 30, 255]);
  assert.deepEqual([...new FakeCtx(one).getImageData(0, 0, 1, 1).data], [10, 20, 30, 255]);
});

test('injection limits are stated explicitly', () => {
  const text = inject.INJECTION_LIMITS.join('\n');
  for (const topic of ['fonts', 'voices', 'webgpu', 'workers']) {
    assert.ok(text.includes(topic), topic);
  }
});

// --- 11. Geo probe -----------------------------------------------------------

test('geo probe identity is neutral and geo validation enforces ranges', () => {
  const headers = proxyCheck.geoProbeHeaders('131.0.6778.86');
  assert.ok(headers['User-Agent'].includes('Chrome/131.0.0.0'));
  assert.ok(!headers['User-Agent'].includes('Linux'));
  assert.equal(headers['Accept-Language'], 'en-US,en;q=0.9');
  const good = {
    ip: '203.0.113.7', country: 'Germany', countryCode: 'DE',
    timeZone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405,
  };
  assert.equal(proxyCheck.isCompleteGeo(good), true);
  for (const bad of [
    { ...good, latitude: 90.1 },
    { ...good, latitude: -91 },
    { ...good, longitude: 180.1 },
    { ...good, longitude: -181 },
    { ...good, latitude: 0, longitude: 0 },
    { ...good, latitude: NaN },
    { ...good, ip: '999.1.1.1' },
    { ...good, countryCode: 'DEU' },
    { ...good, timeZone: 'Mars/Olympus' },
  ]) {
    assert.equal(proxyCheck.isCompleteGeo(bad), false, JSON.stringify(bad));
  }
});

// --- 7. SOCKS forwarder deadline / buffer / close ----------------------------

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('socks forwarder: silent upstream hits the overall deadline, both sockets die', async () => {
  let upstreamSocket = null;
  const upstream = net.createServer((socket) => {
    upstreamSocket = socket;
    socket.on('error', () => {});
    socket.resume();
    // Silent: never answers the greeting.
  });
  const upstreamPort = await listen(upstream);
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstreamPort, username: 'u', password: 'p',
    handshakeTimeoutMs: 300,
  });
  try {
    const client = net.connect(forwarder.port, '127.0.0.1');
    client.on('error', () => {});
    await new Promise((resolve) => client.once('connect', resolve));
    // Greeting + CONNECT example.com:443, then wait for the deadline.
    client.write(Buffer.from([5, 1, 0]));
    await new Promise((resolve) => client.once('data', resolve));
    const domain = Buffer.from('example.com');
    client.write(Buffer.concat([
      Buffer.from([5, 1, 0, 3, domain.length]), domain, Buffer.from([0x01, 0xbb]),
    ]));
    const started = Date.now();
    await new Promise((resolve) => client.once('close', resolve));
    assert.ok(Date.now() - started < 5000, 'client closed by deadline');
    // Upstream socket must be destroyed too, not leaked.
    await new Promise((resolve) => {
      if (!upstreamSocket || upstreamSocket.destroyed) return resolve();
      const timer = setTimeout(resolve, 2000);
      upstreamSocket.once('close', () => { clearTimeout(timer); resolve(); });
    });
    assert.ok(upstreamSocket && upstreamSocket.destroyed, 'upstream socket destroyed');
  } finally {
    await forwarder.close();
    upstream.close();
    if (upstreamSocket) upstreamSocket.destroy();
  }
});

test('socks forwarder: close() during handshake destroys the upstream socket', async () => {
  let upstreamSocket = null;
  let upstreamSeen;
  const upstreamConnected = new Promise((resolve) => { upstreamSeen = resolve; });
  const upstream = net.createServer((socket) => {
    upstreamSocket = socket;
    socket.on('error', () => {});
    socket.resume();
    upstreamSeen();
  });
  const upstreamPort = await listen(upstream);
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstreamPort, username: 'u', password: 'p',
    handshakeTimeoutMs: 30000,
  });
  const client = net.connect(forwarder.port, '127.0.0.1');
  client.on('error', () => {});
  try {
    await new Promise((resolve) => client.once('connect', resolve));
    client.write(Buffer.from([5, 1, 0]));
    await new Promise((resolve) => client.once('data', resolve));
    const domain = Buffer.from('example.com');
    client.write(Buffer.concat([
      Buffer.from([5, 1, 0, 3, domain.length]), domain, Buffer.from([0x01, 0xbb]),
    ]));
    await upstreamConnected; // upstream FD exists, handshake pending
    await forwarder.close();
    await new Promise((resolve) => {
      if (upstreamSocket.destroyed) return resolve();
      const timer = setTimeout(resolve, 2000);
      upstreamSocket.once('close', () => { clearTimeout(timer); resolve(); });
    });
    assert.ok(upstreamSocket.destroyed, 'close() destroyed pending upstream');
  } finally {
    client.destroy();
    await forwarder.close();
    upstream.close();
    if (upstreamSocket) upstreamSocket.destroy();
  }
});

test('socks forwarder: handshake buffer flood is capped and connection destroyed', async () => {
  const upstream = net.createServer((socket) => socket.destroy());
  const upstreamPort = await listen(upstream);
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstreamPort, username: 'u', password: 'p',
    handshakeTimeoutMs: 10000,
  });
  try {
    const client = net.connect(forwarder.port, '127.0.0.1');
    client.on('error', () => {});
    client.resume();
    await new Promise((resolve) => client.once('connect', resolve));
    // Valid greeting header claiming many methods, then flood past the cap
    // without ever completing a request the reader can consume fully.
    client.write(Buffer.from([5, 255]));
    const flood = Buffer.alloc(MAX_HANDSHAKE_BUFFER_BYTES + 65536, 0);
    client.write(flood);
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      client.once('close', () => { clearTimeout(timer); resolve(); });
    });
    assert.ok(client.destroyed, 'flooding client destroyed');
  } finally {
    await forwarder.close();
    upstream.close();
  }
});
