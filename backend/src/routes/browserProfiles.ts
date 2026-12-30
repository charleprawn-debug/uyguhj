import { Router } from 'express';
import crypto from 'crypto';
import net from 'net';
import { requireAuth } from '../middleware/auth';
import { supabaseAdmin } from '../utils/supabase';
import { encryptionService } from '../utils/encryption';
import { isFeatureMissing, loadProfileAccess } from '../services/profileAccess';
import profileTransferRoutes from './profileTransfers';

const router = Router();
router.use(requireAuth);
router.use(profileTransferRoutes);

const MAX_COMPRESSED_STATE_BYTES = 15 * 1024 * 1024; // 15 MB compressed (~60+ MB uncompressed)
const MAX_UNCOMPRESSED_STATE_BYTES = 64 * 1024 * 1024;
const VALID_PROTOCOLS = new Set(['direct', 'http', 'socks5']);
const VALID_LANGUAGE_MODES = new Set(['auto', 'custom']);
const VALID_LOCATION_MODES = new Set(['auto', 'custom', 'off']);
const PROFILE_ID_REGEX = /^[A-Za-z0-9._:@-]{1,128}$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/i;

/**
 * End-to-end sync protocol (v2): the client encrypts with a key the server
 * never sees (AES-256-GCM; state payload is base64 of iv||ciphertext, where
 * the GCM tag is appended to the ciphertext by the client). The server is a
 * dumb opaque store for these values:
 *  - state archive: format "gecko-zip-v2-e2e", stored in payload_encrypted
 *    as "e2e:v2:" + payloadBase64, returned byte-identical on download.
 *  - proxy username/password: sent as "e2e:v2:<base64>", stored and returned
 *    verbatim in username_encrypted/password_encrypted.
 *  - library: sent as {"e2e":"v2","data":"<base64>"} and stored as-is in
 *    library_json (see sanitizeJsonObject; only the size cap applies).
 * The server must never attempt to decrypt any of these.
 *
 * DEPRECATED legacy protocol (v1, old clients): format "gecko-zip-v1" (or
 * missing) and unprefixed credentials are plaintext on the wire (TLS only)
 * and encrypted/decrypted by the server with encryptionService. Kept only
 * so old clients keep syncing; new clients must use v2.
 */
const E2E_PREFIX = 'e2e:v2:';
const STATE_FORMAT_E2E = 'gecko-zip-v2-e2e';
const STATE_FORMAT_LEGACY = 'gecko-zip-v1';
// Windows client state archive: same opaque e2e:v2: storage as Android v2
// (base64 of iv||ct, checksum over ciphertext, never decrypted here), but a
// separate per-platform row so Windows and Android archives/revisions never
// overwrite each other. 'windows-zip-v2-e2e' is accepted as an alias.
const STATE_FORMAT_WINDOWS_E2E = 'windows-state-v2-e2e';
const STATE_FORMAT_WINDOWS_ZIP_E2E = 'windows-zip-v2-e2e';

/**
 * Per-platform state sync API:
 *  - GET  /:profileId/state?platform=android|windows   (query; default android)
 *  - PUT  /:profileId/state  with "platform" in the JSON body and/or the
 *    ?platform= query; if both are present they must agree. Default android,
 *    so existing Android clients (which send no platform) are unchanged.
 *  - Accepted formats: android -> "gecko-zip-v2-e2e" or legacy
 *    "gecko-zip-v1" (missing format also means legacy, as before);
 *    windows -> "windows-state-v2-e2e" (alias "windows-zip-v2-e2e"), format
 *    is required. Unknown platform, or a format that does not belong to the
 *    platform, is rejected with 400.
 *  - Revisions and knownRevision are per platform.
 *  - The aggregate state columns on browser_profiles (state_revision/
 *    state_sha256/state_size_bytes/state_cookie_count/state_synced_at, plus
 *    last_device_name/updated_at) describe the ANDROID state only and are
 *    updated only by android uploads, so a windows upload can never corrupt
 *    Android's revision/checksum bookkeeping (Android decides downloads
 *    from them). The one exception is library_json: the library is shared
 *    profile data, so a library attached to a windows state upload is
 *    applied to that column only (never silently dropped).
 * Requires database/12_browser_profile_state_platforms.sql to be applied
 * before this backend is deployed (platform column + per-platform unique key).
 */
