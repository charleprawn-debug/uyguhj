import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth';
import { supabaseAdmin } from '../utils/supabase';
import config from '../config';
import { getPlatformSetting, savePlatformSetting } from '../services/platformSettings';
import {
  getAndroidBrowserVersionPolicy,
  getDesktopBrowserVersionPolicy,
  invalidateAndroidBrowserVersionCache,
  invalidateDesktopBrowserVersionCache,
  isValidUpdateUrl,
  parseVersionCode,
  saveAndroidBrowserVersionPolicy,
  saveDesktopBrowserVersionPolicy,
} from '../services/appVersionPolicy';
import {
  getAppDownloadsConfig,
  saveAppDownloadsConfig,
} from '../services/appDownloads';
import { referralAdminRouter } from './referrals';
import { alreadyCredited, claimReference, submittedTxid } from '../services/topupClaims';
import adminUserRoutes from './adminUsers';
import { freeTrialAdminRouter } from './freeTrials';
import { supportAdminRouter } from './support';

const router = Router();
router.use(requireAuth, requireRole('admin'));
router.use(referralAdminRouter);
router.use(adminUserRoutes);
router.use(freeTrialAdminRouter);
router.use(supportAdminRouter);
const featureKeys = ['advanced', 'sim', 'vpn', 'mock_location'];

router.get('/overview', async (_req, res) => {
  const tables = ['users', 'proxy_products', 'subscriptions', 'orders', 'connection_sessions'] as const;
  const counts = await Promise.all(tables.map(async (table) => { const result = await supabaseAdmin.from(table).select('id', { count: 'exact', head: true }); return [table, result.error ? null : result.count ?? 0] as const; }));
  const { count: activeSubscriptions } = await supabaseAdmin.from('subscriptions').select('id', { count: 'exact', head: true }).eq('status', 'active');
  const { data: recentUsers } = await supabaseAdmin.from('users').select('id,email,full_name,role,status,created_at,last_login_at').order('created_at', { ascending: false }).limit(10);
  const { data: recentPlans } = await supabaseAdmin.from('proxy_products').select('id,name,protocol,country_name,price_monthly,is_active,stock_available,feature_flags,created_at').order('created_at', { ascending: false }).limit(10);
  return res.json({ data: { counts: Object.fromEntries(counts), activeSubscriptions: activeSubscriptions ?? 0, recentUsers: recentUsers ?? [], recentPlans: recentPlans ?? [] } });
});

router.get('/users', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 250);
  const { data, error } = await supabaseAdmin.from('users').select('id,email,full_name,role,status,is_email_verified,created_at,last_login_at,login_count').order('created_at', { ascending: false }).limit(limit);
  if (error) return res.status(500).json({ error: { code: 'USERS_UNAVAILABLE', message: 'Could not load users' } });
  return res.json({ data: data ?? [] });
});

router.patch('/users/:id', async (req, res) => {
  const patch: Record<string, unknown> = {};
  if (typeof req.body?.status === 'string' && ['active', 'banned', 'suspended'].includes(req.body.status)) patch.status = req.body.status;
  if (typeof req.body?.role === 'string' && ['user', 'admin', 'moderator'].includes(req.body.role)) patch.role = req.body.role;
  if (!Object.keys(patch).length) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Valid status or role is required' } });
  const { data, error } = await supabaseAdmin.from('users').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', req.params.id).select('id,email,role,status').single();
  if (error) return res.status(400).json({ error: { code: 'USER_UPDATE_FAILED', message: error.message } });
  return res.json({ data });
});

router.post('/users/:id/wallet', async (req, res) => {
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1000000) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'A non-zero wallet amount is required' } });
  const { data: wallet, error: walletError } = await supabaseAdmin.rpc('ensure_wallet', { p_user_id: req.params.id });
  if (walletError || !wallet) return res.status(400).json({ error: { code: 'WALLET_UNAVAILABLE', message: walletError?.message ?? 'Wallet unavailable' } });
  const current = Array.isArray(wallet) ? wallet[0] : wallet;
  const next = Number(current.balance) + amount;
  if (next < 0) return res.status(409).json({ error: { code: 'INSUFFICIENT_BALANCE', message: 'Wallet cannot become negative' } });
  const { data: updated, error } = await supabaseAdmin.from('wallets').update({ balance: next, updated_at: new Date().toISOString() }).eq('user_id', req.params.id).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'WALLET_UPDATE_FAILED', message: error.message } });
  await supabaseAdmin.from('wallet_transactions').insert({ user_id: req.params.id, amount, balance_after: next, transaction_type: amount > 0 ? 'admin_credit' : 'admin_debit', description: amount > 0 ? 'Admin wallet credit' : 'Admin wallet debit', metadata: { admin_id: req.user!.id } });
  return res.json({ data: updated });
});

