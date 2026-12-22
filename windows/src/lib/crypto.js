'use strict';
/**
 * End-to-end sync encryption, byte-compatible with Android SyncCrypto.kt
 * (protocol v2). Pure Node `crypto`, no Electron, no external packages.
 *
 * - Key: PBKDF2-HMAC-SHA256, 32-byte key, salt = SHA-256 of
 *   "kun-browser-sync-v2:" + trimmed/lowercased email. Default 600_000
 *   iterations, matching Android. (Password is encoded as UTF-8, same as
 *   SunJCE PBKDF2 for the passwords this app handles.)
 * - Cipher: AES-256-GCM, fresh random 12-byte IV, 16-byte tag appended.
 *   Wire form: iv(12) || ciphertext || tag(16), with caller-supplied AAD.
 * - Strings: "e2e:v2:" + base64(iv || ciphertext || tag).
 *
 * Never log keys, passwords, or plaintext handled here.
 */
const crypto = require('node:crypto');

const STRING_PREFIX = 'e2e:v2:';
const DEFAULT_ITERATIONS = 600000;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SALT_PREFIX = 'kun-browser-sync-v2:';

// Same user-facing message as Android; no detail about which check failed.
const DECRYPTION_FAILURE_MESSAGE =
  'تعذّر فك تشفير بيانات المزامنة. قد تكون كلمة المرور مختلفة أو البيانات تالفة.';

function decryptionFailure() {
  return new Error(DECRYPTION_FAILURE_MESSAGE);
}

function requireKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new TypeError('key must be a 32-byte Buffer');
  }
}

function requireAad(aad) {
  if (typeof aad !== 'string') throw new TypeError('aad must be a string');
}

/** Derives the 256-bit sync key from the account password and email. */
function deriveKey(password, email, iterations = DEFAULT_ITERATIONS) {
  if (typeof password !== 'string') throw new TypeError('password must be a string');
  if (typeof email !== 'string') throw new TypeError('email must be a string');
  if (!Number.isInteger(iterations) || iterations <= 0) {
    throw new RangeError('PBKDF2 iterations must be positive');
  }
  const salt = crypto
    .createHash('sha256')
    .update(SALT_PREFIX + email.trim().toLowerCase(), 'utf8')
    .digest();
  return crypto.pbkdf2Sync(password, salt, iterations, KEY_BYTES, 'sha256');
}

/** AES-256-GCM encrypt; returns iv || ciphertext || tag with a fresh IV. */
function encryptBytes(key, plaintext, aad) {
  requireKey(key);
  requireAad(aad);
  if (!Buffer.isBuffer(plaintext)) throw new TypeError('plaintext must be a Buffer');
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);
}

/**
 * Inverse of encryptBytes. Wrong key, mismatched AAD, or tampered/truncated
 * data all throw the same generic Error (mirrors Android behaviour).
 */
function decryptBytes(key, ivAndCiphertext, aad) {
  requireKey(key);
  requireAad(aad);
  try {
    if (!Buffer.isBuffer(ivAndCiphertext) || ivAndCiphertext.length < IV_BYTES + TAG_BYTES) {
      throw decryptionFailure();
    }
    const iv = ivAndCiphertext.subarray(0, IV_BYTES);
    const tag = ivAndCiphertext.subarray(ivAndCiphertext.length - TAG_BYTES);
    const ciphertext = ivAndCiphertext.subarray(IV_BYTES, ivAndCiphertext.length - TAG_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (err) {
    if (err && err.message === DECRYPTION_FAILURE_MESSAGE) throw err;
    throw decryptionFailure();
  }
}

/** Encrypts a string into the self-describing `e2e:v2:<base64>` form. */
function encryptString(key, value, aad) {
  if (typeof value !== 'string') throw new TypeError('value must be a string');
  return STRING_PREFIX + encryptBytes(key, Buffer.from(value, 'utf8'), aad).toString('base64');
}

/** Inverse of encryptString; rejects values without the v2 prefix. */
function decryptString(key, value, aad) {
  if (!isEncryptedString(value)) throw decryptionFailure();
  const encoded = value.slice(STRING_PREFIX.length);
  // Buffer.from(..., 'base64') silently ignores junk; validate strictly so a
  // corrupted value fails here instead of decrypting to garbage lengths.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw decryptionFailure();
  }
  return decryptBytes(key, Buffer.from(encoded, 'base64'), aad).toString('utf8');
}

/** True if value is a v2-encrypted string (vs. a legacy plaintext value). */
function isEncryptedString(value) {
  return typeof value === 'string' && value.startsWith(STRING_PREFIX);
}

function sha256Hex(buf) {
  if (!Buffer.isBuffer(buf) && typeof buf !== 'string') {
    throw new TypeError('sha256Hex expects a Buffer or string');
  }
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function requireProfileId(profileId) {
  if (typeof profileId !== 'string' || profileId.trim() === '' || profileId.length > 256) {
    throw new TypeError('profileId must be a non-blank string of at most 256 chars');
  }
}

/**
 * Encrypts an already-encoded library JSON string (see library.js
 * encodeLibrary) into the sync envelope { e2e: 'v2', data: base64 }.
 * AAD is "library:<profileId>", binding the ciphertext to one profile.
 */
function encryptLibraryJson(profileId, jsonString, key) {
  requireProfileId(profileId);
  if (typeof jsonString !== 'string') throw new TypeError('jsonString must be a string');
  const data = encryptBytes(key, Buffer.from(jsonString, 'utf8'), `library:${profileId}`);
  return { e2e: 'v2', data: data.toString('base64') };
}

/** Inverse of encryptLibraryJson; returns the library JSON string. */
function decryptLibraryJson(profileId, envelope, key) {
  requireProfileId(profileId);
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.e2e !== 'v2' ||
    typeof envelope.data !== 'string' ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.data) ||
    envelope.data.length % 4 !== 0
  ) {
    throw decryptionFailure();
  }
  return decryptBytes(key, Buffer.from(envelope.data, 'base64'), `library:${profileId}`).toString('utf8');
}

module.exports = {
  STRING_PREFIX,
  DEFAULT_ITERATIONS,
  deriveKey,
  encryptBytes,
  decryptBytes,
  encryptString,
  decryptString,
  isEncryptedString,
  sha256Hex,
  encryptLibraryJson,
  decryptLibraryJson,
};