type StatePlatform = 'android' | 'windows';
const STATE_PLATFORMS = new Set<string>(['android', 'windows']);

/** Parse a platform value; undefined/null/'' means "not sent" (default). */
function parseStatePlatform(value: unknown): StatePlatform | null | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  return STATE_PLATFORMS.has(normalized) ? (normalized as StatePlatform) : null;
}
// Smallest structurally valid v2 payload: 12-byte GCM IV + 16-byte GCM tag,
// with zero bytes of actual archive. Anything shorter cannot be iv||ct.
const MIN_E2E_STATE_BYTES = 12 + 16;
// Credential input cap. Legacy plaintext was capped at 512 chars; an e2e:v2:
// value is base64(iv||ct||tag) of that plaintext, so allow room for the
// prefix + base64 expansion instead of silently truncating ciphertext.
const MAX_CREDENTIAL_INPUT_CHARS = 4096;
// Library envelope cap. The desktop client fits its wire library to
// 700 KB (windows/src/main/sync.ts MAX_LIBRARY_ENVELOPE_BYTES) and the
// Express profile-PUT body limit is 1 MB, so 768 KB is reachable without
// a guaranteed 413. Keep the two in step.
const MAX_LIBRARY_BYTES = 768 * 1024;
const MAX_FINGERPRINT_BYTES = 16 * 1024;

class FieldError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function str(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function rawStr(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.slice(0, maxLength);
}

/**
 * Prepare a proxy credential for storage. An "e2e:v2:" value is already
 * client-encrypted and is stored verbatim — the server cannot (and must
 * not try to) decrypt it. DEPRECATED: an unprefixed value is legacy
 * plaintext from an old client and is server-encrypted at rest.
 */
function storeCredential(value: string): string {
  if (!value) return '';
  if (value.startsWith(E2E_PREFIX)) return value;
  return encryptionService.encrypt(value);
}

/**
 * Read a stored proxy credential back for the client. "e2e:v2:" values are
 * returned verbatim for the client to decrypt. DEPRECATED: unprefixed
 * values are legacy server-encrypted blobs and are decrypted here.
 */
function readCredential(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  if (value.startsWith(E2E_PREFIX)) return value;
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

/**
 * Size-capped passthrough for JSON columns (fingerprint, library_json).
 * The library may arrive as an opaque E2E envelope {"e2e":"v2","data":
 * "<base64>"}: it is stored and returned exactly as sent, subject only to
 * the byte cap below (base64 inflates the plaintext by ~33%, which the
 * 512 KB library cap already accommodates). No server-side decryption.
 */
function sanitizeJsonObject(value: unknown, maxBytes: number): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw new FieldError(413, 'PAYLOAD_TOO_LARGE', 'حجم بيانات الملف يتجاوز الحد المسموح.');
  }
  return value as Record<string, unknown>;
}

/**
 * Reads an optional JSON-object field (fingerprint/library) strictly:
 * absent means "preserve the stored value"; present but not a plain object
 * (string/array/null/number) is a 400, never a silent clear to {}; an
 * explicit {} is the only way to clear. Oversize is a 413, not a 400/500.
 */
function readJsonObjectField(
  body: Record<string, any>,
  field: string,
  maxBytes: number,
): Record<string, unknown> | undefined {
  if (body[field] === undefined) return undefined;
  const value = body[field];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FieldError(400, 'VALIDATION_ERROR', `حقل ${field} يجب أن يكون كائن JSON.`);
  }
  return sanitizeJsonObject(value, maxBytes);
}

/**
 * Reads an optional credential field strictly: absent means "preserve the
 * stored credential"; present must be a string within the cap — never
 * silently truncated and never coerced/cleared from a non-string.
 */