router.post('/users/:id/grant-plan', async (req, res) => {
  const planId = String(req.body?.planId ?? '');
  if (!planId) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'planId is required' } });
  const days = Math.min(Math.max(Number(req.body?.days ?? 30), 1), 3650);
  const { data: plan } = await supabaseAdmin.from('subscription_plans').select('id,is_active').eq('id', planId).maybeSingle();
  if (!plan || !plan.is_active) return res.status(404).json({ error: { code: 'PLAN_NOT_FOUND', message: 'Subscription plan not found or inactive' } });
  const { data, error } = await supabaseAdmin.from('subscriptions').insert({ user_id: req.params.id, product_id: null, subscription_plan_id: planId, status: 'active', duration_type: 'custom', started_at: new Date().toISOString(), expires_at: new Date(Date.now() + days * 86400000).toISOString(), auto_renew: false, will_renew: false }).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'PLAN_GRANT_FAILED', message: error.message } });
  return res.status(201).json({ data });
});

router.get('/users/:id/access', async (req, res) => {
  const [{ data: grants, error: grantsError }, { data: subscriptions, error: subscriptionsError }] = await Promise.all([
    supabaseAdmin.from('user_feature_grants').select('feature_key,enabled,expires_at').eq('user_id', req.params.id),
    supabaseAdmin.from('subscriptions').select('id,status,started_at,expires_at,subscription_plan_id,subscription_plans(id,name,feature_flags)').eq('user_id', req.params.id).order('created_at', { ascending: false }).limit(20),
  ]);
  if (grantsError || subscriptionsError) return res.status(500).json({ error: { code: 'USER_ACCESS_UNAVAILABLE', message: 'Could not load user access' } });
  return res.json({ data: { grants: grants ?? [], subscriptions: subscriptions ?? [] } });
});

router.post('/users/:id/feature', async (req, res) => {
  const feature = String(req.body?.feature ?? '');
  if (!featureKeys.includes(feature)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Unsupported feature' } });
  const { data, error } = await supabaseAdmin.from('user_feature_grants').upsert({ user_id: req.params.id, feature_key: feature, enabled: req.body?.enabled !== false, expires_at: req.body?.expiresAt ?? null, granted_by: req.user!.id }, { onConflict: 'user_id,feature_key' }).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'FEATURE_GRANT_FAILED', message: error.message } });
  return res.json({ data });
});

router.put('/users/:id/features', async (req, res) => {
  const requested = req.body?.features;
  if (!requested || typeof requested !== 'object') return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'features object is required' } });
  const expiresAt = typeof req.body?.expiresAt === 'string' && req.body.expiresAt ? req.body.expiresAt : null;
  const results = await Promise.all(featureKeys.map((feature) => supabaseAdmin.from('user_feature_grants').upsert({ user_id: req.params.id, feature_key: feature, enabled: requested[feature] === true, expires_at: expiresAt, granted_by: req.user!.id }, { onConflict: 'user_id,feature_key' }).select('feature_key,enabled,expires_at').single()));
  const failed = results.find((result) => result.error);
  if (failed?.error) return res.status(400).json({ error: { code: 'FEATURES_UPDATE_FAILED', message: failed.error.message } });
  return res.json({ data: results.map((result) => result.data) });
});

router.get('/plans', async (_req, res) => {
  const { data, error } = await supabaseAdmin.from('proxy_products').select('id,name,description,protocol,country_code,country_name,city,price_daily,price_weekly,price_monthly,price_quarterly,price_yearly,device_limit,traffic_limit_gb,is_active,is_featured,stock_available,category,tags,feature_flags,created_at,updated_at').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: { code: 'PLANS_UNAVAILABLE', message: 'Could not load plans' } });
  return res.json({ data: data ?? [] });
});

