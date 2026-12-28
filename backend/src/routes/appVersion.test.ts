process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.ENCRYPTION_KEY = 'test-encryption-key-32-bytes-long';

import request from 'supertest';

const settingsStore = new Map<string, { value_encrypted: string; is_secret: boolean }>();

jest.mock('../utils/supabase', () => {
  const from = (table: string) => {
    const filters: Record<string, any> = {};
    let mode: 'select' | 'upsert' = 'select';
    let payload: any = null;

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        filters[col] = val;
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      upsert: (record: any) => {
        mode = 'upsert';
        payload = record;
        return builder;
      },
      maybeSingle: async () => execute(),
      single: async () => execute(),
      then: (resolve: any, reject: any) => execute().then(resolve, reject),
    };

    async function execute() {
      if (table === 'users') {
        if (filters.auth_id === 'admin-auth-1') {
          return { data: { id: 'admin-1', auth_id: 'admin-auth-1', email: 'admin@kun.app', role: 'admin', status: 'active' }, error: null };
        }
        if (filters.auth_id === 'user-auth-1') {
          return { data: { id: 'user-1', auth_id: 'user-auth-1', email: 'user@kun.app', role: 'user', status: 'active' }, error: null };
        }
        return { data: null, error: null };
      }
      if (table === 'platform_settings') {
        if (mode === 'upsert') {
          settingsStore.set(payload.key, { value_encrypted: payload.value_encrypted, is_secret: Boolean(payload.is_secret) });
          return { data: payload, error: null };
        }
        const row = settingsStore.get(filters.key);
        return { data: row ?? null, error: null };
      }
      if (table === 'proxy_products') {
        return { data: [], error: null };
      }
      return { data: null, error: null };
    }

    return builder;
  };

  return {
    supabaseAdmin: {
      from,
      auth: {
        getUser: async (token: string) => {
          if (token === 'admin-token') return { data: { user: { id: 'admin-auth-1' } }, error: null };
          if (token === 'user-token') return { data: { user: { id: 'user-auth-1' } }, error: null };
          return { data: { user: null }, error: { message: 'invalid' } };
        },
      },
    },
    supabaseClient: {
      auth: {
        signInWithPassword: async () => ({ data: { session: null }, error: { message: 'Invalid credentials' } }),
      },
    },
    testSupabaseConnection: async () => true,
  };
});

import app from '../index';
import { invalidateAndroidBrowserVersionCache } from '../services/appVersionPolicy';
import { invalidateAppDownloadsCache } from '../services/appDownloads';

