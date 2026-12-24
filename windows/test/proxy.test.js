'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  proxyRulesForSession,
  electronProxyConfig,
  requireProxyProfile,
  parseResolvedProxy,
  resolvedProxyMatchesProfile,
  assertResolvedProxyMatchesProfile,
  proxyAuthMatchesProfile,
} = require('../src/lib/proxy');

const socks = { proxyId: 'manual', protocol: 'socks5', host: 'proxy.example.com', port: 1080, username: 'user', password: 'secret' };
const http = { proxyId: 'account-1', protocol: 'http', host: '203.0.113.7', port: 8080, username: 'user', password: 'secret' };

test('proxyRules are general Chromium rules, never scheme-keyed socks5=', () => {
  // `socks5=host:port` keys the rule to the unknown "socks5:" URL scheme;
  // Chromium ignores it for https and goes DIRECT. General form only.
  assert.deepEqual(proxyRulesForSession(socks), {
    proxyRules: 'socks5://proxy.example.com:1080',
    proxyBypassRules: '<-loopback>',
  });
  assert.deepEqual(proxyRulesForSession(http), {
    proxyRules: 'http://203.0.113.7:8080',
    proxyBypassRules: '<-loopback>',
  });
  assert.equal(
    proxyRulesForSession({ protocol: 'socks5', host: '2001:db8::1', port: 1080 }).proxyRules,
    'socks5://[2001:db8::1]:1080'
  );
  assert.equal(
    proxyRulesForSession({ protocol: 'HTTP', host: 'Proxy.Example.com', port: '3128' }).proxyRules,
    'http://Proxy.Example.com:3128'
  );
  for (const profile of [socks, http]) {
    assert.ok(!proxyRulesForSession(profile).proxyRules.includes('secret'));
    assert.ok(!proxyRulesForSession(profile).proxyRules.includes('user'));
  }
});

test('electronProxyConfig: only protocol direct is direct; proxyId/protocol mismatch is rejected', () => {
  assert.deepEqual(electronProxyConfig({ proxyId: 'direct', protocol: 'direct', host: '', port: 0 }), { mode: 'direct' });
  assert.deepEqual(electronProxyConfig({ protocol: 'direct', host: 'proxy.example.com', port: 1080 }), { mode: 'direct' });
  // Contradictory stored state is rejected, never reinterpreted either way:
  // half the app would read it as direct, half as proxied.
  for (const bad of [
    { proxyId: 'manual', protocol: 'direct', host: 'proxy.example.com', port: 1080 },
    { proxyId: 'account-9', protocol: 'direct', host: '', port: 0 },
    { ...socks, proxyId: 'direct' },
  ]) {
    assert.throws(() => electronProxyConfig(bad),
      (error) => error.code === 'PROXY_ID_PROTOCOL_MISMATCH');
  }
  assert.deepEqual(electronProxyConfig(socks), {
    mode: 'fixed_servers',
    proxyRules: 'socks5://proxy.example.com:1080',
    proxyBypassRules: '<-loopback>',
  });
  assert.deepEqual(electronProxyConfig(http), {
    mode: 'fixed_servers',
    proxyRules: 'http://203.0.113.7:8080',
    proxyBypassRules: '<-loopback>',
  });
});

test('invalid proxied profiles throw a clear error, never a silent fallback', () => {
  const invalid = [
    null,
    undefined,
    'socks5://proxy.example.com:1080',
    {},
    { host: 'proxy.example.com', port: 1080 }, // protocol missing: not guessed
    { protocol: 'wireguard', host: 'proxy.example.com', port: 1080 },
    { protocol: 'socks5', host: '', port: 1080 },
    { protocol: 'socks5', host: 'bad host', port: 1080 },
    { protocol: 'socks5', host: 'https://proxy.example.com', port: 1080 },
    { protocol: 'http', host: 'proxy.example.com/path', port: 8080 },
    { protocol: 'socks5', host: 'proxy.example.com', port: 0 },
    { protocol: 'socks5', host: 'proxy.example.com', port: 65536 },
    { protocol: 'socks5', host: 'proxy.example.com', port: 10.5 },
    { protocol: 'socks5', host: 'proxy.example.com', port: 'abc' },
    { proxyId: 'direct', protocol: 'socks5', host: '', port: 0 },
  ];
  for (const profile of invalid) {
    assert.throws(() => electronProxyConfig(profile), /[\u0600-\u06FF]/, JSON.stringify(profile));
    assert.throws(() => proxyRulesForSession(profile), /[\u0600-\u06FF]/, JSON.stringify(profile));
  }
  // Direct is not a proxy to probe/verify, whatever proxyId says.
  assert.throws(() => requireProxyProfile({ proxyId: 'manual', protocol: 'direct', host: 'h.example', port: 1 }), /[\u0600-\u06FF]/);
  assert.deepEqual(requireProxyProfile(socks), { protocol: 'socks5', host: 'proxy.example.com', port: 1080 });
});

