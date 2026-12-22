'use strict';
/**
 * Profile normalization/validation, Electron proxy rules, and environment
 * (language / timezone / location / network) resolution.
 *
 * Field set mirrors Android BrowserProfile. Coordinates stay strings, as on
 * Android, so a profile round-trips through the existing backend unchanged.
 *
 * Coherence policy (checkEnvironmentCoherence), by design:
 * - Explicit `custom` language/timezone/location is a user choice and never
 *   fails coherence (only structural validity is checked). Users may
 *   legitimately browse in another language than their exit country.
 * - `auto` means "match the proxy exit". With a proxy configured, auto
 *   without geo/detected data to resolve from is an issue: silently falling
 *   back to the real machine's locale/zone/position would leak it.
 * - When geo data is present, auto values are checked against the exit
 *   country for the countries we have reference data for (the same set as
 *   Android's proxyAcceptLanguages): primary language, timezone, and a
 *   coarse bounding box for coordinates. Countries outside that set get no
 *   mismatch checks rather than guessed ones.
 */
const net = require('node:net');

const PROTOCOLS = ['direct', 'http', 'socks5'];
const AUTO_CUSTOM = ['auto', 'custom'];
const LOCATION_MODES = ['auto', 'off', 'custom', 'resolved'];
const NETWORK_TYPES = ['cellular', 'wifi', 'auto'];
const WEBRTC_MODES = ['proxy', 'disabled', 'public'];

const LIMITS = Object.freeze({
  id: 256,
  name: 80,
  groupName: 60,
  notes: 2000,
  tag: 40,
  tags: 20,
  proxyId: 128,
  host: 253,
  username: 256,
  password: 1024,
  language: 128,
  timeZone: 64,
  detected: 128,
});

function str(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}
function trimmed(value) {
  return str(value).trim();
}
function lowerChoice(value, allowed, fallback) {
  const v = trimmed(value).toLowerCase();
  return allowed.includes(v) ? v : fallback;
}

/**
 * Coerces arbitrary input (backend JSON, form state) into the canonical
 * profile shape. Unknown fields are dropped. This never throws; use
 * validateProfile to decide whether the result may be saved/launched.
 * Password is preserved verbatim (not trimmed); other strings are trimmed.
 */
function normalizeProfile(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  let tags = [];
  if (Array.isArray(src.tags)) tags = src.tags.map(trimmed);
  else if (typeof src.tags === 'string') tags = src.tags.split(',').map((t) => t.trim());
  tags = [...new Set(tags.filter((t) => t !== ''))].slice(0, LIMITS.tags);

  const portNumber = typeof src.port === 'number' ? src.port : Number.parseInt(str(src.port), 10);

  return {
    id: trimmed(src.id),
    name: trimmed(src.name),
    groupName: trimmed(src.groupName),
    notes: trimmed(src.notes),
    tags,
    proxyId: trimmed(src.proxyId) || 'manual',
    protocol: lowerChoice(src.protocol, PROTOCOLS, 'direct'),
    host: trimmed(src.host),
    port: Number.isInteger(portNumber) ? portNumber : 0,
    username: trimmed(src.username),
    password: typeof src.password === 'string' ? src.password : '',
    languageMode: lowerChoice(src.languageMode, AUTO_CUSTOM, 'auto'),
    language: trimmed(src.language),
    timeZoneMode: lowerChoice(src.timeZoneMode, AUTO_CUSTOM, 'auto'),
    timeZone: trimmed(src.timeZone),
    locationMode: lowerChoice(src.locationMode, LOCATION_MODES, 'auto'),
    latitude: trimmed(src.latitude),
    longitude: trimmed(src.longitude),
    detectedCountry: trimmed(src.detectedCountry),
    detectedCountryCode: trimmed(src.detectedCountryCode).toUpperCase(),
    detectedLocale: trimmed(src.detectedLocale),
    detectedTimeZone: trimmed(src.detectedTimeZone),
    detectedLatitude: trimmed(src.detectedLatitude),
    detectedLongitude: trimmed(src.detectedLongitude),
    detectedIp: trimmed(src.detectedIp),
    fingerprint:
      src.fingerprint && typeof src.fingerprint === 'object' && !Array.isArray(src.fingerprint)
        ? { ...src.fingerprint }
        : null,
  };
}

// --- Structural validators ---------------------------------------------------

