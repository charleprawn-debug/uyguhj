import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/auth';
import { supabaseAdmin } from '../utils/supabase';
import { isFeatureMissing } from '../services/profileAccess';

/** Free offers: one activation per account and per phone, enforced in database/20_free_trials.sql. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_HASH = /^[0-9a-f]{64}$/;
const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });
const first = (value: any) => (Array.isArray(value) ? value[0] : value);

const MESSAGES: Record<string, string> = {
  DEVICE_USED: 'تم استخدام هذا العرض على هذا الهاتف من قبل.',
  ALREADY_CLAIMED: 'استفدت من هذا العرض من قبل.',
  HAS_ACTIVE_PLAN: 'لديك باقة نشطة. يمكنك تفعيل العرض بعد انتهائها.',
  OFFER_UNAVAILABLE: 'هذا العرض غير متاح الآن.',
  TOO_MANY_PROFILES: 'عدد ملفاتك أكبر من حد هذا العرض.',
  ACCOUNT_UNAVAILABLE: 'لا يمكن تفعيل العرض لهذا الحساب.',
  DEVICE_REQUIRED: 'تعذر التعرف على الهاتف.',
};

/** One or two hashed phone identifiers, or null when the client sent none that are usable. */
function deviceIds(value: unknown): string[] | null {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  if (!list.length || list.length > 2 || !list.every((id) => typeof id === 'string' && DEVICE_HASH.test(id))) return null;
  return list as string[];
}

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  // Without a phone identifier nothing is offered (desktop and old clients).
  const devices = deviceIds(req.header('x-device-ids'));
  if (!devices) return res.json({ data: [] });
  const { data, error } = await supabaseAdmin.rpc('available_free_trials', { p_user_id: req.user!.id, p_devices: devices });
  if (error) {
    if (isFeatureMissing(error)) return res.json({ data: [] });
    return fail(res, 500, 'FREE_TRIALS_UNAVAILABLE', 'تعذر تحميل العروض المجانية.');
  }
  return res.json({ data: data ?? [] });
});

const claimLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user!.id });

router.post('/:offerId/claim', claimLimiter, async (req, res) => {
  const devices = deviceIds(req.body?.deviceIds);
  const offerId = String(req.params.offerId);
  if (!UUID.test(offerId)) return fail(res, 400, 'VALIDATION_ERROR', MESSAGES.OFFER_UNAVAILABLE);
  if (!devices) return fail(res, 400, 'DEVICE_REQUIRED', MESSAGES.DEVICE_REQUIRED);
  const { data, error } = await supabaseAdmin.rpc('claim_free_trial', { p_user_id: req.user!.id, p_offer_id: offerId, p_devices: devices });
  const result = first(data);
  if (error || !result) return fail(res, 500, 'FREE_TRIAL_FAILED', 'تعذر تفعيل العرض.');
  if (!result.success) return fail(res, 409, result.message, MESSAGES[result.message] ?? 'تعذر تفعيل العرض.');
  return res.json({ data: { expiresAt: result.expires_at } });
});

/** Mounted inside the admin router, which already requires the admin role. */
export const freeTrialAdminRouter = Router();
const notApplied = (res: any) => fail(res, 503, 'FREE_TRIALS_NOT_ENABLED', 'نفّذ ملف قاعدة البيانات 20_free_trials.sql أولًا.');

freeTrialAdminRouter.get('/free-trials', async (_req, res) => {
  const { data, error } = await supabaseAdmin.rpc('free_trial_stats');
  if (error) return isFeatureMissing(error) ? notApplied(res) : fail(res, 500, 'FREE_TRIALS_UNAVAILABLE', 'تعذر تحميل العروض.');
  return res.json({ data: data ?? [] });
});

freeTrialAdminRouter.get('/free-trials/:id/claims', async (req, res) => {
  if (!UUID.test(req.params.id)) return fail(res, 400, 'VALIDATION_ERROR', 'عرض غير صالح.');
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
  const { data, error } = await supabaseAdmin.rpc('free_trial_claimants', { p_offer_id: req.params.id, p_limit: 50, p_offset: (page - 1) * 50 });
  if (error) return isFeatureMissing(error) ? notApplied(res) : fail(res, 500, 'FREE_TRIALS_UNAVAILABLE', 'تعذر تحميل المستفيدين.');
  return res.json({ data: data ?? [], total: Number(data?.[0]?.total ?? 0), page, pageSize: 50 });
});

async function saveOffer(res: any, id: string | null, body: any) {
  const name = String(body?.name ?? '').trim();
  const description = String(body?.description ?? '').trim().slice(0, 500);
  const hours = Number(body?.durationHours);
  const profiles = Number(body?.profileLimit);
  if (!name || name.length > 120) return fail(res, 400, 'VALIDATION_ERROR', 'اسم العرض مطلوب.');
  if (!Number.isInteger(hours) || hours < 1 || hours > 8760) return fail(res, 400, 'VALIDATION_ERROR', 'المدة من ساعة واحدة إلى 365 يومًا.');
  if (!Number.isInteger(profiles) || profiles < 1 || profiles > 10000) return fail(res, 400, 'VALIDATION_ERROR', 'عدد الملفات من 1 إلى 10000.');
  const { data, error } = await supabaseAdmin.rpc('save_free_trial_offer', {
    p_offer_id: id, p_name: name, p_description: description, p_hours: hours, p_profile_limit: profiles, p_enabled: body?.isEnabled === true,
  });
  if (error) return isFeatureMissing(error) ? notApplied(res) : fail(res, 500, 'FREE_TRIAL_SAVE_FAILED', 'تعذر حفظ العرض.');
  if (!data) return fail(res, 404, 'NOT_FOUND', 'العرض غير موجود.');
  return res.status(id ? 200 : 201).json({ data: { id: data } });
}

freeTrialAdminRouter.post('/free-trials', (req, res) => saveOffer(res, null, req.body));
freeTrialAdminRouter.put('/free-trials/:id', (req, res) =>
  UUID.test(req.params.id) ? saveOffer(res, req.params.id, req.body) : fail(res, 400, 'VALIDATION_ERROR', 'عرض غير صالح.'));

freeTrialAdminRouter.delete('/free-trials/:id', async (req, res) => {
  if (!UUID.test(req.params.id)) return fail(res, 400, 'VALIDATION_ERROR', 'عرض غير صالح.');
  const { data, error } = await supabaseAdmin.rpc('delete_free_trial_offer', { p_offer_id: req.params.id });
  if (error) return isFeatureMissing(error) ? notApplied(res) : fail(res, 500, 'FREE_TRIAL_DELETE_FAILED', 'تعذر حذف العرض.');
  if (data === 'HAS_CLAIMS') return fail(res, 409, data, 'استفاد منه مستخدمون؛ أطفئه بدلًا من حذفه.');
  if (data !== 'DELETED') return fail(res, 404, 'NOT_FOUND', 'العرض غير موجود.');
  return res.status(204).send();
});

export default router;
