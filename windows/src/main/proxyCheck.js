'use strict';
const net = require('node:net');
const { app, session } = require('electron');
const proxyLib = require('../lib/proxy');
const { needsSocksForwarder, startSocksForwarder } = require('../lib/socksForwarder');
const { isObject, str, withTimeout } = require('./util');

const RESOLVE_PROXY_TIMEOUT_MS = 10000;
const SET_PROXY_TIMEOUT_MS = 10000;
const FORWARDER_START_TIMEOUT_MS = 10000;

/**
 * Pre-launch proxy + geo probe, fail-closed.
 *
 * The request goes through a throwaway in-memory Electron session configured
 * with the profile's own proxy rules. Authenticated SOCKS5 profiles go
 * through a local forwarder instead (Chromium has no SOCKS5 username/
 * password support): the session points at 127.0.0.1:<ephemeral> and the
 * forwarder does RFC 1929 auth to the upstream — see lib/socksForwarder.
 * Before any probe request, the applied proxy is verified with
 * session.resolveProxy(): unless Chromium reports exactly the expected
 * proxy (the profile's own, or the local forwarder — never DIRECT), the probe
 * aborts without connecting, so the geo service can only ever see the proxy
 * exit IP. Primary service is ipwho.is (same as Android); ipapi.co is the
 * fallback. Both are key-less HTTPS JSON.
 */
const GEO_SERVICES = [
  {
    url: 'https://ipwho.is/',
    parse(json) {
      if (!json || json.success === false) return null;
      return {
        ip: str(json.ip, 64),
        country: str(json.country, 120),
        countryCode: str(json.country_code, 8).toUpperCase(),
        city: str(json.city, 120),
        timeZone: isObject(json.timezone) ? str(json.timezone.id, 64) : '',
        latitude: Number(json.latitude),
        longitude: Number(json.longitude),
      };
    },
  },
  {
    url: 'https://ipapi.co/json/',
    parse(json) {
      if (!json || json.error) return null;
      return {
        ip: str(json.ip, 64),
        country: str(json.country_name, 120),
        countryCode: str(json.country_code, 8).toUpperCase(),
        city: str(json.city, 120),
        timeZone: str(json.timezone, 64),
        latitude: Number(json.latitude),
        longitude: Number(json.longitude),
      };
    },
  },
];

let probeCounter = 0;

// Neutral probe identity: the geo service must learn nothing about the
// real host (OS, exact Chromium build, UI language) from the check that
// runs before the profile environment even exists. A reduced-version
// generic Chrome UA (the form real Chrome sends) + en-US, always — never
// the session/profile UA or language, which would also pre-link the exit
// IP to the profile identity before browsing starts.
function neutralProbeUserAgent(chromeVersion) {
  const version = /^\d+(?:\.\d+){1,3}$/.test(String(chromeVersion || ''))
    ? String(chromeVersion)
    : (process.versions && process.versions.chrome) || '130.0.0.0';
  const major = version.split('.')[0];
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/' + major + '.0.0.0 Safari/537.36';
}

const GEO_PROBE_ACCEPT_LANGUAGE = 'en-US,en;q=0.9';

function geoProbeHeaders(chromeVersion) {
  return {
    Accept: 'application/json',
    'User-Agent': neutralProbeUserAgent(chromeVersion),
    'Accept-Language': GEO_PROBE_ACCEPT_LANGUAGE,
  };
}

/**
 * Electron proxy config for a profile (lib/proxy). Only protocol 'direct'
 * yields mode 'direct'; an invalid proxied profile throws a clear Arabic
 * error — errors are never swallowed into a silent alternative config.
 */
const electronProxyConfig = proxyLib.electronProxyConfig;

