'use strict';
/**
 * Profile-open must never hang forever (Zorin report: direct profile stuck
 * on «جارٍ الفتح…»). Root cause was CDP Page.enable never answering on a
 * WebContentsView that had not committed a document yet; the fix commits
 * about:blank before attaching, and every external step in the open path
 * carries a hard deadline via util.withTimeout.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { withTimeout } = require('../src/main/util');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('withTimeout resolves fast promises and rejects hung ones with TIMEOUT', async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 1000, 'مهلة'), 42);
  await assert.rejects(
    withTimeout(new Promise(() => {}), 20, 'انتهت مهلة الخطوة.'),
    (error) => error.code === 'TIMEOUT' && /انتهت مهلة/.test(error.message),
  );
  await assert.rejects(
    withTimeout(Promise.reject(new Error('boom')), 1000, 'مهلة'),
    /boom/,
  );
});

test('attachInjection commits about:blank before any CDP command', () => {
  const source = read('src/main/sessionPolicy.js');
  const blankAt = source.indexOf("loadURL('about:blank')");
  const pageEnableAt = source.indexOf("send('Page.enable')");
  assert.ok(blankAt > 0, 'about:blank commit missing');
  assert.ok(pageEnableAt > blankAt, 'Page.enable must come after about:blank');
  assert.match(source, /CDP_COMMAND_TIMEOUT_MS/);
});

test('open path steps carry explicit deadlines and state download cannot block opening', () => {
  const browserWindow = read('src/main/browserWindow.js');
  assert.match(browserWindow, /STATE_DOWNLOAD_TIMEOUT_MS/);
  assert.match(browserWindow, /stateDownloadFailed = true/);
  assert.match(browserWindow, /CHROME_LOAD_TIMEOUT_MS/);
  assert.match(browserWindow, /CREATE_TAB_TIMEOUT_MS/);
  assert.match(browserWindow, /CONFIGURE_SESSION_TIMEOUT_MS/);
  // Close during opening cancels and waits for the open to settle.
  assert.match(browserWindow, /ctx\.cancelled = true;\s*\n\s*await ctx\.openSettled;/);

  const proxyCheck = read('src/main/proxyCheck.js');
  assert.match(proxyCheck, /RESOLVE_PROXY_TIMEOUT_MS/);
  assert.match(proxyCheck, /SET_PROXY_TIMEOUT_MS/);

  const profiles = read('src/main/profiles.js');
  assert.match(profiles, /PROBE_TIMEOUT_MS/);
  // Direct profiles skip the probe entirely: no network wait to open.
  assert.match(profiles, /if \(profile\.protocol !== 'direct'\) \{/);
});