function readCredentialField(body: Record<string, any>, field: string): string | undefined {
  if (body[field] === undefined) return undefined;
  const value = body[field];
  if (typeof value !== 'string') {
    throw new FieldError(400, 'VALIDATION_ERROR', `حقل ${field} يجب أن يكون نصًا.`);
  }
  if (value.length > MAX_CREDENTIAL_INPUT_CHARS) {
    throw new FieldError(413, 'CREDENTIAL_TOO_LARGE', 'بيانات دخول البروكسي أطول من الحد المسموح؛ لم تُقصّ بصمت.');
  }
  return value;
}

function sendFieldError(res: any, error: unknown): boolean {
  if (error instanceof FieldError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return true;
  }
  return false;
}

function mapProfileRow(row: Record<string, any>) {
  return {
    id: row.profile_id,
    name: row.name,
    groupName: row.group_name ?? '',
    notes: row.notes ?? '',
    trackerBlockingEnabled: row.tracker_blocking_enabled === true,
    tags: Array.isArray(row.tags) ? row.tags : [],
    proxyId: row.proxy_id ?? 'manual',
    protocol: row.protocol ?? 'socks5',
    host: row.host ?? '',
    port: Number(row.port ?? 0),
    username: readCredential(row.username_encrypted),
    password: readCredential(row.password_encrypted),
    languageMode: row.language_mode ?? 'auto',
    language: row.language ?? '',
    timeZoneMode: row.time_zone_mode ?? 'auto',
    timeZone: row.time_zone ?? '',
    locationMode: row.location_mode ?? 'auto',
    latitude: row.latitude ?? '',
    longitude: row.longitude ?? '',
    detectedCountry: row.detected_country ?? '',
    // Persisted since migration 13; older rows read as ''.
    detectedCity: row.detected_city ?? '',
    detectedCountryCode: row.detected_country_code ?? '',
    detectedLocale: row.detected_locale ?? '',
    detectedTimeZone: row.detected_time_zone ?? '',
    detectedLatitude: row.detected_latitude ?? '',
    detectedLongitude: row.detected_longitude ?? '',
    detectedIp: row.detected_ip ?? '',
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

/** Incoming shared profiles that still wait for this account to re-encrypt them. */
async function pendingTransfers(userId: string): Promise<Map<string, Record<string, any>>> {
  const { data, error } = await supabaseAdmin
    .from('profile_transfers')
    .select('id,profile_id,wrapped_key,from_user_id')
    .eq('to_user_id', userId)
    .eq('status', 'pending_claim');
  if (error && !isFeatureMissing(error)) throw new Error('TRANSFERS_UNAVAILABLE');
  return new Map((data ?? []).map((row) => [String(row.profile_id), row]));
}

/** Answers the request itself and returns true when the profile must not be used now. */
async function refuseUnusable(req: any, res: any, profileId: string | null): Promise<boolean> {
  try {
    if ((await loadProfileAccess(req.user!.id)).suspended) {
      res.status(403).json({ error: { code: 'PROFILES_SUSPENDED', message: 'انتهت باقتك وملفاتك معلّقة. اشحن واشترك لاستعادتها قبل حذفها.' } });
      return true;
    }
    if (profileId && (await pendingTransfers(req.user!.id)).has(profileId)) {
      res.status(409).json({ error: { code: 'PROFILE_PENDING_CLAIM', message: 'هذا ملف مُشارك لم يكتمل استلامه بعد. حدّث متصفح الأندرويد وزامن.' } });
      return true;
    }
    return false;
  } catch {
    res.status(503).json({ error: { code: 'PROFILE_ACCESS_UNAVAILABLE', message: 'تعذر التحقق من حالة الباقة الآن. أعد المحاولة.' } });
    return true;
  }
}

/** List all synced browser profiles + deleted tombstones for the signed-in user. */
router.get('/', async (req, res) => {
  let access;
  let incoming: Map<string, Record<string, any>>;
  try {
    // Runs first: it may erase profiles whose 30 days are over.
    access = await loadProfileAccess(req.user!.id);
    incoming = await pendingTransfers(req.user!.id);
  } catch {
    return res.status(503).json({ error: { code: 'BROWSER_PROFILES_UNAVAILABLE', message: 'تعذر تحميل ملفات المتصفح السحابية.' } });
  }
  const { data, error } = await supabaseAdmin
    .from('browser_profiles')
    .select(
      'profile_id,name,group_name,notes,tags,proxy_id,protocol,host,port,username_encrypted,password_encrypted,' +
      'tracker_blocking_enabled,' +
      'language_mode,language,time_zone_mode,time_zone,location_mode,latitude,longitude,' +
      'detected_country,detected_city,detected_ip,detected_country_code,detected_locale,detected_time_zone,detected_latitude,detected_longitude,' +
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
    // Only clients that can finish a transfer (?transfers=1) see pending ones.
    const claims = req.query.transfers === '1';
    const senderIds = claims ? [...incoming.values()].map((row) => row.from_user_id).filter(Boolean) : [];
    const senders = senderIds.length ? await supabaseAdmin.from('users').select('id,email').in('id', senderIds) : { data: [] };
    const senderEmails = new Map((senders.data ?? []).map((row) => [row.id, row.email]));
    const active = rows
      .filter((row) => !row.deleted_at && (claims || !incoming.has(String(row.profile_id))))
      .map((row) => {
        const pending = incoming.get(String(row.profile_id));
        const profile = mapProfileRow(row);
        return pending
          ? { ...profile, transfer: { id: pending.id, wrappedKey: pending.wrapped_key, from: senderEmails.get(pending.from_user_id) ?? '' } }
          : profile;
      });
    const deletedIds = rows.filter((row) => Boolean(row.deleted_at)).map((row) => String(row.profile_id));
    return res.json({ data: { profiles: active, deletedIds, access } });
  } catch {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_DECRYPT_FAILED', message: 'تعذر فك تشفير بيانات ملفات المتصفح.' } });
  }
});

/** Create or update a browser profile with its locked fingerprint and proxy credentials (e2e:v2: values stored verbatim; legacy plaintext server-encrypted). */
router.put('/:profileId', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  if (await refuseUnusable(req, res, profileId)) return;

  const body = req.body ?? {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'بيانات الملف غير صالحة.' } });
  }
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
  if (body.trackerBlockingEnabled !== undefined && typeof body.trackerBlockingEnabled !== 'boolean') {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'إعداد حظر المتتبّعات غير صالح.' } });
  }

  let fingerprintInput: Record<string, unknown> | undefined;
  let libraryJson: Record<string, unknown> | undefined;
  let usernameInput: string | undefined;
  let passwordInput: string | undefined;
  let detectedCity = '';
  let detectedIp = '';
  try {
    fingerprintInput = readJsonObjectField(body, 'fingerprint', MAX_FINGERPRINT_BYTES);
    libraryJson = readJsonObjectField(body, 'library', MAX_LIBRARY_BYTES);
    usernameInput = readCredentialField(body, 'username');
    passwordInput = readCredentialField(body, 'password');
    if (body.detectedCity !== undefined) {
      if (typeof body.detectedCity !== 'string' || body.detectedCity.length > 128) {
        throw new FieldError(400, 'VALIDATION_ERROR', 'مدينة الخروج المكتشفة غير صالحة.');
      }
      detectedCity = body.detectedCity.trim();
    }
    if (body.detectedIp !== undefined) {
      if (typeof body.detectedIp !== 'string' ||
          (body.detectedIp.trim() !== '' && !net.isIP(body.detectedIp.trim()))) {
        throw new FieldError(400, 'VALIDATION_ERROR', 'عنوان IP الخروج المكتشف غير صالح.');
      }
      detectedIp = body.detectedIp.trim();
    }
  } catch (error) {
    if (sendFieldError(res, error)) return;
    throw error;
  }

  const { data: existing, error: existingError } = await supabaseAdmin
    .from('browser_profiles')
    .select('sync_version,fingerprint,library_json,username_encrypted,password_encrypted,deleted_at,state_revision,state_sha256,state_size_bytes,state_cookie_count,state_synced_at,tracker_blocking_enabled')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();

  if (existingError) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_SAVE_FAILED', message: 'تعذر حفظ ملف المتصفح في السحابة.' } });
  }
  if (existing?.deleted_at && body.resurrect !== true) {
    // A stale device must never revive a tombstoned profile by uploading;
    // only an explicit resurrect:true (user re-created it) may.
    return res.status(409).json({ error: { code: 'PROFILE_DELETED', message: 'هذا الملف محذوف من السحابة؛ لن يُحيا برفع عادي.' } });
  }
  const fingerprint = fingerprintInput ??
    (existing?.fingerprint && typeof existing.fingerprint === 'object' ? existing.fingerprint : {});

  const nextSyncVersion = Number(existing?.sync_version ?? 0) + 1;
  const now = new Date().toISOString();

  const record: Record<string, unknown> = {
    user_id: req.user!.id,
    profile_id: profileId,
    name,
    group_name: str(body.groupName, 120),
    notes: rawStr(body.notes, 2000),
    tracker_blocking_enabled: body.trackerBlockingEnabled === undefined
      ? Boolean(existing?.tracker_blocking_enabled)
      : body.trackerBlockingEnabled,
    tags: sanitizeTags(body.tags),
    proxy_id: proxyId,
    protocol,
    host,
    port,
    username_encrypted: protocol === 'direct' ? ''
      : (usernameInput === undefined ? (existing?.username_encrypted ?? '') : storeCredential(usernameInput)),
    password_encrypted: protocol === 'direct' ? ''
      : (passwordInput === undefined ? (existing?.password_encrypted ?? '') : storeCredential(passwordInput)),
    language_mode: languageMode,
    language: str(body.language, 255),
    time_zone_mode: str(body.timeZoneMode, 16) || 'auto',
    time_zone: str(body.timeZone, 128),
    location_mode: locationMode,
    latitude: str(body.latitude, 64),
    longitude: str(body.longitude, 64),
    detected_country: str(body.detectedCountry, 128),
    detected_city: detectedCity,
    detected_ip: detectedIp,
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
      'tracker_blocking_enabled,' +
      'language_mode,language,time_zone_mode,time_zone,location_mode,latitude,longitude,' +
      'detected_country,detected_city,detected_ip,detected_country_code,detected_locale,detected_time_zone,detected_latitude,detected_longitude,' +
      'fingerprint,library_json,sync_version,state_revision,state_sha256,state_size_bytes,state_cookie_count,' +
      'state_synced_at,last_opened_at,last_device_name,created_at,updated_at',
    )
    .single();

  if (error || !saved) {
    const detail = String(error?.message ?? '');
    if (detail.includes('ACTIVE_SUBSCRIPTION_REQUIRED')) return res.status(403).json({ error: { code: 'ACTIVE_SUBSCRIPTION_REQUIRED', message: 'اشترك بإحدى الباقات قبل إنشاء ملف متصفح.' } });
    if (detail.includes('PROFILE_LIMIT_REACHED')) return res.status(409).json({ error: { code: 'PROFILE_LIMIT_REACHED', message: 'وصلت إلى الحد الأقصى لعدد الملفات في باقتك.' } });
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_SAVE_FAILED', message: 'تعذر حفظ ملف المتصفح في السحابة.' } });
  }

  return res.json({ data: mapProfileRow(saved as Record<string, any>) });
});