router.get('/subscription-plans', async (_req, res) => {
  const { data, error } = await supabaseAdmin.from('subscription_plans').select('id,name,description,price,currency,duration_days,profile_limit,is_active,is_featured,sort_order,feature_flags,created_at,updated_at').order('sort_order', { ascending: true }).order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: { code: 'SUBSCRIPTION_PLANS_UNAVAILABLE', message: 'Could not load subscription plans' } });
  // Plans behind free offers are managed from the offers tab only.
  const offers = await supabaseAdmin.from('free_trial_offers').select('plan_id');
  const hidden = new Set((offers.data ?? []).map((offer) => offer.plan_id));
  return res.json({ data: (data ?? []).filter((plan) => !hidden.has(plan.id)) });
});

router.post('/subscription-plans', async (req, res) => {
  const body = req.body ?? {};
  if (typeof body.name !== 'string' || !body.name.trim()) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Subscription plan name is required' } });
  const profileLimit = Number(body.profileLimit ?? 1);
  if (!Number.isInteger(profileLimit) || profileLimit < 1 || profileLimit > 10000) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Profile limit must be between 1 and 10000' } });
  const flags = Object.fromEntries(featureKeys.map((key) => [key, body.featureFlags?.[key] === true]));
  const payload = { name: body.name.trim(), description: typeof body.description === 'string' ? body.description.trim() : '', price: Math.max(0, Number(body.price || 0)), currency: body.currency || 'USD', duration_days: Math.max(1, Number(body.durationDays || 30)), profile_limit: profileLimit, feature_flags: flags, is_active: body.isActive !== false, is_featured: body.isFeatured === true, sort_order: Number(body.sortOrder || 0) };
  const { data, error } = await supabaseAdmin.from('subscription_plans').insert(payload).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'SUBSCRIPTION_PLAN_CREATE_FAILED', message: error.message } });
  return res.status(201).json({ data });
});

router.patch('/subscription-plans/:id', async (req, res) => {
  const body = req.body ?? {};
  const patch: Record<string, unknown> = {};
  if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
  if (typeof body.description === 'string') patch.description = body.description.trim();
  if (body.price !== undefined && Number.isFinite(Number(body.price)) && Number(body.price) >= 0) patch.price = Number(body.price);
  if (typeof body.currency === 'string' && /^[A-Za-z]{3}$/.test(body.currency)) patch.currency = body.currency.toUpperCase();
  if (body.durationDays !== undefined && Number.isInteger(Number(body.durationDays)) && Number(body.durationDays) > 0) patch.duration_days = Number(body.durationDays);
  if (body.featureFlags && typeof body.featureFlags === 'object') patch.feature_flags = Object.fromEntries(featureKeys.map((key) => [key, body.featureFlags[key] === true]));
  if (body.profileLimit !== undefined) {
    if (!Number.isInteger(Number(body.profileLimit)) || Number(body.profileLimit) < 1 || Number(body.profileLimit) > 10000) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Profile limit must be between 1 and 10000' } });
    patch.profile_limit = Number(body.profileLimit);
  }
  if (typeof body.isActive === 'boolean') patch.is_active = body.isActive;
  if (typeof body.isFeatured === 'boolean') patch.is_featured = body.isFeatured;
  if (body.sortOrder !== undefined && Number.isInteger(Number(body.sortOrder))) patch.sort_order = Number(body.sortOrder);
  if (!Object.keys(patch).length) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'No editable fields supplied' } });
  const { data, error } = await supabaseAdmin.from('subscription_plans').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', req.params.id).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'SUBSCRIPTION_PLAN_UPDATE_FAILED', message: error.message } });
  return res.json({ data });
});

router.delete('/subscription-plans/:id', async (req, res) => {
  const { error } = await supabaseAdmin.from('subscription_plans').delete().eq('id', req.params.id);
  if (error) return res.status(409).json({ error: { code: 'SUBSCRIPTION_PLAN_DELETE_FAILED', message: 'لا يمكن حذف باقة مستخدمة باشتراكات سابقة. عطّلها بدلًا من حذفها.' } });
  return res.status(204).send();
});

