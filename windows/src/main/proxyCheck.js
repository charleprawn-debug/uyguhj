'use strict';
const { session } = require('electron');
const profileLib = require('../lib/profile');
const { isObject, str } = require('./util');

/**
 * Pre-launch proxy + geo probe, fail-closed.
 *
 * The request goes through a throwaway in-memory Electron session configured
 * with the profile's own proxy rules, so the geo service only ever sees the
 * proxy exit IP — never a direct connection. Primary service is ipwho.is
 * (same as Android); ipapi.co is the fallback. Both are key-less HTTPS JSON.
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
        timeZone: str(json.timezone, 64),
        latitude: Number(json.latitude),
        longitude: Number(json.longitude),
      };
    },
  },
];

let probeCounter = 0;

/** Normalizes lib proxyRulesForSession output into an Electron proxy config. */
function electronProxyConfig(profile) {
  if (!profile || profile.proxyId === 'direct' || !profile.host) {
    return { mode: 'direct' };
  }
  let rules = null;
  try {
    rules = profileLib.proxyRulesForSession(profile);
  } catch (_) {
    rules = null;
  }
  if (typeof rules === 'string' && rules) {
    return { mode: 'fixed_servers', proxyRules: rules, proxyBypassRules: '<-loopback>' };
  }
  if (isObject(rules) && (rules.proxyRules || rules.mode)) {
    return Object.assign({ mode: 'fixed_servers', proxyBypassRules: '<-loopback>' }, rules);
  }
  const scheme = profile.protocol === 'http' ? 'http' : 'socks5';
  return {
    mode: 'fixed_servers',
    proxyRules: scheme + '://' + profile.host + ':' + profile.port,
    proxyBypassRules: '<-loopback>',
  };
}

async function fetchJsonThroughSession(ses, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await ses.fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('geo-http-' + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes the profile proxy. Resolves with geo info or throws an Arabic error.
 * `profile` must carry protocol/host/port/username/password.
 */
async function probeProxy(profile) {
  if (!profile || profile.proxyId === 'direct' || !profile.host || !(profile.port >= 1 && profile.port <= 65535)) {
    throw new Error('أدخل بروكسيًا صالحًا أولًا (المضيف والمنفذ).');
  }
  probeCounter += 1;
  const ses = session.fromPartition('probe-' + Date.now() + '-' + probeCounter);
  let authAttempts = 0;
  const onLogin = (event, webContents, request, authInfo, callback) => {
    // Browsing windows answer their own proxy auth; only the probe's
    // session fetch (no webContents) is answered here.
    if (webContents) return;
    if (authInfo && authInfo.isProxy && authAttempts < 2) {
      authAttempts += 1;
      event.preventDefault();
      callback(profile.username || '', profile.password || '');
    }
  };
  const { app } = require('electron');
  app.on('login', onLogin);
  try {
    await ses.setProxy(electronProxyConfig(profile));
    let lastError = null;
    for (const service of GEO_SERVICES) {
      try {
        const json = await fetchJsonThroughSession(ses, service.url, 15000);
        const geo = service.parse(json);
        if (geo && geo.timeZone && Number.isFinite(geo.latitude) && Number.isFinite(geo.longitude)) {
          return geo;
        }
        lastError = new Error('geo-incomplete');
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error('geo-failed');
  } catch (error) {
    if (error && /[\u0600-\u06FF]/.test(error.message || '')) throw error;
    throw new Error('تعذّر الاتصال عبر البروكسي أو تحديد موقعه. تحقق من المضيف والمنفذ وبيانات الدخول، ثم حاول مجددًا. لن يُفتح الملف دون فحص ناجح.');
  } finally {
    app.removeListener('login', onLogin);
    try { await ses.clearStorageData(); } catch (_) {}
    try { await ses.clearCache(); } catch (_) {}
  }
}

module.exports = { probeProxy, electronProxyConfig, GEO_SERVICES };