const LANGUAGE_TAG_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** Canonical BCP 47 list (comma-separated, max 6) or null. Mirrors Android. */
function normalizeAcceptLanguages(value) {
  const tags = str(value).split(',').map((t) => t.trim()).filter((t) => t !== '');
  if (tags.length === 0 || tags.length > 6) return null;
  const normalized = [];
  for (const tag of tags) {
    if (!LANGUAGE_TAG_PATTERN.test(tag)) return null;
    let canonical;
    try {
      canonical = Intl.getCanonicalLocales(tag)[0];
    } catch {
      return null;
    }
    if (!canonical || canonical === 'und') return null;
    if (!normalized.includes(canonical)) normalized.push(canonical);
  }
  return normalized.length > 0 ? normalized.join(',') : null;
}

/** Valid IANA zone id or null; never silently falls back. Mirrors Android. */
function normalizeTimeZone(value) {
  const candidate = trimmed(value);
  if (candidate === '' || candidate.length > LIMITS.timeZone || /\s/.test(candidate)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: candidate }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function isValidHost(host) {
  if (host === '' || host.length > LIMITS.host) return false;
  if (/[\s/@\\]/.test(host) || host.includes('://')) return false;
  if (net.isIP(host)) return true;
  // Hostname labels; single label allowed (proxy on LAN by name).
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return false;
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  return host.split('.').every((label) => label !== '' && !label.startsWith('-') && !label.endsWith('-'));
}

function parseCoordinate(value, min, max) {
  if (value === '' || value == null) return null;
  const n = typeof value === 'number' ? value : Number(str(value).trim());
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function hasControlChars(value) {
  return [...str(value)].some((ch) => {
    const code = ch.codePointAt(0);
    return (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) && ch !== '\n' && ch !== '\t';
  });
}

/**
 * Structural validation of a (normalized) profile. Returns issue codes;
 * empty means the profile may be saved and launched.
 */
function validateProfile(profile) {
  const issues = [];
  const p = profile && typeof profile === 'object' ? profile : {};
  const add = (code) => { if (!issues.includes(code)) issues.push(code); };

  if (trimmed(p.id).length > LIMITS.id) add('id');
  if (trimmed(p.name) === '' || str(p.name).length > LIMITS.name) add('name');
  if (str(p.groupName).length > LIMITS.groupName) add('groupName');
  if (str(p.notes).length > LIMITS.notes) add('notes');
  if (!Array.isArray(p.tags) || p.tags.length > LIMITS.tags ||
      p.tags.some((t) => typeof t !== 'string' || t.trim() === '' || t.length > LIMITS.tag)) {
    add('tags');
  }
  if (str(p.proxyId).length > LIMITS.proxyId) add('proxyId');

  if (!PROTOCOLS.includes(p.protocol)) {
    add('protocol');
  } else if (p.protocol !== 'direct') {
    if (!isValidHost(trimmed(p.host))) add('host');
    if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) add('port');
  } else {
    // Direct profiles may keep a stale host/port for later re-enabling, but
    // if present they must still be well-formed.
    if (trimmed(p.host) !== '' && !isValidHost(trimmed(p.host))) add('host');
    if (p.port !== 0 && p.port != null && (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535)) add('port');
  }
  if (str(p.username).length > LIMITS.username || hasControlChars(p.username)) add('username');
  if (str(p.password).length > LIMITS.password || hasControlChars(p.password)) add('password');

  if (!AUTO_CUSTOM.includes(p.languageMode)) add('languageMode');
  else if (p.languageMode === 'custom' && normalizeAcceptLanguages(p.language) === null) add('language');
  else if (trimmed(p.language) !== '' && normalizeAcceptLanguages(p.language) === null) add('language');

  if (!AUTO_CUSTOM.includes(p.timeZoneMode)) add('timeZoneMode');
  else if (p.timeZoneMode === 'custom' && normalizeTimeZone(p.timeZone) === null) add('timeZone');
  else if (trimmed(p.timeZone) !== '' && normalizeTimeZone(p.timeZone) === null) add('timeZone');

  if (!LOCATION_MODES.includes(p.locationMode)) {
    add('locationMode');
  } else {
    const latBlank = trimmed(p.latitude) === '';
    const lonBlank = trimmed(p.longitude) === '';
    if (latBlank !== lonBlank) add('coordinates');
    if ((p.locationMode === 'custom' || p.locationMode === 'resolved') && (latBlank || lonBlank)) {
      add('coordinates');
    }
    if (!latBlank && parseCoordinate(p.latitude, -90, 90) === null) add('coordinates');
    if (!lonBlank && parseCoordinate(p.longitude, -180, 180) === null) add('coordinates');
  }

  for (const field of ['detectedCountry', 'detectedLocale', 'detectedTimeZone', 'detectedIp']) {
    if (str(p[field]).length > LIMITS.detected) add(field);
  }
  if (trimmed(p.detectedCountryCode) !== '' && !/^[A-Za-z]{2}$/.test(trimmed(p.detectedCountryCode))) {
    add('detectedCountryCode');
  }
  if (trimmed(p.detectedLocale) !== '' && normalizeAcceptLanguages(p.detectedLocale) === null) add('detectedLocale');
  if (trimmed(p.detectedTimeZone) !== '' && normalizeTimeZone(p.detectedTimeZone) === null) add('detectedTimeZone');
  if (trimmed(p.detectedIp) !== '' && !net.isIP(trimmed(p.detectedIp))) add('detectedIp');
  const dLatBlank = trimmed(p.detectedLatitude) === '';
  const dLonBlank = trimmed(p.detectedLongitude) === '';
  if (dLatBlank !== dLonBlank) add('detectedCoordinates');
  if (!dLatBlank && parseCoordinate(p.detectedLatitude, -90, 90) === null) add('detectedCoordinates');
  if (!dLonBlank && parseCoordinate(p.detectedLongitude, -180, 180) === null) add('detectedCoordinates');

  if (p.fingerprint !== null && p.fingerprint !== undefined) {
    const fp = p.fingerprint;
    if (typeof fp !== 'object' || Array.isArray(fp)) {
      add('fingerprint');
    } else {
      if (fp.seed !== undefined && fp.seed !== '' && !/^[0-9a-f]{64}$/.test(str(fp.seed))) add('fingerprint.seed');
      if (fp.networkType !== undefined && !NETWORK_TYPES.includes(str(fp.networkType).toLowerCase())) add('fingerprint.networkType');
      if (fp.webrtcMode !== undefined && !WEBRTC_MODES.includes(str(fp.webrtcMode).toLowerCase())) add('fingerprint.webrtcMode');
    }
  }
  return issues;
}

/**
 * Electron session.setProxy() config for a profile, or null for direct.
 * Credentials are deliberately NOT embedded: Chromium proxy rules have no
 * safe credential form, so the main process answers the session 'login'
 * event with profile.username/password instead.
 * proxyBypassRules '<-loopback>' removes Chromium's implicit loopback
 * bypass — fail-closed, matching Android's failover_direct=false. Localhost
 * therefore goes through the proxy (and will usually fail) rather than
 * leaking a direct connection from a proxied profile.
 */
function proxyRulesForSession(profile) {
  const p = normalizeProfile(profile);
  if (p.protocol === 'direct') return null;
  if (!isValidHost(p.host) || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) {
    throw new TypeError('profile proxy host/port is invalid');
  }
  const host = net.isIPv6(p.host) ? `[${p.host}]` : p.host;
  const authority = `${host}:${p.port}`;
  const proxyRules =
    p.protocol === 'socks5'
      ? `socks5=${authority}`
      : `http=${authority};https=${authority}`;
  return { proxyRules, proxyBypassRules: '<-loopback>' };
}

// --- Environment resolution --------------------------------------------------

// Same exit-country -> primary locale map as BrowserEnvironment.proxyAcceptLanguages.
const COUNTRY_LOCALES = Object.freeze({
  SY: 'ar-SY', SA: 'ar-SA', AE: 'ar-AE', EG: 'ar-EG', JO: 'ar-JO', LB: 'ar-LB',
  IQ: 'ar-IQ', TR: 'tr-TR', GB: 'en-GB', US: 'en-US', CA: 'en-CA', DE: 'de-DE',
  FR: 'fr-FR', ES: 'es-ES', IT: 'it-IT', NL: 'nl-NL', RU: 'ru-RU', IN: 'hi-IN',
  JP: 'ja-JP', KR: 'ko-KR', BR: 'pt-BR', CN: 'zh-CN',
});

// Reference timezones per country (main zones; multi-zone countries list the
// common ones). Only used for auto-coherence checks.
const COUNTRY_TIMEZONES = Object.freeze({
  SY: ['Asia/Damascus'], SA: ['Asia/Riyadh'], AE: ['Asia/Dubai'], EG: ['Africa/Cairo'],
  JO: ['Asia/Amman'], LB: ['Asia/Beirut'], IQ: ['Asia/Baghdad'], TR: ['Europe/Istanbul'],
  GB: ['Europe/London'],
  US: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
    'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'],
  CA: ['America/Toronto', 'America/Winnipeg', 'America/Edmonton', 'America/Vancouver',
    'America/Halifax', 'America/St_Johns'],
  DE: ['Europe/Berlin'], FR: ['Europe/Paris'], ES: ['Europe/Madrid', 'Atlantic/Canary'],
  IT: ['Europe/Rome'], NL: ['Europe/Amsterdam'], RU: ['Europe/Moscow', 'Europe/Kaliningrad',
    'Asia/Yekaterinburg', 'Asia/Novosibirsk', 'Asia/Vladivostok'],
  IN: ['Asia/Kolkata'], JP: ['Asia/Tokyo'], KR: ['Asia/Seoul'],
  BR: ['America/Sao_Paulo', 'America/Manaus', 'America/Fortaleza'], CN: ['Asia/Shanghai'],
});