/** Soft-delete a browser profile and purge its encrypted state archives (all platforms). */
router.delete('/:profileId', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const { data: existing, error: existingError } = await supabaseAdmin
    .from('browser_profiles')
    .select('sync_version,state_revision')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();
  if (existingError) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_DELETE_FAILED', message: 'تعذر حذف الملف من السحابة.' } });
  }

  // Purge state archives first and CHECK the error: tombstoning while the
  // encrypted cookies/library archive survives would leave the sensitive
  // payload behind and let a later download rebound it.
  const { error: stateDeleteError } = await supabaseAdmin
    .from('browser_profile_states')
    .delete()
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId);
  if (stateDeleteError) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_DELETE_FAILED', message: 'تعذر حذف بيانات حالة الملف من السحابة؛ لم يُحذف الملف بعد، أعد المحاولة.' } });
  }

  const now = new Date().toISOString();
  // Tombstone with every sensitive field cleared (credentials, host, notes,
  // fingerprint/seed, library, detected geo, device). Upsert so a delete of
  // a never-uploaded profile still leaves a tombstone a stale device cannot
  // resurrect with a normal PUT. state_revision stays monotonic.
  const { error } = await supabaseAdmin
    .from('browser_profiles')
    .upsert(
      {
        user_id: req.user!.id,
        profile_id: profileId,
        name: '',
        group_name: '',
        notes: '',
        tags: [],
        proxy_id: 'manual',
        protocol: 'direct',
        host: '',
        port: 0,
        username_encrypted: '',
        password_encrypted: '',
        language_mode: 'auto',
        language: '',
        time_zone_mode: 'auto',
        time_zone: '',
        location_mode: 'auto',
        latitude: '',
        longitude: '',
        detected_country: '',
        detected_city: '',
        detected_ip: '',
        detected_country_code: '',
        detected_locale: '',
        detected_time_zone: '',
        detected_latitude: '',
        detected_longitude: '',
        fingerprint: {},
        library_json: {},
        sync_version: Number(existing?.sync_version ?? 0) + 1,
        state_revision: Number(existing?.state_revision ?? 0),
        state_sha256: '',
        state_size_bytes: 0,
        state_cookie_count: 0,
        state_synced_at: null,
        last_opened_at: null,
        last_device_name: '',
        deleted_at: now,
        updated_at: now,
      },
      { onConflict: 'user_id,profile_id' },
    );

  if (error) {
    return res.status(500).json({ error: { code: 'BROWSER_PROFILE_DELETE_FAILED', message: 'تعذر حذف الملف من السحابة.' } });
  }

  return res.json({ data: { id: profileId, deleted: true, deletedAt: now } });
});

