'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const billing = require('../src/lib/billing');
const { BillingService } = require('../src/main/billing');

const overviewData = (extra) => Object.assign({
  plans: [{ id: 'p1', name: 'A', price: 5, duration_days: 30, profile_limit: 2 }],
  activePlan: { id: 'p1', name: 'A', profile_limit: 2 },
  profileCount: 0,
  walletBalance: 10,
}, extra);

function service(api) {
  const bucket = {};
  let email = 'a@x.com';
  const svc = new BillingService({
    api, getEmail: () => email, store: { account: () => bucket, saveData: () => {} },
  });
  return { svc, bucket, setEmail: (value) => { email = value; } };
}

test('profile creation is limited by the plan and fails closed', () => {
  const overview = billing.normalizeOverview(overviewData());
  assert.equal(billing.profileCreationBlock(overview, 1), '');
  assert.match(billing.profileCreationBlock(overview, 2), /حد 2/);
  assert.match(billing.profileCreationBlock({ ...overview, profileCount: 2 }, 0), /حد 2/);
  assert.match(billing.profileCreationBlock(billing.normalizeOverview({}), 0), /لا توجد باقة/);
  assert.ok(billing.profileCreationBlock(null, 0));
});

test('an unreachable server blocks creation even with a cached plan', async () => {
  let online = true;
  const { svc } = service({ loadSubscriptionOverview: async () => {
    if (!online) throw new Error('offline');
    return overviewData();
  } });
  await svc.assertCanCreate(0);
  online = false;
  await assert.rejects(svc.assertCanCreate(0), /تعذر التحقق/);
});

test('amounts and TXIDs are validated and canonicalised', () => {
  assert.equal(billing.parseAmount('12.5'), 12.5);
  for (const bad of ['0', '-1', '1e9', 'abc', '']) assert.throws(() => billing.parseAmount(bad));
  const hash = 'ab'.repeat(32);
  assert.equal(billing.parseTxid(' 0X' + hash.toUpperCase() + ' '), '0x' + hash);
  assert.throws(() => billing.parseTxid('0x1234'));
});

test('a pending top-up is kept until verified and blocks a second one', async () => {
  let status = 'pending';
  const { svc, bucket } = service({
    createWalletTopup: async () => ({ id: 'r1', payment: { address: '0xaddr', payAmount: 10 } }),
    verifyWalletTopup: async () => { if (status === 'pending') throw new Error('لم يتم العثور'); return { data: { status } }; },
    loadSubscriptionOverview: async () => overviewData(),
  });
  await svc.createTopup('10');
  assert.equal(bucket.pendingTopup.address, '0xaddr');
  await assert.rejects(svc.createTopup('10'), /قيد الانتظار/);
  await assert.rejects(svc.verifyTopup('ab'.repeat(32)));
  assert.equal(bucket.pendingTopup.id, 'r1');
  status = 'verified';
  assert.equal((await svc.verifyTopup('ab'.repeat(32))).verified, true);
  assert.equal(bucket.pendingTopup, null);
});

test('double purchase is refused and a late overview never leaks across accounts', async () => {
  let release;
  let purchases = 0;
  const { svc, setEmail } = service({
    loadSubscriptionOverview: async () => overviewData(),
    purchasePlan: () => { purchases += 1; return new Promise((resolve) => { release = resolve; }); },
  });
  await svc.refresh();
  const first = svc.purchase('p1');
  await assert.rejects(svc.purchase('p1'), /جارية/);
  release({});
  await first;
  assert.equal(purchases, 1);
  setEmail('b@x.com');
  assert.equal(svc.publicState().overview, null);
});
