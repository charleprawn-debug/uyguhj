import { Router } from 'express';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth';
import { supabaseAdmin } from '../utils/supabase';

// Must match commission_rate in database/18_referrals.sql, which does the crediting.
export const REFERRAL_RATE_PERCENT = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });
const first = (value: any) => (Array.isArray(value) ? value[0] : value);

export function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  return domain ? `${name.slice(0, 2)}***@${domain}` : '***';
}

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const userId = req.user!.id;
  const [user, account, invited, methods, earnings, withdrawals] = await Promise.all([
    supabaseAdmin.from('users').select('referral_code').eq('id', userId).single(),
    supabaseAdmin.from('referral_accounts').select('balance,total_earned,total_withdrawn').eq('user_id', userId).maybeSingle(),
    supabaseAdmin.from('users').select('id', { count: 'exact', head: true }).eq('referred_by', userId),
    supabaseAdmin.from('withdrawal_methods').select('id,name,network,instructions,min_amount').eq('is_active', true).order('sort_order', { ascending: true }),
    supabaseAdmin.from('referral_earnings').select('id,referred_id,base_amount,amount,created_at').eq('referrer_id', userId).order('created_at', { ascending: false }).limit(50),
    supabaseAdmin.from('referral_withdrawals').select('id,method_name,network,amount,address,status,admin_note,created_at,reviewed_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(50),
  ]);
  if ([user, account, invited, methods, earnings, withdrawals].some((result) => result.error)) {
    return fail(res, 500, 'REFERRALS_UNAVAILABLE', 'تعذر تحميل بيانات الإحالات.');
  }
  const ids = [...new Set((earnings.data ?? []).map((row) => row.referred_id).filter(Boolean))];
  const referred = ids.length ? await supabaseAdmin.from('users').select('id,email').in('id', ids) : { data: [] };
  const emails = new Map((referred.data ?? []).map((row) => [row.id, maskEmail(row.email)]));
  return res.json({ data: {
    code: user.data?.referral_code ?? '',
    ratePercent: REFERRAL_RATE_PERCENT,
    balance: account.data?.balance ?? 0,
    totalEarned: account.data?.total_earned ?? 0,
    totalWithdrawn: account.data?.total_withdrawn ?? 0,
    invitedCount: invited.count ?? 0,
    methods: methods.data ?? [],
    earnings: (earnings.data ?? []).map(({ referred_id, ...row }) => ({ ...row, from: emails.get(referred_id) ?? '' })),
    withdrawals: withdrawals.data ?? [],
  } });
});

const withdrawalErrors: Record<string, string> = {
  METHOD_UNAVAILABLE: 'طريقة السحب غير متاحة حاليًا.',
  INVALID_AMOUNT: 'أدخل مبلغًا صالحًا بخانتين عشريتين على الأكثر.',
  BELOW_MINIMUM: 'المبلغ أقل من الحد الأدنى لهذه الطريقة.',
  INSUFFICIENT_BALANCE: 'رصيد الإحالة لا يكفي.',
};

router.post('/withdrawals', async (req, res) => {
  const methodId = String(req.body?.methodId ?? '');
  const amount = Number(req.body?.amount);
  const address = String(req.body?.address ?? '').trim();
  const clientRequestId = String(req.body?.clientRequestId ?? '') || crypto.randomUUID();
  if (!UUID.test(methodId) || !UUID.test(clientRequestId)) return fail(res, 400, 'VALIDATION_ERROR', 'اختر طريقة السحب.');
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return fail(res, 400, 'VALIDATION_ERROR', withdrawalErrors.INVALID_AMOUNT);
  if (address.length < 4 || address.length > 200) return fail(res, 400, 'VALIDATION_ERROR', 'أدخل عنوان الاستلام.');
  const { data: method, error: methodError } = await supabaseAdmin.from('withdrawal_methods').select('network').eq('id', methodId).maybeSingle();
  if (methodError) return fail(res, 500, 'WITHDRAWAL_FAILED', 'تعذر إرسال طلب السحب.');
  // A mistyped on-chain address loses the money for good, so check the shape.
  if (String(method?.network ?? '').toUpperCase() === 'BEP20' && !/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return fail(res, 400, 'INVALID_ADDRESS', 'عنوان BEP20 يجب أن يبدأ بـ 0x ويتكون من 42 خانة.');
  }
  const { data, error } = await supabaseAdmin.rpc('create_referral_withdrawal', { p_user_id: req.user!.id, p_method_id: methodId, p_amount: amount, p_address: address, p_client_request_id: clientRequestId });
  const result = first(data);
  if (error || !result) return fail(res, 500, 'WITHDRAWAL_FAILED', 'تعذر إرسال طلب السحب.');
  if (!result.success) return fail(res, 409, result.message, withdrawalErrors[result.message] ?? 'تعذر إرسال طلب السحب.');
  return res.status(201).json({ data: { id: result.request_id, balance: result.new_balance } });
});

/** Mounted inside the admin router, which already requires the admin role. */
export const referralAdminRouter = Router();

