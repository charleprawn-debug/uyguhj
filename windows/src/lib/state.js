'use strict';
/**
 * Profile state archive ("windows-state-v1"): gzip-compressed JSON with an
 * in-band manifest, carrying cookies, the encoded library JSON, and an
 * optional localStorage snapshot { origin: { key: value } }.
 *
 * IndexedDB is deliberately NOT included here: it cannot be captured or
 * restored faithfully from plain JSON (binary values, versioning, indexes).
 * The main process must handle IndexedDB separately (e.g. by syncing the
 * session partition directory) if it is ever needed.
 *
 * unpackState treats the buffer as untrusted: size caps before and after
 * decompression (zip-bomb guard via maxOutputLength), strict manifest and
 * cookie/storage shape checks, and rejection of prototype-polluting keys
 * (__proto__/constructor/prototype) anywhere in the payload.
 */
const zlib = require('node:zlib');

const FORMAT = 'windows-state-v1';
const VERSION = 1;
const MAX_COOKIES = 5000;
const MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024; // 32 MB before compression
const MAX_COMPRESSED_BYTES = 40 * 1024 * 1024;
const MAX_LIBRARY_JSON_BYTES = 12000000;
const MAX_STORAGE_ORIGINS = 1000;
const MAX_STORAGE_KEYS_PER_ORIGIN = 10000;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertNoDangerousKeys(value, path) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoDangerousKeys(item, `${path}[${i}]`));
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) throw new Error(`dangerous key at ${path}: ${key}`);
      assertNoDangerousKeys(value[key], `${path}.${key}`);
    }
  }
}

const COOKIE_FIELDS = {
  name: 'string', value: 'string', domain: 'string', path: 'string',
  secure: 'boolean', httpOnly: 'boolean', session: 'boolean', hostOnly: 'boolean',
  expirationDate: 'number', sameSite: 'string',
};
const SAME_SITE_VALUES = ['unspecified', 'no_restriction', 'lax', 'strict'];

function validateCookie(cookie, index) {
  const where = `cookies[${index}]`;
  if (!isPlainObject(cookie)) throw new Error(`${where} must be an object`);
  for (const key of Object.keys(cookie)) {
    if (!(key in COOKIE_FIELDS)) throw new Error(`${where} has unknown field: ${key}`);
    if (typeof cookie[key] !== COOKIE_FIELDS[key]) throw new Error(`${where}.${key} must be a ${COOKIE_FIELDS[key]}`);
  }
  if (typeof cookie.name !== 'string' || cookie.name === '' || cookie.name.length > 1024) {
    throw new Error(`${where}.name is invalid`);
  }
  if (typeof cookie.value !== 'string' || cookie.value.length > 8192) {
    throw new Error(`${where}.value is invalid`);
  }
  if (typeof cookie.domain !== 'string' || cookie.domain === '' || cookie.domain.length > 1024 ||
      /[\s/@]/.test(cookie.domain)) {
    throw new Error(`${where}.domain is invalid`);
  }
  if (cookie.path !== undefined && !cookie.path.startsWith('/')) {
    throw new Error(`${where}.path must start with /`);
  }
  if (cookie.expirationDate !== undefined &&
      (!Number.isFinite(cookie.expirationDate) || cookie.expirationDate < 0)) {
    throw new Error(`${where}.expirationDate is invalid`);
  }
  if (cookie.sameSite !== undefined && !SAME_SITE_VALUES.includes(cookie.sameSite)) {
    throw new Error(`${where}.sameSite is invalid`);
  }
}

function validateCookies(cookies) {
  if (!Array.isArray(cookies)) throw new Error('cookies must be an array');
  if (cookies.length > MAX_COOKIES) throw new Error(`too many cookies (max ${MAX_COOKIES})`);
  cookies.forEach(validateCookie);
}

function validateLibraryJson(libraryJson) {
  if (typeof libraryJson !== 'string') throw new Error('libraryJson must be a string');
  if (Buffer.byteLength(libraryJson, 'utf8') > MAX_LIBRARY_JSON_BYTES) {
    throw new Error('libraryJson is too large');
  }
}

