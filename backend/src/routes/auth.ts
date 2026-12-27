import { Router } from 'express';
import { supabaseAdmin, supabaseClient } from '../utils/supabase';

const router = Router();

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

const adminEmails = new Set((process.env.ADMIN_EMAILS ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean));

router.post('/register', async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const { password, fullName } = req.body ?? {};

  if (!/^\S+@\S+\.\S+$/.test(email) || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Valid email and password of at least 8 characters are required' } });
  }

  // Optional invite code. A wrong code stops registration instead of being
  // dropped silently, because the inviter can only be set here.
  const referralCode = String(req.body?.referralCode ?? '').trim().toUpperCase();
  let referredBy: string | null = null;
  if (referralCode) {
    const inviter = /^[0-9A-Z]{4,16}$/.test(referralCode)
      ? await supabaseAdmin.from('users').select('id').eq('referral_code', referralCode).maybeSingle()
      : { data: null, error: null };
    if (inviter.error) return res.status(503).json({ error: { code: 'REFERRAL_UNAVAILABLE', message: 'تعذر التحقق من رمز الدعوة الآن.' } });
    if (!inviter.data) return res.status(422).json({ error: { code: 'INVALID_REFERRAL_CODE', message: 'رمز الدعوة غير صحيح. صححه أو اتركه فارغًا.' } });
    referredBy = inviter.data.id;
  }

  // This application does not expose an email-verification flow. Confirm the
  // Auth user at creation time so the account can sign in immediately after
  // the app reports successful registration.
  const created = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName ?? '' },
  });
  if (created.error || !created.data.user) return res.status(400).json({ error: { code: 'REGISTRATION_FAILED', message: created.error?.message ?? 'Could not create user' } });

  const profile = await supabaseAdmin
    .from('users')
    .insert({ auth_id: created.data.user.id, email, full_name: fullName ?? null, is_email_verified: true, role: adminEmails.has(email) ? 'admin' : 'user', ...(referredBy ? { referred_by: referredBy } : {}) })
    .select('id,email,full_name,role')
    .single();
  if (profile.error) {
    await supabaseAdmin.auth.admin.deleteUser(created.data.user.id);
    return res.status(500).json({ error: { code: 'PROFILE_CREATE_FAILED', message: 'Could not create user profile' } });
  }
  return res.status(201).json({ data: profile.data });
});

router.post('/login', async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const { password } = req.body ?? {};
  const result = await supabaseClient.auth.signInWithPassword({ email, password });
  if (result.error || !result.data.session) return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' } });
  return res.json({ data: { accessToken: result.data.session.access_token, refreshToken: result.data.session.refresh_token, expiresAt: result.data.session.expires_at } });
});

router.post('/refresh', async (req, res) => {
  const result = await supabaseClient.auth.refreshSession({ refresh_token: req.body?.refreshToken });
  if (result.error || !result.data.session) return res.status(401).json({ error: { code: 'REFRESH_FAILED', message: 'Refresh token is invalid' } });
  return res.json({ data: { accessToken: result.data.session.access_token, refreshToken: result.data.session.refresh_token, expiresAt: result.data.session.expires_at } });
});

export default router;