referralAdminRouter.get('/withdrawal-methods', async (_req, res) => {
  const { data, error } = await supabaseAdmin.from('withdrawal_methods').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true });
  if (error) return fail(res, 500, 'WITHDRAWAL_METHODS_UNAVAILABLE', 'تعذر تحميل طرق السحب.');
  return res.json({ data: data ?? [] });
});

function methodFields(body: any): Record<string, unknown> | string {
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 80) return 'اسم طريقة السحب مطلوب.';
    patch.name = name;
  }
  if (body.network !== undefined) patch.network = String(body.network).trim().toUpperCase().slice(0, 30);
  if (body.instructions !== undefined) patch.instructions = String(body.instructions).trim().slice(0, 500);
  if (body.minAmount !== undefined) {
    const value = Number(body.minAmount);
    if (!Number.isFinite(value) || value < 0.01 || value > 1_000_000) return 'الحد الأدنى يجب أن يكون أكبر من صفر.';
    patch.min_amount = value;
  }
  if (typeof body.isActive === 'boolean') patch.is_active = body.isActive;
  if (body.sortOrder !== undefined && Number.isInteger(Number(body.sortOrder))) patch.sort_order = Number(body.sortOrder);
  return patch;
}

referralAdminRouter.post('/withdrawal-methods', async (req, res) => {
  const fields = methodFields(req.body ?? {});
  if (typeof fields === 'string') return fail(res, 400, 'VALIDATION_ERROR', fields);
  if (!fields.name || fields.min_amount === undefined) return fail(res, 400, 'VALIDATION_ERROR', 'الاسم والحد الأدنى مطلوبان.');
  const { data, error } = await supabaseAdmin.from('withdrawal_methods').insert(fields).select('*').single();
  if (error) return fail(res, 400, 'WITHDRAWAL_METHOD_SAVE_FAILED', error.message);
  return res.status(201).json({ data });
});

referralAdminRouter.patch('/withdrawal-methods/:id', async (req, res) => {
  const fields = methodFields(req.body ?? {});
  if (typeof fields === 'string') return fail(res, 400, 'VALIDATION_ERROR', fields);
  if (!Object.keys(fields).length) return fail(res, 400, 'VALIDATION_ERROR', 'لا توجد حقول للتعديل.');
  const { data, error } = await supabaseAdmin.from('withdrawal_methods').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', req.params.id).select('*').single();
  if (error) return fail(res, 400, 'WITHDRAWAL_METHOD_SAVE_FAILED', error.message);
  return res.json({ data });
});

referralAdminRouter.delete('/withdrawal-methods/:id', async (req, res) => {
  const { error } = await supabaseAdmin.from('withdrawal_methods').delete().eq('id', req.params.id);
  if (error) return fail(res, 400, 'WITHDRAWAL_METHOD_DELETE_FAILED', error.message);
  return res.status(204).send();
});

referralAdminRouter.get('/withdrawals', async (req, res) => {
  const status = String(req.query.status ?? 'pending');
  let query = supabaseAdmin.from('referral_withdrawals').select('id,user_id,method_name,network,amount,address,status,admin_note,created_at,reviewed_at')
    // Oldest pending first so nobody is left waiting; newest first for history.
    .order('created_at', { ascending: status === 'pending' }).limit(200);
  if (['pending', 'approved', 'rejected'].includes(status)) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) return fail(res, 500, 'WITHDRAWALS_UNAVAILABLE', 'تعذر تحميل طلبات السحب.');
  const ids = [...new Set((data ?? []).map((row) => row.user_id))];
  const users = ids.length ? await supabaseAdmin.from('users').select('id,email,full_name').in('id', ids) : { data: [] };
  const byId = new Map((users.data ?? []).map((user) => [user.id, user]));
  return res.json({ data: (data ?? []).map((row) => ({ ...row, user: byId.get(row.user_id) ?? null })) });
});

referralAdminRouter.post('/withdrawals/:id/review', async (req, res) => {
  const decision = String(req.body?.decision ?? '');
  const note = String(req.body?.note ?? '').trim().slice(0, 1000);
  if (!['approve', 'reject'].includes(decision) || !UUID.test(req.params.id)) return fail(res, 400, 'VALIDATION_ERROR', 'قرار غير صالح.');
  if (decision === 'reject' && !note) return fail(res, 400, 'VALIDATION_ERROR', 'اكتب سبب الرفض.');
  const { data, error } = await supabaseAdmin.rpc('review_referral_withdrawal', { p_request_id: req.params.id, p_admin_id: req.user!.id, p_approve: decision === 'approve', p_note: note || null });
  const result = first(data);
  if (error || !result) return fail(res, 500, 'WITHDRAWAL_REVIEW_FAILED', 'تعذر تحديث طلب السحب.');
  if (!result.success) return fail(res, 409, result.message, result.message === 'ALREADY_REVIEWED' ? 'تمت معالجة هذا الطلب مسبقًا.' : 'طلب السحب غير موجود.');
  return res.json({ data: { reviewed: true } });
});

export default router;