function validateStorage(storage) {
  if (storage === undefined || storage === null) return { localStorage: {} };
  if (!isPlainObject(storage)) throw new Error('storage must be an object');
  const local = storage.localStorage === undefined ? {} : storage.localStorage;
  if (!isPlainObject(local)) throw new Error('storage.localStorage must be an object');
  for (const key of Object.keys(storage)) {
    if (key !== 'localStorage') throw new Error(`storage has unknown field: ${key}`);
  }
  const origins = Object.keys(local);
  if (origins.length > MAX_STORAGE_ORIGINS) throw new Error('too many storage origins');
  for (const origin of origins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`storage origin is not a URL: ${origin}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`storage origin must be http(s): ${origin}`);
    }
    if (parsed.origin !== origin) throw new Error(`storage origin is not canonical: ${origin}`);
    const entries = local[origin];
    if (!isPlainObject(entries)) throw new Error(`storage.localStorage[${origin}] must be an object`);
    const keys = Object.keys(entries);
    if (keys.length > MAX_STORAGE_KEYS_PER_ORIGIN) throw new Error('too many storage keys for one origin');
    for (const key of keys) {
      if (typeof entries[key] !== 'string') {
        throw new Error(`storage value for ${origin} key ${key} must be a string`);
      }
    }
  }
  return { localStorage: local };
}

/**
 * Packs { cookies, libraryJson, storage? } into a gzip Buffer.
 * Throws on shape/limit violations; total uncompressed JSON <= 32 MB.
 */
function packState({ cookies = [], libraryJson = '', storage } = {}) {
  validateCookies(cookies);
  validateLibraryJson(libraryJson);
  const normalizedStorage = validateStorage(storage);
  const payload = {
    manifest: {
      format: FORMAT,
      version: VERSION,
      cookieCount: cookies.length,
      hasStorage: Object.keys(normalizedStorage.localStorage).length > 0,
    },
    cookies,
    libraryJson,
    storage: normalizedStorage,
  };
  assertNoDangerousKeys(payload, 'state');
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  if (json.length > MAX_UNCOMPRESSED_BYTES) {
    throw new Error('state is too large before compression (max 32 MB)');
  }
  return zlib.gzipSync(json, { level: 6, mtime: 0 });
}

/**
 * Inverse of packState. Any structural problem throws; nothing partial is
 * returned. Returns { cookies, libraryJson, storage }.
 */
function unpackState(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('state buffer must be a Buffer');
  if (buffer.length === 0 || buffer.length > MAX_COMPRESSED_BYTES) {
    throw new Error('state buffer size is out of bounds');
  }
  let json;
  try {
    json = zlib.gunzipSync(buffer, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
  } catch {
    throw new Error('state archive is corrupt or too large when decompressed');
  }
  let payload;
  try {
    payload = JSON.parse(json.toString('utf8'));
  } catch {
    throw new Error('state archive does not contain valid JSON');
  }
  if (!isPlainObject(payload)) throw new Error('state payload must be an object');
  assertNoDangerousKeys(payload, 'state');

  const manifest = payload.manifest;
  if (!isPlainObject(manifest) || manifest.format !== FORMAT || manifest.version !== VERSION) {
    throw new Error('unsupported state format');
  }
  for (const key of Object.keys(payload)) {
    if (!['manifest', 'cookies', 'libraryJson', 'storage'].includes(key)) {
      throw new Error(`state payload has unknown field: ${key}`);
    }
  }
  validateCookies(payload.cookies);
  if (manifest.cookieCount !== undefined && manifest.cookieCount !== payload.cookies.length) {
    throw new Error('state manifest cookie count mismatch');
  }
  validateLibraryJson(payload.libraryJson);
  const storage = validateStorage(payload.storage);
  return { cookies: payload.cookies, libraryJson: payload.libraryJson, storage };
}

module.exports = {
  FORMAT,
  VERSION,
  MAX_COOKIES,
  MAX_UNCOMPRESSED_BYTES,
  packState,
  unpackState,
};
