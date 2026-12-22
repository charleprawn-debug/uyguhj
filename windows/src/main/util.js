'use strict';
const crypto = require('node:crypto');

const SEARCH_ENGINES = {
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  brave: { label: 'Brave', url: 'https://search.brave.com/search?q=' },
};

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function str(value, max = 2000) {
  if (value === null || value === undefined) return '';
  return String(value).slice(0, max);
}

function cleanId(value) {
  const id = str(value, 128).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) {
    throw new Error('معرّف غير صالح.');
  }
  return id;
}

function newId() {
  return crypto.randomUUID();
}

function emailHash(email) {
  return crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');
}

function isSafeWebUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

/** Turns address-bar text into a URL. Bare hosts get https://, anything else is a search. */
function webAddress(input, searchEngine) {
  const text = str(input, 4096).trim();
  if (!text) return 'about:blank';
  if (text === 'about:blank') return text;
  if (/^(https?|about):/i.test(text)) {
    return isSafeWebUrl(text) || text.toLowerCase() === 'about:blank' ? text : searchUrl(text, searchEngine);
  }
  const looksLikeHost = !/\s/.test(text) &&
    (/^(localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#].*)?$/i.test(text) ||
      /^[^\s.]+\.[^\s.]{2,}(?::\d+)?(?:[/?#].*)?$/.test(text));
  if (looksLikeHost) return 'https://' + text;
  return searchUrl(text, searchEngine);
}

function searchUrl(query, searchEngine) {
  const engine = SEARCH_ENGINES[searchEngine] || SEARCH_ENGINES.google;
  return engine.url + encodeURIComponent(str(query, 2048));
}

function originOf(url) {
  try {
    return new URL(String(url)).origin;
  } catch (_) {
    return '';
  }
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname;
  } catch (_) {
    return '';
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

/** Real Chrome-on-Windows UA of this Electron build, without Electron/app tokens. */
function realWindowsUserAgent() {
  const chrome = (process.versions && process.versions.chrome) || '130.0.0.0';
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
    chrome + ' Safari/537.36';
}

function androidUserAgent() {
  const chrome = (process.versions && process.versions.chrome) || '130.0.0.0';
  return 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
    chrome + ' Mobile Safari/537.36';
}

function pick(obj, names, fallback) {
  if (!isObject(obj)) return fallback;
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null && obj[name] !== '') return obj[name];
  }
  return fallback;
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') return Buffer.from(value, 'base64');
  throw new Error('بيانات ثنائية غير صالحة.');
}

function arabicError(error, fallback) {
  const message = error && error.message ? String(error.message) : '';
  // Library/Node errors are often English; surface them only when they look
  // user-facing (Arabic), otherwise use the Arabic fallback so the UI never
  // shows raw stack-ish text. The original stays in the main-process log.
  if (/[\u0600-\u06FF]/.test(message)) return message;
  return fallback || 'حدث خطأ غير متوقع. حاول مجددًا.';
}

module.exports = {
  SEARCH_ENGINES,
  isObject,
  str,
  cleanId,
  newId,
  emailHash,
  isSafeWebUrl,
  webAddress,
  searchUrl,
  originOf,
  hostOf,
  formatBytes,
  realWindowsUserAgent,
  androidUserAgent,
  pick,
  toBuffer,
  arabicError,
};
