'use strict';
/**
 * Electron/Chromium proxy configuration and fail-closed verification.
 *
 * proxyRules grammar (Electron session docs, mirroring Chromium):
 *   proxyRules    = schemeProxies[";" schemeProxies]
 *   schemeProxies = [<urlScheme>"="]proxyURIList
 *   proxyURL      = [<proxyScheme>"://"]<proxyHost>[":"<proxyPort>]
 * The key before "=" is a *URL* scheme (http/https/ftp/...), NOT a proxy
 * scheme. `socks5=host:port` therefore registers a proxy for the unknown
 * "socks5:" URL scheme and is silently ignored for http/https URLs, which
 * then go DIRECT — the exact leak this module exists to prevent. (`socks=`
 * is also wrong for us: Chromium reads it as SOCKS4 for all other URLs.)
 * A single rule without a URL-scheme key applies to every URL, so we emit
 * the general form for both protocols:
 *   http   -> `http://host:port`   (CONNECT tunnel for https URLs)
 *   socks5 -> `socks5://host:port`
 *
 * `protocol` alone decides direct vs. proxied. `proxyId` only records where
 * the proxy came from ('direct' | 'manual' | account proxy id). The two must
 * agree: proxyId 'direct' with a proxied protocol, or a manual/account
 * proxyId with protocol 'direct', is contradictory stored state (half of
 * the app would read it as direct, half as proxied, and the environment —
 * language/timezone/location/WebRTC — would be built for the wrong exit).
 * Such a profile is rejected with a clear error at load/normalization and
 * at every launch gate, never silently reinterpreted either way. Anything
 * unusable is a thrown error, never a silent fallback: fail-closed.
 *
 * Credentials are deliberately NOT embedded in the rules (Chromium has no
 * safe credential form there); the main process answers the 'login' event
 * for HTTP proxy auth instead. Chromium does not support SOCKS5
 * username/password auth at all, so authenticated SOCKS5 profiles point
 * Chromium at a per-session local forwarder (lib/socksForwarder,
 * 127.0.0.1:<ephemeral>, no-auth on loopback) which performs RFC 1929
 * auth to the upstream; resolveProxy is then verified against the
 * forwarder address and the upstream by a real CONNECT through it.
 */
const net = require('node:net');

const PROTOCOLS = ['direct', 'http', 'socks5'];
const MAX_HOST_LENGTH = 253;
// URL probed through session.resolveProxy() before any real request, in
// both the pre-launch check and profile-session setup.
const RESOLVE_PROXY_URL = 'https://ipwho.is/';

function invalidProxyError(message) {
  const error = new TypeError(message);
  error.code = 'INVALID_PROXY_PROFILE';
  return error;
}

