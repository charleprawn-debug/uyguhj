'use strict';
/**
 * Linux-host behaviour of the desktop build: real-device UA in
 * no-isolation mode, safeStorage keyring/basic_text handling, sync device
 * naming, download paths, and the Windows-only legacy userData rule.
 * Windows behaviour must stay byte-identical where it already worked.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  hostPlatformLabel,
  realDesktopUserAgent,
  realWindowsUserAgent,
  realNavigatorPlatform,
  shouldUseLegacyKunUserData,
} = require('../src/main/util');
const { Store } = require('../src/main/store');
const { deviceName, downloadPathFromUri, normalizeLibrary } = require('../src/main/sync');
const sessionPolicy = require('../src/main/sessionPolicy');
const { encodeLibrary, decodeLibrary, defaultLibrary } = require('../src/lib/library');

const CHROME = '130.0.6723.92';

test('realDesktopUserAgent follows the host OS (no-isolation shows the real device)', () => {
  assert.equal(
    realDesktopUserAgent({ platform: 'linux', arch: 'x64', chromeVersion: CHROME }),
    `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
  );
  assert.match(
    realDesktopUserAgent({ platform: 'linux', arch: 'arm64', chromeVersion: CHROME }),
    /\(X11; Linux aarch64\)/,
  );
  // Windows output is unchanged from the pre-Linux build.
  assert.equal(
    realDesktopUserAgent({ platform: 'win32', chromeVersion: CHROME }),
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
  );
  assert.match(realWindowsUserAgent(), /\(Windows NT 10\.0; Win64; x64\)/);
  // A malformed chrome version can never break out of the UA token.
  assert.doesNotMatch(
    realDesktopUserAgent({ platform: 'linux', chromeVersion: '130; evil' }),
    /evil/,
  );
});

test('realNavigatorPlatform matches the host OS', () => {
  assert.equal(realNavigatorPlatform({ platform: 'linux', arch: 'x64' }), 'Linux x86_64');
  assert.equal(realNavigatorPlatform({ platform: 'win32' }), 'Win32');
  assert.equal(hostPlatformLabel('linux'), 'Linux');
  assert.equal(hostPlatformLabel('win32'), 'Windows');
});

test('effectiveUserAgent: no-isolation is the real host, isolation keeps Windows identity', () => {
  const linux = { platform: 'linux', arch: 'x64', chromeVersion: CHROME };
  const noIso = { highProtectionNoIsolation: true, windowsFingerprint: { userAgent: 'preset-ua' } };
  assert.match(sessionPolicy.effectiveUserAgent(noIso, true, '', linux), /X11; Linux x86_64/);
  assert.equal(sessionPolicy.effectiveNavigatorPlatform(noIso, true, linux), 'Linux x86_64');

  const iso = { highProtectionNoIsolation: false, windowsFingerprint: { userAgent: 'preset-ua' } };
  assert.equal(sessionPolicy.effectiveUserAgent(iso, true, '', linux), 'preset-ua');
  assert.equal(sessionPolicy.effectiveNavigatorPlatform(iso, true, linux), 'Win32');
  // Isolation without a fingerprint still falls back to a Windows UA, so it
  // stays coherent with the Win32 platform override on a Linux host.
  assert.match(sessionPolicy.effectiveUserAgent({ highProtectionNoIsolation: false }, true, '', linux),
    /Windows NT 10\.0/);
  // Mobile mode is untouched.
  assert.equal(sessionPolicy.effectiveNavigatorPlatform(noIso, false, linux), 'Linux armv8l');
});

function fakeSafeStorage(backend, available = true) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from('enc:' + text, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').slice('enc:'.length),
  };
}

function tempStore(safeStorage, platform) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'priva-store-'));
  return { dir, store: new Store(dir, safeStorage, { platform }).load() };
}

test('safeStorage basic_text on Linux: secrets are never persisted', () => {
  const { dir, store } = tempStore(fakeSafeStorage('basic_text'), 'linux');
  assert.equal(store.encryptionAvailable, false);
  assert.match(store.secretsWarning, /keyring/);
  assert.match(store.secretsWarning, /gnome-libsecret\/kwallet/);
  assert.match(store.secretsWarning, /تسجيل الدخول عند كل تشغيل/);
  store.setSecrets({ email: 'a@example.com', accessToken: 'secret-token' });
  assert.equal(store.secretsPersisted, false);
  assert.equal(fs.existsSync(path.join(dir, 'secrets.bin')), false);
  assert.match(store.secretsWarning, /keyring/);
});

test('safeStorage with a real Linux keyring persists and reloads secrets', () => {
  for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
    const { dir, store } = tempStore(fakeSafeStorage(backend), 'linux');
    assert.equal(store.encryptionAvailable, true, backend);
    assert.equal(store.secretsWarning, '', backend);
    store.setSecrets({ email: 'a@example.com', accessToken: 'tok' });
    assert.equal(store.secretsPersisted, true, backend);
    const reloaded = new Store(dir, fakeSafeStorage(backend), { platform: 'linux' }).load();
    assert.equal(reloaded.secrets.accessToken, 'tok', backend);
    assert.equal(reloaded.secretsPersisted, true, backend);
  }
});

test('safeStorage on Windows (no backend API) is unchanged', () => {
  const windowsStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from('enc:' + text, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').slice('enc:'.length),
  };
  const { store } = tempStore(windowsStorage, 'win32');
  assert.equal(store.encryptionAvailable, true);
  store.setSecrets({ email: 'a@example.com', accessToken: 'tok' });
  assert.equal(store.secretsPersisted, true);
  // Unavailable encryption on Windows keeps the original warning wording.
  const { store: noCrypto } = tempStore(fakeSafeStorage('', false), 'win32');
  assert.equal(noCrypto.encryptionAvailable, false);
  assert.match(noCrypto.secretsWarning, /safeStorage/);
  assert.doesNotMatch(noCrypto.secretsWarning, /keyring/);
});

test('deviceName carries the real host OS', () => {
  assert.equal(deviceName('linux', 'zorin-pc'), 'zorin-pc (Linux)');
  assert.equal(deviceName('win32', 'DESKTOP-1'), 'DESKTOP-1 (Windows)');
  assert.equal(deviceName('linux', ''), 'Linux');
  assert.equal(deviceName('win32', ''), 'Windows');
});

test('downloadPathFromUri accepts Linux and Windows paths, rejects Android forms', () => {
  assert.equal(
    downloadPathFromUri('/home/user/Downloads/privA/profile/file.pdf'),
    '/home/user/Downloads/privA/profile/file.pdf',
  );
  assert.equal(downloadPathFromUri('/mnt/data/file.zip'), '/mnt/data/file.zip');
  assert.equal(downloadPathFromUri('C:\\Users\\x\\Downloads\\file.pdf'),
    'C:\\Users\\x\\Downloads\\file.pdf');
  assert.equal(downloadPathFromUri('\\\\server\\share\\file.pdf'), '\\\\server\\share\\file.pdf');
  assert.equal(downloadPathFromUri('file:///home/user/file%20name.pdf'), '/home/user/file name.pdf');
  assert.equal(downloadPathFromUri('file:///C:/Users/x/file.pdf'), 'C:/Users/x/file.pdf');
  assert.equal(downloadPathFromUri('content://media/external/file/1'), '');
  assert.equal(downloadPathFromUri('/storage/emulated/0/Download/file.pdf'), '');
  assert.equal(downloadPathFromUri('/data/user/0/app/files/file.pdf'), '');
  assert.equal(downloadPathFromUri('https://example.com/file.pdf'), '');
  assert.equal(downloadPathFromUri('relative/file.pdf'), '');
});

test('normalizeLibrary gives Linux download records an openable path', () => {
  const lib = normalizeLibrary({
    downloads: [
      { name: 'a.pdf', uri: '/home/user/Downloads/privA/p/a.pdf', sourceUrl: 'https://x.example/a.pdf', sizeBytes: 10, time: 1 },
      { name: 'b.pdf', uri: 'C:\\Users\\x\\Downloads\\b.pdf', sourceUrl: '', sizeBytes: 10, time: 2 },
      { name: 'c.pdf', uri: 'content://media/external/file/1', sourceUrl: '', sizeBytes: 10, time: 3 },
    ],
  });
  assert.equal(lib.downloads[0].path, '/home/user/Downloads/privA/p/a.pdf');
  assert.equal(lib.downloads[1].path, 'C:\\Users\\x\\Downloads\\b.pdf');
  assert.equal(lib.downloads[2].path, '');
});

test('library codec round-trips a Linux download path', () => {
  const lib = {
    ...defaultLibrary(),
    downloads: [{
      name: 'file.pdf',
      uri: '/home/user/Downloads/privA/profile/file.pdf',
      sourceUrl: 'https://example.com/file.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1234,
      time: 400,
    }],
  };
  const decoded = decodeLibrary('profile-1', encodeLibrary('profile-1', lib));
  assert.deepEqual(decoded.downloads, lib.downloads);
});

test('legacy KUN userData is Windows-only', () => {
  assert.equal(shouldUseLegacyKunUserData('win32', true), true);
  assert.equal(shouldUseLegacyKunUserData('win32', false), false);
  assert.equal(shouldUseLegacyKunUserData('linux', true), false);
  assert.equal(shouldUseLegacyKunUserData('darwin', true), false);
});
