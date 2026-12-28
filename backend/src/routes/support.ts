import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { getSupportAccounts, parseTelegram, parseWhatsapp, saveSupportAccounts, supportLinks } from '../services/support';

const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });

const router = Router();
router.use(requireAuth);

router.get('/', async (_req, res) => {
  try {
    return res.json({ data: supportLinks(await getSupportAccounts()) });
  } catch {
    return fail(res, 500, 'SUPPORT_UNAVAILABLE', 'تعذر تحميل حسابات الدعم.');
  }
});

/** Mounted inside the admin router, which already requires the admin role. */
export const supportAdminRouter = Router();

supportAdminRouter.get('/support', async (_req, res) => {
  const accounts = await getSupportAccounts();
  return res.json({ data: { ...accounts, links: supportLinks(accounts) } });
});

supportAdminRouter.put('/support', async (req, res) => {
  const { whatsapp: rawWhatsapp, telegram: rawTelegram } = req.body ?? {};
  if (typeof rawWhatsapp !== 'string' || typeof rawTelegram !== 'string') return fail(res, 400, 'VALIDATION_ERROR', 'بيانات الدعم غير مكتملة.');
  const whatsapp = parseWhatsapp(rawWhatsapp);
  if (whatsapp === null) return fail(res, 400, 'VALIDATION_ERROR', 'رقم واتساب غير صالح. اكتبه مع رمز الدولة، مثل ‎+963944000000.');
  const telegram = parseTelegram(rawTelegram);
  if (telegram === null) return fail(res, 400, 'VALIDATION_ERROR', 'حساب تلغرام غير صالح. اكتب اسم المستخدم مثل ‎@support أو رابط t.me.');
  try {
    await saveSupportAccounts({ whatsapp, telegram }, req.user!.id);
  } catch {
    return fail(res, 500, 'SUPPORT_SAVE_FAILED', 'تعذر حفظ حسابات الدعم.');
  }
  return res.json({ data: { whatsapp, telegram, links: supportLinks({ whatsapp, telegram }) } });
});

export default router;
