jest.mock('./platformSettings', () => ({ getPlatformSetting: async (key: string) => (key === 'syria_api_key' ? 'test-key' : null) }));

process.env.ENCRYPTION_KEY = 'test-encryption-key-32-bytes-long';

import { verifyUsdtBep20 } from './syriaPayments';

const WALLET = '0x1111111111111111111111111111111111111111';
const TXID = `0x${'ab'.repeat(32)}`;
// Response shape from the API SYRIA documentation; datetime is Syria time (UTC+3).
const transfer = { txid: TXID, from: `0x${'2'.repeat(40)}`, to: WALLET, amount: '13.7042', token: 'USDT', network: 'bep20', datetime: '2026-05-01 10:15:00' };
const reply = (transactions: unknown[]) => jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true, data: { transactions, count: transactions.length } }) } as any);
const check = (amount = 13.7042, createdAt = '2026-05-01T07:05:00Z') => verifyUsdtBep20(amount, TXID, WALLET, createdAt);

afterEach(() => jest.restoreAllMocks());

describe('USDT BEP20 lookup', () => {
  it('calls the documented endpoint and accepts a matching transfer', async () => {
    const spy = reply([transfer]);
    expect(await check()).toMatchObject({ ok: true, chainAmount: 13.7042, chainTime: '2026-05-01T07:15:00.000Z' });
    const url = new URL(String(spy.mock.calls[0][0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ resource: 'usdt', action: 'find_tx', network: 'bep20', address: WALLET, tx: TXID });
  });

  it('refuses a wrong amount, an older transfer, another wallet and an empty result', async () => {
    reply([transfer]);
    expect(await check(13.7)).toMatchObject({ ok: false, reason: 'amount_mismatch', chainAmount: 13.7042 });
    expect(await check(13.7042, '2026-05-01T08:00:00Z')).toMatchObject({ ok: false, reason: 'outside_time_window' });
    reply([{ ...transfer, to: `0x${'3'.repeat(40)}` }]);
    expect(await check()).toMatchObject({ ok: false, reason: 'not_found' });
    reply([]);
    expect(await check()).toMatchObject({ ok: false, reason: 'not_found' });
  });
});
