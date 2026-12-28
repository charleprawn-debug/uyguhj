import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth';
import { supabaseAdmin } from '../utils/supabase';
import { encryptionService } from '../utils/encryption';
import { verifyShamCash, verifySyriatel, verifyUsdtBep20 } from '../services/syriaPayments';
import { alreadyCredited, claimReference } from '../services/topupClaims';
import { proxyCheapService } from '../services/proxyCheap';
import { proxySellerService } from '../services/proxySeller';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('users').select('id,email,full_name,avatar_url,country_code,language,role,status,is_email_verified,created_at').eq('id', req.user!.id).single();
  if (error) return res.status(500).json({ error: { code: 'PROFILE_UNAVAILABLE', message: 'Could not load profile' } });
  return res.json({ data });
});

router.get('/subscriptions', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('subscriptions').select('*,proxy_products(id,name,description,protocol,country_code,country_name,price_monthly,feature_flags),subscription_plans(id,name,description,price,currency,duration_days,feature_flags)').eq('user_id', req.user!.id).order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: { code: 'SUBSCRIPTIONS_UNAVAILABLE', message: 'Could not load subscriptions' } });
  return res.json({ data: data ?? [] });
});

router.get('/subscription-plans', async (_req, res) => {
  const { data, error } = await supabaseAdmin.from('subscription_plans').select('id,name,description,price,currency,duration_days,profile_limit,is_active,is_featured,feature_flags').eq('is_active', true).order('is_featured', { ascending: false }).order('sort_order', { ascending: true });
  if (error) return res.status(500).json({ error: { code: 'SUBSCRIPTION_PLANS_UNAVAILABLE', message: 'Could not load subscription plans' } });
  return res.json({ data: data ?? [] });
});

router.get('/subscription-overview', async (req, res) => {
  const [plansResult, subscriptionsResult, profilesResult, walletResult] = await Promise.all([
    supabaseAdmin.from('subscription_plans').select('id,name,description,price,currency,duration_days,profile_limit,is_featured,feature_flags').eq('is_active', true).order('is_featured', { ascending: false }).order('sort_order', { ascending: true }),
    supabaseAdmin.from('subscriptions').select('id,status,started_at,expires_at,subscription_plan_id,subscription_plans(id,name,description,price,currency,duration_days,profile_limit,feature_flags)').eq('user_id', req.user!.id).eq('status', 'active').gt('expires_at', new Date().toISOString()).order('started_at', { ascending: false }),
    supabaseAdmin.from('browser_profiles').select('profile_id', { count: 'exact', head: true }).eq('user_id', req.user!.id).is('deleted_at', null),
    supabaseAdmin.rpc('ensure_wallet', { p_user_id: req.user!.id }),
  ]);
  if (plansResult.error || subscriptionsResult.error || profilesResult.error || walletResult.error) {
    return res.status(500).json({ error: { code: 'SUBSCRIPTION_OVERVIEW_UNAVAILABLE', message: 'تعذر تحميل بيانات الباقات والاشتراك.' } });
  }
  const active = (subscriptionsResult.data ?? []).find((row) => row.subscription_plan_id && row.subscription_plans);
  const relation = active?.subscription_plans;
  const activePlan = Array.isArray(relation) ? relation[0] ?? null : relation ?? null;
  const wallet = Array.isArray(walletResult.data) ? walletResult.data[0] : walletResult.data;
  return res.json({ data: {
    plans: plansResult.data ?? [],
    activePlan,
    activeSubscriptionExpiresAt: active?.expires_at ?? null,
    profileCount: profilesResult.count ?? 0,
    walletBalance: wallet?.balance ?? 0,
  } });
});

router.get('/wallet', async (req, res) => {
  const { data, error } = await supabaseAdmin.rpc('ensure_wallet', { p_user_id: req.user!.id });
  if (error) return res.status(500).json({ error: { code: 'WALLET_UNAVAILABLE', message: 'Could not load wallet' } });
  return res.json({ data });
});

