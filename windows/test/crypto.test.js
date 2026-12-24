'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  deriveKey, encryptBytes, decryptBytes, encryptString, decryptString,
  isEncryptedString, sha256Hex, encryptLibraryJson, decryptLibraryJson,
} = require('../src/lib/crypto');

test('deriveKey matches an independently computed PBKDF2-HMAC-SHA256 vector', () => {
  const password = 'correct horse battery staple';
  const email = '  User@Example.COM ';
  const iterations = 4096;
  // Independent computation straight from the spec, not via the module.
  const salt = crypto.createHash('sha256')
    .update('kun-browser-sync-v2:' + 'user@example.com', 'utf8').digest();
  const expected = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const actual = deriveKey(password, email, iterations);
  assert.equal(actual.length, 32);
  assert.deepEqual(actual, expected);
  // Email normalization: case/whitespace variants derive the same key.
  assert.deepEqual(deriveKey(password, 'user@example.com', iterations), expected);
  assert.notDeepEqual(deriveKey('other', email, iterations), expected);
  assert.throws(() => deriveKey(password, email, 0), RangeError);
});

test('encryptBytes layout is iv12||ct||tag16 and decrypts with raw Node crypto', () => {
  const key = deriveKey('pw', 'a@b.c', 1000);
  const plaintext = Buffer.from('proxy-password-123', 'utf8');
  const aad = 'profile:abc:password';
  const blob = encryptBytes(key, plaintext, aad);
  assert.equal(blob.length, 12 + plaintext.length + 16);
  // Independent AES-256-GCM decryption of the wire form.
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(12, blob.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  assert.deepEqual(Buffer.concat([decipher.update(ct), decipher.final()]), plaintext);
  // Round-trip through the module; fresh IV each time.
  assert.deepEqual(decryptBytes(key, blob, aad), plaintext);
  assert.notDeepEqual(encryptBytes(key, plaintext, aad), blob);
  // Empty plaintext is allowed (iv + tag only).
  assert.deepEqual(decryptBytes(key, encryptBytes(key, Buffer.alloc(0), aad), aad), Buffer.alloc(0));
});

test('decryptBytes rejects wrong key, wrong AAD, and tampering generically', () => {
  const key = deriveKey('pw', 'a@b.c', 1000);
  const blob = encryptBytes(key, Buffer.from('secret'), 'aad-1');
  const otherKey = deriveKey('pw2', 'a@b.c', 1000);
  assert.throws(() => decryptBytes(otherKey, blob, 'aad-1'), /تعذّر فك تشفير/);
  assert.throws(() => decryptBytes(key, blob, 'aad-2'), /تعذّر فك تشفير/);
  const tampered = Buffer.from(blob);
  tampered[14] ^= 0xff;
  assert.throws(() => decryptBytes(key, tampered, 'aad-1'), /تعذّر فك تشفير/);
  assert.throws(() => decryptBytes(key, blob.subarray(0, 20), 'aad-1'), /تعذّر فك تشفير/);
});

test('string form is e2e:v2:base64 and round-trips unicode', () => {
  const key = deriveKey('pw', 'a@b.c', 1000);
  const value = 'كلمة سر 🔐 ünïcode';
  const encoded = encryptString(key, value, 'field');
  assert.ok(encoded.startsWith('e2e:v2:'));
  assert.ok(isEncryptedString(encoded));
  assert.equal(isEncryptedString(value), false);
  assert.equal(isEncryptedString(null), false);
  assert.equal(decryptString(key, encoded, 'field'), value);
  assert.throws(() => decryptString(key, value, 'field'), /تعذّر فك تشفير/);
  assert.throws(() => decryptString(key, 'e2e:v2:not!!base64', 'field'), /تعذّر فك تشفير/);
});

test('sha256Hex matches Node crypto', () => {
  const buf = Buffer.from('kun', 'utf8');
  assert.equal(sha256Hex(buf), crypto.createHash('sha256').update(buf).digest('hex'));
});

test('library envelope round-trips and is bound to the profile via AAD', () => {
  const key = deriveKey('pw', 'a@b.c', 1000);
  const json = JSON.stringify({ version: 1, profile: 'x', bookmarks: [] });
  const envelope = encryptLibraryJson('profile-1', json, key);
  assert.equal(envelope.e2e, 'v2');
  assert.equal(typeof envelope.data, 'string');
  assert.equal(decryptLibraryJson('profile-1', envelope, key), json);
  // Same envelope under another profile id must not decrypt.
  assert.throws(() => decryptLibraryJson('profile-2', envelope, key), /تعذّر فك تشفير/);
  assert.throws(() => decryptLibraryJson('profile-1', { e2e: 'v1', data: envelope.data }, key));
  assert.throws(() => decryptLibraryJson('profile-1', null, key));
});
