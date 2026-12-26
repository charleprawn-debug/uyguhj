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

/** Human label for the host OS, used in sync device names and UI text. */
function hostPlatformLabel(platform = process.platform) {
  if (platform === 'win32') return 'Windows';
  if (platform === 'linux') return 'Linux';
  if (platform === 'darwin') return 'macOS';
  return 'Desktop';
}

function linuxArchToken(arch) {
  const token = {
    x64: 'x86_64',
    arm64: 'aarch64',
    ia32: 'i686',
    arm: 'armv7l',
  }[arch || process.arch];
  return token || 'x86_64';
}

function chromeVersionToken(value) {
  const candidate = str(value, 40).trim();
  const full = /^\d+(?:\.\d+){1,3}$/.test(candidate)
    ? candidate
    : ((process.versions && process.versions.chrome) || '130.0.0.0');
  const major = full.split('.')[0];
  return major + '.0.0.0';
}

/**
 * Real Chrome UA of this Electron build on the host OS, without
 * Electron/app tokens. Used by «حماية عالية بدون عزل», which must show the
 * actual device: a Linux host reports the frozen Chrome-on-Linux form
 * ("X11; Linux x86_64" — Chrome keeps "X11" even under Wayland), never a
 * Windows UA. `options` ({ platform, arch, chromeVersion }) exists for
 * tests; production callers pass nothing and get the host values.
 */
function realDesktopUserAgent(options) {
  const opts = isObject(options) ? options : {};
  const platform = opts.platform || process.platform;
  const chrome = chromeVersionToken(opts.chromeVersion);
  let osToken;
  if (platform === 'win32') osToken = 'Windows NT 10.0; Win64; x64';
  else if (platform === 'darwin') osToken = 'Macintosh; Intel Mac OS X 10_15_7';
  else osToken = 'X11; Linux ' + linuxArchToken(opts.arch);
  return 'Mozilla/5.0 (' + osToken + ') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
    chrome + ' Safari/537.36';
}

/** Real Chrome-on-Windows UA (the isolated desktop identity), unchanged. */
function realWindowsUserAgent() {
  return realDesktopUserAgent({ platform: 'win32' });
}

/** navigator.platform of the real host, for no-isolation CDP overrides. */
function realNavigatorPlatform(options) {
  const opts = isObject(options) ? options : {};
  const platform = opts.platform || process.platform;
  if (platform === 'win32') return 'Win32';
  if (platform === 'darwin') return 'MacIntel';
  return 'Linux ' + linuxArchToken(opts.arch);
}

/**
 * The pre-rename "KUN Browser" userData folder only ever existed on
 * Windows (%APPDATA%\KUN Browser). On Linux/macOS there is no legacy
 * install to preserve, so a same-named folder under ~/.config must never
 * hijack userData away from the default privA directory.
 */
function shouldUseLegacyKunUserData(platform, legacyDataExists) {
  return platform === 'win32' && Boolean(legacyDataExists);
}

function androidUserAgent() {
  const chrome = chromeVersionToken();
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

/**
 * Races a promise against a hard deadline so no step in the profile-open
 * path (proxy probe, state download, resolveProxy, CDP, window load) can
 * hang forever. On expiry rejects with an Arabic error naming the step
 * (code 'TIMEOUT'); the underlying operation may still finish in the
 * background, so callers must treat its late result as abandoned.
 */
function withTimeout(promise, timeoutMs, message) {
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(promise);
  let timer = null;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message || 'انتهت مهلة هذه الخطوة. حاول مجددًا.');
      error.code = 'TIMEOUT';
      reject(error);
    }, ms);
    // No unref: the deadline must fire even when nothing else keeps the
    // event loop alive (CI cancelled the hung-promise test otherwise).
    // The timer is always cleared when the race settles.
  });
  return Promise.race([Promise.resolve(promise), deadline])
    .finally(() => { if (timer) clearTimeout(timer); });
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
  hostPlatformLabel,
  realDesktopUserAgent,
  realWindowsUserAgent,
  realNavigatorPlatform,
  shouldUseLegacyKunUserData,
  androidUserAgent,
  pick,
  toBuffer,
  withTimeout,
  arabicError,
};
