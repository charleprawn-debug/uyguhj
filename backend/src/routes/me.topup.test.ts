import express from 'express';
import request from 'supertest';

jest.mock('../middleware/auth', () => ({ requireAuth: (req: any, _res: any, next: any) => { req.user = { id: 'user-1' }; next(); } }));
jest.mock('../utils/encryption', () => ({ encryptionService: {} }));
jest.mock('../services/proxyCheap', () => ({ proxyCheapService: {} }));
jest.mock('../services/proxySeller', () => ({ proxySellerService: {} }));
jest.mock('../services/syriaPayments', () => ({ verifyUsdtBep20: jest.fn(), verifyShamCash: jest.fn(), verifySyriatel: jest.fn() }));

const mockCalls = { or: [] as string[], update: [] as any[] };
const mockRpc = jest.fn(async (..._args: any[]) => ({ data: [{ success: true }], error: null }));
let mockCredited: Array<{ id: string }> = [];
jest.mock('../utils/supabase', () => ({
  supabaseAdmin: {
    rpc: (...args: any[]) => mockRpc(...args),
    from: () => {
      let updating = false;
      const chain: any = {};
      for (const key of ['select', 'eq', 'neq', 'ilike', 'is', 'gt', 'order']) chain[key] = () => chain;
      chain.or = (filter: string) => { mockCalls.or.push(filter); return chain; };
      chain.limit = async () => ({ data: mockCredited, error: null });
      chain.update = (patch: any) => { updating = true; mockCalls.update.push(patch); return chain; };
      chain.single = async () => ({ data: { id: 'r1', status: 'pending', method_code: 'usdt_bep20', submitted_amount: 10.0042, address: '0xabc' }, error: null });
      chain.maybeSingle = async () => ({ data: updating ? { id: 'r1' } : null, error: null });
      chain.then = (resolve: any) => resolve({ data: [], error: null });
      return chain;
    },
  },
}));

import router from './me';
import { verifyUsdtBep20 } from '../services/syriaPayments';

const verifier = verifyUsdtBep20 as jest.Mock;
const app = express(); app.use(express.json()); app.use('/me', router);
const verify = (transactionReference: string) => request(app).post('/me/wallet/top-up/requests/r1/verify').send({ transactionReference });
const HASH = 'ab'.repeat(32);

beforeEach(() => { mockCalls.or.length = 0; mockCalls.update.length = 0; mockCredited = []; mockRpc.mockClear(); verifier.mockReset(); });

describe('USDT BEP20 top-up verification', () => {
  it.each([`0x${HASH}`, `0X${HASH.toUpperCase()}`, HASH])('treats %s as the same, already credited transfer', async (value) => {
    mockCredited = [{ id: 'other' }];
    const res = await verify(value).expect(409);
    expect(res.body.error.code).toBe('DUPLICATE_TRANSACTION_REFERENCE');
    expect(mockCalls.or[0]).toBe(`transaction_reference.ilike.0x${HASH},provider_reference.ilike.0x${HASH}`);
    expect(mockCalls.update).toHaveLength(0);
  });

  it('sends an unconfirmed transfer to the admin without reserving its number', async () => {
    verifier.mockResolvedValue({ ok: false, reason: 'not_found' });
    const res = await verify(HASH).expect(200);
    expect(res.body.data.status).toBe('pending');
    expect(mockCalls.update).toHaveLength(1);
    expect(mockCalls.update[0]).toMatchObject({ verification_source: 'manual_review', provider_payload: { claimedTxid: `0x${HASH}`, reviewReason: 'not_found' } });
    expect(mockCalls.update[0].transaction_reference).toBeUndefined();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('reserves the number and credits a confirmed transfer', async () => {
    verifier.mockResolvedValue({ ok: true, externalRef: `0x${HASH}`, chainAmount: 10.0042 });
    const res = await verify(HASH).expect(200);
    expect(res.body.data.status).toBe('verified');
    expect(mockCalls.update[0].transaction_reference).toBe(`0x${HASH}`);
    expect(mockRpc).toHaveBeenCalledWith('approve_wallet_topup', expect.objectContaining({ p_request_id: 'r1' }));
  });

  it.each([`0x-${HASH}`, `0x${HASH}.`, `0x${HASH.slice(2)}`])('rejects the malformed reference %s', async (value) => {
    await verify(value).expect(400);
    expect(mockCalls.update).toHaveLength(0);
  });
});
