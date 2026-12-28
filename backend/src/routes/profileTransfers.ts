import { Router } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { supabaseAdmin } from '../utils/supabase';
import { isFeatureMissing, loadProfileAccess } from '../services/profileAccess';

/**
 * Sharing a profile moves it to another account. The sender's device
 * re-encrypts every secret with a one-time key and seals that key with the
 * recipient's public key, so the server still never sees plaintext.
 * Mounted inside the browser-profiles router, which already requires auth.
 */
const router = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROFILE_ID_REGEX = /^[A-Za-z0-9._:@-]{1,128}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const E2E_PREFIX = 'e2e:v2:';
const MAX_STATE_BYTES = 15 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 1024 * 1024;
const FORMATS: Record<string, string[]> = {
  android: ['gecko-zip-v2-e2e'],
  windows: ['windows-state-v2-e2e', 'windows-zip-v2-e2e'],
};

const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });
const first = (value: any) => (Array.isArray(value) ? value[0] : value);
const notEnabled = (res: any) => fail(res, 503, 'TRANSFER_NOT_ENABLED', 'مشاركة الملفات غير مفعلة على الخادم بعد.');

const MESSAGES: Record<string, string> = {
  SAME_ACCOUNT: 'لا يمكنك إرسال الملف إلى حسابك نفسه.',
  PROFILES_SUSPENDED: 'ملفاتك معلّقة لانتهاء الباقة. اشترك أولًا.',
  PROFILE_NOT_FOUND: 'الملف غير موجود في السحابة.',
  PROFILE_PENDING_CLAIM: 'هذا الملف لم يكتمل استلامه بعد. زامن ملفاتك ثم أعد المحاولة.',
  PROFILE_CHANGED: 'تغيّر الملف أثناء الإرسال (ربما من جهاز آخر). أعد المحاولة.',
  RECIPIENT_UNAVAILABLE: 'لا يمكن الإرسال إلى هذا الحساب.',
  RECIPIENT_NOT_FOUND: 'لا يوجد حساب بهذا البريد الإلكتروني.',
  RECIPIENT_NO_PLAN: 'لا يمكن الإرسال: المستلم ليس لديه باقة نشطة.',
  RECIPIENT_FULL: 'لا يمكن الإرسال: باقة المستلم ممتلئة ولا يوجد مكان لملف جديد.',
  RECIPIENT_HAS_PROFILE: 'المستلم يملك هذا الملف مسبقًا.',
  RECIPIENT_NOT_READY: 'يجب على المستلم تحديث متصفح الأندرويد وتسجيل الدخول مرة واحدة قبل استقبال الملفات.',
  TRANSFER_NOT_FOUND: 'طلب الاستلام غير موجود أو اكتمل مسبقًا.',
};

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
});

router.get('/transfer/key', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('user_transfer_keys').select('public_key,private_key_encrypted').eq('user_id', req.user!.id).maybeSingle();
  if (error) return isFeatureMissing(error) ? notEnabled(res) : fail(res, 500, 'TRANSFER_KEY_UNAVAILABLE', 'تعذر تحميل مفتاح المشاركة.');
  return res.json({ data: { publicKey: data?.public_key ?? '', privateKeyEncrypted: data?.private_key_encrypted ?? '' } });
});

router.put('/transfer/key', async (req, res) => {
  const publicKey = String(req.body?.publicKey ?? '');
  const privateKeyEncrypted = String(req.body?.privateKeyEncrypted ?? '');
  if (publicKey.length < 200 || publicKey.length > 2000 || !BASE64.test(publicKey)
    || !privateKeyEncrypted.startsWith(E2E_PREFIX) || privateKeyEncrypted.length > 8000) {
    return fail(res, 400, 'VALIDATION_ERROR', 'مفتاح المشاركة غير صالح.');
  }
  const { error } = await supabaseAdmin.from('user_transfer_keys').upsert(
    { user_id: req.user!.id, public_key: publicKey, private_key_encrypted: privateKeyEncrypted, updated_at: new Date().toISOString() },
    { onConflict: 'user_id' },
  );
  if (error) return isFeatureMissing(error) ? notEnabled(res) : fail(res, 500, 'TRANSFER_KEY_SAVE_FAILED', 'تعذر حفظ مفتاح المشاركة.');
  return res.json({ data: { saved: true } });
});

