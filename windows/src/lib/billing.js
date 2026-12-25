'use strict';
/* Pure wallet / subscription helpers. Mirrors the Android client contract. */

const TOPUP_METHOD = 'usdt_bep20';

function text(value, max) {
  return value === undefined || value === null ? '' : String(value).slice(0, max || 500);
}

function normalizePlan(row) {
  if (!row || typeof row !== 'object' || !row.id) return null;
  return {
    id: text(row.id, 128),
    name: text(row.name, 200),
    description: text(row.description),
    price: text(row.price === undefined ? '0' : row.price, 40),
    currency: text(row.currency || 'USD', 8),
    durationDays: Number(row.duration_days) || 30,
    profileLimit: Number(row.profile_limit) || 1,
    featured: row.is_featured === true,
  };
}

function normalizeOverview(data) {
  const source = data && typeof data === 'object' ? data : {};
  return {
    plans: (Array.isArray(source.plans) ? source.plans : []).map(normalizePlan).filter(Boolean),
    activePlan: normalizePlan(source.activePlan),
    expiresAt: text(source.activeSubscriptionExpiresAt, 40),
    profileCount: Number(source.profileCount) || 0,
    walletBalance: text(source.walletBalance === undefined ? '0' : source.walletBalance, 40),
  };
}

/** Why one more profile may not be created ('' = allowed). Unknown plan fails closed. */
function profileCreationBlock(overview, localCount) {
  if (!overview) return 'تعذر التحقق من باقتك. تأكد من الاتصال بالإنترنت وحاول مجددًا.';
  if (!overview.activePlan) return 'لا توجد باقة نشطة. اشترك بإحدى الباقات قبل إنشاء بروفايل.';
  const limit = overview.activePlan.profileLimit;
  if (Math.max(Number(localCount) || 0, overview.profileCount) >= limit) {
    return 'وصلت إلى حد ' + limit + ' بروفايل في باقتك الحالية.';
  }
  return '';
}

function parseAmount(value) {
  const cleaned = String(value === undefined || value === null ? '' : value).trim();
  if (!/^\d{1,9}(\.\d{1,8})?$/.test(cleaned) || !(Number(cleaned) > 0)) {
    throw new Error('أدخل مبلغًا صحيحًا أكبر من صفر.');
  }
  return Number(cleaned);
}

function parseTxid(value) {
  const match = /^(?:0x)?([0-9a-f]{64})$/i.exec(String(value || '').trim());
  if (!match) throw new Error('أدخل TXID صالحًا (0x متبوعًا بـ 64 خانة).');
  return '0x' + match[1].toLowerCase();
}

/** The part of a create-request response that must survive an app restart. */
function normalizeTopup(data, amount) {
  const source = data && typeof data === 'object' ? data : {};
  const payment = source.payment || {};
  const method = source.method || {};
  const id = text(source.id, 128);
  if (!id) throw new Error('تعذر إنشاء طلب الشحن.');
  return {
    id,
    amount: text(payment.payAmount || source.submitted_amount || amount, 40),
    address: text(payment.address || method.address, 200).trim(),
    createdAt: text(source.created_at, 40),
  };
}

module.exports = {
  TOPUP_METHOD, normalizePlan, normalizeOverview, profileCreationBlock,
  parseAmount, parseTxid, normalizeTopup,
};
