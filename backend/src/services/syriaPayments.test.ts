jest.mock('../config', () => ({
  __esModule: true,
  default: { payments: { syria: { token: 'test-key', baseUrl: 'https://apisyria.com/api/v1', timeoutMs: 1000 } } },
}));
jest.mock('./platformSettings', () => ({ getPlatformSetting: jest.fn(async () => null) }));

import { verifyUsdtBep20 } from './syriaPayments';

const TX = `0x${'ab'.repeat(32)}`;
const ADDRESS = '0x1111111111111111111111111111111111111111';

const providerResponse = (datetime: string) => ({
  success: true,
  data: {
    network: 'bep20',
    token: 'USDT',
    address: ADDRESS,
    transactions: [{ txid: TX, to: ADDRESS, amount: '13.7', token: 'USDT', network: 'bep20', datetime }],
  },
});

beforeEach(() => {
  global.fetch = jest.fn(async (input) => {
    const url = new URL(String(input));
    expect(url.searchParams.get('resource')).toBe('usdt');
    expect(url.searchParams.get('action')).toBe('find_tx');
    expect(url.searchParams.get('network')).toBe('bep20');
    expect(url.searchParams.get('address')).toBe(ADDRESS);
    expect(url.searchParams.get('tx')).toBe(TX.toUpperCase());
    return new Response(JSON.stringify(providerResponse('2026-12-28 12:00:00')), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
});

describe('USDT BEP20 API Syria verification', () => {
  it('uses the documented usdt/find_tx contract and accepts a transfer within 20 minutes', async () => {
    await expect(verifyUsdtBep20(13.7, TX.toUpperCase(), ADDRESS, '2026-12-28T08:45:00.000Z')).resolves.toMatchObject({ ok: true, externalRef: TX.toUpperCase() });
  });

  it('rejects a transfer more than 20 minutes before or after the request', async () => {
    await expect(verifyUsdtBep20(13.7, TX, ADDRESS, '2026-12-28T08:39:00.000Z')).resolves.toMatchObject({ ok: false, reason: 'outside_time_window' });
    await expect(verifyUsdtBep20(13.7, TX, ADDRESS, '2026-12-28T09:21:00.000Z')).resolves.toMatchObject({ ok: false, reason: 'outside_time_window' });
  });
});