router.post('/plans', async (req, res) => {
  const body = req.body ?? {};
  if (typeof body.name !== 'string' || !body.name.trim() || typeof body.protocol !== 'string') return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Plan name and protocol are required' } });
  const flags = Object.fromEntries(featureKeys.map((key) => [key, body.featureFlags?.[key] === true]));
  const payload = { name: body.name.trim(), description: typeof body.description === 'string' ? body.description.trim() : null, protocol: body.protocol, country_code: body.countryCode || null, country_name: body.countryName || null, city: body.city || null, price_daily: Number(body.priceDaily || 0), price_weekly: Number(body.priceWeekly || 0), price_monthly: Number(body.priceMonthly || 0), price_quarterly: Number(body.priceQuarterly || 0), price_yearly: Number(body.priceYearly || 0), device_limit: Math.max(1, Number(body.deviceLimit || 1)), stock_available: Math.max(0, Number(body.stockAvailable || 0)), category: body.category || 'basic', is_active: body.isActive !== false, is_featured: body.isFeatured === true, feature_flags: flags };
  const { data, error } = await supabaseAdmin.from('proxy_products').insert(payload).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'PLAN_CREATE_FAILED', message: error.message } });
  return res.status(201).json({ data });
});

router.patch('/plans/:id', async (req, res) => {
  const allowed = ['name', 'description', 'price_daily', 'price_weekly', 'price_monthly', 'price_quarterly', 'price_yearly', 'device_limit', 'stock_available', 'is_active', 'is_featured', 'category', 'feature_flags'];
  const patch = Object.fromEntries(Object.entries(req.body ?? {}).filter(([key]) => allowed.includes(key)));
  if (!Object.keys(patch).length) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'No editable fields supplied' } });
  const { data, error } = await supabaseAdmin.from('proxy_products').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', req.params.id).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'PLAN_UPDATE_FAILED', message: error.message } });
  return res.json({ data });
});

router.get('/top-up-methods', async (_req, res) => {
  const { data, error } = await supabaseAdmin.from('wallet_topup_methods').select('code,name,currency,network,address,min_amount,exchange_rate,instructions,is_enabled,sort_order,updated_at').order('sort_order', { ascending: true });
  if (error) return res.status(500).json({ error: { code: 'TOPUP_METHODS_UNAVAILABLE', message: 'Could not load top-up methods' } });
  return res.json({ data: data ?? [] });
});

router.patch('/top-up-methods/:code', async (req, res) => {
  const body = req.body ?? {};
  if (body.isEnabled === true && req.params.code !== 'usdt_bep20') return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'تتوفر طريقة USDT BEP20 فقط.' } });
  if (body.isEnabled === true) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'فعّل الشحن بعد إعداد المتغيرات من صفحة المتغيرات.' } });
  const patch: Record<string, unknown> = {};
  if (typeof body.address === 'string') patch.address = body.address.trim().slice(0, 500);
  if (typeof body.instructions === 'string') patch.instructions = body.instructions.trim().slice(0, 2000);
  if (body.minAmount !== undefined) { const value = Number(body.minAmount); if (!Number.isFinite(value) || value < 0) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid minimum amount' } }); patch.min_amount = value; }
  if (body.exchangeRate !== undefined) { const value = Number(body.exchangeRate); if (!Number.isFinite(value) || value <= 0) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid exchange rate' } }); patch.exchange_rate = value; }
  if (typeof body.isEnabled === 'boolean') patch.is_enabled = false;
  if (body.sortOrder !== undefined) { const value = Number(body.sortOrder); if (!Number.isInteger(value)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid sort order' } }); patch.sort_order = value; }
  if (!Object.keys(patch).length) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'No editable fields supplied' } });
  const { data, error } = await supabaseAdmin.from('wallet_topup_methods').update({ ...patch, updated_by: req.user!.id, updated_at: new Date().toISOString() }).eq('code', req.params.code).select('*').single();
  if (error) return res.status(400).json({ error: { code: 'TOPUP_METHOD_UPDATE_FAILED', message: error.message } });
  return res.json({ data });
});

