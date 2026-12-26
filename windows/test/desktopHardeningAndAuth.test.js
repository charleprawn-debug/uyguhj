'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const fingerprint = require('../src/lib/fingerprint');
const inject = require('../src/lib/inject');
const sessionPolicy = require('../src/main/sessionPolicy');
const { ApiClient, DESKTOP_CLIENT_PLATFORM, DESKTOP_APP_VERSION_CODE } = require('../src/main/api');

const CHROME = '134.0.6998.165';
const seed = fingerprint.seedFromProfileId('google-signin-profile');
const windowsFp = fingerprint.generateWindowsFingerprint({
  seed, presetId: 'win11-rtx4060-1440p', chromeVersion: CHROME,
});

function makeEnv(overrides = {}) {
  return {
    seed,
    windows: windowsFp,
    windowsFingerprint: windowsFp,
    androidFingerprint: fingerprint.generateAndroidFingerprint({ seed, presetId: 'pixel-8' }),
    chromeVersion: CHROME,
    languages: ['en-US'],
    timeZone: 'America/New_York',
    locationMode: 'off',
    networkType: 'wifi',
    webrtcMode: 'proxy',
    highProtectionNoIsolation: false,
    protocol: 'direct',
    proxyId: 'direct',
    ...overrides,
  };
}

test('Google Sign-In compatibility: window.chrome, PDF plugins, and synchronous iframe realm patching', () => {
  function makeRealm(platformLabel) {
    class FakeNav {
      get language() { return 'en-US'; }
      get languages() { return ['en-US']; }
      get platform() { return platformLabel; }
      get userAgent() { return 'Mozilla/5.0 Electron/45.0'; }
      get appVersion() { return '5.0 Electron/45.0'; }
      get vendor() { return ''; }
      get hardwareConcurrency() { return 4; }
      get deviceMemory() { return 4; }
      get maxTouchPoints() { return 0; }
      get webdriver() { return true; }
      get productSub() { return '20030107'; }
      get userAgentData() { return undefined; }
      get plugins() { return { length: 0 }; }
      get mimeTypes() { return { length: 0 }; }
      get pdfViewerEnabled() { return false; }
    }
    class FakeScreen {
      get width() { return 1280; }
      get height() { return 720; }
      get availWidth() { return 1280; }
      get availHeight() { return 680; }
      get availLeft() { return 0; }
      get availTop() { return 0; }
      get colorDepth() { return 24; }
      get pixelDepth() { return 24; }
    }
    const realm = {
      navigator: new FakeNav(),
      screen: new FakeScreen(),
      Date,
      Intl,
      console,
    };
    realm.globalThis = realm;
    return realm;
  }

  const childRealm = makeRealm('Linux x86_64');
  const mainRealm = makeRealm('Linux x86_64');
  class FakeIFrame {
    get contentWindow() { return childRealm; }
    get contentDocument() { return { defaultView: childRealm }; }
  }
  mainRealm.HTMLIFrameElement = FakeIFrame;
  mainRealm.iframe = new FakeIFrame();
  vm.createContext(mainRealm);

  const script = inject.buildInjectionScript(makeEnv());
  vm.runInContext(script, mainRealm);

  const res = vm.runInContext(`({
    hasChromeApp: Boolean(chrome && chrome.app && typeof chrome.app.getIsInstalled === 'function'),
    hasChromeCsi: typeof chrome.csi === 'function' && typeof chrome.csi().startE === 'number',
    hasChromeLoadTimes: typeof chrome.loadTimes === 'function' && chrome.loadTimes().connectionInfo === 'h2',
    hasChromeRuntime: Boolean(chrome && chrome.runtime && chrome.runtime.PlatformOs),
    pluginCount: navigator.plugins.length,
    firstPlugin: navigator.plugins[0] && navigator.plugins[0].name,
    pdfViewerEnabled: navigator.pdfViewerEnabled,
    mainPlatform: navigator.platform,
    iframePlatform: iframe.contentWindow.navigator.platform,
    iframeUa: iframe.contentWindow.navigator.userAgent,
    iframeHasChrome: Boolean(iframe.contentWindow.chrome && iframe.contentWindow.chrome.app),
    iframeWebdriver: iframe.contentWindow.navigator.webdriver,
  })`, mainRealm);

  assert.equal(res.hasChromeApp, true);
  assert.equal(res.hasChromeCsi, true);
  assert.equal(res.hasChromeLoadTimes, true);
  assert.equal(res.hasChromeRuntime, true);
  assert.equal(res.pluginCount, 5);
  assert.equal(res.firstPlugin, 'PDF Viewer');
  assert.equal(res.pdfViewerEnabled, true);
  assert.equal(res.mainPlatform, 'Win32');
  assert.equal(res.iframePlatform, 'Win32');
  assert.ok(res.iframeUa.includes('Chrome/134.0.0.0'));
  assert.equal(res.iframeHasChrome, true);
  assert.equal(res.iframeWebdriver, false);
});

