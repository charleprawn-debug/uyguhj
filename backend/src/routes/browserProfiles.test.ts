process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.ENCRYPTION_KEY = 'test-encryption-key-32-bytes-long';

import crypto from 'crypto';
import request from 'supertest';

const profileRows = new Map<string, Record<string, any>>();
const stateRows = new Map<string, Record<string, any>>();

function keyOf(userId: string, profileId: string) {
  return `${userId}::${profileId}`;
}

jest.mock('../utils/supabase', () => {
  const from = (table: string) => {
    const filters: Record<string, any> = {};
    let mode: 'select' | 'upsert' | 'update' | 'delete' = 'select';
    let payload: any = null;

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        filters[col] = val;
        return builder;
      },
      order: () => builder,
      upsert: (record: any) => {
        mode = 'upsert';
        payload = record;
        return builder;
      },
      update: (record: any) => {
        mode = 'update';
        payload = record;
        return builder;
      },
      delete: () => {
        mode = 'delete';
        return builder;
      },
      maybeSingle: async () => execute(true),
      single: async () => execute(true),
      then: (resolve: any, reject: any) => execute(false).then(resolve, reject),
    };

    async function execute(single: boolean) {
      if (table === 'users') {
        if (filters.auth_id === 'auth-user-1') {
          return { data: { id: 'user-1', auth_id: 'auth-user-1', email: 'owner@kun.app', role: 'user' }, error: null };
        }
        return { data: null, error: null };
      }

      if (table === 'browser_profiles') {
        if (mode === 'upsert') {
          const k = keyOf(payload.user_id, payload.profile_id);
          const existing = profileRows.get(k);
          const merged = {
            created_at: existing?.created_at ?? new Date().toISOString(),
            state_revision: existing?.state_revision ?? 0,
            state_sha256: existing?.state_sha256 ?? '',
            state_size_bytes: existing?.state_size_bytes ?? 0,
            state_cookie_count: existing?.state_cookie_count ?? 0,
            state_synced_at: existing?.state_synced_at ?? null,
            last_opened_at: existing?.last_opened_at ?? null,
            ...existing,
            ...payload,
          };
          profileRows.set(k, merged);
          return { data: merged, error: null };
        }
        if (mode === 'update') {
          const k = keyOf(filters.user_id, filters.profile_id);
          const existing = profileRows.get(k);
          if (existing) {
            profileRows.set(k, { ...existing, ...payload });
          }
          return { data: existing ? profileRows.get(k) : null, error: null };
        }
        if (mode === 'select') {
          const matches = Array.from(profileRows.values()).filter((r) =>
            Object.entries(filters).every(([col, val]) => r[col] === val),
          );
          if (single) return { data: matches[0] ?? null, error: null };
          return { data: matches, error: null };
        }
      }

      if (table === 'browser_profile_states') {
        if (mode === 'upsert') {
          const k = keyOf(payload.user_id, payload.profile_id);
          stateRows.set(k, { ...payload });
          return { data: payload, error: null };
        }
        if (mode === 'delete') {
          const k = keyOf(filters.user_id, filters.profile_id);
          stateRows.delete(k);
          return { data: null, error: null };
        }
        if (mode === 'select') {
          const k = keyOf(filters.user_id, filters.profile_id);
          const row = stateRows.get(k) ?? null;
          return { data: single ? row : row ? [row] : [], error: null };
        }
      }

      return { data: single ? null : [], error: null };
    }

    return builder;
  };

  return {
    supabaseAdmin: {
      auth: {
        getUser: jest.fn(async (token: string) => {
          if (token === 'valid-token') {
            return { data: { user: { id: 'auth-user-1', email: 'owner@kun.app' } }, error: null };
          }
          return { data: { user: null }, error: { message: 'Invalid token' } };
        }),
      },
      from,
    },
    supabaseClient: {},
    testSupabaseConnection: jest.fn(async () => true),
  };
});

import { createApp } from '../index';