function str(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function isValidProxyHost(host) {
  if (typeof host !== 'string' || host === '' || host.length > MAX_HOST_LENGTH) return false;
  if (/[\s/@\\]/.test(host) || host.includes('://')) return false;
  if (net.isIP(host)) return true;
  // Hostname labels; single label allowed (proxy on LAN by name).
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return false;
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  return host.split('.').every((label) => label !== '' && !label.startsWith('-') && !label.endsWith('-'));
}

function parsePort(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
  const text = str(value).trim();
  return /^\d+$/.test(text) ? Number.parseInt(text, 10) : NaN;
}

/**
 * Canonical { protocol, host, port } for a profile, or a thrown Arabic
 * error. A missing/unknown protocol is invalid — never guessed as direct
 * (that guess is a leak) and never guessed as socks5.
 */
/**
 * Throws when proxyId and protocol disagree about direct vs. proxied.
 * A missing/empty proxyId carries no claim and is accepted (transport-only
 * objects like the SOCKS forwarder's effective profile); a present one must
 * match the protocol exactly.
 */
function assertProxyIdProtocolConsistent(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return;
  const proxyId = str(profile.proxyId).trim();
  if (proxyId === '') return;
  const protocol = str(profile.protocol).trim().toLowerCase();
  if (!PROTOCOLS.includes(protocol)) return; // protocol validation reports it
  const idSaysDirect = proxyId === 'direct';
  const protocolSaysDirect = protocol === 'direct';
  if (idSaysDirect !== protocolSaysDirect) {
    const error = invalidProxyError(
      'بيانات بروكسي هذا الملف متناقضة (proxyId لا يطابق البروتوكول)؛ ' +
      'أعد اختيار البروكسي أو الاتصال المباشر صراحةً ثم احفظ الملف. لن يُفتح الملف حتى يُصلَح التناقض.');
    error.code = 'PROXY_ID_PROTOCOL_MISMATCH';
    throw error;
  }
}

/** True only for an explicitly direct, self-consistent profile. */
function isDirectProfile(profile) {
  return normalizeProxyProfile(profile).protocol === 'direct';
}

function normalizeProxyProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw invalidProxyError('بيانات بروكسي الملف غير صالحة؛ لن يتم الاتصال مباشرة بدلًا من البروكسي.');
  }
  const protocol = str(profile.protocol).trim().toLowerCase();
  if (!PROTOCOLS.includes(protocol)) {
    throw invalidProxyError('بروتوكول البروكسي غير صالح؛ اختر HTTP أو SOCKS5 أو الاتصال المباشر صراحةً.');
  }
  assertProxyIdProtocolConsistent(profile);
  const host = str(profile.host).trim();
  const port = parsePort(profile.port);
  if (protocol === 'direct') {
    // A direct profile may keep a stale host/port for later re-enabling.
    return { protocol, host, port: Number.isInteger(port) ? port : 0 };
  }
  if (!isValidProxyHost(host)) {
    throw invalidProxyError('مضيف البروكسي غير صالح؛ أدخل عنوانًا صحيحًا دون مخطط (://) أو مسار.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw invalidProxyError('منفذ البروكسي غير صالح؛ أدخل منفذًا بين 1 و65535.');
  }
  return { protocol, host, port };
}

/** Like normalizeProxyProfile, but a direct profile is an error here. */
function requireProxyProfile(profile) {
  const proxy = normalizeProxyProfile(profile);
  if (proxy.protocol === 'direct') {
    throw invalidProxyError('اختر بروكسيًا أولًا؛ الاتصال المباشر لا يُفحص ولا يُتحقق منه كبروكسي.');
  }
  return proxy;
}

function proxyAuthority(proxy) {
  const host = net.isIPv6(proxy.host) ? `[${proxy.host}]` : proxy.host;
  return `${host}:${proxy.port}`;
}

/**
 * Electron session.setProxy() rules for a profile, or null for direct.
 * proxyBypassRules '<-loopback>' removes Chromium's implicit loopback
 * bypass — fail-closed, matching Android's failover_direct=false.
 */
function proxyRulesForSession(profile) {
  const proxy = normalizeProxyProfile(profile);
  if (proxy.protocol === 'direct') return null;
  return {
    proxyRules: `${proxy.protocol}://${proxyAuthority(proxy)}`,
    proxyBypassRules: '<-loopback>',
  };
}

/**
 * Full Electron proxy config. Only protocol 'direct' yields mode 'direct';
 * an invalid proxied profile throws instead of falling back to any
 * alternative (direct or otherwise).
 */
function electronProxyConfig(profile) {
  const rules = proxyRulesForSession(profile);
  if (rules === null) return { mode: 'direct' };
  return { mode: 'fixed_servers', proxyRules: rules.proxyRules, proxyBypassRules: rules.proxyBypassRules };
}

// --- resolveProxy verification ------------------------------------------------

