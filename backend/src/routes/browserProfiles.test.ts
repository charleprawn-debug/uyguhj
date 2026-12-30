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
        if ((globalThis as any).__failProfileSelect && mode === 'select') {
          return { data: null, error: { message: 'injected select failure' } };
        }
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
        // Rows are unique per (user_id, profile_id, platform); platform
        // defaults to 'android' like the database column.
        const stateKey = (userId: string, profileId: string, platform: any) =>
          `${keyOf(userId, profileId)}::${platform ?? 'android'}`;
        if (mode === 'upsert') {
          const k = stateKey(payload.user_id, payload.profile_id, payload.platform);
          stateRows.set(k, { platform: 'android', ...payload });
          return { data: payload, error: null };
        }
        if (mode === 'delete') {
          if ((globalThis as any).__failStateDelete) {
            return { data: null, error: { message: 'injected state delete failure' } };
          }
          // Profile delete purges every platform's archive.
          for (const k of Array.from(stateRows.keys())) {
            if (k.startsWith(`${keyOf(filters.user_id, filters.profile_id)}::`)) stateRows.delete(k);
          }
          return { data: null, error: null };
        }
        if (mode === 'select') {
          const matches = Array.from(stateRows.values()).filter((r) =>
            Object.entries(filters).every(([col, val]) => r[col] === val),
          );
          if (single) return { data: matches[0] ?? null, error: null };
          return { data: matches, error: null };
        }
      }

      return { data: single ? null : [], error: null };
    }

    return builder;
  };

  return {
    supabaseAdmin: {
      rpc: async (name: string) => {
        if (name !== 'profile_access') return { data: 0, error: null };
        const suspended = Boolean((globalThis as any).__suspended);
        return { data: [{ suspended, delete_at: suspended ? '2027-01-27T00:00:00.000Z' : null, active_until: null }], error: null };
      },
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
    expect(putRes.body.data.trackerBlockingEnabled).toBe(false);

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

  it('syncs tracker blocking and preserves it when an older client omits the field', async () => {
    const create = await request(app)
      .put('/api/v1/me/browser-profiles/prof-tracker')
      .set(authHeader)
      .send({ name: 'Tracker test', proxyId: 'direct', protocol: 'direct', port: 0, trackerBlockingEnabled: true });
    expect(create.status).toBe(200);
    expect(create.body.data.trackerBlockingEnabled).toBe(true);

    const legacyUpdate = await request(app)
      .put('/api/v1/me/browser-profiles/prof-tracker')
      .set(authHeader)
      .send({ name: 'Tracker test', proxyId: 'direct', protocol: 'direct', port: 0 });
    expect(legacyUpdate.status).toBe(200);
    expect(legacyUpdate.body.data.trackerBlockingEnabled).toBe(true);

    const listed = await request(app).get('/api/v1/me/browser-profiles').set(authHeader);
    expect(listed.body.data.profiles.find((profile: any) => profile.id === 'prof-tracker').trackerBlockingEnabled).toBe(true);
  });

  it('rejects a non-boolean tracker blocking option', async () => {
    const response = await request(app)
      .put('/api/v1/me/browser-profiles/prof-tracker-invalid')
      .set(authHeader)
      .send({ name: 'Invalid option', proxyId: 'direct', protocol: 'direct', port: 0, trackerBlockingEnabled: 'true' });
    expect(response.status).toBe(400);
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
    const storedState = stateRows.get('user-1::prof-sync::android')!;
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
    expect(upRes.body.data.platform).toBe('android'); // no platform sent => android
    expect(upRes.body.data.format).toBe('gecko-zip-v2-e2e');
    expect(upRes.body.data.checksumSha256).toBe(checksumSha256);

    // Stored opaque behind the e2e:v2: marker — not server-encrypted.
    const storedState = stateRows.get('user-1::prof-e2e-state::android')!;
    expect(storedState.payload_encrypted).toBe(`e2e:v2:${payloadBase64}`);
    expect(storedState.format).toBe('gecko-zip-v2-e2e');
    expect(profileRows.get('user-1::prof-e2e-state')!.library_json).toEqual(library);

    const dlRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-e2e-state/state')
      .set(authHeader);
    expect(dlRes.status).toBe(200);
    expect(dlRes.body.data.platform).toBe('android');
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

    const storedState = stateRows.get('user-1::prof-legacy::android')!;
    expect(storedState.payload_encrypted).not.toBe(payloadBase64);
    expect(storedState.payload_encrypted.startsWith('e2e:v2:')).toBe(false);

    const dlRes = await request(app)
      .get('/api/v1/me/browser-profiles/prof-legacy/state')
      .set(authHeader);
    expect(dlRes.status).toBe(200);
    expect(dlRes.body.data.format).toBe('gecko-zip-v1');
    expect(dlRes.body.data.payloadBase64).toBe(payloadBase64);
  });

  it('keeps windows state independent: separate row, revision, knownRevision, and Android aggregates untouched', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-multi')
      .set(authHeader)
      .send({ name: 'Multi Platform', proxyId: 'direct', protocol: 'direct', port: 0 });

    const upload = (bytes: Buffer, extra: Record<string, any>) => request(app)
      .put('/api/v1/me/browser-profiles/prof-multi/state')
      .set(authHeader)
      .send({
        payloadBase64: bytes.toString('base64'),
        checksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        uncompressedSizeBytes: 1024,
        ...extra,
      });
    // E2E payloads must be at least iv(12) + tag(16) bytes.
    const androidBytes = Buffer.concat([crypto.randomBytes(12), Buffer.from('android-archive'), crypto.randomBytes(16)]);
    const windowsBytes = Buffer.concat([crypto.randomBytes(12), Buffer.from('windows-archive'), crypto.randomBytes(16)]);
    const windowsBytes2 = Buffer.concat([crypto.randomBytes(12), Buffer.from('windows-archive-v2'), crypto.randomBytes(16)]);

    // Android upload with no platform field (existing clients): revision 1.
    const androidUp = await upload(androidBytes, { format: 'gecko-zip-v2-e2e', cookieCount: 5, deviceName: 'Pixel' });
    expect(androidUp.status).toBe(200);
    expect(androidUp.body.data.platform).toBe('android');
    expect(androidUp.body.data.revision).toBe(1);
    const androidSha = crypto.createHash('sha256').update(androidBytes).digest('hex');
    const profileAfterAndroid = { ...profileRows.get('user-1::prof-multi')! };
    expect(profileAfterAndroid.state_revision).toBe(1);
    expect(profileAfterAndroid.state_sha256).toBe(androidSha);

    // Windows upload (platform in body): its own revision sequence starts at 1.
    const windowsUp = await upload(windowsBytes, {
      platform: 'windows', format: 'windows-state-v2-e2e', cookieCount: 9, deviceName: 'DESKTOP-1',
      library: { e2e: 'v2', data: 'windows-library-applied' },
    });
    expect(windowsUp.status).toBe(200);
    expect(windowsUp.body.data.platform).toBe('windows');
    expect(windowsUp.body.data.format).toBe('windows-state-v2-e2e');
    expect(windowsUp.body.data.revision).toBe(1);
    expect(stateRows.get('user-1::prof-multi::windows')!.payload_encrypted)
      .toBe(`e2e:v2:${windowsBytes.toString('base64')}`);
    expect(stateRows.get('user-1::prof-multi::android')!.payload_encrypted)
      .toBe(`e2e:v2:${androidBytes.toString('base64')}`);

    // Android state aggregates (device/updated_at) untouched by windows,
    // but the shared library attached to the windows upload IS applied.
    const profileAfterWindows = profileRows.get('user-1::prof-multi')!;
    expect(profileAfterWindows.state_revision).toBe(1);
    expect(profileAfterWindows.state_sha256).toBe(androidSha);
    expect(profileAfterWindows.state_cookie_count).toBe(5);
    expect(profileAfterWindows.state_synced_at).toBe(profileAfterAndroid.state_synced_at);
    expect(profileAfterWindows.library_json).toEqual({ e2e: 'v2', data: 'windows-library-applied' });
    expect(profileAfterWindows.last_device_name).toBe('Pixel');
    expect(profileAfterWindows.updated_at).toBe(profileAfterAndroid.updated_at);

    // Downloads are per platform; default (no platform) is android.
    const androidDl = await request(app).get('/api/v1/me/browser-profiles/prof-multi/state').set(authHeader);
    expect(androidDl.body.data.platform).toBe('android');
    expect(androidDl.body.data.payloadBase64).toBe(androidBytes.toString('base64'));
    const windowsDl = await request(app)
      .get('/api/v1/me/browser-profiles/prof-multi/state?platform=windows').set(authHeader);
    expect(windowsDl.body.data.platform).toBe('windows');
    expect(windowsDl.body.data.format).toBe('windows-state-v2-e2e');
    expect(windowsDl.body.data.payloadBase64).toBe(windowsBytes.toString('base64'));

    // knownRevision applies per platform.
    const windowsSame = await request(app)
      .get('/api/v1/me/browser-profiles/prof-multi/state?platform=windows&knownRevision=1').set(authHeader);
    expect(windowsSame.body.data.unchanged).toBe(true);
    expect(windowsSame.body.data.platform).toBe('windows');
    expect(windowsSame.body.data.payloadBase64).toBeUndefined();

    // Second windows upload via ?platform= query + alias format: windows
    // revision advances to 2, android revision/aggregates still at 1.
    const windowsUp2 = await request(app)
      .put('/api/v1/me/browser-profiles/prof-multi/state?platform=windows')
      .set(authHeader)
      .send({
        payloadBase64: windowsBytes2.toString('base64'),
        checksumSha256: crypto.createHash('sha256').update(windowsBytes2).digest('hex'),
        format: 'windows-zip-v2-e2e',
        uncompressedSizeBytes: 2048,
        cookieCount: 11,
      });
    expect(windowsUp2.status).toBe(200);
    expect(windowsUp2.body.data.platform).toBe('windows');
    expect(windowsUp2.body.data.revision).toBe(2);
    expect(profileRows.get('user-1::prof-multi')!.state_revision).toBe(1);
    const androidSame = await request(app)
      .get('/api/v1/me/browser-profiles/prof-multi/state?knownRevision=1').set(authHeader);
    expect(androidSame.body.data.unchanged).toBe(true);
    expect(androidSame.body.data.revision).toBe(1);
    // Windows knownRevision=1 is now stale.
    const windowsStale = await request(app)
      .get('/api/v1/me/browser-profiles/prof-multi/state?platform=windows&knownRevision=1').set(authHeader);
    expect(windowsStale.body.data.unchanged).toBe(false);
    expect(windowsStale.body.data.revision).toBe(2);
    expect(windowsStale.body.data.payloadBase64).toBe(windowsBytes2.toString('base64'));
  });

  it('rejects unknown platform and format/platform mismatches with 400', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-plat')
      .set(authHeader)
      .send({ name: 'Platforms', proxyId: 'direct', protocol: 'direct', port: 0 });

    const bytes = Buffer.concat([crypto.randomBytes(12), Buffer.from('archive'), crypto.randomBytes(16)]);
    const base = {
      payloadBase64: bytes.toString('base64'),
      checksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      uncompressedSizeBytes: 512,
    };
    const put = (extra: Record<string, any>, query = '') => request(app)
      .put(`/api/v1/me/browser-profiles/prof-plat/state${query}`).set(authHeader).send({ ...base, ...extra });

    // Unknown platform (body, query, and GET).
    for (const res of [
      await put({ platform: 'macos', format: 'windows-state-v2-e2e' }),
      await put({ format: 'gecko-zip-v2-e2e' }, '?platform=ios'),
      await request(app).get('/api/v1/me/browser-profiles/prof-plat/state?platform=linux').set(authHeader),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_STATE_PLATFORM');
    }

    // Body/query platform disagreement.
    const conflict = await put({ platform: 'windows', format: 'windows-state-v2-e2e' }, '?platform=android');
    expect(conflict.status).toBe(400);
    expect(conflict.body.error.code).toBe('INVALID_STATE_PLATFORM');

    // Format belonging to the other platform, and missing windows format.
    for (const res of [
      await put({ platform: 'windows', format: 'gecko-zip-v2-e2e' }),
      await put({ platform: 'windows', format: 'gecko-zip-v1' }),
      await put({ platform: 'windows' }), // no legacy default on windows
      await put({ format: 'windows-state-v2-e2e' }), // android default + windows format
      await put({ platform: 'android', format: 'windows-zip-v2-e2e' }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_STATE_FORMAT');
    }

    // Nothing was stored by the rejected uploads.
    expect(stateRows.size).toBe(0);
    const missing = await request(app)
      .get('/api/v1/me/browser-profiles/prof-plat/state?platform=windows').set(authHeader);
    expect(missing.status).toBe(404);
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
    expect(stateRows.has('user-1::prof-del::android')).toBe(false);

    const listRes = await request(app)
      .get('/api/v1/me/browser-profiles')
      .set(authHeader);
    expect(listRes.body.data.profiles).toHaveLength(0);
    expect(listRes.body.data.deletedIds).toContain('prof-del');
  });

  it('tombstone clears sensitive fields and normal PUT cannot resurrect it', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-tomb')
      .set(authHeader)
      .send({
        name: 'Secret Profile', notes: 'private notes', tags: ['x'],
        proxyId: 'manual', protocol: 'socks5', host: '198.51.100.30', port: 1080,
        username: 'u', password: 'p',
        fingerprint: { seed: 'a'.repeat(64) },
        library: { e2e: 'v2', data: 'lib' },
        detectedCountry: 'Germany',
      });
    const delRes = await request(app).delete('/api/v1/me/browser-profiles/prof-tomb').set(authHeader);
    expect(delRes.status).toBe(200);
    const tomb = profileRows.get('user-1::prof-tomb')!;
    expect(tomb.deleted_at).toBeTruthy();
    expect(tomb.username_encrypted).toBe('');
    expect(tomb.password_encrypted).toBe('');
    expect(tomb.host).toBe('');
    expect(tomb.notes).toBe('');
    expect(tomb.name).toBe('');
    expect(tomb.fingerprint).toEqual({});
    expect(tomb.library_json).toEqual({});
    expect(tomb.detected_country).toBe('');

    const revive = await request(app)
      .put('/api/v1/me/browser-profiles/prof-tomb')
      .set(authHeader)
      .send({ name: 'Zombie', proxyId: 'direct', protocol: 'direct', port: 0 });
    expect(revive.status).toBe(409);
    expect(revive.body.error.code).toBe('PROFILE_DELETED');

    const explicit = await request(app)
      .put('/api/v1/me/browser-profiles/prof-tomb')
      .set(authHeader)
      .send({ name: 'Recreated', proxyId: 'direct', protocol: 'direct', port: 0, resurrect: true });
    expect(explicit.status).toBe(200);
    expect(profileRows.get('user-1::prof-tomb')!.deleted_at).toBeNull();

    // Deleting a never-uploaded profile still leaves a tombstone.
    const delGhost = await request(app).delete('/api/v1/me/browser-profiles/prof-ghost').set(authHeader);
    expect(delGhost.status).toBe(200);
    expect(profileRows.get('user-1::prof-ghost')!.deleted_at).toBeTruthy();
    const ghostPut = await request(app)
      .put('/api/v1/me/browser-profiles/prof-ghost')
      .set(authHeader)
      .send({ name: 'Ghost', proxyId: 'direct', protocol: 'direct', port: 0 });
    expect(ghostPut.status).toBe(409);
  });

  it('state purge failure fails the delete and does not tombstone', async () => {
    await request(app)
      .put('/api/v1/me/browser-profiles/prof-del-fail')
      .set(authHeader)
      .send({ name: 'Keep', proxyId: 'direct', protocol: 'direct', port: 0 });
    (globalThis as any).__failStateDelete = true;
    try {
      const res = await request(app).delete('/api/v1/me/browser-profiles/prof-del-fail').set(authHeader);
      expect(res.status).toBe(500);
    } finally {
      (globalThis as any).__failStateDelete = false;
    }
    expect(profileRows.get('user-1::prof-del-fail')!.deleted_at).toBeFalsy();
  });

  it('rejects silent truncation/clearing: credentials, fingerprint, library, existing error', async () => {
    const created = await request(app)
      .put('/api/v1/me/browser-profiles/prof-strict')
      .set(authHeader)
      .send({
        name: 'Strict', proxyId: 'manual', protocol: 'socks5',
        host: '198.51.100.40', port: 1080, username: 'user', password: 'pass',
        fingerprint: { seed: 'b'.repeat(64) },
        library: { e2e: 'v2', data: 'keep-me' },
        detectedCity: 'Berlin', detectedIp: '203.0.113.9',
      });
    expect(created.status).toBe(200);
    expect(created.body.data.detectedCity).toBe('Berlin');
    expect(created.body.data.detectedIp).toBe('203.0.113.9');

    const tooLong = await request(app)
      .put('/api/v1/me/browser-profiles/prof-strict')
      .set(authHeader)
      .send({ name: 'Strict', proxyId: 'manual', protocol: 'socks5', host: '198.51.100.40', port: 1080, password: 'x'.repeat(4097) });
    expect(tooLong.status).toBe(413);

    const nonString = await request(app)
      .put('/api/v1/me/browser-profiles/prof-strict')
      .set(authHeader)
      .send({ name: 'Strict', proxyId: 'manual', protocol: 'socks5', host: '198.51.100.40', port: 1080, password: 12345 });
    expect(nonString.status).toBe(400);

    for (const bad of [
      { fingerprint: 'not-an-object' },
      { fingerprint: null },
      { library: 'not-an-object' },
      { library: [] },
      { detectedIp: '999.1.1.1' },
    ]) {
      const res = await request(app)
        .put('/api/v1/me/browser-profiles/prof-strict')
        .set(authHeader)
        .send({ name: 'Strict', proxyId: 'manual', protocol: 'socks5', host: '198.51.100.40', port: 1080, ...bad });
      expect(res.status).toBe(400);
    }
    // Nothing was cleared by the rejected writes.
    const stored = profileRows.get('user-1::prof-strict')!;
    expect(stored.fingerprint).toEqual({ seed: 'b'.repeat(64) });
    expect(stored.library_json).toEqual({ e2e: 'v2', data: 'keep-me' });

    // Absent fingerprint/library/credentials preserve the stored values.
    const preserved = await request(app)
      .put('/api/v1/me/browser-profiles/prof-strict')
      .set(authHeader)
      .send({ name: 'Strict Renamed', proxyId: 'manual', protocol: 'socks5', host: '198.51.100.40', port: 1080 });
    expect(preserved.status).toBe(200);
    expect(preserved.body.data.fingerprint).toEqual({ seed: 'b'.repeat(64) });
    expect(preserved.body.data.library).toEqual({ e2e: 'v2', data: 'keep-me' });
    expect(preserved.body.data.username).toBe('user');
    expect(preserved.body.data.password).toBe('pass');

    // Oversized library is a 413, not a 400/500.
    const bigLibrary = await request(app)
      .put('/api/v1/me/browser-profiles/prof-strict')
      .set(authHeader)
      .send({
        name: 'Strict', proxyId: 'direct', protocol: 'direct', port: 0,
        library: { e2e: 'v2', data: 'x'.repeat(800 * 1024) },
      });
    expect(bigLibrary.status).toBe(413);

    // Existing-row lookup failure is a 500, not a blind upsert.
    (globalThis as any).__failProfileSelect = true;
    try {
      const res = await request(app)
        .put('/api/v1/me/browser-profiles/prof-strict')
        .set(authHeader)
        .send({ name: 'Strict', proxyId: 'direct', protocol: 'direct', port: 0 });
      expect(res.status).toBe(500);
    } finally {
      (globalThis as any).__failProfileSelect = false;
    }
  });
});

