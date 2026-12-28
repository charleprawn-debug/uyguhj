'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { translate, DICTIONARY } = require('../src/renderer/i18n');
const { ApiClient } = require('../src/main/api');

test('portal translation: exact, pattern, joined and unknown text', () => {
  assert.equal(translate('مزامنة الكل', 0), 'Sync all');
  assert.equal(translate('عرض 2 من 5', 0), 'Showing 2 of 5');
  assert.equal(translate('الرصيد 4 USD', 0), 'Balance 4 USD');
  assert.equal(translate('لا توجد باقة نشطة · الرصيد 4 USD — اختر باقتك', 0),
    'No active package · Balance 4 USD — choose a package');
  assert.equal(translate('اسم مستخدم ما', 0), 'اسم مستخدم ما');
  assert.equal(translate('مزامنة الكل', -1), 'مزامنة الكل');
  Object.values(DICTIONARY).forEach((pair) => assert.ok(pair[0] && pair[1]));
});

test('every element id the portal scripts use exists in portal.html', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer');
  const html = fs.readFileSync(path.join(dir, 'portal.html'), 'utf8');
  for (const file of ['account.js', 'referrals.js']) {
    const script = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const [, id] of script.matchAll(/\$\('([a-z0-9-]+)'\)/g)) {
      assert.ok(html.includes('id="' + id + '"'), file + ' → ' + id);
    }
  }
});

test('registration sends an invite code only when one was typed', async () => {
  const bodies = [];
  const client = new ApiClient({ getAuth: () => ({}) });
  client.request = async (url, options) => { bodies.push({ url, body: options.body }); return { data: {} }; };
  await client.register('n', 'a@b.co', 'password1', ' ab12 ');
  await client.register('n', 'a@b.co', 'password1', '');
  const registrations = bodies.filter((entry) => entry.url === '/auth/register');
  assert.equal(registrations[0].body.referralCode, 'AB12');
  assert.equal('referralCode' in registrations[1].body, false);
});

test('a short count pattern does not swallow a whole sentence', () => {
  const sentence = 'وصلت إلى حد 3 بروفايل';
  assert.equal(translate(sentence, 0), sentence);
  assert.equal(translate('3 بروفايل', 0), '3 profiles');
});

const net = require('node:net');
const { startSocksForwarder } = require('../src/lib/socksForwarder');

const listen = (handler) => new Promise((resolve) => {
  const server = net.createServer(handler);
  server.listen(0, '127.0.0.1', () => resolve(server));
});

/** Upstream that never asks for credentials; `reply` is its CONNECT status. */
const fakeUpstream = (reply, seen) => listen((socket) => {
  seen.push(socket);
  let step = 0;
  socket.on('error', () => {});
  socket.on('data', () => {
    step += 1;
    if (step === 1) socket.write(Buffer.from([5, 0]));
    else if (step === 2) socket.write(Buffer.from([5, reply, 0, 1, 0, 0, 0, 0, 0, 0]));
  });
});

test('proxy that asks for no credentials works, and a hang-up frees the tunnel', async () => {
  const seen = [];
  const upstream = await fakeUpstream(0, seen);
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.address().port, username: 'u', password: 'p', lingerTimeoutMs: 50,
  });
  assert.equal(await forwarder.verify({ host: 'example.com' }), true);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(seen[0].destroyed || seen[0].readableEnded, true);
  await forwarder.close();
  upstream.close();
});

test('a failed tunnel is explained per destination', async () => {
  const refusing = await fakeUpstream(5, []);
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: refusing.address().port, username: 'u', password: 'p',
  });
  await assert.rejects(forwarder.verify({ host: 'blocked.example' }));
  assert.match(forwarder.failureMessageFor('BLOCKED.example'), /رفض الموقع المطلوب/);
  assert.equal(forwarder.failureMessageFor('other.example'), null);
  await forwarder.close();
  refusing.close();

  const down = await startSocksForwarder({ host: '127.0.0.1', port: 1, username: 'u', password: 'p' });
  await assert.rejects(down.verify({ host: 'example.com' }));
  assert.match(down.failureMessageFor('example.com'), /تعذّر الوصول إلى خادم/);
  await down.close();
});

test('a pattern containing the separator wins over segment splitting', () => {
  assert.equal(translate('متزامن · سطح المكتب v2', 0), 'Synced · desktop v2');
});
