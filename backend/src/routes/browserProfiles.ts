import { Router } from 'express';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth';
import { supabaseAdmin } from '../utils/supabase';
import { encryptionService } from '../utils/encryption';

const router = Router();
router.use(requireAuth);

const MAX_COMPRESSED_STATE_BYTES = 15 * 1024 * 1024; // 15 MB compressed (~60+ MB uncompressed)
const MAX_UNCOMPRESSED_STATE_BYTES = 64 * 1024 * 1024;
const VALID_PROTOCOLS = new Set(['direct', 'http', 'socks5']);
const VALID_LANGUAGE_MODES = new Set(['auto', 'custom']);
const VALID_LOCATION_MODES = new Set(['auto', 'custom', 'off']);
const PROFILE_ID_REGEX = /^[A-Za-z0-9._:@-]{1,128}$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/i;

function str(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function rawStr(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.slice(0, maxLength);
}

function encryptOptional(value: string): string {
  return value ? encryptionService.encrypt(value) : '';
}

function decryptOptional(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  return encryptionService.decrypt(value);
}

function sanitizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const unique = new Set<string>();
  for (const item of value) {
    if (typeof item === 'string') {
      const cleaned = item.trim().slice(0, 40);
      if (cleaned) unique.add(cleaned);
    }
    if (unique.size >= 20) break;
  }
  return Array.from(unique);
}

function sanitizeJsonObject(value: unknown, maxBytes: number): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw new Error('JSON payload exceeds allowed size');
  }
  return value as Record<string, unknown>;
}

function mapProfileRow(row: Record<string, any>) {
  return {
    id: row.profile_id,
    name: row.name,
    groupName: row.group_name ?? '',
    notes: row.notes ?? '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    proxyId: row.proxy_id ?? 'manual',
    protocol: row.protocol ?? 'socks5',
    host: row.host ?? '',
    port: Number(row.port ?? 0),
    username: decryptOptional(row.username_encrypted),
    password: decryptOptional(row.password_encrypted),
    languageMode: row.language_mode ?? 'auto',
    language: row.language ?? '',
    timeZoneMode: row.time_zone_mode ?? 'auto',
    timeZone: row.time_zone ?? '',
    locationMode: row.location_mode ?? 'auto',
    latitude: row.latitude ?? '',
    longitude: row.longitude ?? '',
    detectedCountry: row.detected_country ?? '',
    detectedCountryCode: row.detected_country_code ?? '',
    detectedLocale: row.detected_locale ?? '',
    detectedTimeZone: row.detected_time_zone ?? '',
    detectedLatitude: row.detected_latitude ?? '',
    detectedLongitude: row.detected_longitude ?? '',
    fingerprint: row.fingerprint && typeof row.fingerprint === 'object' ? row.fingerprint : {},
    library: row.library_json && typeof row.library_json === 'object' ? row.library_json : {},
    syncVersion: Number(row.sync_version ?? 1),
    stateRevision: Number(row.state_revision ?? 0),
    stateSha256: row.state_sha256 ?? '',
    stateSizeBytes: Number(row.state_size_bytes ?? 0),
    stateCookieCount: Number(row.state_cookie_count ?? 0),
    stateSyncedAt: row.state_synced_at ?? null,
    lastOpenedAt: row.last_opened_at ?? null,
    lastDeviceName: row.last_device_name ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** List all synced browser profiles + deleted tombstones for the signed-in user. */
router.get('/', async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('browser_profiles')
    .select(
      'profile_id,name,group_name,notes,tags,proxy_id,protocol,host,port,username_encrypted,password_encrypted,' +
      'language_mode,language,time_zone_mode,time_zone,location_mode,latitude,longitude,' +
      'detected_country,detected_country_code,detected_locale,detected_time_zone,detected_latitude,detected_longitude,' +
      'fingerprint,library_json,sync_version,state_revision,state_sha256,state_size_bytes,state_cookie_count,' +
      'state_synced_at,last_opened_at,last_device_name,deleted_at,created_at,updated_at',
    )
    .eq('user_id', req.user!.id)
    .order('updated_at', { ascending: false });

  if (error) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILES_UNAVAILABLE', message: 'تعذر تحميل ملفات المتصفح السحابية.' } });
  }

  try {
    const rows = (data ?? []) as Record<string, any>[];
    const active = rows.filter((row) => !row.deleted_at).map(mapProfileRow);
    const deletedIds = rows.filter((row) => Boolean(row.deleted_at)).map((row) => String(row.profile_id));
    return res.json({ data: { profiles: active, deletedIds } });
  } catch {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_DECRYPT_FAILED', message: 'تعذر فك تشفير بيانات ملفات المتصفح.' } });
  }
});

