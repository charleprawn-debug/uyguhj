process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.ENCRYPTION_KEY = 'test-encryption-key-32-bytes-long';

import request from 'supertest';

const mockRpc = jest.fn();

jest.mock('../utils/supabase', () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    auth: { getUser: async () => ({ data: { user: { id: 'auth-1' } }, error: null }) },
    from: () => {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: { id: 'user-1', email: 'a@x.io', role: 'user' }, error: null }),
      };
      return builder;
    },
  },
  supabaseClient: {},
  testSupabaseConnection: async () => true,
}));

const app = require('../index').createApp();
const auth = { Authorization: 'Bearer t' };
const offer = '11111111-1111-1111-1111-111111111111';
const phone = 'a'.repeat(64);

describe('free trial offers', () => {
  beforeEach(() => mockRpc.mockReset());

  it('offers nothing to a client that sends no phone identifier', async () => {
    const res = await request(app).get('/api/v1/me/free-trials').set(auth);
    expect(res.body.data).toEqual([]);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('refuses activation without a phone identifier', async () => {
    const res = await request(app).post(`/api/v1/me/free-trials/${offer}/claim`).set(auth).send({ deviceIds: ['nope'] });
    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('reports a phone that already used the offer', async () => {
    mockRpc.mockResolvedValue({ data: [{ success: false, message: 'DEVICE_USED' }], error: null });
    const res = await request(app).post(`/api/v1/me/free-trials/${offer}/claim`).set(auth).send({ deviceIds: [phone] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DEVICE_USED');
    expect(mockRpc).toHaveBeenCalledWith('claim_free_trial', { p_user_id: 'user-1', p_offer_id: offer, p_devices: [phone] });
  });

  it('keeps the dashboard routes admin only', async () => {
    const res = await request(app).get('/api/v1/admin/free-trials').set(auth);
    expect(res.status).toBe(403);
  });
});
