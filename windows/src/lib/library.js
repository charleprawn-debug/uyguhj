'use strict';
/**
 * Browser library codec, byte-shape compatible with Android
 * BrowserLibraryCodec (version 1) and BrowserPolicy (profileKey,
 * webAddress, sanitizeFileName). The same encoded JSON must decode on both
 * platforms, so limits, field names, filtering, and ordering mirror the
 * Kotlin implementation; the only extension is download URIs, which on
 * desktop may also be Windows drive-letter paths, UNC paths, Linux
 * absolute paths (/home/…), or file:// URLs (Android only ever writes
 * content:// or absolute POSIX paths, and its decoder drops the Windows
 * forms rather than opening them).
 */
const crypto = require('node:crypto');
const { domainToASCII } = require('node:url');

const LIMITS = Object.freeze({
  bookmarks: 500,
  history: 500,
  tabs: 24,
  downloads: 200,
  maxEncodedBytes: 12000000,
});
const THEMES = ['system', 'dark', 'light'];
const ENGINES = ['google', 'duckduckgo', 'brave'];

function defaultLibrary() {
  return {
    bookmarks: [],
    history: [],
    tabs: [],
    selectedTab: 0,
    theme: 'system',
    searchEngine: 'google',
    restoreTabs: true,
    rememberHistory: true,
    downloads: [],
    desktopMode: false,
  };
}

/** BrowserPolicy.profileKey: SHA-256 hex of the raw profile id. */
function profileKey(profileId) {
  if (typeof profileId !== 'string' || profileId.trim() === '' || profileId.length > 256) {
    throw new TypeError('Invalid profile ID');
  }
  return crypto.createHash('sha256').update(profileId, 'utf8').digest('hex');
}

// --- BrowserPolicy.webAddress port -----------------------------------------
// Implemented manually (not via WHATWG URL) to match java.net.URI behaviour:
// no forced trailing slash, host case preserved, underscores in hosts
// rejected, IDN converted to punycode without touching query escaping.

const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HOST_PORT_PATTERN = /^[^/\s:]+:\d+(?:\/.*)?$/;

