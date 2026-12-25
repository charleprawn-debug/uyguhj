'use strict';
/* Wallet and subscription state for the signed-in account (main process). */
const billing = require('../lib/billing');

class BillingService {
  constructor({ api, store, getEmail }) {
    this.api = api;
    this.store = store;
    this.email = getEmail;
    this.overview = null;
    this.overviewEmail = '';
    this.purchasing = false;
    this.creating = false;
    this.verifying = false;
  }

  reset() {
    this.overview = null;
    this.overviewEmail = '';
  }

  pendingTopup() {
    return this.email() ? this.store.account(this.email()).pendingTopup || null : null;
  }

  setPendingTopup(email, value) {
    this.store.account(email).pendingTopup = value;
    this.store.saveData();
  }

  publicState() {
    const current = this.overviewEmail === this.email() ? this.overview : null;
    return { overview: current, pendingTopup: this.pendingTopup() };
  }

  async refresh() {
    const email = this.email();
    const data = await this.api.loadSubscriptionOverview();
    // Never attach a late response to a different (or signed-out) account.
    if (email && email === this.email()) {
      this.overview = billing.normalizeOverview(data);
      this.overviewEmail = email;
    }
    return this.publicState();
  }

  /** Throws unless the active plan has room for one more profile. */
  async assertCanCreate(localCount) {
    try { await this.refresh(); } catch (_) { this.reset(); }
    const reason = billing.profileCreationBlock(this.publicState().overview, localCount);
    if (reason) throw new Error(reason);
  }

  async createTopup(amount) {
    const value = billing.parseAmount(amount);
    if (this.pendingTopup()) throw new Error('لديك طلب شحن قيد الانتظار؛ أكمله أو ألغه أولًا.');
    if (this.creating) throw new Error('جارٍ إنشاء طلب الشحن…');
    this.creating = true;
    try {
      const email = this.email();
      const data = await this.api.createWalletTopup(billing.TOPUP_METHOD, value);
      this.setPendingTopup(email, billing.normalizeTopup(data, value));
      return this.publicState();
    } finally {
      this.creating = false;
    }
  }

  cancelTopup() {
    if (this.email()) this.setPendingTopup(this.email(), null);
    return this.publicState();
  }

  async verifyTopup(txid) {
    const pending = this.pendingTopup();
    if (!pending) throw new Error('لا يوجد طلب شحن قيد الانتظار.');
    const reference = billing.parseTxid(txid);
    if (this.verifying) throw new Error('جارٍ التحقق من المعاملة…');
    this.verifying = true;
    try {
      const email = this.email();
      const result = await this.api.verifyWalletTopup(pending.id, reference);
      const verified = Boolean(result.data && result.data.status === 'verified');
      if (verified) {
        this.setPendingTopup(email, null);
        await this.refresh().catch(() => {});
      }
      return {
        verified,
        message: String(result.message || 'تم إرسال الطلب للتحقق. سيظهر الرصيد بعد تأكيد المعاملة.'),
      };
    } finally {
      this.verifying = false;
    }
  }

  async purchase(planId) {
    if (this.purchasing) throw new Error('عملية الشراء جارية بالفعل.');
    const overview = this.publicState().overview;
    if (!overview || !overview.plans.some((plan) => plan.id === planId)) {
      throw new Error('هذه الباقة غير متاحة حاليًا. حدّث الصفحة.');
    }
    this.purchasing = true;
    try {
      await this.api.purchasePlan(planId);
      // The debit already happened: a failed refresh must not read as a failed purchase.
      await this.refresh().catch(() => this.reset());
      return this.publicState();
    } finally {
      this.purchasing = false;
    }
  }
}

module.exports = { BillingService };