// Coarse [minLat, maxLat, minLon, maxLon] bounding boxes for the same set.
const COUNTRY_BOUNDS = Object.freeze({
  SY: [32.0, 37.4, 35.7, 42.4], SA: [16.0, 32.2, 34.5, 55.7], AE: [22.6, 26.1, 51.5, 56.4],
  EG: [22.0, 31.7, 24.7, 36.9], JO: [29.2, 33.4, 34.9, 39.3], LB: [33.0, 34.7, 35.1, 36.7],
  IQ: [29.0, 37.4, 38.8, 48.6], TR: [35.8, 42.1, 25.7, 44.8], GB: [49.9, 58.7, -8.2, 1.8],
  US: [24.5, 49.4, -125.0, -66.9], CA: [41.7, 70.0, -141.0, -52.6],
  DE: [47.3, 55.1, 5.9, 15.0], FR: [41.3, 51.1, -5.1, 9.6], ES: [35.9, 43.8, -9.3, 3.3],
  IT: [35.5, 47.1, 6.6, 18.5], NL: [50.8, 53.5, 3.4, 7.2], RU: [41.2, 77.7, 19.6, 180.0],
  IN: [6.7, 35.5, 68.1, 97.4], JP: [30.9, 45.6, 129.3, 146.0], KR: [33.1, 38.6, 124.6, 130.0],
  BR: [-33.8, 5.3, -74.0, -34.8], CN: [18.2, 53.6, 73.5, 135.1],
});