function isIsoControl(ch) {
  const code = ch.codePointAt(0);
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

function searchUrl(value, engine) {
  const base =
    engine === 'duckduckgo'
      ? 'https://duckduckgo.com/?q='
      : engine === 'brave'
        ? 'https://search.brave.com/search?q='
        : 'https://www.google.com/search?q=';
  // java.net.URLEncoder: keeps [A-Za-z0-9.-_*], space -> '+' -> '%20' here.
  const encoded = encodeURIComponent(value).replace(/[!~'()]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
  return base + encoded;
}

/**
 * Address-bar input -> navigable http(s) URL or search URL, or null when the
 * input is not navigable (javascript:, file:, intent:, credentials in the
 * authority, control characters, ...). Mirrors BrowserPolicy.webAddress.
 */
function webAddress(raw, searchEngine = 'google') {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value === '' || [...value].some(isIsoControl)) return null;
  const lower = value.toLowerCase();
  if (SCHEME_PATTERN.test(value) && !lower.startsWith('http:') && !lower.startsWith('https:')) {
    // host:port is an address, but javascript:, file:, intent:, etc. are not.
    if (!HOST_PORT_PATTERN.test(value)) return null;
  }
  let candidate;
  if (lower.startsWith('https://')) candidate = `https://${value.slice(8)}`;
  else if (lower.startsWith('http://')) candidate = `http://${value.slice(7)}`;
  else if (value.startsWith('//')) candidate = `https:${value}`;
  else if (/\s/.test(value)) return searchUrl(value, searchEngine);
  else {
    const head = value.split('/')[0];
    if (head.includes('.') || head.includes(':') || head === 'localhost') {
      candidate = `https://${value}`;
    } else {
      return searchUrl(value, searchEngine);
    }
  }
  return normalizeCandidate(candidate);
}

function normalizeCandidate(candidate) {
  // java.net.URI rejects whitespace and these characters anywhere in the URI.
  if (/[\s<>"{}|\\^`]/.test(candidate)) return null;
  const match = /^(https?):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(candidate);
  if (!match) return null;
  const [, scheme, authority, path, query = '', fragment = ''] = match;
  if (authority === '' || authority.includes('@')) return null;

  let host;
  let portPart = '';
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close === -1) return null;
    host = authority.slice(0, close + 1);
    const rest = authority.slice(close + 1);
    if (rest !== '' && !/^:\d*$/.test(rest)) return null;
    portPart = rest;
    // Minimal IPv6 literal sanity: hex digits, colons, dots inside brackets.
    if (!/^\[[0-9A-Fa-f:.]+\]$/.test(host) || !host.includes(':')) return null;
  } else {
    const colon = authority.lastIndexOf(':');
    if (colon !== -1) {
      host = authority.slice(0, colon);
      const portText = authority.slice(colon + 1);
      if (portText !== '' && !/^\d+$/.test(portText)) return null;
      portPart = `:${portText}`;
    } else {
      host = authority;
    }
    if (host === '') return null;
    if (/[^\x00-\x7F]/.test(host)) {
      // IDN: convert to punycode; domainToASCII returns '' for invalid input.
      const ascii = domainToASCII(host);
      if (!ascii) return null;
      host = ascii;
    } else if (!/^[A-Za-z0-9.-]+$/.test(host)) {
      // java.net.URI yields a null host for underscores etc. -> rejected.
      return null;
    }
    if (host.startsWith('.') || host.startsWith('-') || host.includes('..')) return null;
  }

  if (portPart.length > 1) {
    const port = Number(portPart.slice(1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  return `${scheme}://${host}${portPart}${path}${query}${fragment}`;
}

/** BrowserLibrary.safePage: only canonical http(s) pages are ever stored. */
function safePage(url) {
  return (
    typeof url === 'string' &&
    url.length <= 8192 &&
    (url.startsWith('https://') || url.startsWith('http://')) &&
    webAddress(url) === url
  );
}

/** BrowserPolicy.sanitizeFileName, mirrored exactly. */
function sanitizeFileName(raw) {
  const text = typeof raw === 'string' ? raw : '';
  const base = text.split('/').pop().split('\\').pop();
  const cleaned = [...base]
    .filter((ch) => !isIsoControl(ch) && !'<>:\"/\\|?*'.includes(ch))
    .join('')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  if (cleaned === '') return 'download';
  if (cleaned.length <= 120) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extensionLength = cleaned.length - dot;
  if (dot > 0 && extensionLength >= 2 && extensionLength <= 11) {
    return cleaned.slice(0, 120 - extensionLength) + cleaned.slice(dot);
  }
  return cleaned.slice(0, 120);
}

// --- Codec ------------------------------------------------------------------

function asArray(value) {
  return Array.isArray(value) ? value : [];
}
function asString(value) {
  return typeof value === 'string' ? value : '';
}
function asNonNegativeInt(value) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
  return Math.max(0, n);
}

/** Per-origin zoom levels (desktop): bounded, http(s) origins only. */
function sanitizeZoomByOrigin(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [origin, level] of Object.entries(value).slice(0, 200)) {
    if (!/^https?:\/\/[^/\s@]+$/.test(origin)) continue;
    const n = Number(level);
    if (!Number.isFinite(n) || n === 0) continue;
    out[origin] = Math.max(-3, Math.min(5, Math.round(n * 2) / 2));
  }
  return out;
}

/**
 * Encodes a library to the version-1 JSON string. Like the Kotlin codec,
 * oversized bookmark/history lists are an error (not silently truncated),
 * while tabs/downloads are capped.
 */
function encodeLibrary(profileId, lib) {
  const state = { ...defaultLibrary(), ...(lib || {}) };
  if (asArray(state.bookmarks).length > LIMITS.bookmarks) throw new Error('Bookmark limit exceeded');
  if (asArray(state.history).length > LIMITS.history) throw new Error('History limit exceeded');
  const pages = (items) =>
    asArray(items).map((item) => ({
      url: asString(item && item.url),
      title: asString(item && item.title),
      time: asNonNegativeInt(item && item.time),
    }));
  const root = {
    version: 1,
    profile: profileKey(profileId),
    bookmarks: pages(state.bookmarks).slice(0, LIMITS.bookmarks),
    history: pages(state.history).slice(0, LIMITS.history),
    // Codec v1 is a fixed-field Android-compatible format: desktop-only
    // extras (pinned tabs, per-origin zoom) are local preferences kept in
    // the local library object by normalizeLibrary and deliberately never
    // encoded here, so sync can neither break Android nor lose them.
    tabs: asArray(state.tabs)
      .slice(0, LIMITS.tabs)
      .map((tab) => ({ url: asString(tab && tab.url), title: asString(tab && tab.title) })),
    downloads: asArray(state.downloads)
      .slice(0, LIMITS.downloads)
      .map((d) => ({
        name: asString(d && d.name),
        uri: asString(d && d.uri),
        sourceUrl: asString(d && d.sourceUrl),
        mimeType: asString(d && d.mimeType),
        sizeBytes: asNonNegativeInt(d && d.sizeBytes),
        time: asNonNegativeInt(d && d.time),
      })),
    desktopMode: state.desktopMode === true,
    selectedTab: Number.isInteger(state.selectedTab) ? state.selectedTab : 0,
    theme: asString(state.theme) || 'system',
    searchEngine: asString(state.searchEngine) || 'google',
    restoreTabs: state.restoreTabs !== false,
    rememberHistory: state.rememberHistory !== false,
  };
  const encoded = JSON.stringify(root);
  if (Buffer.byteLength(encoded, 'utf8') > LIMITS.maxEncodedBytes) {
    throw new Error('Saved browser data is too large');
  }
  return encoded;
}

function isSafeDownloadUri(uri) {
  if (typeof uri !== 'string' || uri.length < 1 || uri.length > 4096) return false;
  if ([...uri].some(isIsoControl)) return false;
  if (uri.startsWith('content://') || uri.startsWith('/')) return true; // Android forms
  if (/^[A-Za-z]:[\\/]/.test(uri)) return true; // Windows drive path C:\... or C:/...
  if (uri.startsWith('\\\\')) return true; // UNC \\server\share\...
  if (/^file:\/\//i.test(uri)) {
    // file:///C:/..., file:///home/..., file://host/share — but never a
    // bare "file:" with a script-ish or empty remainder.
    const rest = uri.slice('file://'.length);
    return rest.length > 0 && !/\s/.test(uri);
  }
  return false;
}

/**
 * Decodes a version-1 library JSON string. Throws on version/profile
 * mismatch or oversized input; unsafe rows are filtered, never restored.
 */
function decodeLibrary(profileId, raw) {
  if (typeof raw !== 'string' || raw.length > LIMITS.maxEncodedBytes) {
    throw new Error('Saved browser data is too large');
  }
  let root;
  try {
    root = JSON.parse(raw);
  } catch {
    throw new Error('Saved browser data is not valid JSON');
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('Saved browser data is not an object');
  }
  if (root.version !== 1) throw new Error('Unsupported saved browser data version');
  if (root.profile !== profileKey(profileId)) throw new Error('Profile data mismatch');

  const pages = (name, limit) => {
    const seen = new Set();
    return asArray(root[name])
      .slice(0, limit)
      .flatMap((row) => {
        if (!row || typeof row !== 'object') return [];
        const url = asString(row.url);
        if (!safePage(url) || seen.has(url)) return [];
        seen.add(url);
        return [{ url, title: asString(row.title).slice(0, 300), time: asNonNegativeInt(row.time) }];
      })
      .sort((a, b) => b.time - a.time);
  };

  const tabs = asArray(root.tabs)
    .slice(0, LIMITS.tabs)
    .flatMap((row) => {
      if (!row || typeof row !== 'object') return [];
      const url = asString(row.url);
      // Unknown/private records are never restored, even from edited state.
      if (row.private === true || !(safePage(url) || url === 'about:blank')) return [];
      const entry = { url, title: asString(row.title).slice(0, 300) };
      if (row.pinned === true) entry.pinned = true;
      return [entry];
    });

  const seenUris = new Set();
  const downloads = asArray(root.downloads)
    .slice(0, LIMITS.downloads)
    .flatMap((row) => {
      if (!row || typeof row !== 'object') return [];
      const uri = asString(row.uri);
      if (!isSafeDownloadUri(uri) || seenUris.has(uri)) return [];
      seenUris.add(uri);
      const sourceUrl = asString(row.sourceUrl);
      return [{
        name: sanitizeFileName(asString(row.name)),
        uri,
        sourceUrl: safePage(sourceUrl) ? sourceUrl : '',
        mimeType: asString(row.mimeType).slice(0, 120),
        sizeBytes: asNonNegativeInt(row.sizeBytes),
        time: asNonNegativeInt(row.time),
      }];
    });

  const selectedRaw = Number.isInteger(root.selectedTab) ? root.selectedTab : 0;
  return {
    bookmarks: pages('bookmarks', LIMITS.bookmarks),
    history: pages('history', LIMITS.history),
    tabs,
    selectedTab: Math.min(Math.max(selectedRaw, 0), Math.max(tabs.length - 1, 0)),
    theme: THEMES.includes(root.theme) ? root.theme : 'system',
    searchEngine: ENGINES.includes(root.searchEngine) ? root.searchEngine : 'google',
    restoreTabs: root.restoreTabs !== false,
    rememberHistory: root.rememberHistory !== false,
    downloads,
    desktopMode: root.desktopMode === true,
    zoomByOrigin: sanitizeZoomByOrigin(root.zoomByOrigin),
  };
}

module.exports = {
  LIMITS,
  defaultLibrary,
  encodeLibrary,
  decodeLibrary,
  profileKey,
  webAddress,
  sanitizeFileName,
  safePage,
  sanitizeZoomByOrigin,
};
