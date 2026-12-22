'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { packState, unpackState, FORMAT } = require('../src/lib/state');
const { encodeLibrary, defaultLibrary } = require('../src/lib/library');

const cookies = [
  {
    name: 'session', value: 'abc123', domain: '.example.com', path: '/',
    secure: true, httpOnly: true, session: false, hostOnly: false,
    expirationDate: 1893456000, sameSite: 'lax',
  },
  { name: 'pref', value: 'dark', domain: 'example.com', path: '/', secure: false, httpOnly: false, session: true },
];
const libraryJson = encodeLibrary('profile-1', defaultLibrary());
const storage = {
  localStorage: {
    'https://example.com': { theme: 'dark', token: 'xyz' },
    'http://localhost:3000': { a: '1' },
  },
};

test('pack/unpack round-trips cookies, library, and storage', () => {
  const packed = packState({ cookies, libraryJson, storage });
  assert.ok(Buffer.isBuffer(packed));
  assert.equal(packed[0], 0x1f); // gzip magic
  assert.equal(packed[1], 0x8b);
  const manifest = JSON.parse(zlib.gunzipSync(packed).toString('utf8')).manifest;
  assert.equal(manifest.format, FORMAT);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.cookieCount, 2);
  const unpacked = unpackState(packed);
  assert.deepEqual(unpacked.cookies, cookies);
  assert.equal(unpacked.libraryJson, libraryJson);
  assert.deepEqual(unpacked.storage, storage);
  // Storage optional.
  const bare = unpackState(packState({ cookies: [], libraryJson: '' }));
  assert.deepEqual(bare.cookies, []);
  assert.deepEqual(bare.storage, { localStorage: {} });
});

test('unpackState rejects tampered, truncated, and foreign archives', () => {
  const packed = packState({ cookies, libraryJson, storage });
  const tampered = Buffer.from(packed);
  tampered[tampered.length - 10] ^= 0xff;
  assert.throws(() => unpackState(tampered));
  assert.throws(() => unpackState(packed.subarray(0, 20)));
  assert.throws(() => unpackState(Buffer.from('not gzip')));
  assert.throws(() => unpackState('a string'));
  // Valid gzip, wrong format.
  const foreign = zlib.gzipSync(Buffer.from(JSON.stringify({
    manifest: { format: 'other', version: 1 }, cookies: [], libraryJson: '', storage: {},
  })));
  assert.throws(() => unpackState(foreign), /unsupported state format/);
  // Manifest cookie count lying about the payload.
  const lying = zlib.gzipSync(Buffer.from(JSON.stringify({
    manifest: { format: FORMAT, version: 1, cookieCount: 99 },
    cookies: [], libraryJson: '', storage: { localStorage: {} },
  })));
  assert.throws(() => unpackState(lying), /cookie count/);
});

test('unpackState rejects dangerous keys and bad cookie shapes', () => {
  const withProto = zlib.gzipSync(Buffer.from(
    '{"manifest":{"format":"windows-state-v1","version":1},"cookies":[],"libraryJson":"",' +
    '"storage":{"localStorage":{"https://example.com":{"__proto__":"polluted"}}}}'));
  assert.throws(() => unpackState(withProto), /dangerous key/);
  assert.equal({}.polluted, undefined);

  const badCookies = [
    [{ name: '', value: 'v', domain: 'example.com' }],
    [{ name: 'n', value: 'v', domain: 'bad domain' }],
    [{ name: 'n', value: 'v', domain: 'example.com', path: 'relative' }],
    [{ name: 'n', value: 'v', domain: 'example.com', secure: 'yes' }],
    [{ name: 'n', value: 'v', domain: 'example.com', evil: true }],
    [{ name: 'n', value: 'v', domain: 'example.com', sameSite: 'sometimes' }],
  ];
  for (const bad of badCookies) {
    assert.throws(() => packState({ cookies: bad, libraryJson: '' }), undefined, JSON.stringify(bad));
    const packedBad = zlib.gzipSync(Buffer.from(JSON.stringify({
      manifest: { format: FORMAT, version: 1 }, cookies: bad, libraryJson: '',
      storage: { localStorage: {} },
    })));
    assert.throws(() => unpackState(packedBad));
  }
});

test('packState enforces cookie count and size limits', () => {
  const cookie = { name: 'n', value: 'v', domain: 'example.com', path: '/' };
  assert.throws(() => packState({ cookies: Array(5001).fill(cookie), libraryJson: '' }), /too many cookies/);
  assert.doesNotThrow(() => packState({ cookies: Array(5000).fill(cookie), libraryJson: '' }));
  // Storage pushing the uncompressed payload past 32 MB.
  const huge = { localStorage: { 'https://example.com': { blob: 'x'.repeat(33 * 1024 * 1024) } } };
  assert.throws(() => packState({ cookies: [], libraryJson: '', storage: huge }), /too large/);
  // Zip bomb: small compressed, huge decompressed.
  const bomb = zlib.gzipSync(Buffer.alloc(40 * 1024 * 1024, 0x61));
  assert.ok(bomb.length < 1024 * 1024);
  assert.throws(() => unpackState(bomb));
});

test('storage validation rejects bad origins and non-string values', () => {
  assert.throws(() => packState({
    cookies: [], libraryJson: '',
    storage: { localStorage: { 'javascript:alert(1)': { a: 'b' } } },
  }));
  assert.throws(() => packState({
    cookies: [], libraryJson: '',
    storage: { localStorage: { 'https://example.com/path': { a: 'b' } } },
  }), /canonical/);
  assert.throws(() => packState({
    cookies: [], libraryJson: '',
    storage: { localStorage: { 'https://example.com': { a: 42 } } },
  }), /must be a string/);
  assert.throws(() => packState({
    cookies: [], libraryJson: '', storage: { indexedDB: {} },
  }), /unknown field/);
});