/** Create or update a browser profile with its locked fingerprint and encrypted proxy credentials. */
router.put('/:profileId', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const body = req.body ?? {};
  const name = str(body.name, 255);
  if (!name) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'اسم الملف مطلوب.' } });
  }

  const proxyId = str(body.proxyId, 128) || 'manual';
  const rawProtocol = str(body.protocol, 16).toLowerCase() || (proxyId === 'direct' ? 'direct' : 'socks5');
  const protocol = proxyId === 'direct' ? 'direct' : rawProtocol;
  if (!VALID_PROTOCOLS.has(protocol)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'بروتوكول البروكسي غير مدعوم.' } });
  }

  const host = protocol === 'direct' ? '' : str(body.host, 255);
  const port = protocol === 'direct' ? 0 : Number(body.port ?? 0);
  if (protocol !== 'direct' && (!host || !Number.isInteger(port) || port < 1 || port > 65535)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل عنوان ومنفذ بروكسي صالحًا.' } });
  }

  const languageMode = VALID_LANGUAGE_MODES.has(body.languageMode) ? body.languageMode : 'auto';
  const locationMode = VALID_LOCATION_MODES.has(body.locationMode) ? body.locationMode : 'auto';

  let fingerprint: Record<string, unknown>;
  let libraryJson: Record<string, unknown> | undefined;
  try {
    fingerprint = sanitizeJsonObject(body.fingerprint, 16 * 1024);
    libraryJson = body.library !== undefined ? sanitizeJsonObject(body.library, 512 * 1024) : undefined;
  } catch {
    return res.status(400).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'حجم بيانات الملف يتجاوز الحد المسموح.' } });
  }

  const { data: existing } = await supabaseAdmin
    .from('browser_profiles')
    .select('sync_version,library_json,state_revision,state_sha256,state_size_bytes,state_cookie_count,state_synced_at')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();

  const nextSyncVersion = Number(existing?.sync_version ?? 0) + 1;
  const now = new Date().toISOString();

  const record: Record<string, unknown> = {
    user_id: req.user!.id,
    profile_id: profileId,
    name,
    group_name: str(body.groupName, 120),
    notes: rawStr(body.notes, 2000),
    tags: sanitizeTags(body.tags),
    proxy_id: proxyId,
    protocol,
    host,
    port,
    username_encrypted: protocol === 'direct' ? '' : encryptOptional(rawStr(body.username, 512)),
    password_encrypted: protocol === 'direct' ? '' : encryptOptional(rawStr(body.password, 512)),
    language_mode: languageMode,
    language: str(body.language, 255),
    time_zone_mode: str(body.timeZoneMode, 16) || 'auto',
    time_zone: str(body.timeZone, 128),
    location_mode: locationMode,
    latitude: str(body.latitude, 64),
    longitude: str(body.longitude, 64),
    detected_country: str(body.detectedCountry, 128),
    detected_country_code: str(body.detectedCountryCode, 16),
    detected_locale: str(body.detectedLocale, 64),
    detected_time_zone: str(body.detectedTimeZone, 128),
    detected_latitude: str(body.detectedLatitude, 64),
    detected_longitude: str(body.detectedLongitude, 64),
    fingerprint,
    library_json: libraryJson ?? existing?.library_json ?? {},
    sync_version: nextSyncVersion,
    last_device_name: str(body.deviceName, 255),
    deleted_at: null,
    updated_at: now,
  };

  const { data: saved, error } = await supabaseAdmin
    .from('browser_profiles')
    .upsert(record, { onConflict: 'user_id,profile_id' })
    .select(
      'profile_id,name,group_name,notes,tags,proxy_id,protocol,host,port,username_encrypted,password_encrypted,' +
      'language_mode,language,time_zone_mode,time_zone,location_mode,latitude,longitude,' +
      'detected_country,detected_country_code,detected_locale,detected_time_zone,detected_latitude,detected_longitude,' +
      'fingerprint,library_json,sync_version,state_revision,state_sha256,state_size_bytes,state_cookie_count,' +
      'state_synced_at,last_opened_at,last_device_name,created_at,updated_at',
    )
    .single();

  if (error || !saved) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_SAVE_FAILED', message: 'تعذر حفظ ملف المتصفح في السحابة.' } });
  }

  return res.json({ data: mapProfileRow(saved as Record<string, any>) });
});

