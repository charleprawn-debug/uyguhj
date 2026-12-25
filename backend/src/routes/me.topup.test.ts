import express from 'express';
import request from 'supertest';

jest.mock('../middleware/auth', () => ({ requireAuth: (req: any, _res: any, next: any) => { req.user = { id: 'user-1' }; next(); } }));
jest.mock('../utils/encryption', () => ({ encryptionService: {} }));
jest.mock('../services/proxyCheap', () => ({ proxyCheapService: {} }));
jest.mock('../services/proxySeller', () => ({ proxySellerService: {} }));
jest.mock('../services/syriaPayments', () => ({ verifyUsdtBep20: jest.fn(), verifyShamCash: jest.fn(), verifySyriatel: jest.fn() }));

const mockCalls = { or: [] as string[], update: [] as any[] };
let mockDuplicates: Array<{ id: string }> = [];
jest.mock('../utils/supabase', () => ({
  supabaseAdmin: {
    from: () => {
      const chain: any = {};
      for (const key of ['select', 'eq', 'neq']) chain[key] = () => chain;
      chain.or = (filter: string) => { mockCalls.or.push(filter); return chain; };
      chain.limit = async () => ({ data: mockDuplicates, error: null });
      chain.update = (patch: any) => { mockCalls.update.push(patch); return chain; };
      chain.single = async () => ({ data: { id: 'r1', status: 'pending', method_code: 'usdt_bep20', submitted_amount: 10 }, error: null });
      return chain;
    },
  },
}));

import router from './me';

const app = express(); app.use(express.json()); app.use('/me', router);
const verify = (transactionReference: string) => request(app).post('/me/wallet/top-up/requests/r1/verify').send({ transactionReference });
const HASH = 'ab'.repeat(32);

beforeEach(() => { mockCalls.or.length = 0; mockCalls.update.length = 0; mockDuplicates = []; });

describe('USDT BEP20 TXID canonicalisation', () => {
  it.each([`0x${HASH}`, `0X${HASH.toUpperCase()}`, HASH])('treats %s as the same, already used transfer', async (value) => {
    mockDuplicates = [{ id: 'other' }];
    const res = await verify(value).expect(409);
    expect(res.body.error.code).toBe('DUPLICATE_TRANSACTION_REFERENCE');
    expect(mockCalls.or[0]).toBe(`transaction_reference.ilike.0x${HASH},provider_reference.ilike.0x${HASH}`);
    expect(mockCalls.update).toHaveLength(0);
  });

  it.each([`0x-${HASH}`, `0x${HASH}.`, `0x${HASH.slice(2)}`])('rejects the malformed reference %s', async (value) => {
    await verify(value).expect(400);
    expect(mockCalls.update).toHaveLength(0);
  });
});