router.get('/wallet/transactions', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('wallet_transactions').select('id,amount,balance_after,transaction_type,status,description,reference_id,created_at').eq('user_id', req.user!.id).order('created_at', { ascending: false }).limit(100);
  if (error) return res.status(500).json({ error: { code: 'WALLET_HISTORY_UNAVAILABLE', message: 'Could not load wallet history' } });
  return res.json({ data: data ?? [] });
});

router.get('/proxies', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('user_proxy_credentials').select('id,order_id,provider_proxy_id,protocol,host,port,username,password_encrypted,proxy_url,status,expires_at,location,created_at').eq('user_id', req.user!.id).order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: { code: 'PROXIES_UNAVAILABLE', message: 'Could not load saved proxies' } });
  try {
    return res.json({ data: (data ?? []).map((row) => ({ ...row, password_encrypted: undefined, password: encryptionService.decrypt(row.password_encrypted) })) });
  } catch {
    return res.status(500).json({ error: { code: 'PROXY_CREDENTIALS_UNAVAILABLE', message: 'Could not decrypt proxy credentials' } });
  }
});

router.patch('/proxies/:id', async (req, res) => {
  const action = String(req.body?.action ?? '').trim();
  const { data: proxy, error: proxyError } = await supabaseAdmin.from('user_proxy_credentials').select('id,order_id,provider_proxy_id,status').eq('id', req.params.id).eq('user_id', req.user!.id).single();
  if (proxyError || !proxy) return res.status(404).json({ error: { code: 'PROXY_NOT_FOUND', message: 'البروكسي غير موجود.' } });
  const { data: order, error: orderError } = await supabaseAdmin.from('marketplace_proxy_orders').select('provider_code').eq('id', proxy.order_id).eq('user_id', req.user!.id).single();
  if (orderError || !order?.provider_code) return res.status(409).json({ error: { code: 'PROVIDER_UNKNOWN', message: 'لا يمكن تحديد مزود البروكسي.' } });
  try {
    if (order.provider_code === 'proxy-cheap') await proxyCheapService.proxyAction(String(proxy.provider_proxy_id), action, req.body?.payload ?? {});
    else if (order.provider_code === 'proxy-seller') {
      const payload = { ...(req.body?.payload ?? {}), id: Number(proxy.provider_proxy_id) };
      if (action === 'rename') await proxySellerService.renameResidentialList(payload);
      else if (action === 'rotation') await proxySellerService.rotateResidentialList(payload);
      else if (action === 'delete') { await proxySellerService.deleteResidentialList(payload); await supabaseAdmin.from('user_proxy_credentials').update({ status: 'deleted', updated_at: new Date().toISOString() }).eq('id', proxy.id); }
      else return res.status(400).json({ error: { code: 'UNSUPPORTED_PROXY_ACTION', message: 'هذه العملية غير مدعومة لهذا المزود.' } });
    } else return res.status(400).json({ error: { code: 'UNSUPPORTED_PROXY_ACTION', message: 'إدارة هذا المزود غير متاحة من API.' } });
    return res.json({ data: { id: proxy.id, action, status: action === 'delete' ? 'deleted' : proxy.status } });
  } catch (error) { return res.status(502).json({ error: { code: 'PROXY_ACTION_FAILED', message: error instanceof Error ? error.message : 'تعذر تنفيذ العملية لدى المزود.' } }); }
});

router.post('/wallet/top-up', async (_req, res) => res.status(409).json({ error: { code: 'TOP_UP_NOT_AVAILABLE', message: 'Wallet top-up methods are not available yet' } }));

router.get('/wallet/top-up/methods', async (_req, res) => {
  const { data, error } = await supabaseAdmin.from('wallet_topup_methods').select('code,name,currency,network,address,min_amount,exchange_rate,instructions,sort_order,is_enabled').eq('is_enabled', true).order('sort_order', { ascending: true });
  if (error) return res.status(500).json({ error: { code: 'TOPUP_METHODS_UNAVAILABLE', message: 'تعذر تحميل طرق الشحن.' } });
  return res.json({ data: data ?? [] });
});