/** Soft-delete a browser profile and purge its encrypted state archive. */
router.delete('/:profileId', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const now = new Date().toISOString();
  await supabaseAdmin
    .from('browser_profile_states')
    .delete()
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId);

  const { error } = await supabaseAdmin
    .from('browser_profiles')
    .update({
      deleted_at: now,
      state_sha256: '',
      state_size_bytes: 0,
      state_cookie_count: 0,
      updated_at: now,
    })
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId);

  if (error) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_DELETE_FAILED', message: 'تعذر حذف الملف من السحابة.' } });
  }

  return res.json({ data: { id: profileId, deleted: true, deletedAt: now } });
});

/** Upload an encrypted Gecko profile archive (cookies, localStorage, IndexedDB, permissions, identity, library). */
router.put('/:profileId/state', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const body = req.body ?? {};
  const payloadBase64 = typeof body.payloadBase64 === 'string' ? body.payloadBase64.trim() : '';
  const checksumSha256 = typeof body.checksumSha256 === 'string' ? body.checksumSha256.trim().toLowerCase() : '';
  const format = str(body.format, 32) || 'gecko-zip-v1';
  const uncompressedSizeBytes = Number(body.uncompressedSizeBytes ?? 0);
  const cookieCount = Math.max(0, Math.min(1_000_000, Math.floor(Number(body.cookieCount ?? 0) || 0)));
  const deviceName = str(body.deviceName, 255);

  if (!payloadBase64 || !SHA256_REGEX.test(checksumSha256)) {
    return res.status(400).json({ error: { code: 'INVALID_STATE_PAYLOAD', message: 'بيانات الحالة أو بصمة التحقق غير صالحة.' } });
  }
  if (!Number.isFinite(uncompressedSizeBytes) || uncompressedSizeBytes < 0 || uncompressedSizeBytes > MAX_UNCOMPRESSED_STATE_BYTES) {
    return res.status(400).json({ error: { code: 'STATE_TOO_LARGE', message: 'حجم بيانات الملف يتجاوز الحد المسموح (64 MB).' } });
  }

  const rawBytes = Buffer.from(payloadBase64, 'base64');
  if (rawBytes.length === 0 || rawBytes.length > MAX_COMPRESSED_STATE_BYTES) {
    return res.status(413).json({ error: { code: 'STATE_TOO_LARGE', message: 'حجم الأرشيف المضغوط يتجاوز الحد المسموح (15 MB).' } });
  }

  const actualSha256 = crypto.createHash('sha256').update(rawBytes).digest('hex');
  if (actualSha256 !== checksumSha256) {
    return res.status(400).json({ error: { code: 'CHECKSUM_MISMATCH', message: 'فشل التحقق من سلامة بيانات الكوكيز والملف (SHA-256).' } });
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('browser_profiles')
    .select('profile_id,state_revision,state_sha256,deleted_at')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();

  if (profileError || !profile || profile.deleted_at) {
    return res.status(404).json({ error: { code: 'BROWSER_PROFILE_NOT_FOUND', message: 'ملف المتصفح غير موجود في السحابة.' } });
  }

  const now = new Date().toISOString();
  const nextRevision = Number(profile.state_revision ?? 0) + 1;
  const payloadEncrypted = encryptionService.encrypt(payloadBase64);

  let libraryJson: Record<string, unknown> | undefined;
  if (body.library !== undefined) {
    try {
      libraryJson = sanitizeJsonObject(body.library, 512 * 1024);
    } catch {
      return res.status(400).json({ error: { code: 'LIBRARY_TOO_LARGE', message: 'حجم المحفوظات والسجل يتجاوز الحد المسموح.' } });
    }
  }

  const { error: stateError } = await supabaseAdmin
    .from('browser_profile_states')
    .upsert(
      {
        user_id: req.user!.id,
        profile_id: profileId,
        revision: nextRevision,
        format,
        checksum_sha256: actualSha256,
        uncompressed_size_bytes: Math.floor(uncompressedSizeBytes),
        compressed_size_bytes: rawBytes.length,
        cookie_count: cookieCount,
        payload_encrypted: payloadEncrypted,
        device_name: deviceName,
        updated_at: now,
      },
      { onConflict: 'user_id,profile_id' },
    );

  if (stateError) {
    return res.status(500).json({ error: { code: 'STATE_SAVE_FAILED', message: 'تعذر حفظ بيانات الكوكيز والملف في السحابة.' } });
  }

  const profileUpdate: Record<string, unknown> = {
    state_revision: nextRevision,
    state_sha256: actualSha256,
    state_size_bytes: rawBytes.length,
    state_cookie_count: cookieCount,
    state_synced_at: now,
    last_opened_at: now,
    last_device_name: deviceName,
    updated_at: now,
  };
  if (libraryJson !== undefined) {
    profileUpdate.library_json = libraryJson;
  }

  const { error: metaError } = await supabaseAdmin
    .from('browser_profiles')
    .update(profileUpdate)
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId);

  if (metaError) {
    return res.status(500).json({ error: { code: 'STATE_METADATA_FAILED', message: 'تعذر تحديث بيانات مزامنة الملف.' } });
  }

  return res.json({
    data: {
      profileId,
      revision: nextRevision,
      format,
      checksumSha256: actualSha256,
      compressedSizeBytes: rawBytes.length,
      uncompressedSizeBytes: Math.floor(uncompressedSizeBytes),
      cookieCount,
      syncedAt: now,
    },
  });
});