test('resolvedProxyMatchesProfile accepts exactly the profile proxy', () => {
  assert.equal(resolvedProxyMatchesProfile(socks, 'SOCKS5 proxy.example.com:1080'), true);
  assert.equal(resolvedProxyMatchesProfile(socks, 'socks5 PROXY.example.COM:1080'), true);
  assert.equal(resolvedProxyMatchesProfile(socks, '  SOCKS5 proxy.example.com.:1080  '), true);
  assert.equal(resolvedProxyMatchesProfile(http, 'PROXY 203.0.113.7:8080'), true);
  assert.equal(resolvedProxyMatchesProfile(http, 'HTTPS 203.0.113.7:8080'), true);
  assert.equal(
    resolvedProxyMatchesProfile({ protocol: 'socks5', host: '2001:0db8:0000::1', port: 1080 }, 'SOCKS5 [2001:db8::1]:1080'),
    true
  );
});

test('resolvedProxyMatchesProfile rejects DIRECT, empty, wrong type/host/port, fallbacks', () => {
  const rejectedForSocks = [
    'DIRECT',
    'direct',
    '',
    '   ',
    null,
    undefined,
    42,
    'SOCKS5 proxy.example.com:1081', // wrong port
    'SOCKS5 other.example.com:1080', // wrong host
    'PROXY proxy.example.com:1080', // wrong type
    'HTTPS proxy.example.com:1080', // wrong type
    'SOCKS proxy.example.com:1080', // SOCKS4, wrong type
    'SOCKS4 proxy.example.com:1080',
    'SOCKS5 proxy.example.com', // no port
    'SOCKS5 proxy.example.com:0',
    'SOCKS5 proxy.example.com:99999',
    'SOCKS5 proxy.example.com:1080; DIRECT', // fallback to direct
    'DIRECT; SOCKS5 proxy.example.com:1080',
    'SOCKS5 proxy.example.com:1080; SOCKS5 proxy.example.com:1080',
    'garbage',
  ];
  for (const resolved of rejectedForSocks) {
    assert.equal(resolvedProxyMatchesProfile(socks, resolved), false, String(resolved));
    assert.throws(() => assertResolvedProxyMatchesProfile(socks, resolved), /resolveProxy/, String(resolved));
  }
  assert.equal(resolvedProxyMatchesProfile(http, 'SOCKS5 203.0.113.7:8080'), false);
  assert.equal(resolvedProxyMatchesProfile(http, 'PROXY 203.0.113.7:3128'), false);
  assert.equal(resolvedProxyMatchesProfile(http, 'PROXY 198.51.100.9:8080'), false);
  assert.equal(resolvedProxyMatchesProfile(http, 'DIRECT'), false);
  // A direct profile has nothing to verify; DIRECT is not a verified proxy.
  assert.equal(resolvedProxyMatchesProfile({ protocol: 'direct' }, 'DIRECT'), false);
  assert.doesNotThrow(() => assertResolvedProxyMatchesProfile(socks, 'SOCKS5 proxy.example.com:1080'));
  assert.doesNotThrow(() => assertResolvedProxyMatchesProfile(http, 'PROXY 203.0.113.7:8080'));
});

test('parseResolvedProxy parses single entries only', () => {
  assert.deepEqual(parseResolvedProxy('DIRECT'), { type: 'DIRECT', host: '', port: 0 });
  assert.deepEqual(parseResolvedProxy('SOCKS5 [2001:db8::1]:1080'), { type: 'SOCKS5', host: '2001:db8::1', port: 1080 });
  assert.equal(parseResolvedProxy(''), null);
  assert.equal(parseResolvedProxy('PROXY h.example:8080; DIRECT'), null);
  assert.equal(parseResolvedProxy('PROXY h.example'), null);
});

test('proxyAuthMatchesProfile answers only this profile proxy challenge', () => {
  assert.equal(proxyAuthMatchesProfile(http, { isProxy: true, host: '203.0.113.7', port: 8080 }), true);
  assert.equal(proxyAuthMatchesProfile(http, { isProxy: true }), true);
  assert.equal(proxyAuthMatchesProfile(http, { isProxy: true, host: '198.51.100.9', port: 8080 }), false);
  assert.equal(proxyAuthMatchesProfile(http, { isProxy: true, host: '203.0.113.7', port: 3128 }), false);
  assert.equal(proxyAuthMatchesProfile(http, { isProxy: false, host: '203.0.113.7', port: 8080 }), false);
  assert.equal(proxyAuthMatchesProfile(http, null), false);
  assert.equal(proxyAuthMatchesProfile({ protocol: 'direct' }, { isProxy: true }), false);
});