router.get('/variables', async (_req, res) => {
  const [apiBaseUrl, apiKey, { data: method }] = await Promise.all([
    getPlatformSetting('syria_api_base_url'),
    getPlatformSetting('syria_api_key'),
    supabaseAdmin.from('wallet_topup_methods').select('address,is_enabled').eq('code', 'usdt_bep20').maybeSingle(),
  ]);
  return res.json({ data: {
    syriaApiBaseUrl: apiBaseUrl || config.payments.syria.baseUrl || 'https://apisyria.com/api/v1',
    syriaApiKeyConfigured: Boolean(apiKey || config.payments.syria.token),
    usdtBep20Address: method?.address || '',
    usdtBep20Enabled: method?.is_enabled === true,
  } });
});

router.put('/variables', async (req, res) => {
  const body = req.body ?? {};
  const apiBaseUrl = typeof body.syriaApiBaseUrl === 'string' ? body.syriaApiBaseUrl.trim().replace(/\/$/, '') : undefined;
  const apiKey = typeof body.syriaApiKey === 'string' ? body.syriaApiKey.trim() : undefined;
  const address = typeof body.usdtBep20Address === 'string' ? body.usdtBep20Address.trim() : undefined;
  const enabled = typeof body.usdtBep20Enabled === 'boolean' ? body.usdtBep20Enabled : undefined;
  let activationAddress = address;
  if (apiBaseUrl !== undefined) {
    let url: URL;
    try { url = new URL(apiBaseUrl); } catch { return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رابط API Syria غير صالح.' } }); }
    if (url.protocol !== 'https:' || url.hostname !== 'apisyria.com' || url.username || url.password) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'يجب استخدام رابط HTTPS الرسمي على apisyria.com.' } });
  }
  if (apiKey !== undefined && apiKey.length > 500) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'مفتاح API طويل جدًا.' } });
  if (address !== undefined && address !== '' && !/^0x[a-fA-F0-9]{40}$/.test(address)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'عنوان BEP20 يجب أن يكون عنوانًا صالحًا يبدأ بـ 0x.' } });
  if (enabled === true) {
    const savedKey = await getPlatformSetting('syria_api_key');
    const configuredKey = (apiKey || savedKey || config.payments.syria.token || '').trim();
    const { data: currentMethod } = await supabaseAdmin.from('wallet_topup_methods').select('address').eq('code', 'usdt_bep20').maybeSingle();
    const configuredAddress = address ?? currentMethod?.address ?? '';
    if (!configuredKey || !/^0x[a-fA-F0-9]{40}$/.test(configuredAddress)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل مفتاح API Syria وعنوان BEP20 صالحًا قبل التفعيل.' } });
    activationAddress = configuredAddress;
  }
  if (apiBaseUrl !== undefined) await savePlatformSetting('syria_api_base_url', apiBaseUrl, false, req.user!.id);
  if (apiKey !== undefined && apiKey !== '') await savePlatformSetting('syria_api_key', apiKey, true, req.user!.id);
  if (address !== undefined || enabled !== undefined) {
    const { error } = await supabaseAdmin.from('wallet_topup_methods').update({
      ...(address !== undefined ? { address } : {}),
      ...(enabled !== undefined ? { is_enabled: enabled && Boolean(activationAddress ?? '') } : {}),
      updated_by: req.user!.id,
      updated_at: new Date().toISOString(),
    }).eq('code', 'usdt_bep20');
    if (error) return res.status(400).json({ error: { code: 'VARIABLES_SAVE_FAILED', message: 'تعذر حفظ عنوان الشحن. طبّق ترحيل قاعدة البيانات أولًا.' } });
  }
  return res.json({ data: { saved: true } });
});

router.get('/android-browser-version', async (_req, res) => {
  try {
    const policy = await getAndroidBrowserVersionPolicy({ bypassCache: true });
    return res.json({ data: policy });
  } catch {
    return res.status(500).json({ error: { code: 'VERSION_POLICY_UNAVAILABLE', message: 'تعذر تحميل إعدادات إصدار متصفح الأندرويد.' } });
  }
});