/** Download the encrypted Gecko profile archive for restoration on any device. */
router.get('/:profileId/state', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const knownRevision = Number(req.query.knownRevision ?? 0);

  const { data: state, error } = await supabaseAdmin
    .from('browser_profile_states')
    .select('profile_id,revision,format,checksum_sha256,uncompressed_size_bytes,compressed_size_bytes,cookie_count,payload_encrypted,device_name,updated_at')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();

  if (error) {
    return res.status(500).json({ error: { code: 'STATE_LOAD_FAILED', message: 'تعذر تحميل بيانات الملف من السحابة.' } });
  }
  if (!state) {
    return res.status(404).json({ error: { code: 'STATE_NOT_FOUND', message: 'لا توجد نسخة محفوظة لبيانات هذا الملف بعد.' } });
  }

  const revision = Number(state.revision ?? 0);
  if (Number.isFinite(knownRevision) && knownRevision > 0 && revision <= knownRevision) {
    return res.json({
      data: {
        profileId,
        revision,
        unchanged: true,
        checksumSha256: state.checksum_sha256,
        compressedSizeBytes: Number(state.compressed_size_bytes ?? 0),
        uncompressedSizeBytes: Number(state.uncompressed_size_bytes ?? 0),
        cookieCount: Number(state.cookie_count ?? 0),
        updatedAt: state.updated_at,
      },
    });
  }

  try {
    const payloadBase64 = encryptionService.decrypt(state.payload_encrypted);
    return res.json({
      data: {
        profileId,
        revision,
        unchanged: false,
        format: state.format,
        checksumSha256: state.checksum_sha256,
        compressedSizeBytes: Number(state.compressed_size_bytes ?? 0),
        uncompressedSizeBytes: Number(state.uncompressed_size_bytes ?? 0),
        cookieCount: Number(state.cookie_count ?? 0),
        deviceName: state.device_name ?? '',
        updatedAt: state.updated_at,
        payloadBase64,
      },
    });
  } catch {
    return res.status(500).json({ error: { code: 'STATE_DECRYPT_FAILED', message: 'تعذر فك تشفير نسخة الملف المحفوظة.' } });
  }
});