/**
 * Upload a per-platform profile archive (see the platform API note above).
 * Android format "gecko-zip-v2-e2e" and Windows formats
 * "windows-state-v2-e2e"/"windows-zip-v2-e2e": payloadBase64 is client-side
 * AES-256-GCM ciphertext (base64 of iv||ct) and checksumSha256 is the
 * SHA-256 of those ciphertext bytes; the payload is stored opaque as
 * "e2e:v2:" + payloadBase64 and never decrypted here.
 * DEPRECATED Android format "gecko-zip-v1" (or missing, android only):
 * payloadBase64 is the plaintext archive, server-encrypted at rest.
 */
router.put('/:profileId/state', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  if (await refuseUnusable(req, res, profileId)) return;

  const body = req.body ?? {};
  // Platform: JSON body field and/or ?platform= query; both present must agree.
  const bodyPlatform = parseStatePlatform(body.platform);
  const queryPlatform = parseStatePlatform(req.query.platform);
  if (bodyPlatform === null || queryPlatform === null || (bodyPlatform && queryPlatform && bodyPlatform !== queryPlatform)) {
    return res.status(400).json({ error: { code: 'INVALID_STATE_PLATFORM', message: 'منصة بيانات الحالة غير مدعومة.' } });
  }
  const platform: StatePlatform = bodyPlatform ?? queryPlatform ?? 'android';
  const payloadBase64 = typeof body.payloadBase64 === 'string' ? body.payloadBase64.trim() : '';
  const checksumSha256 = typeof body.checksumSha256 === 'string' ? body.checksumSha256.trim().toLowerCase() : '';
  // Missing format defaults to legacy v1 for android only (old clients);
  // windows has no legacy format, so a missing/foreign format is rejected below.
  const format = str(body.format, 32) || (platform === 'android' ? STATE_FORMAT_LEGACY : '');
  const isE2eState = format === STATE_FORMAT_E2E ||
    format === STATE_FORMAT_WINDOWS_E2E || format === STATE_FORMAT_WINDOWS_ZIP_E2E;
  const formatMatchesPlatform = platform === 'android'
    ? format === STATE_FORMAT_E2E || format === STATE_FORMAT_LEGACY
    : format === STATE_FORMAT_WINDOWS_E2E || format === STATE_FORMAT_WINDOWS_ZIP_E2E;
  const uncompressedSizeBytes = Number(body.uncompressedSizeBytes ?? 0);
  const cookieCount = Math.max(0, Math.min(1_000_000, Math.floor(Number(body.cookieCount ?? 0) || 0)));
  const deviceName = str(body.deviceName, 255);

  if (!payloadBase64 || !SHA256_REGEX.test(checksumSha256)) {
    return res.status(400).json({ error: { code: 'INVALID_STATE_PAYLOAD', message: 'بيانات الحالة أو بصمة التحقق غير صالحة.' } });
  }
  if (!formatMatchesPlatform) {
    // Reject unknown formats and formats belonging to the other platform
    // instead of guessing: silently server-encrypting a future E2E format
    // (or storing a Windows archive as Android state) would corrupt sync.
    return res.status(400).json({ error: { code: 'INVALID_STATE_FORMAT', message: 'صيغة بيانات الحالة غير مدعومة لهذه المنصة.' } });
  }
  if (!Number.isFinite(uncompressedSizeBytes) || uncompressedSizeBytes < 0 || uncompressedSizeBytes > MAX_UNCOMPRESSED_STATE_BYTES) {
    return res.status(413).json({ error: { code: 'STATE_TOO_LARGE', message: 'حجم بيانات الملف يتجاوز الحد المسموح (64 MB).' } });
  }

  const rawBytes = Buffer.from(payloadBase64, 'base64');
  if (rawBytes.length === 0 || rawBytes.length > MAX_COMPRESSED_STATE_BYTES) {
    return res.status(413).json({ error: { code: 'STATE_TOO_LARGE', message: 'حجم الأرشيف المضغوط يتجاوز الحد المسموح (15 MB).' } });
  }
  if (isE2eState && rawBytes.length < MIN_E2E_STATE_BYTES) {
    return res.status(400).json({ error: { code: 'INVALID_STATE_PAYLOAD', message: 'بيانات الحالة المشفرة غير صالحة.' } });
  }

  // For v2 this hashes the client ciphertext bytes (the server has no key
  // and cannot hash the plaintext); for legacy v1 it hashes the archive.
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

  // Revisions are per platform: read this platform's existing state row.
  const { data: existingState, error: existingStateError } = await supabaseAdmin
    .from('browser_profile_states')
    .select('revision')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .eq('platform', platform)
    .maybeSingle();

  if (existingStateError) {
    return res.status(500).json({ error: { code: 'STATE_SAVE_FAILED', message: 'تعذر حفظ بيانات الكوكيز والملف في السحابة.' } });
  }

  const now = new Date().toISOString();
  // Android keeps its historical monotonicity: never go below the aggregate
  // state_revision + 1 (e.g. after a delete/recreate purged the state row),
  // so a client's knownRevision can never falsely report "unchanged".
  const nextRevision = platform === 'android'
    ? Math.max(Number(profile.state_revision ?? 0), Number(existingState?.revision ?? 0)) + 1
    : Number(existingState?.revision ?? 0) + 1;
  // v2: store the client ciphertext opaque behind the e2e:v2: marker.
  // DEPRECATED v1: server-encrypt the plaintext archive at rest.
  const payloadEncrypted = isE2eState ? E2E_PREFIX + payloadBase64 : encryptionService.encrypt(payloadBase64);

  let libraryJson: Record<string, unknown> | undefined;
  try {
    libraryJson = readJsonObjectField(body, 'library', MAX_LIBRARY_BYTES);
  } catch (error) {
    if (error instanceof FieldError && error.status === 413) {
      return res.status(413).json({ error: { code: 'LIBRARY_TOO_LARGE', message: 'حجم المحفوظات والسجل يتجاوز الحد المسموح.' } });
    }
    if (sendFieldError(res, error)) return;
    throw error;
  }

  const { error: stateError } = await supabaseAdmin
    .from('browser_profile_states')
    .upsert(
      {
        user_id: req.user!.id,
        profile_id: profileId,
        platform,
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
      { onConflict: 'user_id,profile_id,platform' },
    );

  if (stateError) {
    return res.status(500).json({ error: { code: 'STATE_SAVE_FAILED', message: 'تعذر حفظ بيانات الكوكيز والملف في السحابة.' } });
  }

  // Aggregate browser_profiles state columns describe the Android state only
  // (see platform API note): a windows upload must not touch them or
  // updated_at, otherwise Android clients would see a foreign
  // revision/checksum and skip or mis-restore their own archive. The
  // library, however, is shared profile data: a library attached to a
  // windows state upload IS applied to library_json (only that column), so
  // it is never silently dropped.
  if (platform === 'windows' && libraryJson !== undefined) {
    const { error: libraryError } = await supabaseAdmin
      .from('browser_profiles')
      .update({ library_json: libraryJson })
      .eq('user_id', req.user!.id)
      .eq('profile_id', profileId);
    if (libraryError) {
      return res.status(500).json({ error: { code: 'STATE_METADATA_FAILED', message: 'تعذر تحديث مكتبة الملف في السحابة.' } });
    }
  }
  if (platform === 'android') {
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
  }

  return res.json({
    data: {
      profileId,
      platform,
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

/**
 * Download the per-platform profile archive (?platform=android|windows,
 * default android; knownRevision applies to that platform's revision). A
 * stored "e2e:v2:" payload is returned byte-identical (prefix stripped,
 * format preserved) for the client to decrypt; only DEPRECATED legacy v1
 * blobs are server-decrypted here.
 */
router.get('/:profileId/state', async (req, res) => {
  const profileId = String(req.params.profileId ?? '').trim();
  if (!PROFILE_ID_REGEX.test(profileId)) {
    return res.status(400).json({ error: { code: 'INVALID_PROFILE_ID', message: 'معرّف الملف غير صالح.' } });
  }

  const queryPlatform = parseStatePlatform(req.query.platform);
  if (queryPlatform === null) {
    return res.status(400).json({ error: { code: 'INVALID_STATE_PLATFORM', message: 'منصة بيانات الحالة غير مدعومة.' } });
  }
  const platform: StatePlatform = queryPlatform ?? 'android';
  if (await refuseUnusable(req, res, null)) return;
  const knownRevision = Number(req.query.knownRevision ?? 0);

  const { data: profileRow, error: profileRowError } = await supabaseAdmin
    .from('browser_profiles')
    .select('profile_id,deleted_at')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .maybeSingle();
  if (profileRowError) {
    return res.status(500).json({ error: { code: 'STATE_LOAD_FAILED', message: 'تعذر تحميل بيانات الملف من السحابة.' } });
  }
  if (!profileRow || profileRow.deleted_at) {
    return res.status(404).json({ error: { code: 'STATE_NOT_FOUND', message: 'لا توجد نسخة محفوظة لبيانات هذا الملف بعد.' } });
  }

  const { data: state, error } = await supabaseAdmin
    .from('browser_profile_states')
    .select('profile_id,platform,revision,format,checksum_sha256,uncompressed_size_bytes,compressed_size_bytes,cookie_count,payload_encrypted,device_name,updated_at')
    .eq('user_id', req.user!.id)
    .eq('profile_id', profileId)
    .eq('platform', platform)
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
        platform,
        revision,
        unchanged: true,
        format: state.format,
        checksumSha256: state.checksum_sha256,
        compressedSizeBytes: Number(state.compressed_size_bytes ?? 0),
        uncompressedSizeBytes: Number(state.uncompressed_size_bytes ?? 0),
        cookieCount: Number(state.cookie_count ?? 0),
        updatedAt: state.updated_at,
      },
    });
  }

  try {
    // The e2e:v2: storage marker is authoritative: opaque client ciphertext
    // is returned as-is, never fed to the server decryptor.
    const storedPayload = typeof state.payload_encrypted === 'string' ? state.payload_encrypted : '';
    const payloadBase64 = storedPayload.startsWith(E2E_PREFIX)
      ? storedPayload.slice(E2E_PREFIX.length)
      : encryptionService.decrypt(storedPayload);
    return res.json({
      data: {
        profileId,
        platform,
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

export default router;