/** Android proxyAcceptLanguages: primary locale for the exit country + en-US. */
function proxyAcceptLanguages(countryCode) {
  const primary = COUNTRY_LOCALES[trimmed(countryCode).toUpperCase()] || 'en-US';
  return [...new Set([primary, 'en-US'])].join(',');
}

function geoField(geo, profile, geoNames, profileName) {
  if (geo && typeof geo === 'object') {
    for (const name of geoNames) {
      if (geo[name] !== undefined && geo[name] !== null && str(geo[name]).trim() !== '') return geo[name];
    }
  }
  return profileName ? profile[profileName] : '';
}

/**
 * Resolves the effective environment for launch.
 * geo (optional) is a fresh exit lookup: { countryCode, locale|language,
 * timeZone, latitude, longitude, ip }; profile detected* fields are the
 * fallback when no fresh lookup is supplied.
 * Returns { language, languages, timeZone, latitude, longitude,
 * locationMode, networkType, webrtcMode, highProtectionNoIsolation }.
 * locationMode 'auto' with resolved coordinates becomes 'resolved' (as on
 * Android); 'auto' without coordinates stays 'auto' with null coordinates.
 */
function resolveEnvironment(profile, geo) {
  const p = normalizeProfile(profile);
  const countryCode = trimmed(geoField(geo, p, ['countryCode', 'country_code'], 'detectedCountryCode')).toUpperCase();

  let language;
  if (p.languageMode === 'custom') {
    language = normalizeAcceptLanguages(p.language) || 'en-US';
  } else {
    const fromGeo = normalizeAcceptLanguages(geoField(geo, p, ['locale', 'language'], 'detectedLocale'));
    language = fromGeo || proxyAcceptLanguages(countryCode);
  }

  let timeZone;
  if (p.timeZoneMode === 'custom') {
    timeZone = normalizeTimeZone(p.timeZone) || 'UTC';
  } else {
    timeZone = normalizeTimeZone(geoField(geo, p, ['timeZone', 'timezone'], 'detectedTimeZone')) || 'UTC';
  }

  let latitude = null;
  let longitude = null;
  let locationMode = p.locationMode;
  if (p.locationMode === 'custom' || p.locationMode === 'resolved') {
    latitude = parseCoordinate(p.latitude, -90, 90);
    longitude = parseCoordinate(p.longitude, -180, 180);
  } else if (p.locationMode === 'auto') {
    latitude = parseCoordinate(geoField(geo, p, ['latitude', 'lat'], 'detectedLatitude'), -90, 90);
    longitude = parseCoordinate(geoField(geo, p, ['longitude', 'lon', 'lng'], 'detectedLongitude'), -180, 180);
    if (latitude !== null && longitude !== null) locationMode = 'resolved';
    else { latitude = null; longitude = null; }
  }

  const fp = p.fingerprint || {};
  return {
    language,
    languages: language.split(','),
    timeZone,
    latitude,
    longitude,
    locationMode,
    networkType: lowerChoice(fp.networkType, NETWORK_TYPES, 'cellular'),
    webrtcMode: lowerChoice(fp.webrtcMode, WEBRTC_MODES, 'proxy'),
    highProtectionNoIsolation: fp.highProtectionNoIsolation === true,
  };
}

