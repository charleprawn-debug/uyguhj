import express from 'express';
import request from 'supertest';

jest.mock('../middleware/auth', () => ({ requireAuth: (req: any, _res: any, next: any) => { req.user = { id: 'user-1' }; next(); } }));

const mockDb = { rpc: [] as any[], reply: {} as any, inviter: null as any, inserted: [] as any[], created: 0 };
jest.mock('../utils/supabase', () => ({
  supabaseClient: {},
  supabaseAdmin: {
    auth: { admin: { createUser: async () => { mockDb.created++; return { data: { user: { id: 'auth-1' } }, error: null }; } } },
    from: (table: string) => {
      const chain: any = {};
      for (const key of ['select', 'eq']) chain[key] = () => chain;
      chain.insert = (row: any) => { mockDb.inserted.push(row); return chain; };
      chain.maybeSingle = async () => ({ data: table === 'users' ? mockDb.inviter : { network: 'BEP20' }, error: null });
      chain.single = async () => ({ data: { id: 'new' }, error: null });
      return chain;
    },
    rpc: async (fn: string, args: any) => { mockDb.rpc.push({ fn, args }); return { data: [mockDb.reply], error: null }; },
  },
}));

import router, { referralAdminRouter, maskEmail } from './referrals';
import authRouter from './auth';

const app = express();
app.use(express.json());
app.use('/referrals', router);
app.use('/admin', referralAdminRouter);
app.use('/auth', authRouter);

const METHOD = '11111111-1111-4111-8111-111111111111';
const ADDRESS = `0x${'a'.repeat(40)}`;
const withdraw = (body: object) => request(app).post('/referrals/withdrawals').send({ methodId: METHOD, amount: 7, address: ADDRESS, ...body });

beforeEach(() => { mockDb.rpc.length = 0; mockDb.inserted.length = 0; mockDb.created = 0; mockDb.inviter = null; mockDb.reply = { success: true, message: 'CREATED', request_id: 'w1', new_balance: 3 }; });

describe('referral withdrawals', () => {
  it('passes the request of the signed-in user to the database', async () => {
    await withdraw({}).expect(201);
    expect(mockDb.rpc[0].args).toMatchObject({ p_user_id: 'user-1', p_amount: 7, p_address: ADDRESS });
  });

  it.each([{ amount: 0 }, { amount: -5 }, { amount: 'x' }, { address: '' }, { address: '0x123' }, { methodId: 'nope' }])('rejects %p before touching the balance', async (body) => {
    await withdraw(body).expect(400);
    expect(mockDb.rpc).toHaveLength(0);
  });

  it('reports an insufficient balance', async () => {
    mockDb.reply = { success: false, message: 'INSUFFICIENT_BALANCE' };
    const res = await withdraw({}).expect(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_BALANCE');
  });

  it('requires a reason to reject', async () => {
    await request(app).post(`/admin/withdrawals/${METHOD}/review`).send({ decision: 'reject', note: '  ' }).expect(400);
    expect(mockDb.rpc).toHaveLength(0);
  });
});

describe('registration with an invite code', () => {
  const register = (referralCode?: string) => request(app).post('/auth/register').send({ email: 'a@b.com', password: 'password1', referralCode });

  it('links the new account to the inviter', async () => {
    mockDb.inviter = { id: 'inviter-1' };
    await register(' abc12345 ').expect(201);
    expect(mockDb.inserted[0].referred_by).toBe('inviter-1');
  });

  it('stays optional', async () => {
    await register().expect(201);
    expect(mockDb.inserted[0]).not.toHaveProperty('referred_by');
  });

  it.each(['***', 'ABCD1234'])('creates nothing for the unknown code %s', async (code) => {
    await register(code).expect(422);
    expect(mockDb.created).toBe(0);
  });
});

it('hides most of an invited user email', () => {
  expect(maskEmail('someone@example.com')).toBe('so***@example.com');
});
