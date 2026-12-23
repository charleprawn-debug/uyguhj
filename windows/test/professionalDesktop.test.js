'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sessionPolicy = require('../src/main/sessionPolicy');
const library = require('../src/lib/library');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('viewport follows the real window, not the fingerprint preset', () => {
  const desktop = { kind: 'desktop', os: 'Windows 11', width: 1920, height: 1080, pixelRatio: 1 };
  assert.deepEqual(
    sessionPolicy.viewportForBounds(desktop, { width: 1280, height: 770 }),
    { width: 1280, height: 770 });
  assert.deepEqual(
    sessionPolicy.viewportForBounds(desktop, { width: 900, height: 582 }),
    { width: 900, height: 582 });
  // No usable bounds: preset fallback (pre-layout / unit contexts).
  const fallback = sessionPolicy.viewportForBounds(desktop, null);
  assert.equal(fallback.width, 1920);
  assert.ok(fallback.height < 1080);
});

test('mobile viewport is the phone, capped by the view', () => {
  const mobile = { kind: 'mobile', width: 412, height: 915, pixelRatio: 2.625 };
  assert.deepEqual(
    sessionPolicy.viewportForBounds(mobile, { width: 1400, height: 900 }),
    { width: 412, height: 859 });
  assert.deepEqual(
    sessionPolicy.viewportForBounds(mobile, { width: 380, height: 700 }),
    { width: 380, height: 700 });
});

test('injection leaves inner/outer native; metrics use the view size', () => {
  const inject = read('src/lib/inject.js');
  assert.ok(!inject.includes("defineGetter(globalThis, 'innerWidth'"));
  assert.ok(!inject.includes("defineGetter(globalThis, 'outerWidth'"));
  const policy = read('src/main/sessionPolicy.js');
  assert.ok(policy.includes('const view = viewportForBounds(identity, viewport);'));
  assert.ok(policy.includes('width: view.width'));
  const manager = read('src/main/browserWindow.js');
  assert.ok(manager.includes('scheduleMetrics'));
  assert.ok(manager.includes("win.on('maximize'"));
  assert.ok(manager.includes("wc.on('enter-html-full-screen'"));
});

test('pinned tabs and per-origin zoom are local prefs, never in codec v1', () => {
  const lib = {
    ...library.defaultLibrary(),
    tabs: [{ url: 'https://example.com/', title: 'x', pinned: true }],
    zoomByOrigin: { 'https://example.com': 1, 'javascript:alert(1)': 2, 'https://a.b': 99 },
  };
  const encoded = library.encodeLibrary('profile-1', lib);
  assert.ok(!encoded.includes('pinned'));
  assert.ok(!encoded.includes('zoomByOrigin'));
  assert.deepEqual(library.sanitizeZoomByOrigin(lib.zoomByOrigin), {
    'https://example.com': 1,
    'https://a.b': 5,
  });
  // Decoding tolerates the fields if a future codec adds them.
  const decoded = library.decodeLibrary('profile-1', JSON.stringify({
    version: 1,
    profile: library.profileKey('profile-1'),
    tabs: [{ url: 'https://example.com/', title: 'x', pinned: true }],
    zoomByOrigin: { 'https://example.com': -1 },
  }));
  assert.equal(decoded.tabs[0].pinned, true);
  assert.equal(decoded.zoomByOrigin['https://example.com'], -1);
});

test('standard shortcuts: reopen closed, private, print, save, fullscreen', () => {
  const manager = read('src/main/browserWindow.js');
  assert.ok(manager.includes("input.shift && key === 't') { this.reopenClosedTab(ctx)"));
  assert.ok(manager.includes("input.shift && key === 'n')"));
  assert.ok(manager.includes("key === 'p') { this.printTab"));
  assert.ok(manager.includes("key === 'f11'"));
  assert.ok(manager.includes('page-favicon-updated'));
  // Favicon must go through the profile session, never the chrome renderer.
  assert.ok(manager.includes('ses.fetch(url'));
});