/** Share a copy of, or transfer, a browser profile (with its locked fingerprint, proxy, and encrypted state) to another KUN account. */
router.post('/:profileId/share', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const body = req.body ?? {};
  const recipientEmail = str(body.recipientEmail, 255).toLowerCase();
  const mode = body.mode === 'transfer' ? 'transfer' : 'copy';

  if (!recipientEmail || !recipientEmail.includes('@') || recipientEmail.length < 5) {
    return res.status(400).json({ error: { code: 'INVALID_RECIPIENT', message: 'أدخل بريدًا إلكترونيًا صالحًا للحساب المستلم.' } });
  }

  const { data: recipient, error: recipientError } = await supabaseAdmin
    .from('users')
    .select('id,email')
    .eq('email', recipientEmail)
    .maybeSingle();

  if (recipientError || !recipient) {
    return res.status(404).json({ error: { code: 'RECIPIENT_NOT_FOUND', message: 'لم يتم العثور على حساب KUN بهذا البريد الإلكتروني.' } });
  }
  if (recipient.id === req.user!.id) {
    return res.status(400).json({ error: { code: 'CANNOT_SHARE_SELF', message: 'لا يمكنك إرسال الملف إلى نفس حسابك الحالي.' } });
  }

  const { data: source, error: sourceError } = await supabaseAdmin
    .from('browser_profiles')
    .select('*')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();

  if (sourceError || !source || source.deleted_at) {
    return res.status(404).json({ error: { code: 'BROWSER_PROFILE_NOT_FOUND', message: 'ملف المتصفح غير موجود في السحابة.' } });
  }

  const { data: sourceState } = await supabaseAdmin
    .from('browser_profile_states')
    .select('*')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();

  const now = new Date().toISOString();
  const recipientProfileRecord: Record<string, unknown> = {
    user_id: recipient.id,
    profile_id: source.profile_id,
    name: source.name,
    group_name: source.group_name ?? '',
    notes: source.notes ?? '',
    tags: Array.isArray(source.tags) ? source.tags : [],
    proxy_id: source.proxy_id ?? 'manual',
    protocol: source.protocol ?? 'socks5',
    host: source.host ?? '',
    port: Number(source.port ?? 0),
    username_encrypted: source.username_encrypted ?? '',
    password_encrypted: source.password_encrypted ?? '',
    language_mode: source.language_mode ?? 'auto',
    language: source.language ?? '',
    time_zone_mode: source.time_zone_mode ?? 'auto',
    time_zone: source.time_zone ?? '',
    location_mode: source.location_mode ?? 'auto',
    latitude: source.latitude ?? '',
    longitude: source.longitude ?? '',
    detected_country: source.detected_country ?? '',
    detected_country_code: source.detected_country_code ?? '',
    detected_locale: source.detected_locale ?? '',
    detected_time_zone: source.detected_time_zone ?? '',
    detected_latitude: source.detected_latitude ?? '',
    detected_longitude: source.detected_longitude ?? '',
    fingerprint: source.fingerprint && typeof source.fingerprint === 'object' ? source.fingerprint : {},
    library_json: source.library_json && typeof source.library_json === 'object' ? source.library_json : {},
    sync_version: Number(source.sync_version ?? 1),
    state_revision: sourceState ? Number(sourceState.revision ?? source.state_revision ?? 1) : Number(source.state_revision ?? 0),
    state_sha256: sourceState ? (sourceState.checksum_sha256 ?? '') : (source.state_sha256 ?? ''),
    state_size_bytes: sourceState ? Number(sourceState.compressed_size_bytes ?? 0) : Number(source.state_size_bytes ?? 0),
    state_cookie_count: sourceState ? Number(sourceState.cookie_count ?? 0) : Number(source.state_cookie_count ?? 0),
    state_synced_at: sourceState ? now : (source.state_synced_at ?? null),
    last_device_name: source.last_device_name ?? '',
    deleted_at: null,
    updated_at: now,
  };

  const { error: upsertProfileError } = await supabaseAdmin
    .from('browser_profiles')
    .upsert(recipientProfileRecord, { onConflict: 'user_id,profile_id' });

  if (upsertProfileError) {
    return res.status(500).json({ error: { code: 'PROFILE_SHARE_FAILED', message: 'تعذر إرسال الملف إلى الحساب المستلم.' } });
  }

  if (sourceState) {
    const { error: upsertStateError } = await supabaseAdmin
      .from('browser_profile_states')
      .upsert(
        {
          user_id: recipient.id,
          profile_id: source.profile_id,
          revision: Number(sourceState.revision ?? 1),
          format: sourceState.format ?? 'gecko-zip-v1',
          checksum_sha256: sourceState.checksum_sha256,
          uncompressed_size_bytes: Number(sourceState.uncompressed_size_bytes ?? 0),
          compressed_size_bytes: Number(sourceState.compressed_size_bytes ?? 0),
          cookie_count: Number(sourceState.cookie_count ?? 0),
          payload_encrypted: sourceState.payload_encrypted,
          device_name: sourceState.device_name ?? '',
          updated_at: now,
        },
        { onConflict: 'user_id,profile_id' },
      );

    if (upsertStateError) {
      return res.status(500).json({ error: { code: 'STATE_SHARE_FAILED', message: 'تعذر نسخ بيانات الكوكيز إلى الحساب المستلم.' } });
    }
  }

  if (mode === 'transfer') {
    await supabaseAdmin
      .from('browser_profile_states')
      .delete()
      .eq('user_id', req.user!.id)
      .eq('profile_id', profileId);

    await supabaseAdmin
      .from('browser_profiles')
      .update({
        deleted_at: now,
        state_sha256: '',
        state_size_bytes: 0,
        state_cookie_count: 0,
        updated_at: now,
      })
      .eq('user_id', req.user!.id)
      .eq('profile_id', profileId);
  }

  return res.json({
    data: {
      profileId,
      recipientEmail,
      mode,
      transferred: mode === 'transfer',
      sharedAt: now,
    },
  });
});

export default router;