router.put('/android-browser-version', async (req, res) => {
  const body = req.body ?? {};
  const minVersionCode = parseVersionCode(body.minVersionCode);
  if (minVersionCode === null) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رقم الإصدار المقبول (versionCode) يجب أن يكون عددًا صحيحًا موجبًا (1 أو أكبر).' } });
  }
  const updateUrl = typeof body.updateUrl === 'string' ? body.updateUrl.trim() : '';
  if (!isValidUpdateUrl(updateUrl)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رابط تحميل النسخة الحديثة يجب أن يكون رابط HTTPS صالحًا.' } });
  }
  const updateMessage = typeof body.updateMessage === 'string' ? body.updateMessage.trim() : '';
  if (updateMessage.length > 500) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رسالة التحديث طويلة جدًا (الحد الأقصى 500 حرف).' } });
  }
  try {
    const saved = await saveAndroidBrowserVersionPolicy({ minVersionCode, updateUrl, updateMessage }, req.user!.id);
    return res.json({ data: saved });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'تعذر حفظ إعدادات إصدار المتصفح.';
    return res.status(400).json({ error: { code: 'VERSION_POLICY_SAVE_FAILED', message } });
  }
});

router.get('/desktop-browser-version', async (_req, res) => {
  try {
    const policy = await getDesktopBrowserVersionPolicy({ bypassCache: true });
    return res.json({ data: policy });
  } catch {
    return res.status(500).json({ error: { code: 'VERSION_POLICY_UNAVAILABLE', message: 'تعذر تحميل إعدادات إصدار متصفح اللابتوب.' } });
  }
});

router.put('/desktop-browser-version', async (req, res) => {
  const body = req.body ?? {};
  const minVersionCode = parseVersionCode(body.minVersionCode);
  if (minVersionCode === null) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رقم الإصدار المقبول (versionCode) يجب أن يكون عددًا صحيحًا موجبًا (1 أو أكبر).' } });
  }
  const updateUrl = typeof body.updateUrl === 'string' ? body.updateUrl.trim() : '';
  if (!isValidUpdateUrl(updateUrl)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رابط تحميل النسخة الحديثة يجب أن يكون رابط HTTPS صالحًا.' } });
  }
  const updateMessage = typeof body.updateMessage === 'string' ? body.updateMessage.trim() : '';
  if (updateMessage.length > 500) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رسالة التحديث طويلة جدًا (الحد الأقصى 500 حرف).' } });
  }
  try {
    const saved = await saveDesktopBrowserVersionPolicy({ minVersionCode, updateUrl, updateMessage }, req.user!.id);
    return res.json({ data: saved });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'تعذر حفظ إعدادات إصدار متصفح اللابتوب.';
    return res.status(400).json({ error: { code: 'VERSION_POLICY_SAVE_FAILED', message } });
  }
});

router.get('/app-downloads', async (_req, res) => {
  try {
    const data = await getAppDownloadsConfig({ bypassCache: true });
    return res.json({ data });
  } catch {
    return res.status(500).json({ error: { code: 'APP_DOWNLOADS_UNAVAILABLE', message: 'تعذر تحميل إعدادات صفحة الهبوط وروابط التحميل.' } });
  }
});

router.put('/app-downloads', async (req, res) => {
  try {
    const saved = await saveAppDownloadsConfig(req.body ?? {}, req.user!.id);
    invalidateAndroidBrowserVersionCache();
    invalidateDesktopBrowserVersionCache();
    return res.json({ data: saved });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'تعذر حفظ روابط التحميل.';
    return res.status(400).json({ error: { code: 'APP_DOWNLOADS_SAVE_FAILED', message } });
  }
});