/** Finds the recipient and checks they can accept one more profile. */
async function findRecipient(senderId: string, rawEmail: unknown): Promise<{ id: string; publicKey: string } | string> {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) return 'RECIPIENT_NOT_FOUND';
  const user = await supabaseAdmin.from('users').select('id,status').eq('email', email).maybeSingle();
  if (user.error) throw new Error('LOOKUP_FAILED');
  if (!user.data) return 'RECIPIENT_NOT_FOUND';
  if (user.data.id === senderId) return 'SAME_ACCOUNT';
  if (user.data.status && user.data.status !== 'active') return 'RECIPIENT_UNAVAILABLE';
  const id = user.data.id as string;
  const [plan, profiles, key] = await Promise.all([
    supabaseAdmin.from('subscriptions').select('subscription_plans(profile_limit)').eq('user_id', id).eq('status', 'active')
      .gt('expires_at', new Date().toISOString()).not('subscription_plan_id', 'is', null)
      .order('started_at', { ascending: false }).limit(1),
    supabaseAdmin.from('browser_profiles').select('profile_id', { count: 'exact', head: true }).eq('user_id', id).is('deleted_at', null),
    supabaseAdmin.from('user_transfer_keys').select('public_key').eq('user_id', id).maybeSingle(),
  ]);
  if (key.error && isFeatureMissing(key.error)) return 'TRANSFER_NOT_ENABLED';
  if (plan.error || profiles.error || key.error) throw new Error('LOOKUP_FAILED');
  const limit = Number(first(first(plan.data)?.subscription_plans)?.profile_limit ?? 0);
  if (!limit) return 'RECIPIENT_NO_PLAN';
  if ((profiles.count ?? 0) >= limit) return 'RECIPIENT_FULL';
  if (!key.data?.public_key) return 'RECIPIENT_NOT_READY';
  return { id, publicKey: key.data.public_key };
}

const sendRefusal = (res: any, code: string) =>
  code === 'TRANSFER_NOT_ENABLED' ? notEnabled(res) : fail(res, code === 'RECIPIENT_NOT_FOUND' ? 404 : 409, code, MESSAGES[code] ?? 'تعذر إرسال الملف.');

router.post('/transfer/recipient', limiter, async (req, res) => {
  try {
    const recipient = await findRecipient(req.user!.id, req.body?.email);
    if (typeof recipient === 'string') return sendRefusal(res, recipient);
    return res.json({ data: { publicKey: recipient.publicKey } });
  } catch {
    return fail(res, 500, 'TRANSFER_FAILED', 'تعذر التحقق من المستلم.');
  }
});

/** Validates the re-encrypted archives and computes their checksums server-side. */
function readStates(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value) || value.length > 2) return null;
  const seen = new Set<string>();
  const states: Record<string, unknown>[] = [];
  for (const item of value) {
    const platform = String(item?.platform ?? '');
    const payload = typeof item?.payloadBase64 === 'string' ? item.payloadBase64 : '';
    if (!Object.prototype.hasOwnProperty.call(FORMATS, platform) || seen.has(platform)) return null;
    if (!FORMATS[platform].includes(item.format) || !BASE64.test(payload)) return null;
    const bytes = Buffer.from(payload, 'base64');
    if (bytes.length < 28 || bytes.length > MAX_STATE_BYTES) return null;
    const count = (n: unknown) => Math.max(0, Math.min(64 * 1024 * 1024, Math.floor(Number(n) || 0)));
    seen.add(platform);
    states.push({
      platform,
      format: item.format,
      revision: count(item.revision),
      payload: E2E_PREFIX + payload,
      checksum: crypto.createHash('sha256').update(bytes).digest('hex'),
      compressed: bytes.length,
      uncompressed: count(item.uncompressedSizeBytes),
      cookies: count(item.cookieCount),
    });
  }
  return states;
}