describe('Android browser versionCode enforcement & landing downloads', () => {
  beforeEach(() => {
    settingsStore.clear();
    invalidateAndroidBrowserVersionCache();
    invalidateAppDownloadsCache();
  });

  it('defaults to minVersionCode 1 and allows versionCode 6', async () => {
    const res = await request(app).get('/api/v1/app/android-browser/version?versionCode=6');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      platform: 'android-browser',
      minVersionCode: 1,
      updateRequired: false,
    });
  });

  it('rejects non-admin updates and invalid version inputs', async () => {
    const forbidden = await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer user-token')
      .send({ minVersionCode: 7 });
    expect(forbidden.status).toBe(403);

    const badVersion = await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token')
      .send({ minVersionCode: 0 });
    expect(badVersion.status).toBe(400);

    const badUrl = await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token')
      .send({ minVersionCode: 7, updateUrl: 'http://insecure.example.com/app.apk' });
    expect(badUrl.status).toBe(400);
  });

  it('allows admin to raise minVersionCode and blocks older Android browser clients with HTTP 426', async () => {
    const updateRes = await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token')
      .send({
        minVersionCode: 8,
        updateUrl: 'https://downloads.example.com/priva-v8.apk',
        updateMessage: 'يرجى التحديث إلى النسخة 8 فورًا.',
      });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data).toMatchObject({
      minVersionCode: 8,
      updateUrl: 'https://downloads.example.com/priva-v8.apk',
      updateMessage: 'يرجى التحديث إلى النسخة 8 فورًا.',
    });

    const checkOld = await request(app).get('/api/v1/app/android-browser/version?versionCode=7');
    expect(checkOld.status).toBe(200);
    expect(checkOld.body.data.updateRequired).toBe(true);
    expect(checkOld.body.data.minVersionCode).toBe(8);

    const checkCurrent = await request(app).get('/api/v1/app/android-browser/version?versionCode=8');
    expect(checkCurrent.status).toBe(200);
    expect(checkCurrent.body.data.updateRequired).toBe(false);

    // Old Android browser hitting /auth/login is blocked with 426
    const blockedLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('X-Client-Platform', 'android-browser')
      .set('X-App-Version-Code', '7')
      .send({ email: 'user@kun.app', password: 'password123' });
    expect(blockedLogin.status).toBe(426);
    expect(blockedLogin.body.error).toMatchObject({
      code: 'APP_UPDATE_REQUIRED',
      minVersionCode: 8,
      currentVersionCode: 7,
      updateUrl: 'https://downloads.example.com/priva-v8.apk',
      message: 'يرجى التحديث إلى النسخة 8 فورًا.',
    });

    // Missing version header on Android browser is also blocked with 426
    const blockedMissing = await request(app)
      .get('/api/v1/products')
      .set('X-Client-Platform', 'android-browser');
    expect(blockedMissing.status).toBe(426);

    // Current Android browser (versionCode 8) passes version gate
    const allowedCurrent = await request(app)
      .get('/api/v1/products')
      .set('X-Client-Platform', 'android-browser')
      .set('X-App-Version-Code', '8');
    expect(allowedCurrent.status).toBe(200);

    // Non-Android clients (e.g., Windows desktop browser, Admin panel) are unaffected
    const desktopClient = await request(app).get('/api/v1/products');
    expect(desktopClient.status).toBe(200);

    // Admin panel can still read its own version endpoint
    const adminRead = await request(app)
      .get('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token');
    expect(adminRead.status).toBe(200);
    expect(adminRead.body.data.minVersionCode).toBe(8);
  });

  it('blocks Android API access while disabled, keeps admin available, and re-enables cleanly', async () => {
    const enable = await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token')
      .send({ minVersionCode: 1, appDisabled: true, appDisabledMessage: 'صيانة مجدولة لمدة قصيرة.' });
    expect(enable.status).toBe(200);
    expect(enable.body.data).toMatchObject({ appDisabled: true, appDisabledMessage: 'صيانة مجدولة لمدة قصيرة.' });

    const policy = await request(app).get('/api/v1/app/android-browser/version?versionCode=1');
    expect(policy.status).toBe(200);
    expect(policy.body.data).toMatchObject({ appDisabled: true, maintenanceEnabled: true, maintenanceMessage: 'صيانة مجدولة لمدة قصيرة.' });

    const blocked = await request(app)
      .get('/api/v1/products')
      .set('X-Client-Platform', 'android-browser')
      .set('X-App-Version-Code', '1');
    expect(blocked.status).toBe(503);
    expect(blocked.body.error).toMatchObject({ code: 'APP_DISABLED', message: 'صيانة مجدولة لمدة قصيرة.' });

    const adminRead = await request(app)
      .get('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token');
    expect(adminRead.status).toBe(200);
    expect(adminRead.body.data.appDisabled).toBe(true);

    const disable = await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token')
      .send({ minVersionCode: 1, appDisabled: false, appDisabledMessage: '' });
    expect(disable.status).toBe(200);
    const allowed = await request(app)
      .get('/api/v1/products')
      .set('X-Client-Platform', 'android-browser')
      .set('X-App-Version-Code', '1');
    expect(allowed.status).toBe(200);
  });

  it('manages landing page URL, per-platform download toggles, cross-origin access, and updateUrl fallback', async () => {
    // Reject enabling a platform without a downloadUrl
    const missingUrl = await request(app)
      .put('/api/v1/admin/app-downloads')
      .set('Authorization', 'Bearer admin-token')
      .send({
        landingPageUrl: 'https://priva.example.com',
        platforms: {
          android: { enabled: true, downloadUrl: '' },
          windows: { enabled: false, downloadUrl: '' },
          linux: { enabled: false, downloadUrl: '' },
        },
      });
    expect(missingUrl.status).toBe(400);

    // Enable Android only; disable Windows and Linux (even if Windows has a stored URL)
    const saved = await request(app)
      .put('/api/v1/admin/app-downloads')
      .set('Authorization', 'Bearer admin-token')
      .send({
        landingPageUrl: 'https://priva.example.com',
        platforms: {
          android: { enabled: true, downloadUrl: 'https://cdn.example.com/priva.apk', versionLabel: 'v0.5.0', fileSize: '46 MB', notes: 'تحديث الأمان' },
          windows: { enabled: false, downloadUrl: 'https://cdn.example.com/priva-win.exe', versionLabel: 'v0.5.0', fileSize: '82 MB', notes: '' },
          linux: { enabled: false, downloadUrl: '', versionLabel: '', fileSize: '', notes: '' },
        },
      });
    expect(saved.status).toBe(200);

    // Separate landing domain can fetch /api/v1/app/downloads via CORS, and disabled downloadUrl is stripped
    const publicRes = await request(app)
      .get('/api/v1/app/downloads')
      .set('Origin', 'https://priva.example.com');
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers['access-control-allow-origin']).toBe('*');
    expect(publicRes.body.data.landingPageUrl).toBe('https://priva.example.com');
    expect(publicRes.body.data.platforms.android).toMatchObject({
      enabled: true,
      downloadUrl: 'https://cdn.example.com/priva.apk',
      versionLabel: 'v0.5.0',
    });
    expect(publicRes.body.data.platforms.windows).toMatchObject({
      enabled: false,
      downloadUrl: '',
    });
    expect(publicRes.body.data.platforms.linux.enabled).toBe(false);

    // Force-update automatically falls back to landingPageUrl when updateUrl is blank
    await request(app)
      .put('/api/v1/admin/android-browser-version')
      .set('Authorization', 'Bearer admin-token')
      .send({ minVersionCode: 9, updateUrl: '', updateMessage: '' });

    const blocked = await request(app)
      .get('/api/v1/products')
      .set('X-Client-Platform', 'android-browser')
      .set('X-App-Version-Code', '6');
    expect(blocked.status).toBe(426);
    expect(blocked.body.error.updateUrl).toBe('https://priva.example.com');
  });
});
