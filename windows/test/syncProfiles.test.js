'use strict';
/**
 * Regression tests for sync/profile/store hardening:
 * concurrent edits during account sync, pending-delete tombstones,
 * undecryptable-library upload block, cookie replace import, explicit
 * data clear propagation, editor validation, credential handling,
 * logout secret deletion and wire fields.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../src/main/store');
const { SyncService, normalizeLibrary, MAX_LIBRARY_ENVELOPE_BYTES } = require('../src/main/sync');
const { ProfileService, normalizeHostInput } = require('../src/main/profiles');

const EMAIL = 'user@example.com';
// Outside Electron there is no process.versions.chrome; fingerprint
// generation requires one (in the app it is the real Chromium version).
try { Object.defineProperty(process.versions, 'chrome', { value: '130.0.6723.91' }); } catch (_) {}

function fakeSafeStorage(backend = 'gnome_libsecret') {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from('enc:' + text, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').slice('enc:'.length),
  };
}

function makeEnv(apiOverrides = {}, accountProxies = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'priva-sync-'));
  const store = new Store(dir, fakeSafeStorage(), { platform: 'linux' }).load();
  store.setSecrets({
    email: EMAIL,
    accessToken: 'tok',
    refreshToken: 'ref',
    syncKeyB64: Buffer.alloc(32, 7).toString('base64'),
    proxyCreds: {},
  });
  const calls = { upserts: [], deletes: [], statePuts: [] };
  const api = {
    listBrowserProfiles: async () => ({ profiles: [], deletedIds: [] }),
    upsertBrowserProfile: async (id, body) => {
      calls.upserts.push({ id, body });
      return { ...body, id, updatedAt: new Date().toISOString() };
    },
    deleteBrowserProfile: async (id) => { calls.deletes.push(id); return { id, deleted: true }; },
    getProfileState: async () => null,
    putProfileState: async (id, body) => {
      calls.statePuts.push({ id, body });
      return { revision: 1, checksumSha256: body.checksumSha256 };
    },
    ...apiOverrides,
  };
  const sync = new SyncService({ store, api, getEmail: () => EMAIL });
  const profiles = new ProfileService({
    store,
    sync,
    getEmail: () => EMAIL,
    getAccountProxies: () => accountProxies,
    probeProxy: async () => ({
      country: 'Germany', countryCode: 'DE', city: 'Berlin',
      timeZone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405, ip: '203.0.113.9',
    }),
  });
  return { dir, store, api, sync, profiles, calls };
}

function makeProfile(overrides = {}) {
  return {
    id: 'p1', name: 'Work', groupName: '', notes: '', tags: [],
    proxyId: 'manual', protocol: 'socks5', host: 'proxy.example.com', port: 1080,
    username: 'user', password: 'secret',
    languageMode: 'auto', language: '', timeZoneMode: 'auto', timeZone: '',
    locationMode: 'auto', latitude: '', longitude: '',
    detectedCountry: '', detectedCity: '', detectedCountryCode: '', detectedLocale: '',
    detectedTimeZone: '', detectedLatitude: '', detectedLongitude: '', detectedIp: '',
    fingerprint: null, syncVersion: 1, stateRevision: 0, updatedAt: 1000,
    ...overrides,
  };
}

function cloudRow(sync, profile, library, updatedAtMs) {
  const body = sync.profileToWire(profile, library);
  return { ...body, id: profile.id, updatedAt: new Date(updatedAtMs).toISOString() };
}

test('syncAccount preserves create/edit/delete made while it runs', async () => {
  const env = makeEnv();
  const a = makeProfile({ id: 'a', name: 'A' });
  const b = makeProfile({ id: 'b', name: 'B' });
  env.store.setProfiles(EMAIL, [a, b]);
  const rows = [cloudRow(env.sync, a, null, 500), cloudRow(env.sync, b, null, 500)];
  let mutated = false;
  env.api.listBrowserProfiles = async () => {
    if (!mutated) {
      mutated = true;
      // Delete A (remote delete succeeds), create C, edit B — all while the
      // sync snapshot (rows above) is already stale.
      await env.profiles.remove('a');
      const current = env.store.getProfiles(EMAIL);
      current.push(makeProfile({ id: 'c', name: 'C', updatedAt: Date.now() }));
      const editedB = current.find((p) => p.id === 'b');
      editedB.name = 'B edited during sync';
      editedB.updatedAt = Date.now();
      env.store.setProfiles(EMAIL, current);
    }
    return { profiles: rows, deletedIds: [] };
  };
  const result = await env.sync.syncAccount();
  const ids = result.profiles.map((p) => p.id).sort();
  assert.deepEqual(ids, ['b', 'c'], 'deleted A must not resurrect, created C must survive');
  assert.equal(result.profiles.find((p) => p.id === 'b').name, 'B edited during sync');
  assert.ok(!env.calls.upserts.some((u) => u.id === 'a'), 'A must not be re-uploaded');
});

test('deferred library upload cannot resurrect a pending-delete profile', async () => {
  const env = makeEnv({
    deleteBrowserProfile: async () => { throw new Error('offline'); },
  });
  env.store.setProfiles(EMAIL, [makeProfile()]);
  const removed = await env.profiles.remove('p1');
  assert.equal(removed.pendingDelete, true);
  assert.equal(env.store.isPendingDelete(EMAIL, 'p1'), true);
  await assert.rejects(
    () => env.sync.uploadProfile(makeProfile(), normalizeLibrary(null)),
    /محذوف محليًا/,
  );
  assert.equal(env.store.getProfiles(EMAIL).length, 0);
  // Next sync retries the delete; once it succeeds the tombstone clears.
  env.api.deleteBrowserProfile = async (id) => { env.calls.deletes.push(id); return {}; };
  env.api.listBrowserProfiles = async () => ({ profiles: [], deletedIds: ['p1'] });
  await env.sync.syncAccount();
  assert.equal(env.store.isPendingDelete(EMAIL, 'p1'), false);
  assert.equal(env.store.getProfiles(EMAIL).length, 0);
});

test('undecryptable cloud library blocks any library upload until explicit resolution', async () => {
  const env = makeEnv();
  const profile = makeProfile();
  env.store.setProfiles(EMAIL, [profile]);
  env.store.setLibrary(EMAIL, 'p1', { ...normalizeLibrary(null), updatedAt: 100 });
  const row = cloudRow(env.sync, profile, null, 2000);
  row.library = { e2e: 'v2', data: Buffer.from('not-decryptable').toString('base64') };
  env.api.listBrowserProfiles = async () => ({ profiles: [row], deletedIds: [] });
  const result = await env.sync.syncAccount();
  assert.ok(result.errors.some((e) => e.includes('فك تشفير مكتبة')));
  assert.equal(env.store.syncMeta(EMAIL, 'p1').libraryDecryptBlocked, true);
  assert.ok(env.calls.upserts.every((u) => u.body.library === undefined),
    'sync must not upload a library over the undecryptable cloud copy');
  await assert.rejects(
    () => env.sync.uploadProfile(profile, normalizeLibrary(null)),
    /أوقفنا أي رفع فوقها/,
  );
  // Explicit resolution overwrites and clears the block.
  await env.sync.uploadProfile(profile, normalizeLibrary(null), { forceLibraryOverwrite: true });
  assert.equal(env.store.syncMeta(EMAIL, 'p1').libraryDecryptBlocked, false);
});

test('cookie state import replaces instead of merging (logout propagates)', async () => {
  const env = makeEnv();
  const profile = makeProfile();
  env.store.setProfiles(EMAIL, [profile]);
  // Upload a state with one cookie from "another device".
  const sourceCookies = [{
    name: 'session', value: 'new', domain: '.example.com', path: '/',
    secure: true, httpOnly: true, session: false, hostOnly: false,
    expirationDate: 1893456000, sameSite: 'lax',
  }];
  let uploadedBody = null;
  env.api.putProfileState = async (id, body) => { uploadedBody = body; return { revision: 5 }; };
  const sourceSes = { cookies: { get: async () => sourceCookies } };
  await env.sync.uploadState(profile, sourceSes, normalizeLibrary(null), { force: true });
  env.store.saveSyncMeta(EMAIL, 'p1', { windowsRevision: 1 });
  env.api.getProfileState = async () => ({
    revision: 5, format: 'windows-state-v2-e2e',
    payloadBase64: uploadedBody.payloadBase64,
    checksumSha256: uploadedBody.checksumSha256,
  });
  const jar = new Map([
    ['stale@example.com', { name: 'stale', domain: 'example.com', path: '/', secure: true }],
    ['session@example.com', { name: 'session', domain: 'example.com', path: '/', secure: true }],
  ]);
  const ses = {
    cookies: {
      get: async () => Array.from(jar.values()),
      remove: async (url, name) => { jar.delete(name + '@' + new URL(url).hostname); },
      set: async (details) => {
        jar.set(details.name + '@' + new URL(details.url).hostname, details);
      },
    },
  };
  const result = await env.sync.downloadStateIfNewer(profile, ses);
  assert.equal(result.downloaded, true);
  assert.deepEqual(Array.from(jar.keys()), ['session@example.com'],
    'stale cookie must be removed by the replace import');
});

test('explicit data clear is not rebounded from the cloud library', async () => {
  const env = makeEnv();
  const profile = makeProfile();
  env.store.setProfiles(EMAIL, [profile]);
  const cloudLibrary = {
    ...normalizeLibrary(null),
    bookmarks: [{ url: 'https://example.com/', title: 'x', time: 1 }],
    updatedAt: 500,
  };
  const row = cloudRow(env.sync, profile, cloudLibrary, 2000);
  env.api.listBrowserProfiles = async () => ({ profiles: [row], deletedIds: [] });
  // The clear write main performs: fresh empty library, updatedAt 0.
  env.store.setLibrary(EMAIL, 'p1', normalizeLibrary(null));
  assert.equal(env.store.syncMeta(EMAIL, 'p1').pendingDataClear, true);
  await env.sync.syncAccount();
  const local = env.store.getLibrary(EMAIL, 'p1');
  assert.equal(local.bookmarks.length, 0, 'cloud library must not rebound over the clear');
  const upload = env.calls.upserts.find((u) => u.id === 'p1' && u.body.library);
  assert.ok(upload, 'empty library must be uploaded explicitly');
  assert.equal(env.store.syncMeta(EMAIL, 'p1').pendingDataClear, false);
});

test('logout deletes secrets.bin even in basic_text; data.json is 0600', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'priva-store-'));
  const store = new Store(dir, fakeSafeStorage('gnome_libsecret'), { platform: 'linux' }).load();
  store.setSecrets({ email: EMAIL, accessToken: 'tok', proxyCreds: {} });
  store.setProfiles(EMAIL, [makeProfile()]);
  assert.equal(fs.existsSync(path.join(dir, 'secrets.bin')), true);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, 'data.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dir, 'secrets.bin')).mode & 0o777, 0o600);
  }
  // Simulate keyring disappearing (basic_text) before logout.
  store.safeStorage = fakeSafeStorage('basic_text');
  assert.equal(store.encryptionAvailable, false);
  store.clearSession();
  assert.equal(fs.existsSync(path.join(dir, 'secrets.bin')), false);
  // Account switch in basic_text also removes a stale file.
  fs.writeFileSync(path.join(dir, 'secrets.bin'), 'stale');
  store.secrets = null;
  store.setSecrets({ email: 'other@example.com', accessToken: 'x', proxyCreds: {} });
  assert.equal(fs.existsSync(path.join(dir, 'secrets.bin')), false);
});

test('editor validation: empty coords, bad language/host, long password, legal hosts', async () => {
  const env = makeEnv();
  const base = {
    name: 'X', proxyId: 'manual', protocol: 'socks5',
    host: 'proxy.example.com', port: 1080, username: 'u', password: 'p',
  };
  await assert.rejects(
    () => env.profiles.save({ ...base, locationMode: 'custom', latitude: '', longitude: '' }),
    /إحداثيات|خطي عرض/,
  );
  await assert.rejects(
    () => env.profiles.save({ ...base, languageMode: 'custom', language: 'not a language!!' }),
    /رمز اللغة غير صالح/,
  );
  await assert.rejects(
    () => env.profiles.save({ ...base, host: 'https://bad host/' }),
    /مضيف البروكسي غير صالح/,
  );
  await assert.rejects(
    () => env.profiles.save({ ...base, password: 'p'.repeat(1025) }),
    /أطول من الحد المسموح.*لم تُقصّ/,
  );
  await assert.rejects(
    () => env.profiles.save({ ...base, host: 'my_proxy.example.com' }),
    /شرطة سفلية/,
  );
  assert.equal(normalizeHostInput('Proxy.Example.COM.'), 'proxy.example.com');
  assert.equal(normalizeHostInput('münchen.de'), 'xn--mnchen-3ya.de');
  assert.equal(normalizeHostInput('[2001:db8::1]'), '2001:db8::1');
  const saved = await env.profiles.save({ ...base, host: 'Proxy.Example.COM.' });
  assert.equal(saved.profile.host, 'proxy.example.com');
});

test('password clear, no silent carry to a new host, detected geo reset', async () => {
  const env = makeEnv();
  const created = await env.profiles.save({
    name: 'X', proxyId: 'manual', protocol: 'socks5', host: 'a.example.com',
    port: 1080, username: 'u', password: 'secret',
    detected: {
      country: 'Germany', countryCode: 'DE', city: 'Berlin',
      timeZone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405, ip: '203.0.113.9',
    },
  });
  const id = created.profile.id;
  assert.equal(created.profile.detectedCity, 'Berlin');
  // Changing host with a blank password must not carry the stored password.
  await assert.rejects(
    () => env.profiles.save({
      id, name: 'X', proxyId: 'manual', protocol: 'socks5', host: 'b.example.com',
      port: 1080, password: '',
    }),
    /لن تُرسل إلى المضيف الجديد بصمت/,
  );
  // Explicit clear + new host: password gone, detected geo cleared.
  const moved = await env.profiles.save({
    id, name: 'X', proxyId: 'manual', protocol: 'socks5', host: 'b.example.com',
    port: 1080, password: '', clearPassword: true,
  });
  assert.equal(moved.profile.hasPassword, false);
  assert.equal(moved.profile.detectedCity, '');
  assert.equal(moved.profile.detectedIp, '');
  assert.equal(moved.profile.detectedCountry, '');
});

test('account proxy unavailable is not silently substituted; preset change needs regenerate', async () => {
  const env = makeEnv({}, [{ id: 'acc-1', protocol: 'socks5', host: 'h.example.com', port: 1080, username: '', password: '', status: 'active' }]);
  await assert.rejects(
    () => env.profiles.save({ name: 'X', proxyId: 'missing-acc' }),
    /غير متاح الآن؛ لن يُستبدل/,
  );
  const created = await env.profiles.save({
    name: 'X', proxyId: 'manual', protocol: 'socks5', host: 'a.example.com', port: 1080,
  });
  await assert.rejects(
    () => env.profiles.save({
      id: created.profile.id, name: 'X', proxyId: 'manual', protocol: 'socks5',
      host: 'a.example.com', port: 1080, windowsPresetId: 'some-preset', presetChanged: true,
    }),
    /preset/,
  );
});

test('wire carries detectedCity/detectedIp; renderer profile has no username/seed', async () => {
  const env = makeEnv();
  const profile = makeProfile({ detectedCity: 'Berlin', detectedIp: '203.0.113.9' });
  const wire = env.sync.profileToWire(profile, null);
  assert.equal(wire.detectedCity, 'Berlin');
  assert.equal(wire.detectedIp, '203.0.113.9');
  env.store.setProfiles(EMAIL, [profile]);
  const pub = env.profiles.publicProfile(env.store.getProfiles(EMAIL)[0]);
  assert.equal('username' in pub, false);
  assert.equal('seedPreview' in pub, false);
  assert.equal('password' in pub, false);
  assert.equal(pub.hasUsername, true);
  assert.equal(pub.hasPassword, true);
});

test('oversized library is fitted to the envelope cap instead of failing forever', () => {
  const env = makeEnv();
  const big = {
    ...normalizeLibrary(null),
    history: Array.from({ length: 500 }, (_, i) => ({
      url: 'https://example.com/' + 'x'.repeat(4000) + i, title: 't'.repeat(300), time: i,
    })),
    bookmarks: [{ url: 'https://keep.example/', title: 'keep', time: 1 }],
  };
  const envelope = env.sync.libraryEnvelope('p1', big);
  assert.ok(Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= MAX_LIBRARY_ENVELOPE_BYTES);
  const decoded = env.sync.decodeLibraryEnvelope('p1', envelope);
  assert.equal(decoded.bookmarks.length, 1, 'bookmarks survive history trimming');
});