router.get('/wallet/top-up/requests', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('wallet_topup_requests').select('id,method_code,submitted_amount,submitted_currency,expected_usd,transaction_reference,status,verification_source,admin_note,created_at,updated_at').eq('user_id', req.user!.id).order('created_at', { ascending: false }).limit(50);
  if (error) return res.status(500).json({ error: { code: 'TOPUP_REQUESTS_UNAVAILABLE', message: 'تعذر تحميل طلبات الشحن.' } });
  return res.json({ data: data ?? [] });
});

router.post('/wallet/top-up/requests', async (req, res) => {
  const methodCode = String(req.body?.methodCode ?? '').trim();
  const amount = Number(req.body?.amount);
  if (!methodCode || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل مبلغًا صالحًا.' } });
  const { data: method, error: methodError } = await supabaseAdmin.from('wallet_topup_methods').select('code,name,currency,network,address,min_amount,exchange_rate,instructions,is_enabled').eq('code', methodCode).eq('is_enabled', true).single();
  if (methodError || !method) return res.status(409).json({ error: { code: 'TOPUP_METHOD_UNAVAILABLE', message: 'طريقة الشحن غير متاحة حاليًا.' } });
  if (!method.address?.trim()) return res.status(409).json({ error: { code: 'TOPUP_METHOD_NOT_CONFIGURED', message: 'لم يجهز الأدمن عنوان هذه الطريقة بعد.' } });
  if (amount < Number(method.min_amount)) return res.status(400).json({ error: { code: 'TOPUP_MINIMUM_NOT_MET', message: `الحد الأدنى للشحن هو ${method.min_amount} ${method.currency}.` } });
  const expectedUsd = method.currency === 'SYP' ? amount / Number(method.exchange_rate) : amount;
  if (!Number.isFinite(expectedUsd) || expectedUsd <= 0) return res.status(400).json({ error: { code: 'INVALID_EXCHANGE_RATE', message: 'سعر الصرف غير صالح.' } });
  const creditUsd = Math.round(expectedUsd * 100) / 100;
  if (creditUsd <= 0) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل مبلغًا صالحًا.' } });
  // The extra ten-thousandths identify whose transfer this is on the shared address.
  let payAmount = amount;
  if (method.currency === 'USDT') {
    // Reopening the screen returns the same amount, so a transfer already sent still matches.
    const { data: open } = await supabaseAdmin.from('wallet_topup_requests').select('id,method_code,submitted_amount,submitted_currency,expected_usd,status,created_at,provider_order_id')
      .eq('user_id', req.user!.id).eq('method_code', method.code).eq('status', 'pending').eq('expected_usd', creditUsd).is('verification_source', null)
      .gt('created_at', new Date(Date.now() - 6 * 3_600_000).toISOString()).order('created_at', { ascending: false }).limit(1);
    const existing = open?.[0];
    if (existing) return res.status(200).json({ data: { ...existing, method, payment: { address: method.address, payAmount: Number(existing.submitted_amount), network: 'BEP20' } } });
    payAmount = Number((creditUsd + crypto.randomInt(1, 100) / 10_000).toFixed(4));
  }
  const requestId = crypto.randomUUID();
  const { data, error } = await supabaseAdmin.from('wallet_topup_requests').insert({ id: requestId, user_id: req.user!.id, method_code: method.code, submitted_amount: payAmount, submitted_currency: method.currency, expected_usd: creditUsd, transaction_reference: `pending-${requestId}`, provider_order_id: null, provider_network: method.network || null, status: 'pending' }).select('id,method_code,submitted_amount,submitted_currency,expected_usd,status,created_at,provider_order_id').single();
  if (error) return res.status(400).json({ error: { code: 'TOPUP_REQUEST_CREATE_FAILED', message: error.code === '23505' ? 'تعذر إنشاء طلب الشحن.' : error.message } });
  if (method.currency === 'USDT') {
    return res.status(201).json({ data: {
      ...data,
      method,
      payment: { address: method.address, payAmount, network: 'BEP20' },
    } });
  }
  return res.status(201).json({ data: { ...data, method } });
});

const verifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user!.id });
const MAX_OPEN_REVIEWS = 5;