router.get('/top-up-requests', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 250);
  let query = supabaseAdmin.from('wallet_topup_requests').select('id,user_id,method_code,submitted_amount,submitted_currency,expected_usd,transaction_reference,status,verification_source,admin_note,created_at,updated_at,provider_payload').order('created_at', { ascending: false }).limit(limit);
  // Pending means waiting for the admin: requests where the user never sent a number are left out.
  if (req.query.status === 'pending') query = query.in('verification_source', ['manual_review', 'pending_review']);
  if (typeof req.query.status === 'string' && ['pending', 'verified', 'rejected', 'expired'].includes(req.query.status)) query = query.eq('status', req.query.status);
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: { code: 'TOPUP_REQUESTS_UNAVAILABLE', message: 'Could not load top-up requests' } });
  const rows = data ?? [];
  const userIds = [...new Set(rows.map((row) => row.user_id))];
  const { data: users } = userIds.length ? await supabaseAdmin.from('users').select('id,email,full_name').in('id', userIds) : { data: [] };
  const usersById = new Map((users ?? []).map((user) => [user.id, user]));
  return res.json({ data: rows.map(({ provider_payload: payload, ...row }) => ({
    ...row,
    claimed_txid: submittedTxid({ ...row, provider_payload: payload }),
    review_reason: payload?.reviewReason ?? null,
    provider_error: payload?.providerError ?? null,
    chain_amount: payload?.chainAmount ?? null,
    users: usersById.get(row.user_id) ?? null,
  })) });
});

router.post('/top-up-requests/:id/review', async (req, res) => {
  const decision = String(req.body?.decision ?? '').toLowerCase();
  if (!['approve', 'reject'].includes(decision)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Decision must be approve or reject' } });
  const adminNote = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 1000) : null;
  const { data: request } = await supabaseAdmin.from('wallet_topup_requests').select('id,method_code,status,expected_usd,transaction_reference,provider_payload').eq('id', req.params.id).maybeSingle();
  if (!request || request.status !== 'pending') return res.status(409).json({ error: { code: 'TOPUP_REVIEW_FAILED', message: 'الطلب غير موجود أو تمت معالجته.' } });
  const txid = submittedTxid(request);
  if (decision === 'reject') {
    const { data, error } = await supabaseAdmin.from('wallet_topup_requests').update({ status: 'rejected', transaction_reference: `pending-${request.id}`, provider_payload: { ...(request.provider_payload ?? {}), claimedTxid: txid }, reviewed_by: req.user!.id, reviewed_at: new Date().toISOString(), admin_note: adminNote, updated_at: new Date().toISOString() }).eq('id', request.id).eq('status', 'pending').select('*').single();
    if (error) return res.status(409).json({ error: { code: 'TOPUP_REVIEW_FAILED', message: error.message } });
    return res.json({ data });
  }
  const amount = req.body?.amount === undefined ? Number(request.expected_usd) : Math.round(Number(req.body.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل المبلغ المراد إضافته.' } });
  if (!txid) return res.status(409).json({ error: { code: 'TXID_MISSING', message: 'المستخدم لم يرسل رقم العملية.' } });
  const duplicate = () => res.status(409).json({ error: { code: 'DUPLICATE_TRANSACTION_REFERENCE', message: 'رقم العملية شُحن مسبقًا، لا يمكن اعتماده مرة ثانية.' } });
  try { if (await alreadyCredited(request.method_code, txid, request.id)) return duplicate(); } catch { return res.status(503).json({ error: { code: 'TOPUP_APPROVAL_FAILED', message: 'تعذر التحقق من رقم العملية. حاول مجددًا.' } }); }
  const claim = await claimReference(request.method_code, txid, request.id);
  if (claim === 'duplicate') return duplicate();
  if (claim === 'failed') return res.status(409).json({ error: { code: 'TOPUP_APPROVAL_FAILED', message: 'تعذر اعتماد الطلب. حاول مجددًا.' } });
  const { error: amountError } = await supabaseAdmin.from('wallet_topup_requests').update({ expected_usd: amount }).eq('id', request.id).eq('status', 'pending');
  if (amountError) return res.status(409).json({ error: { code: 'TOPUP_APPROVAL_FAILED', message: amountError.message } });
  const { data, error } = await supabaseAdmin.rpc('approve_wallet_topup', { p_request_id: request.id, p_admin_id: req.user!.id, p_admin_note: adminNote });
  if (error) return res.status(409).json({ error: { code: 'TOPUP_APPROVAL_FAILED', message: error.message } });
  const result = Array.isArray(data) ? data[0] : data;
  if (!result?.success) return res.status(409).json({ error: { code: 'TOPUP_APPROVAL_REJECTED', message: result?.message ?? 'Could not approve top-up' } });
  return res.json({ data: result });
});

export default router;