async function fetchJsonThroughSession(ses, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await ses.fetch(url, {
      signal: controller.signal,
      headers: geoProbeHeaders(),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('geo-http-' + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Effective transport for a proxied profile. Authenticated SOCKS5 gets a
 * freshly started local forwarder and an effective profile pointing at it
 * (127.0.0.1:<ephemeral>); everything else keeps the direct Chromium path
 * with the profile itself as effective. The caller owns closing the
 * forwarder (probe end / profile window close) — a leaked forwarder would
 * keep an authenticated upstream reachable on loopback.
 */
async function prepareEffectiveProxy(profile) {
  const proxy = proxyLib.requireProxyProfile(profile); // throws Arabic, fail-closed
  if (!needsSocksForwarder(profile)) {
    return { forwarder: null, effectiveProfile: profile, config: electronProxyConfig(profile) };
  }
  const forwarder = await withTimeout(startSocksForwarder({
    host: proxy.host,
    port: proxy.port,
    username: profile.username,
    password: profile.password,
  }), FORWARDER_START_TIMEOUT_MS,
  'انتهت مهلة تجهيز اتصال البروكسي؛ لن يُفتح الملف دون بروكسي.');
  const effectiveProfile = {
    proxyId: 'manual', protocol: 'socks5', host: forwarder.host, port: forwarder.port,
  };
  return { forwarder, effectiveProfile, config: electronProxyConfig(effectiveProfile) };
}

/**
 * Verifies via resolveProxy that Chromium applied exactly the expected
 * proxy to the session: the profile's own proxy, or — for authenticated
 * SOCKS5 — the local forwarder's 127.0.0.1 address (the upstream itself is
 * verified by a real connection through the forwarder, never by trusting
 * resolveProxy alone). Throws an Arabic error (and the caller must not
 * connect) on DIRECT, empty, or any type/host/port mismatch.
 */
async function assertSessionProxyApplied(ses, profile, effectiveProfile) {
  let resolved;
  try {
    resolved = await withTimeout(ses.resolveProxy(proxyLib.RESOLVE_PROXY_URL),
      RESOLVE_PROXY_TIMEOUT_MS,
      'انتهت مهلة التحقق من تطبيق البروكسي (resolveProxy)؛ أوقفنا الاتصال حتى لا يخرج مباشرةً دون بروكسي.');
  } catch (_) {
    const error = new Error('تعذّر التحقق من تطبيق البروكسي على الجلسة (resolveProxy)؛ أوقفنا الاتصال حتى لا يخرج مباشرةً دون بروكسي.');
    error.code = 'PROXY_NOT_APPLIED';
    throw error;
  }
  proxyLib.assertResolvedProxyMatchesProfile(effectiveProfile || profile, resolved);
  return resolved;
}

function isValidTimeZone(value) {
  if (typeof value !== 'string' || value === '' || value.length > 64 || /\s/.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * A geo result is only trusted when every field the environment will be
 * built from is structurally valid: real IP, ISO country code, real IANA
 * zone, and coordinates inside their legal ranges (and not the 0,0
 * "unknown" placeholder in the Gulf of Guinea). Anything else is treated
 * as a failed probe, never as an environment to browse with.
 */
function isCompleteGeo(geo) {
  return Boolean(geo &&
    typeof geo.ip === 'string' && net.isIP(geo.ip) &&
    geo.country &&
    /^[A-Z]{2}$/.test(String(geo.countryCode || '')) &&
    isValidTimeZone(geo.timeZone) &&
    Number.isFinite(geo.latitude) && geo.latitude >= -90 && geo.latitude <= 90 &&
    Number.isFinite(geo.longitude) && geo.longitude >= -180 && geo.longitude <= 180 &&
    !(geo.latitude === 0 && geo.longitude === 0));
}

/**
 * Probes the profile proxy. Resolves with verified geo info or throws an
 * Arabic error. `profile` must carry protocol/host/port/username/password;
 * protocol 'direct' is rejected (nothing to probe), regardless of proxyId.
 * Success implies resolveProxy verified the proxy before the request:
 * { ip, country, countryCode, city, timeZone, latitude, longitude,
 *   latencyMs, protocol, host, port, verifiedViaProxy: true }.
 */
async function probeProxy(profile) {
  const proxy = proxyLib.requireProxyProfile(profile); // throws Arabic, fail-closed
  // Authenticated SOCKS5: local forwarder, closed in finally below. The
  // geo request itself is the real upstream verification (auth + CONNECT
  // through the forwarder); resolveProxy only proves Chromium points at
  // the forwarder, never DIRECT.
  const prepared = await prepareEffectiveProxy(profile);
  const config = prepared.config;
  probeCounter += 1;
  const ses = session.fromPartition('probe-' + Date.now() + '-' + probeCounter);
  let authAttempts = 0;
  const onLogin = (event, webContents, request, authInfo, callback) => {
    // Browsing windows answer their own proxy auth; only the probe's
    // session fetch (no webContents) is answered here, and only when the
    // challenger is this profile's proxy. (HTTP proxy auth only; SOCKS5
    // credentials go through the local forwarder, so a login challenge
    // naming anything but this profile's HTTP proxy is never answered.)
    if (webContents) return;
    if (!proxyLib.proxyAuthMatchesProfile(profile, authInfo)) return;
    if (authAttempts < 2) {
      authAttempts += 1;
      event.preventDefault();
      callback(profile.username || '', profile.password || '');
    } else {
      event.preventDefault();
      callback();
    }
  };
  app.on('login', onLogin);
  try {
    // Neutral identity on the probe session itself (headers also carry it):
    // the real host UA/language must never reach the geo service.
    ses.setUserAgent(neutralProbeUserAgent(), GEO_PROBE_ACCEPT_LANGUAGE);
    await withTimeout(ses.setProxy(config), SET_PROXY_TIMEOUT_MS,
      'انتهت مهلة تطبيق البروكسي على جلسة الفحص؛ لم يُجرَ أي اتصال.');
    let lastError = null;
    for (const service of GEO_SERVICES) {
      // Verify before every probe request; a mismatch aborts the whole
      // probe (not just this service) without connecting.
      await assertSessionProxyApplied(ses, profile, prepared.effectiveProfile);
      try {
        const startedAt = Date.now();
        const json = await fetchJsonThroughSession(ses, service.url, 15000);
        const latencyMs = Math.max(0, Date.now() - startedAt);
        const geo = service.parse(json);
        if (isCompleteGeo(geo)) {
          return {
            ip: geo.ip,
            country: geo.country,
            countryCode: geo.countryCode,
            city: geo.city || '',
            timeZone: geo.timeZone,
            latitude: geo.latitude,
            longitude: geo.longitude,
            latencyMs,
            protocol: proxy.protocol,
            host: proxy.host,
            port: proxy.port,
            verifiedViaProxy: true,
          };
        }
        lastError = new Error('geo-incomplete');
      } catch (error) {
        if (error && error.code === 'PROXY_NOT_APPLIED') throw error;
        lastError = error;
      }
    }
    throw lastError || new Error('geo-failed');
  } catch (error) {
    if (error && /[\u0600-\u06FF]/.test(error.message || '')) throw error;
    const reason = prepared.forwarder && GEO_SERVICES
      .map((service) => prepared.forwarder.failureMessageFor(new URL(service.url).hostname))
      .find(Boolean);
    if (reason) throw new Error(reason + ' لن يُفتح الملف دون فحص ناجح.');
    throw new Error('تعذّر الاتصال عبر البروكسي أو تحديد موقعه. تحقق من المضيف والمنفذ وبيانات الدخول، ثم حاول مجددًا. لن يُفتح الملف دون فحص ناجح.');
  } finally {
    if (prepared.forwarder) await prepared.forwarder.close().catch(() => {});
    app.removeListener('login', onLogin);
    try { await ses.clearStorageData(); } catch (_) {}
    try { await ses.clearCache(); } catch (_) {}
  }
}

module.exports = {
  probeProxy,
  electronProxyConfig,
  prepareEffectiveProxy,
  assertSessionProxyApplied,
  GEO_SERVICES,
  // Exported for tests: neutral probe identity + geo validation.
  neutralProbeUserAgent,
  geoProbeHeaders,
  GEO_PROBE_ACCEPT_LANGUAGE,
  isCompleteGeo,
  isValidTimeZone,
};