test('buildRequestHeaders enforces coherent Sec-CH-UA* and strips Electron/privA tokens', () => {
  const env = makeEnv();
  const out = sessionPolicy.buildRequestHeaders({
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) privA/0.7.0 Electron/45.8.2 Chrome/134.0.6998.165 Safari/537.36',
    'Sec-CH-UA': '"Electron";v="45", "Chromium";v="134"',
    'Sec-CH-UA-Platform': '"Linux"',
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Full-Version-List': '"Electron";v="45.8.2"',
  }, env);

  assert.ok(!/Electron|privA/i.test(out['User-Agent']), out['User-Agent']);
  assert.ok(out['User-Agent'].includes('Windows NT 10.0; Win64; x64'));
  assert.ok(out['User-Agent'].includes('Chrome/134.0.0.0'));
  assert.equal(out['Sec-CH-UA-Platform'], '"Windows"');
  assert.equal(out['Sec-CH-UA-Mobile'], '?0');
  assert.ok(out['Sec-CH-UA'].includes('"Google Chrome";v="134"'));
  assert.ok(!/Electron/i.test(out['Sec-CH-UA']));
  assert.ok(out['Sec-CH-UA-Full-Version-List'].includes('"Google Chrome";v="134.0.6998.165"'));
  assert.equal(out['Accept-Language'], 'en-US,en;q=0.9');
});

test('ApiClient sends desktop version headers and triggers onUpdateRequired on HTTP 426', async () => {
  const origFetch = global.fetch;
  const seenHeaders = [];
  let triggeredUpdate = null;
  global.fetch = async (url, init) => {
    seenHeaders.push({ url, headers: init.headers });
    if (String(url).includes('/app/desktop-browser/version')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            data: {
              platform: 'desktop-browser',
              minVersionCode: 9,
              updateUrl: 'https://priva.example.com/download',
              message: 'يرجى تحديث نسخة اللابتوب.',
              updateRequired: true,
            },
          });
        },
      };
    }
    return {
      ok: false,
      status: 426,
      async text() {
        return JSON.stringify({
          error: {
            code: 'APP_UPDATE_REQUIRED',
            message: 'النسخة قديمة جدًا.',
            minVersionCode: 9,
            currentVersionCode: 7,
            updateUrl: 'https://priva.example.com/download',
          },
        });
      },
    };
  };
  try {
    const client = new ApiClient({
      baseUrl: 'https://api.example.test/api/v1',
      onUpdateRequired: (info) => { triggeredUpdate = info; },
    });
    const status = await client.checkDesktopVersion(DESKTOP_APP_VERSION_CODE);
    assert.equal(status.required, true);
    assert.equal(status.minVersionCode, 9);
    assert.equal(status.updateUrl, 'https://priva.example.com/download');

    await assert.rejects(
      client.listBrowserProfiles(),
      (err) => err.status === 426 && err.code === 'APP_UPDATE_REQUIRED',
    );
    assert.ok(triggeredUpdate && triggeredUpdate.required === true);
    assert.equal(triggeredUpdate.minVersionCode, 9);
    assert.equal(seenHeaders[0].headers['X-Client-Platform'], DESKTOP_CLIENT_PLATFORM);
    assert.equal(seenHeaders[0].headers['X-App-Version-Code'], String(DESKTOP_APP_VERSION_CODE));
  } finally {
    global.fetch = origFetch;
  }
});

test('prepare-icon generates valid Windows ICO and build-hardened produces obfuscated dist-app', () => {
  const icoPath = path.join(__dirname, '..', 'build', 'icon.ico');
  assert.ok(fs.existsSync(icoPath), 'build/icon.ico exists');
  const ico = fs.readFileSync(icoPath);
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1); // ICO type
  assert.equal(ico.readUInt16LE(4), 1); // 1 image

  const distMain = path.join(__dirname, '..', 'dist-app', 'main', 'main.js');
  assert.ok(fs.existsSync(distMain), 'dist-app/main/main.js exists');
  const content = fs.readFileSync(distMain, 'utf8');
  assert.ok(!content.includes('Anti-detect Chromium engine flags'), 'comments stripped in hardened build');
});
