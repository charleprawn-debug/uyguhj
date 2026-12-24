'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeProfile, validateProfile, proxyRulesForSession,
  resolveEnvironment, checkEnvironmentCoherence,
} = require('../src/lib/profile');

function validProxyProfile(overrides = {}) {
  return normalizeProfile({
    id: 'p1', name: 'Work', protocol: 'socks5', host: 'proxy.example.com', port: 1080,
    username: 'user', password: 'secret', ...overrides,
  });
}

test('normalizeProfile coerces and drops unknown fields', () => {
  const p = normalizeProfile({
    name: '  Test  ', protocol: 'SOCKS5', host: ' h.example ', port: '1080',
    tags: 'a, b, a, ', password: '  keep spaces  ', bogus: 'x',
    languageMode: 'CUSTOM', language: 'de-DE', latitude: 52.52, longitude: 13.405,
  });
  assert.equal(p.name, 'Test');
  assert.equal(p.protocol, 'socks5');
  assert.equal(p.host, 'h.example');
  assert.equal(p.port, 1080);
  assert.deepEqual(p.tags, ['a', 'b']);
  assert.equal(p.password, '  keep spaces  ');
  assert.equal('bogus' in p, false);
  assert.equal(p.languageMode, 'custom');
  assert.equal(p.latitude, '52.52');
  assert.equal(p.proxyId, 'manual');
  assert.equal(p.fingerprint, null);
});

test('validateProfile accepts a good profile and flags bad fields', () => {
  assert.deepEqual(validateProfile(validProxyProfile()), []);
  assert.deepEqual(validateProfile(normalizeProfile({ name: 'Direct' })), []);
  assert.ok(validateProfile(normalizeProfile({ name: '' })).includes('name'));
  assert.ok(validateProfile(validProxyProfile({ host: 'https://bad host/' })).includes('host'));
  assert.ok(validateProfile(validProxyProfile({ host: '' })).includes('host'));
  assert.ok(validateProfile(validProxyProfile({ port: 0 })).includes('port'));
  assert.ok(validateProfile(validProxyProfile({ port: 70000 })).includes('port'));
  assert.ok(validateProfile(validProxyProfile({ port: 10.5 })).includes('port'));
  assert.ok(validateProfile({ ...validProxyProfile(), protocol: 'wireguard' }).includes('protocol'));
  assert.ok(validateProfile(validProxyProfile({
    languageMode: 'custom', language: 'not a language!!',
  })).includes('language'));
  assert.ok(validateProfile(validProxyProfile({
    timeZoneMode: 'custom', timeZone: 'Mars/Olympus',
  })).includes('timeZone'));
  assert.ok(validateProfile(validProxyProfile({
    locationMode: 'custom', latitude: '91', longitude: '0',
  })).includes('coordinates'));
  assert.ok(validateProfile(validProxyProfile({
    locationMode: 'custom', latitude: '10', longitude: '',
  })).includes('coordinates'));
  assert.ok(validateProfile(validProxyProfile({ detectedIp: '999.1.1.1' })).includes('detectedIp'));
  assert.ok(validateProfile(validProxyProfile({ name: 'x'.repeat(81) })).includes('name'));
  assert.ok(validateProfile(validProxyProfile({
    fingerprint: { seed: 'zz', networkType: 'dialup' },
  })).includes('fingerprint.seed'));
});

test('proxyRulesForSession builds Electron rules without credentials', () => {
  assert.equal(proxyRulesForSession(normalizeProfile({ name: 'Direct' })), null);
  const socks = proxyRulesForSession(validProxyProfile());
  assert.equal(socks.proxyRules, 'socks5://proxy.example.com:1080');
  assert.equal(socks.proxyBypassRules, '<-loopback>');
  assert.ok(!socks.proxyRules.includes('secret'));
  assert.ok(!socks.proxyRules.includes('user'));
  const http = proxyRulesForSession(validProxyProfile({ protocol: 'http', port: 8080 }));
  assert.equal(http.proxyRules, 'http://proxy.example.com:8080');
  const ipv6 = proxyRulesForSession(validProxyProfile({ host: '2001:db8::1' }));
  assert.equal(ipv6.proxyRules, 'socks5://[2001:db8::1]:1080');
  assert.throws(() => proxyRulesForSession(validProxyProfile({ host: 'bad host' })));
});