/** Canonical host for comparison: lowercase, no trailing dot, canonical IP. */
function canonicalHost(host) {
  let value = str(host).trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (value.endsWith('.')) value = value.slice(0, -1);
  if (net.isIP(value)) {
    try {
      // URL parsing canonicalizes IPv6 (and rejects nothing net.isIP took).
      const parsed = new URL(net.isIPv6(value) ? `http://[${value}]/` : `http://${value}/`);
      return parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch (_) {
      return value;
    }
  }
  return value;
}

/**
 * Parses a Chromium session.resolveProxy() result ("DIRECT",
 * "PROXY host:port", "HTTPS host:port", "SOCKS5 host:port", possibly a
 * ";"-separated fallback list). Returns { type, host, port } for a single
 * proxy entry, { type: 'DIRECT' } for direct, or null for anything empty,
 * malformed, or a fallback list — a list that could fall through to
 * DIRECT (or anywhere else) is never accepted as verified.
 */
function parseResolvedProxy(value) {
  if (typeof value !== 'string') return null;
  const entries = value.split(';').map((entry) => entry.trim()).filter((entry) => entry !== '');
  if (entries.length !== 1) return null;
  const entry = entries[0];
  if (/^direct$/i.test(entry)) return { type: 'DIRECT', host: '', port: 0 };
  const match = /^(PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+(\[[^\]]+\]|[^\s:]+):(\d{1,5})$/i.exec(entry);
  if (!match) return null;
  const port = Number.parseInt(match[3], 10);
  if (port < 1 || port > 65535) return null;
  const host = match[2].replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!isValidProxyHost(host)) return null;
  return { type: match[1].toUpperCase(), host, port };
}

/**
 * True only when resolveProxy reports exactly this profile's proxy:
 * SOCKS5 for a socks5 profile; PROXY or HTTPS (Chromium's names for an
 * HTTP proxy) for an http profile; same host and port. DIRECT, empty,
 * malformed, fallback lists, and any type/host/port mismatch are false.
 * A direct profile has no proxy to verify and always returns false.
 */
function resolvedProxyMatchesProfile(profile, resolved) {
  let proxy;
  try {
    proxy = requireProxyProfile(profile);
  } catch (_) {
    return false;
  }
  const parsed = parseResolvedProxy(resolved);
  if (!parsed || parsed.type === 'DIRECT') return false;
  const acceptedTypes = proxy.protocol === 'socks5' ? ['SOCKS5'] : ['PROXY', 'HTTPS'];
  if (!acceptedTypes.includes(parsed.type)) return false;
  return parsed.port === proxy.port && canonicalHost(parsed.host) === canonicalHost(proxy.host);
}

/** Throws a clear Arabic error unless resolveProxy verified the proxy. */
function assertResolvedProxyMatchesProfile(profile, resolved) {
  if (resolvedProxyMatchesProfile(profile, resolved)) return;
  const proxy = requireProxyProfile(profile);
  const shown = typeof resolved === 'string' && resolved.trim() !== ''
    ? resolved.trim().slice(0, 120)
    : '(فارغ)';
  const error = new Error(
    'لم يُطبَّق بروكسي الملف (' + proxy.protocol.toUpperCase() + ' ' + proxyAuthority(proxy) +
    ') على الجلسة؛ نتيجة resolveProxy: ' + shown +
    '. أوقفنا الاتصال قبل أي طلب حتى لا يخرج مباشرةً دون بروكسي. تحقق من إعدادات البروكسي ثم حاول مجددًا.'
  );
  error.code = 'PROXY_NOT_APPLIED';
  throw error;
}

/**
 * Whether a 'login' event's authInfo is this profile's proxy asking for
 * credentials. Only proxy auth is answered, and when Chromium reports the
 * challenger host/port they must be the profile's proxy — credentials are
 * never handed to a different proxy or to a website.
 */
function proxyAuthMatchesProfile(profile, authInfo) {
  if (!authInfo || authInfo.isProxy !== true) return false;
  let proxy;
  try {
    proxy = requireProxyProfile(profile);
  } catch (_) {
    return false;
  }
  if (authInfo.host !== undefined && authInfo.host !== null && str(authInfo.host).trim() !== '') {
    if (canonicalHost(authInfo.host) !== canonicalHost(proxy.host)) return false;
  }
  if (authInfo.port !== undefined && authInfo.port !== null && str(authInfo.port).trim() !== '') {
    if (parsePort(authInfo.port) !== proxy.port) return false;
  }
  return true;
}

module.exports = {
  PROTOCOLS,
  RESOLVE_PROXY_URL,
  isValidProxyHost,
  normalizeProxyProfile,
  requireProxyProfile,
  assertProxyIdProtocolConsistent,
  isDirectProfile,
  proxyRulesForSession,
  electronProxyConfig,
  parseResolvedProxy,
  resolvedProxyMatchesProfile,
  assertResolvedProxyMatchesProfile,
  proxyAuthMatchesProfile,
};