describe('suspended account (package ended)', () => {
  const app = require('../index').createApp();
  const auth = { Authorization: 'Bearer valid-token' };
  afterEach(() => { (globalThis as any).__suspended = false; });

  it('reports the deadline and refuses saving or downloading', async () => {
    (globalThis as any).__suspended = true;
    const list = await request(app).get('/api/v1/me/browser-profiles').set(auth);
    expect(list.status).toBe(200);
    expect(list.body.data.access).toEqual({ suspended: true, deleteAt: '2027-01-27T00:00:00.000Z', activeUntil: null });
    const save = await request(app).put('/api/v1/me/browser-profiles/p-suspended').set(auth).send({ name: 'x', proxyId: 'direct' });
    expect(save.status).toBe(403);
    expect(save.body.error.code).toBe('PROFILES_SUSPENDED');
    const state = await request(app).get('/api/v1/me/browser-profiles/p-suspended/state').set(auth);
    expect(state.status).toBe(403);
  });

  it('rejects a malformed share request before touching the database', async () => {
    const res = await request(app).post('/api/v1/me/browser-profiles/p1/transfer').set(auth)
      .send({ email: 'b@x.io', wrappedKey: 'AAAA', username: 'plaintext', password: '', library: {}, states: [] });
    expect(res.status).toBe(400);
  });
});