test('resolveEnvironment merges auto from geo and custom overrides', () => {
  const geo = {
    countryCode: 'DE', timeZone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405,
  };
  const auto = resolveEnvironment(validProxyProfile(), geo);
  // Expanded Chrome list: regional, base, en-US, en — with q-valued header.
  assert.equal(auto.language, 'de-DE,de,en-US,en');
  assert.deepEqual(auto.languages, ['de-DE', 'de', 'en-US', 'en']);
  assert.equal(auto.acceptLanguage, 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7');
  assert.equal(auto.protocol, 'socks5');
  assert.equal(auto.direct, false);
  assert.equal(auto.timeZone, 'Europe/Berlin');
  assert.equal(auto.locationMode, 'resolved');
  assert.equal(auto.latitude, 52.52);
  assert.equal(auto.networkType, 'cellular');
  assert.equal(auto.webrtcMode, 'proxy');
  assert.equal(auto.highProtectionNoIsolation, false);

  const custom = resolveEnvironment(validProxyProfile({
    languageMode: 'custom', language: 'ar-SY,ar',
    timeZoneMode: 'custom', timeZone: 'Asia/Damascus',
    locationMode: 'off',
    fingerprint: { networkType: 'wifi', webrtcMode: 'disabled', highProtectionNoIsolation: true },
  }), geo);
  assert.equal(custom.language, 'ar-SY,ar');
  assert.equal(custom.acceptLanguage, 'ar-SY,ar;q=0.9');
  assert.equal(custom.timeZone, 'Asia/Damascus');
  assert.equal(custom.locationMode, 'off');
  assert.equal(custom.latitude, null);
  assert.equal(custom.networkType, 'wifi');
  assert.equal(custom.webrtcMode, 'disabled');
  assert.equal(custom.highProtectionNoIsolation, true);

  // Detected fields act as fallback geo.
  const detected = resolveEnvironment(validProxyProfile({
    detectedCountryCode: 'TR', detectedTimeZone: 'Europe/Istanbul',
    detectedLatitude: '41.0', detectedLongitude: '28.97',
  }));
  assert.equal(detected.language, 'tr-TR,tr,en-US,en');
  assert.equal(detected.timeZone, 'Europe/Istanbul');
  assert.equal(detected.locationMode, 'resolved');

  // Auto with nothing known: UTC + unresolved location, never machine locale.
  const bare = resolveEnvironment(validProxyProfile());
  assert.equal(bare.timeZone, 'UTC');
  assert.equal(bare.locationMode, 'auto');
  assert.equal(bare.latitude, null);
});

test('checkEnvironmentCoherence: auto needs geo with a proxy, custom never fails', () => {
  // Auto + proxy + no geo: all three unresolved.
  const unresolved = checkEnvironmentCoherence(validProxyProfile());
  assert.ok(unresolved.includes('geoUnresolved:language'));
  assert.ok(unresolved.includes('geoUnresolved:timeZone'));
  assert.ok(unresolved.includes('geoUnresolved:location'));
  // Direct profile: auto is fine without geo.
  assert.deepEqual(checkEnvironmentCoherence(normalizeProfile({ name: 'Direct' })), []);
  // Auto + coherent geo: clean.
  assert.deepEqual(checkEnvironmentCoherence(validProxyProfile(), {
    countryCode: 'DE', timeZone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405,
  }), []);
  // Auto + geo that disagrees with the exit country.
  const mismatch = checkEnvironmentCoherence(validProxyProfile(), {
    countryCode: 'DE', locale: 'ar-SY', timeZone: 'Asia/Damascus',
    latitude: 33.5, longitude: 36.3,
  });
  assert.ok(mismatch.includes('languageCountryMismatch'));
  assert.ok(mismatch.includes('timeZoneCountryMismatch'));
  assert.ok(mismatch.includes('locationCountryMismatch'));
  // Explicit custom choices never fail coherence, even vs. another country.
  assert.deepEqual(checkEnvironmentCoherence(validProxyProfile({
    languageMode: 'custom', language: 'ar-SY',
    timeZoneMode: 'custom', timeZone: 'Asia/Damascus',
    locationMode: 'custom', latitude: '33.5', longitude: '36.3',
  }), { countryCode: 'DE', timeZone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405 }), []);
});
