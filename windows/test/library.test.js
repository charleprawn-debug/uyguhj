'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  defaultLibrary, encodeLibrary, decodeLibrary, profileKey, webAddress,
  sanitizeFileName, safePage,
} = require('../src/lib/library');

test('profileKey is SHA-256 hex of the profile id (BrowserPolicy)', () => {
  assert.equal(profileKey('abc'),
    crypto.createHash('sha256').update('abc', 'utf8').digest('hex'));
  assert.throws(() => profileKey(''));
  assert.throws(() => profileKey('x'.repeat(257)));
});

test('library codec round-trips all fields', () => {
  const lib = {
    ...defaultLibrary(),
    bookmarks: [{ url: 'https://example.com/', title: 'Example', time: 100 }],
    history: [
      { url: 'https://example.com/a', title: 'A', time: 200 },
      { url: 'https://example.com/b', title: 'B', time: 300 },
    ],
    tabs: [{ url: 'https://example.com/', title: 'Example' }, { url: 'about:blank', title: '' }],
    selectedTab: 1,
    theme: 'dark',
    searchEngine: 'duckduckgo',
    restoreTabs: false,
    rememberHistory: false,
    downloads: [{
      name: 'file.pdf', uri: 'C:\\Users\\x\\Downloads\\file.pdf',
      sourceUrl: 'https://example.com/file.pdf', mimeType: 'application/pdf',
      sizeBytes: 1234, time: 400,
    }],
    desktopMode: true,
  };
  const encoded = encodeLibrary('profile-1', lib);
  const root = JSON.parse(encoded);
  assert.equal(root.version, 1);
  assert.equal(root.profile, profileKey('profile-1'));
  const decoded = decodeLibrary('profile-1', encoded);
  assert.deepEqual(decoded.bookmarks, lib.bookmarks);
  // History comes back newest-first, like Android.
  assert.deepEqual(decoded.history.map((h) => h.url),
    ['https://example.com/b', 'https://example.com/a']);
  assert.deepEqual(decoded.tabs, lib.tabs);
  assert.equal(decoded.selectedTab, 1);
  assert.equal(decoded.theme, 'dark');
  assert.equal(decoded.searchEngine, 'duckduckgo');
  assert.equal(decoded.restoreTabs, false);
  assert.equal(decoded.rememberHistory, false);
  assert.deepEqual(decoded.downloads, lib.downloads);
  assert.equal(decoded.desktopMode, true);
});

test('decodeLibrary rejects version/profile mismatch and junk', () => {
  const encoded = encodeLibrary('profile-1', defaultLibrary());
  assert.throws(() => decodeLibrary('profile-2', encoded), /Profile data mismatch/);
  const root = JSON.parse(encoded);
  root.version = 2;
  assert.throws(() => decodeLibrary('profile-1', JSON.stringify(root)), /version/);
  assert.throws(() => decodeLibrary('profile-1', 'not json'));
  assert.throws(() => decodeLibrary('profile-1', 'x'.repeat(12000001)), /too large/);
});

test('decodeLibrary filters unsafe pages, private tabs, and bad downloads', () => {
  const root = {
    version: 1,
    profile: profileKey('p'),
    bookmarks: [
      { url: 'javascript:alert(1)', title: 'x', time: 1 },
      { url: 'https://ok.example/', title: 'ok', time: 2 },
      { url: 'https://ok.example/', title: 'dupe', time: 3 },
      { url: 'file:///etc/passwd', title: 'x', time: 4 },
    ],
    history: [],
    tabs: [
      { url: 'https://ok.example/', title: 'ok' },
      { url: 'https://secret.example/', title: 's', private: true },
      { url: 'about:blank', title: '' },
    ],
    downloads: [
      { name: 'a.txt', uri: 'javascript:alert(1)', sourceUrl: '', mimeType: '', sizeBytes: 0, time: 0 },
      { name: 'b.txt', uri: 'content://media/external/file/1', sourceUrl: 'javascript:x', mimeType: 'text/plain', sizeBytes: 5, time: 6 },
      { name: 'c.txt', uri: '/data/user/0/app/files/c.txt', sourceUrl: '', mimeType: '', sizeBytes: 0, time: 0 },
      { name: 'd.txt', uri: 'file:///C:/Users/x/d.txt', sourceUrl: '', mimeType: '', sizeBytes: 0, time: 0 },
      { name: 'e.txt', uri: '\\\\server\\share\\e.txt', sourceUrl: '', mimeType: '', sizeBytes: 0, time: 0 },
    ],
    selectedTab: 99,
    theme: 'neon',
    searchEngine: 'bing',
  };
  const lib = decodeLibrary('p', JSON.stringify(root));
  assert.deepEqual(lib.bookmarks.map((b) => b.url), ['https://ok.example/']);
  assert.deepEqual(lib.tabs.map((t) => t.url), ['https://ok.example/', 'about:blank']);
  assert.equal(lib.selectedTab, 1); // clamped
  assert.deepEqual(lib.downloads.map((d) => d.name), ['b.txt', 'c.txt', 'd.txt', 'e.txt']);
  assert.equal(lib.downloads[0].sourceUrl, ''); // unsafe source dropped
  assert.equal(lib.theme, 'system');
  assert.equal(lib.searchEngine, 'google');
});