function readSecrets(body: any): { username: string; password: string; library: Record<string, unknown> } | null {
  const username = String(body?.username ?? '');
  const password = String(body?.password ?? '');
  const library = body?.library ?? {};
  const sealed = (value: string) => value === '' || (value.startsWith(E2E_PREFIX) && value.length <= 4096);
  if (!sealed(username) || !sealed(password) || typeof library !== 'object' || Array.isArray(library)) return null;
  const empty = Object.keys(library).length === 0;
  if (!empty && (library.e2e !== 'v2' || typeof library.data !== 'string')) return null;
  if (JSON.stringify(library).length > MAX_LIBRARY_BYTES) return null;
  return { username, password, library };
}

router.post('/:profileId/transfer', limiter, async (req, res) => {
  const profileId = String(req.params.profileId ?? '');
  const wrappedKey = String(req.body?.wrappedKey ?? '');
  const states = readStates(req.body?.states);
  const secrets = readSecrets(req.body);
  if (!PROFILE_ID_REGEX.test(profileId) || !states || !secrets || !BASE64.test(wrappedKey) || wrappedKey.length > 1000) {
    return fail(res, 400, 'VALIDATION_ERROR', 'بيانات المشاركة غير صالحة.');
  }
  try {
    const recipient = await findRecipient(req.user!.id, req.body?.email);
    if (typeof recipient === 'string') return sendRefusal(res, recipient);
    // A key regenerated in the meantime would make the profile unreadable.
    if (req.body?.recipientPublicKey !== recipient.publicKey) return sendRefusal(res, 'PROFILE_CHANGED');
    const { data, error } = await supabaseAdmin.rpc('transfer_browser_profile', {
      p_from: req.user!.id, p_to: recipient.id, p_profile_id: profileId,
      p_sync_version: Math.floor(Number(req.body?.syncVersion) || 0),
      p_username: secrets.username, p_password: secrets.password, p_library: secrets.library,
      p_states: states, p_wrapped_key: wrappedKey,
    });
    if (error && isFeatureMissing(error)) return notEnabled(res);
    const result = first(data);
    if (error || !result) return fail(res, 500, 'TRANSFER_FAILED', 'تعذر إرسال الملف؛ لم يتغير شيء.');
    if (!result.success) return sendRefusal(res, result.message);
    return res.json({ data: { transferred: true } });
  } catch {
    return fail(res, 500, 'TRANSFER_FAILED', 'تعذر إرسال الملف؛ لم يتغير شيء.');
  }
});

router.post('/transfer/claim/:transferId', async (req, res) => {
  const states = readStates(req.body?.states);
  const secrets = readSecrets(req.body);
  if (!UUID.test(req.params.transferId) || !states || !secrets) return fail(res, 400, 'VALIDATION_ERROR', 'بيانات الاستلام غير صالحة.');
  try {
    if ((await loadProfileAccess(req.user!.id)).suspended) return sendRefusal(res, 'PROFILES_SUSPENDED');
    const { data, error } = await supabaseAdmin.rpc('claim_browser_profile', {
      p_user_id: req.user!.id, p_transfer_id: req.params.transferId,
      p_username: secrets.username, p_password: secrets.password, p_library: secrets.library, p_states: states,
    });
    if (error && isFeatureMissing(error)) return notEnabled(res);
    const result = first(data);
    if (error || !result) return fail(res, 500, 'CLAIM_FAILED', 'تعذر استلام الملف؛ ستُعاد المحاولة.');
    if (!result.success) return sendRefusal(res, result.message);
    return res.json({ data: { claimed: true } });
  } catch {
    return fail(res, 500, 'CLAIM_FAILED', 'تعذر استلام الملف؛ ستُعاد المحاولة.');
  }
});

export default router;