router.post('/wallet/top-up/requests/:id/verify', verifyLimiter, async (req, res) => {
  let reference = String(req.body?.transactionReference ?? '').trim();
  if (!/^[A-Za-z0-9._:/-]{3,255}$/.test(reference)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل رقم عملية صالحًا.' } });
  const { data: request, error: requestError } = await supabaseAdmin.from('wallet_topup_requests').select('id,status,method_code,submitted_amount,submitted_currency,expected_usd,created_at,provider_payment_id,provider_order_id,provider_network,provider_payload').eq('id', req.params.id).eq('user_id', req.user!.id).single();
  if (requestError || !request) return res.status(404).json({ error: { code: 'TOPUP_REQUEST_NOT_FOUND', message: 'طلب الشحن غير موجود.' } });
  if (request.status !== 'pending') return res.status(409).json({ error: { code: 'TOPUP_REQUEST_CLOSED', message: 'تمت معالجة طلب الشحن مسبقًا.' } });
  // One on-chain transfer has one canonical spelling.
  if (request.method_code === 'usdt_bep20') {
    const hash = /^(?:0x)?([0-9a-f]{64})$/i.exec(reference)?.[1];
    if (!hash) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'أدخل TXID صالحًا (0x متبوعًا بـ 64 خانة).' } });
    reference = `0x${hash.toLowerCase()}`;
  }
  const unavailable = () => res.status(503).json({ error: { code: 'TOPUP_VERIFY_UNAVAILABLE', message: 'تعذر التحقق الآن. حاول بعد قليل.' } });
  const duplicate = () => res.status(409).json({ error: { code: 'DUPLICATE_TRANSACTION_REFERENCE', message: 'رقم العملية مستخدم مسبقًا.' } });
  try { if (await alreadyCredited(request.method_code, reference, request.id)) return duplicate(); } catch { return unavailable(); }
  const { data: method } = await supabaseAdmin.from('wallet_topup_methods').select('address').eq('code', request.method_code).single();
  const verification = request.method_code === 'usdt_bep20'
    ? await verifyUsdtBep20(Number(request.submitted_amount), reference, String(method?.address ?? ''), request.created_at)
    : request.method_code === 'syriatel_cash'
      ? await verifySyriatel(Number(request.submitted_amount), reference, request.created_at)
      : await verifyShamCash(Number(request.submitted_amount), request.submitted_currency, reference, String(method?.address ?? ''), request.created_at);
  const payload = { ...(request.provider_payload ?? {}), claimedTxid: reference, attemptedAt: new Date().toISOString(), chainAmount: verification.chainAmount ?? null, chainTime: verification.chainTime ?? null };

  if (!verification.ok) {
    // Hand it to the admin. The number is only recorded, not reserved.
    const { data: open } = await supabaseAdmin.from('wallet_topup_requests').select('id').eq('user_id', req.user!.id).eq('status', 'pending').eq('verification_source', 'manual_review').neq('id', request.id).limit(MAX_OPEN_REVIEWS);
    if ((open?.length ?? 0) >= MAX_OPEN_REVIEWS) return res.status(429).json({ error: { code: 'TOPUP_REVIEW_LIMIT', message: 'لديك طلبات كثيرة قيد المراجعة. تواصل مع الدعم.' } });
    const { data, error } = await supabaseAdmin.from('wallet_topup_requests').update({ verification_source: 'manual_review', provider_payload: { ...payload, reviewReason: verification.reason ?? 'not_found', providerError: verification.providerError ?? null }, updated_at: new Date().toISOString() })
      .eq('id', request.id).eq('user_id', req.user!.id).eq('status', 'pending').select('id,method_code,submitted_amount,submitted_currency,expected_usd,status,verification_source,created_at,updated_at').single();
    if (error) return unavailable();
    return res.json({ data: { ...data, transaction_reference: reference }, message: 'لم نتمكن من التأكد تلقائيًا، فأُرسلت العملية إلى الإدارة لمراجعتها. يمكنك أيضًا إعادة المحاولة بعد دقائق.' });
  }

  const claim = await claimReference(request.method_code, reference, request.id);
  if (claim === 'duplicate') return duplicate();
  if (claim === 'failed') return unavailable();
  await supabaseAdmin.from('wallet_topup_requests').update({ provider_reference: verification.externalRef ?? reference, provider_payload: { ...payload, ...(verification.raw ?? {}) }, verification_source: 'api_syria', updated_at: new Date().toISOString() }).eq('id', request.id).eq('status', 'pending');
  const { data: approval, error: approvalError } = await supabaseAdmin.rpc('approve_wallet_topup', { p_request_id: request.id, p_admin_id: null, p_admin_note: 'Automatically verified by API Syria' });
  const result = Array.isArray(approval) ? approval[0] : approval;
  if (approvalError || !result?.success) return res.status(503).json({ error: { code: 'TOPUP_AUTO_APPROVAL_FAILED', message: 'تم التحقق من العملية لكن تعذر تحديث الرصيد. حاول مجددًا.' } });
  await supabaseAdmin.from('wallet_topup_requests').update({ verified_at: new Date().toISOString() }).eq('id', request.id);
  return res.json({ data: { id: request.id, method_code: request.method_code, expected_usd: request.expected_usd, transaction_reference: reference, status: 'verified', verification_source: 'api_syria' }, message: 'تم التحقق وإضافة الرصيد تلقائيًا.' });
});