test('encodeLibrary enforces Android limits', () => {
  const page = { url: 'https://example.com/', title: '', time: 0 };
  assert.throws(
    () => encodeLibrary('p', { ...defaultLibrary(), bookmarks: Array(501).fill(page) }),
    /Bookmark limit/);
  assert.throws(
    () => encodeLibrary('p', { ...defaultLibrary(), history: Array(501).fill(page) }),
    /History limit/);
  const manyTabs = encodeLibrary('p', {
    ...defaultLibrary(), tabs: Array(30).fill({ url: 'about:blank', title: '' }),
  });
  assert.equal(JSON.parse(manyTabs).tabs.length, 24);
});

test('webAddress mirrors BrowserPolicy', () => {
  assert.equal(webAddress('example.com'), 'https://example.com');
  assert.equal(webAddress('https://example.com/path?q=1#frag'), 'https://example.com/path?q=1#frag');
  assert.equal(webAddress('http://example.com:8080/a'), 'http://example.com:8080/a');
  assert.equal(webAddress('//example.com/x'), 'https://example.com/x');
  assert.equal(webAddress('localhost:3000'), 'https://localhost:3000');
  assert.equal(webAddress('example.com:8443/x'), 'https://example.com:8443/x');
  assert.equal(webAddress('192.168.1.1:8080'), 'https://192.168.1.1:8080');
  // Searches: Google by default, duckduckgo/brave on request.
  assert.equal(webAddress('hello world'), 'https://www.google.com/search?q=hello%20world');
  assert.equal(webAddress('hello'), 'https://www.google.com/search?q=hello');
  assert.equal(webAddress('hello world', 'duckduckgo'), 'https://duckduckgo.com/?q=hello%20world');
  assert.equal(webAddress('hello world', 'brave'), 'https://search.brave.com/search?q=hello%20world');
  // Rejected schemes and credential authorities.
  assert.equal(webAddress('javascript:alert(1)'), null);
  assert.equal(webAddress('file:///etc/passwd'), null);
  assert.equal(webAddress('intent://scan#Intent;scheme=zxing;end'), null);
  assert.equal(webAddress('data:text/html,hi'), null);
  assert.equal(webAddress('https://user:pass@example.com/'), null);
  assert.equal(webAddress(''), null);
  assert.equal(webAddress('   '), null);
  assert.equal(webAddress('https://example.com:99999/'), null);
  assert.equal(webAddress('https://my_host.example/'), null);
  // IDN host converts to punycode.
  assert.equal(webAddress('https://münchen.de/'), 'https://xn--mnchen-3ya.de/');
});

test('safePage only accepts canonical http(s) pages', () => {
  assert.equal(safePage('https://example.com/'), true);
  assert.equal(safePage('http://example.com/a?b=c'), true);
  assert.equal(safePage('example.com'), false);
  assert.equal(safePage('javascript:alert(1)'), false);
  assert.equal(safePage('about:blank'), false);
});

test('sanitizeFileName mirrors Android', () => {
  assert.equal(sanitizeFileName('report.pdf'), 'report.pdf');
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFileName('C:\\Users\\x\\evil.exe'), 'evil.exe');
  assert.equal(sanitizeFileName('a<b>c:d"e|f?g*h.txt'), 'abcdefgh.txt');
  assert.equal(sanitizeFileName('...hidden'), 'hidden');
  assert.equal(sanitizeFileName(''), 'download');
  assert.equal(sanitizeFileName('///'), 'download');
  const long = `${'a'.repeat(200)}.pdf`;
  const sanitized = sanitizeFileName(long);
  assert.equal(sanitized.length, 120);
  assert.ok(sanitized.endsWith('.pdf'));
});