/**
 * Coherence issues for launch; see the policy note at the top of this file.
 * Structural problems in the environment fields are included; custom values
 * are never flagged for mismatching the exit country.
 */
function checkEnvironmentCoherence(profile, geo) {
  const p = normalizeProfile(profile);
  const issues = [];
  const add = (code) => { if (!issues.includes(code)) issues.push(code); };

  for (const code of validateProfile(p)) {
    if (['language', 'languageMode', 'timeZone', 'timeZoneMode', 'locationMode', 'coordinates'].includes(code)) {
      add(code);
    }
  }

  const hasProxy = p.protocol !== 'direct';
  const countryCode = trimmed(geoField(geo, p, ['countryCode', 'country_code'], 'detectedCountryCode')).toUpperCase();
  const env = resolveEnvironment(p, geo);

  if (hasProxy) {
    if (p.languageMode === 'auto') {
      const hasLocale = normalizeAcceptLanguages(geoField(geo, p, ['locale', 'language'], 'detectedLocale')) !== null;
      if (!hasLocale && !COUNTRY_LOCALES[countryCode]) add('geoUnresolved:language');
    }
    if (p.timeZoneMode === 'auto' &&
        normalizeTimeZone(geoField(geo, p, ['timeZone', 'timezone'], 'detectedTimeZone')) === null) {
      add('geoUnresolved:timeZone');
    }
    if (p.locationMode === 'auto' && env.locationMode !== 'resolved') {
      add('geoUnresolved:location');
    }
  }

  // Auto values vs. known exit country (reference-data countries only).
  if (COUNTRY_LOCALES[countryCode]) {
    if (p.languageMode === 'auto') {
      const expectedPrimary = COUNTRY_LOCALES[countryCode].split('-')[0];
      const actualPrimary = env.languages[0].split('-')[0];
      if (actualPrimary !== expectedPrimary) add('languageCountryMismatch');
    }
    if (p.timeZoneMode === 'auto' && COUNTRY_TIMEZONES[countryCode] &&
        !COUNTRY_TIMEZONES[countryCode].includes(env.timeZone)) {
      add('timeZoneCountryMismatch');
    }
    if (p.locationMode === 'auto' && env.latitude !== null && COUNTRY_BOUNDS[countryCode]) {
      const [minLat, maxLat, minLon, maxLon] = COUNTRY_BOUNDS[countryCode];
      if (env.latitude < minLat || env.latitude > maxLat ||
          env.longitude < minLon || env.longitude > maxLon) {
        add('locationCountryMismatch');
      }
    }
  }

  if (geo && typeof geo === 'object' && trimmed(geo.countryCode) !== '' &&
      p.detectedCountryCode !== '' &&
      trimmed(geo.countryCode).toUpperCase() !== p.detectedCountryCode) {
    add('detectedCountryMismatch');
  }
  return issues;
}

module.exports = {
  normalizeProfile,
  validateProfile,
  proxyRulesForSession,
  resolveEnvironment,
  checkEnvironmentCoherence,
  // Exported for reuse/testing; same semantics as Android BrowserEnvironment.
  normalizeAcceptLanguages,
  normalizeTimeZone,
  proxyAcceptLanguages,
};