describe('Browser Profiles Cloud Sync API', () => {
  const app = createApp();
  const authHeader = { Authorization: 'Bearer valid-token' };

  beforeEach(() => {
    profileRows.clear();
    stateRows.clear();
  });

  it('rejects unauthenticated requests', async () => {
    const res = await request(app).get('/api/v1/me/browser-profiles');
    expect(res.status).toBe(401);
  });

  it('creates a profile with encrypted credentials and locked fingerprint, then lists it', async () => {
    const fingerprint = {
      version: 2,
      seed: 'a'.repeat(64),
      deviceLabel: 'Pixel 8',
      userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:157.0) Gecko/157.0 Firefox/157.0',
      vendor: 'ARM',
      renderer: 'Mali-G715',
      width: 412,
      height: 915,
      pixelRatio: 2.625,
      platform: 'Linux armv8l',
    };

    const putRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-1')
      .set(authHeader)
      .send({
        name: 'Ad Account US #1',
        groupName: 'Ads',
        notes: 'Main FB business manager',
        tags: ['us', 'ads'],
        proxyId: 'manual',
        protocol: 'socks5',
        host: '198.51.100.10',
        port: 1080,
        username: 'proxyuser',
        password: 'super-secret-password',
        languageMode: 'auto',
        detectedCountry: 'United States',
        detectedCountryCode: 'US',
        detectedTimeZone: 'America/New_York',
        fingerprint,
        deviceName: 'Pixel 8 Pro',
      });

    expect(putRes.status).toBe(200);
    expect(putRes.body.data.id).toBe('prof-1');
    expect(putRes.body.data.username).toBe('proxyuser');
    expect(putRes.body.data.password).toBe('super-secret-password');
    expect(putRes.body.data.fingerprint).toEqual(fingerprint);
    expect(putRes.body.data.groupName).toBe('Ads');

    // Verify credentials are encrypted in storage
    const stored = profileRows.get('user-1::prof-1')!;
    expect(stored.password_encrypted).not.toBe('super-secret-password');
    expect(stored.username_encrypted).not.toBe('proxyuser');

    // List from another device
    const listRes = await request(app)
      .get('/api/v1/me/browser-profiles')
      .set(authHeader);

    expect(listRes.status).toBe(200);
    expect(listRes.body.data.profiles).toHaveLength(1);
    expect(listRes.body.data.profiles[0].fingerprint).toEqual(fingerprint);
    expect(listRes.body.data.profiles[0].password).toBe('super-secret-password');
  });

  it('uploads and downloads encrypted profile state with SHA-256 verification and knownRevision shortcut', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-sync')
      .set(authHeader)
      .send({ name: 'Store Profile', proxyId: 'direct', protocol: 'direct', port: 0 });

    const archiveBytes = Buffer.from('PK\x03\x04fake-gecko-cookies-and-storage-zip');
    const payloadBase64 = archiveBytes.toString('base64');
    const checksumSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');

    // Reject tampered checksum
    const badRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-sync/state')
      .set(authHeader)
      .send({
        payloadBase64,
        checksumSha256: '0'.repeat(64),
        uncompressedSizeBytes: 512,
        cookieCount: 14,
      });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error.code).toBe('CHECKSUM_MISMATCH');

    // Valid upload
    const upRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-sync/state')
      .set(authHeader)
      .send({
        payloadBase64,
        checksumSha256,
        format: 'gecko-zip-v1',
        uncompressedSizeBytes: 2048,
        cookieCount: 14,
        deviceName: 'Samsung S24',
        library: { bookmarks: [{ url: 'https://example.com', title: 'Example', time: 1000 }] },
      });
    expect(upRes.status).toBe(200);
    expect(upRes.body.data.revision).toBe(1);
    expect(upRes.body.data.checksumSha256).toBe(checksumSha256);

    // Ensure state blob is encrypted at rest
    const storedState = stateRows.get('user-1::prof-sync')!;
    expect(storedState.payload_encrypted).not.toBe(payloadBase64);

    // Download on Phone B
    const dlRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-sync/state')
      .set(authHeader);
    expect(dlRes.status).toBe(200);
    expect(dlRes.body.data.unchanged).toBe(false);
    expect(dlRes.body.data.revision).toBe(1);
    expect(dlRes.body.data.payloadBase64).toBe(payloadBase64);
    expect(dlRes.body.data.cookieCount).toBe(14);

    // Skip download when knownRevision matches
    const sameRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-sync/state?knownRevision=1')
      .set(authHeader);
    expect(sameRes.status).toBe(200);
    expect(sameRes.body.data.unchanged).toBe(true);
    expect(sameRes.body.data.payloadBase64).toBeUndefined();
  });

  it('stores and returns e2e:v2: proxy credentials and library envelope verbatim', async () => {
    // Client-encrypted values (base64 of iv||ct||tag); the server must treat
    // them as opaque and never attempt decryption.
    const username = `e2e:v2:${Buffer.from('iv-plus-ciphertext-username').toString('base64')}`;
    const password = `e2e:v2:${Buffer.from('iv-plus-ciphertext-password').toString('base64')}`;
    const library = { e2e: 'v2', data: Buffer.from('encrypted-library').toString('base64') };

    const putRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-e2e')
      .set(authHeader)
      .send({
        name: 'E2E Profile',
        proxyId: 'manual',
        protocol: 'socks5',
        host: '198.51.100.20',
        port: 1080,
        username,
        password,
        library,
        deviceName: 'Pixel 8 Pro',
      });

    expect(putRes.status).toBe(200);
    expect(putRes.body.data.username).toBe(username);
    expect(putRes.body.data.password).toBe(password);
    expect(putRes.body.data.library).toEqual(library);

    // Stored byte-identical, not re-encrypted by the server.
    const stored = profileRows.get('user-1::prof-e2e')!;
    expect(stored.username_encrypted).toBe(username);
    expect(stored.password_encrypted).toBe(password);
    expect(stored.library_json).toEqual(library);

    const listRes = await request(app)
      .get('/api/v1/me/browser-profiles')
      .set(authHeader);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.profiles[0].username).toBe(username);
    expect(listRes.body.data.profiles[0].password).toBe(password);
    expect(listRes.body.data.profiles[0].library).toEqual(library);
  });

  it('uploads gecko-zip-v2-e2e state opaque and downloads it byte-identical without server decryption', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-e2e-state')
      .set(authHeader)
      .send({ name: 'E2E State', proxyId: 'direct', protocol: 'direct', port: 0 });

    // Fake client ciphertext: 12-byte IV || ciphertext || 16-byte GCM tag.
    const ciphertextBytes = Buffer.concat([
      crypto.randomBytes(12),
      Buffer.from('client-encrypted-gecko-archive'),
      crypto.randomBytes(16),
    ]);
    const payloadBase64 = ciphertextBytes.toString('base64');
    // Checksum is over the ciphertext bytes in v2.
    const checksumSha256 = crypto.createHash('sha256').update(ciphertextBytes).digest('hex');
    const library = { e2e: 'v2', data: Buffer.from('encrypted-library-v2').toString('base64') };

    const upRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-e2e-state/state')
      .set(authHeader)
      .send({
        payloadBase64,
        checksumSha256,
        format: 'gecko-zip-v2-e2e',
        uncompressedSizeBytes: 4096,
        cookieCount: 7,
        deviceName: 'Pixel 8 Pro',
        library,
      });
    expect(upRes.status).toBe(200);
    expect(upRes.body.data.format).toBe('gecko-zip-v2-e2e');
    expect(upRes.body.data.checksumSha256).toBe(checksumSha256);

    // Stored opaque behind the e2e:v2: marker — not server-encrypted.
    const storedState = stateRows.get('user-1::prof-e2e-state')!;
    expect(storedState.payload_encrypted).toBe(`e2e:v2:${payloadBase64}`);
    expect(storedState.format).toBe('gecko-zip-v2-e2e');
    expect(profileRows.get('user-1::prof-e2e-state')!.library_json).toEqual(library);

    const dlRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-e2e-state/state')
      .set(authHeader);
    expect(dlRes.status).toBe(200);
    expect(dlRes.body.data.format).toBe('gecko-zip-v2-e2e');
    expect(dlRes.body.data.payloadBase64).toBe(payloadBase64);

    // Prove download never feeds the payload to the server decryptor: swap
    // in bytes that are not a valid server ciphertext at all and confirm
    // they still come back verbatim.
    const opaque = Buffer.from('definitely-not-server-decryptable').toString('base64');
    storedState.payload_encrypted = `e2e:v2:${opaque}`;
    const opaqueRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-e2e-state/state')
      .set(authHeader);
    expect(opaqueRes.status).toBe(200);
    expect(opaqueRes.body.data.payloadBase64).toBe(opaque);
  });

  it('keeps the deprecated v1 path when format is missing, and rejects unknown formats', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-legacy')
      .set(authHeader)
      .send({ name: 'Legacy', proxyId: 'direct', protocol: 'direct', port: 0 });

    // Empty credentials stay empty.
    const storedProfile = profileRows.get('user-1::prof-legacy')!;
    expect(storedProfile.username_encrypted).toBe('');
    expect(storedProfile.password_encrypted).toBe('');

    const archiveBytes = Buffer.from('PK\x03\x04legacy-plaintext-archive');
    const payloadBase64 = archiveBytes.toString('base64');
    const checksumSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');

    const unknownRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-legacy/state')
      .set(authHeader)
      .send({ payloadBase64, checksumSha256, format: 'gecko-zip-v99', uncompressedSizeBytes: 128 });
    expect(unknownRes.status).toBe(400);
    expect(unknownRes.body.error.code).toBe('INVALID_STATE_FORMAT');

    // No format field => legacy v1: server encrypts at rest, decrypts on download.
    const upRes = await request(app)
      .put('/api/v1/me/browser-profiles/prof-legacy/state')
      .set(authHeader)
      .send({ payloadBase64, checksumSha256, uncompressedSizeBytes: 128, cookieCount: 3 });
    expect(upRes.status).toBe(200);
    expect(upRes.body.data.format).toBe('gecko-zip-v1');

    const storedState = stateRows.get('user-1::prof-legacy')!;
    expect(storedState.payload_encrypted).not.toBe(payloadBase64);
    expect(storedState.payload_encrypted.startsWith('e2e:v2:')).toBe(false);

    const dlRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-legacy/state')
      .set(authHeader);
    expect(dlRes.status).toBe(200);
    expect(dlRes.body.data.format).toBe('gecko-zip-v1');
    expect(dlRes.body.data.payloadBase64).toBe(payloadBase64);
  });

  it('soft-deletes profile and purges state archive, reporting tombstone to other devices', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-del')
      .set(authHeader)
      .send({ name: 'Disposable', proxyId: 'direct', protocol: 'direct', port: 0 });

    const archiveBytes = Buffer.from('zip-data');
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-del/state')
      .set(authHeader)
      .send({
        payloadBase64: archiveBytes.toString('base64'),
        checksumSha256: crypto.createHash('sha256').update(archiveBytes).digest('hex'),
        uncompressedSizeBytes: 64,
      });

    const delRes = await request(app)
      .delete('/api/v1/me/browser-profiles/prof-del')
      .set(authHeader);
    expect(delRes.status).toBe(200);
    expect(stateRows.has('user-1::prof-del')).toBe(false);

    const listRes = await request(app)
      .get('/api/v1/me/browser-profiles')
      .set(authHeader);
    expect(listRes.body.data.profiles).toHaveLength(0);
    expect(listRes.body.data.deletedIds).toContain('prof-del');
  });
});