router.get('/access', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('subscriptions').select('status,expires_at,proxy_products(feature_flags),subscription_plans(feature_flags)').eq('user_id', req.user!.id).eq('status', 'active').gt('expires_at', new Date().toISOString());
  if (error) return res.status(500).json({ error: { code: 'ACCESS_UNAVAILABLE', message: 'Could not load feature access' } });
  const access = { advanced: false, sim: false, vpn: false, mock_location: false };
  for (const row of data ?? []) for (const flags of [row.proxy_products, row.subscription_plans]) for (const [key, value] of Object.entries((flags as { feature_flags?: Record<string, boolean> } | null)?.feature_flags ?? {})) if (key in access && value === true) access[key as keyof typeof access] = true;
  const { data: grants } = await supabaseAdmin.from('user_feature_grants').select('feature_key,enabled,expires_at').eq('user_id', req.user!.id).eq('enabled', true);
  for (const grant of grants ?? []) if ((!grant.expires_at || new Date(grant.expires_at) > new Date()) && grant.feature_key in access) access[grant.feature_key as keyof typeof access] = true;
  return res.json({ data: access });
});

router.post('/subscription-plans/:id/activate', async (req, res) => {
  const { data, error } = await supabaseAdmin.rpc('purchase_subscription_plan', { p_user_id: req.user!.id, p_plan_id: req.params.id });
  if (error) return res.status(500).json({ error: { code: 'PLAN_PURCHASE_FAILED', message: error.message } });
  const result = Array.isArray(data) ? data[0] : data;
  if (!result?.success) {
    const message = String(result?.message ?? '');
    const userMessage = message.includes('Insufficient wallet balance') ? 'رصيد المحفظة لا يكفي لشراء هذه الباقة.' : message.includes('fits the selected plan') ? 'عدد ملفاتك الحالية أكبر من حد هذه الباقة. احذف بعض الملفات أولًا.' : message.includes('not found') ? 'هذه الباقة غير متاحة حاليًا.' : 'تعذر تفعيل الباقة.';
    return res.status(409).json({ error: { code: 'PLAN_PURCHASE_REJECTED', message: userMessage }, data: result });
  }
  return res.status(201).json({ data: result });
});

export default router;
