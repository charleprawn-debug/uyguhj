import { Router } from 'express';
import { supabaseAdmin } from '../utils/supabase';
import { isFeatureMissing } from '../services/profileAccess';

/** Read-only account overview for the dashboard. Mounted inside the admin router. */
const router = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 1000;
const USER_COLUMNS = 'id,email,full_name,phone,role,status,is_email_verified,country_code,language,created_at,last_login_at,login_count,referral_code,referred_by';

const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });
const sum = (rows: any[], key: string) => Math.round(rows.reduce((total, row) => total + Number(row[key] || 0), 0) * 100) / 100;

/**
 * Reads every matching row (the API caps one response at 1000). A table from a
 * migration that is not applied yet reads as empty and is reported in `missing`.
 */
async function all(table: string, build: () => any, missing: Set<string>): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) {
      if (isFeatureMissing(error)) { missing.add(table); return []; }
      throw new Error(`${table}: ${error.message}`);
    }
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return rows;
  }
}

const select = (table: string, columns: string, column: string, ids: string[], missing: Set<string>, order = 'created_at') =>
  ids.length
    ? all(table, () => supabaseAdmin.from(table).select(columns).in(column, ids).order(order, { ascending: false }), missing)
    : Promise.resolve([] as any[]);

const liveProfiles = (ids: string[], missing: Set<string>) =>
  ids.length
    ? all('browser_profiles', () => supabaseAdmin.from('browser_profiles').select('user_id').in('user_id', ids).is('deleted_at', null).order('profile_id'), missing)
    : Promise.resolve([] as any[]);

const activePlanOf = (subscriptions: any[]) => subscriptions.find((row) =>
  row.status === 'active' && row.subscription_plan_id && new Date(row.expires_at).getTime() > Date.now());

router.get('/users-summary', async (req, res) => {
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
  const size = 50;
  // Characters that would change the meaning of the filter expression are dropped.
  const search = String(req.query.search ?? '').replace(/[,()*%\\"]/g, '').trim().slice(0, 100);
  try {
    let query = supabaseAdmin.from('users').select(USER_COLUMNS, { count: 'exact' }).order('created_at', { ascending: false });
    if (search) query = query.or(`email.ilike.%${search}%,full_name.ilike.%${search}%,referral_code.ilike.%${search}%`);
    const { data, error, count } = await query.range((page - 1) * size, page * size - 1);
    if (error) throw new Error(error.message);
    const users = data ?? [];
    const ids = users.map((user) => user.id);
    const referrerIds = [...new Set(users.map((user) => user.referred_by).filter(Boolean))] as string[];
    const missing = new Set<string>();
    const [wallets, accounts, profiles, invited, referrers, subscriptions, topups] = await Promise.all([
      select('wallets', 'user_id,balance', 'user_id', ids, missing),
      select('referral_accounts', 'user_id,balance,total_earned,total_withdrawn', 'user_id', ids, missing, 'user_id'),
      liveProfiles(ids, missing),
      select('users', 'referred_by', 'referred_by', ids, missing),
      select('users', 'id,email', 'id', referrerIds, missing),
      select('subscriptions', 'user_id,status,expires_at,subscription_plan_id,subscription_plans(name,profile_limit)', 'user_id', ids, missing),
      ids.length
        ? all('wallet_topup_requests', () => supabaseAdmin.from('wallet_topup_requests').select('user_id,expected_usd').in('user_id', ids).eq('status', 'verified').order('created_at'), missing)
        : Promise.resolve([] as any[]),
    ]);
    const rows = users.map((user) => {
      const mine = (list: any[], key = 'user_id') => list.filter((row) => row[key] === user.id);
      const active = activePlanOf(mine(subscriptions));
      const account = mine(accounts)[0];
      return {
        ...user,
        walletBalance: Number(mine(wallets)[0]?.balance ?? 0),
        referralBalance: Number(account?.balance ?? 0),
        referralWithdrawn: Number(account?.total_withdrawn ?? 0),
        profileCount: mine(profiles).length,
        invitedCount: mine(invited, 'referred_by').length,
        referrerEmail: referrers.find((row) => row.id === user.referred_by)?.email ?? '',
        depositsTotal: sum(mine(topups), 'expected_usd'),
        planName: active?.subscription_plans?.name ?? '',
        planExpiresAt: active?.expires_at ?? null,
      };
    });
    return res.json({ data: rows, total: count ?? rows.length, page, pageSize: size });
  } catch (error) {
    console.error('Admin users summary failed:', error instanceof Error ? error.message : error);
    return fail(res, 500, 'USERS_UNAVAILABLE', 'تعذر تحميل المستخدمين.');
  }
});

router.get('/users/:id/details', async (req, res) => {
  const id = req.params.id;
  if (!UUID.test(id)) return fail(res, 400, 'VALIDATION_ERROR', 'معرّف المستخدم غير صالح.');
  try {
    const { data: user, error } = await supabaseAdmin.from('users').select(USER_COLUMNS).eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!user) return fail(res, 404, 'USER_NOT_FOUND', 'المستخدم غير موجود.');
    const missing = new Set<string>();
    const by = (table: string, columns: string, column = 'user_id', order = 'created_at') => select(table, columns, column, [id], missing, order);
    const [wallets, transactions, accounts, earnings, withdrawals, topups, profiles, subscriptions, invited, sent, received, proxies, purchases, grants, sessions, audit] = await Promise.all([
      by('wallets', 'balance,currency,updated_at'),
      by('wallet_transactions', 'id,amount,balance_after,transaction_type,status,description,created_at'),
      by('referral_accounts', 'balance,total_earned,total_withdrawn', 'user_id', 'user_id'),
      by('referral_earnings', 'referred_id,base_amount,amount,rate,created_at', 'referrer_id'),
      by('referral_withdrawals', 'method_name,network,amount,address,status,admin_note,created_at,reviewed_at'),
      by('wallet_topup_requests', 'method_code,submitted_amount,submitted_currency,expected_usd,transaction_reference,status,verification_source,admin_note,created_at,verified_at'),
      // Metadata only: credentials, cookies and library are encrypted end to end.
      by('browser_profiles', 'profile_id,name,group_name,protocol,host,port,detected_country,detected_ip,state_cookie_count,state_size_bytes,state_synced_at,last_opened_at,last_device_name,created_at,deleted_at'),
      by('subscriptions', 'status,started_at,expires_at,subscription_plan_id,created_at,subscription_plans(name,price,profile_limit)'),
      by('users', 'id,email,full_name,status,created_at', 'referred_by'),
      by('profile_transfers', 'profile_name,to_user_id,status,created_at,claimed_at', 'from_user_id'),
      by('profile_transfers', 'profile_name,from_user_id,status,created_at,claimed_at', 'to_user_id'),
      by('user_proxy_credentials', 'protocol,host,port,status,expires_at,created_at'),
      by('marketplace_proxy_orders', 'provider_code,protocol,amount,currency,status,error_message,created_at'),
      by('user_feature_grants', 'feature_key,enabled,expires_at,created_at'),
      by('connection_sessions', 'device_id,protocol,started_at,ended_at,duration_seconds,status', 'user_id', 'started_at'),
      by('audit_logs', 'action,entity_type,ip_address,created_at', 'admin_id'),
    ]);

    const invitedIds = invited.map((row) => row.id);
    const relatedIds = [...new Set([user.referred_by, ...sent.map((row) => row.to_user_id), ...received.map((row) => row.from_user_id)].filter(Boolean))] as string[];
    const [related, invitedTopups] = await Promise.all([
      select('users', 'id,email,full_name,referral_code', 'id', relatedIds, missing),
      select('wallet_topup_requests', 'user_id,expected_usd,status', 'user_id', invitedIds, missing),
    ]);
    const emailOf = new Map<string, string>([...related, ...invited].map((row) => [row.id, row.email]));

    let access = null;
    const accessResult = await supabaseAdmin.rpc('profile_access', { p_user_id: id });
    if (!accessResult.error) access = Array.isArray(accessResult.data) ? accessResult.data[0] : accessResult.data;

    const live = profiles.filter((row) => !row.deleted_at);
    const active = activePlanOf(subscriptions);
    return res.json({ data: {
      user,
      referrer: related.find((row) => row.id === user.referred_by) ?? null,
      wallet: wallets[0] ?? { balance: 0, currency: 'USD' },
      referralAccount: accounts[0] ?? { balance: 0, total_earned: 0, total_withdrawn: 0 },
      access,
      activePlan: active ? { name: active.subscription_plans?.name ?? '', profileLimit: active.subscription_plans?.profile_limit ?? 0, expiresAt: active.expires_at } : null,
      totals: {
        profiles: live.length,
        deletedProfiles: profiles.length - live.length,
        invited: invited.length,
        deposits: sum(topups.filter((row) => row.status === 'verified'), 'expected_usd'),
        spent: Math.abs(sum(transactions.filter((row) => row.transaction_type === 'plan_purchase'), 'amount')),
        pendingWithdrawals: sum(withdrawals.filter((row) => row.status === 'pending'), 'amount'),
      },
      profiles: live,
      invited: invited.map((row) => ({
        ...row,
        deposits: sum(invitedTopups.filter((item) => item.user_id === row.id && item.status === 'verified'), 'expected_usd'),
        commission: sum(earnings.filter((item) => item.referred_id === row.id), 'amount'),
      })),
      earnings: earnings.map((row) => ({ ...row, from: emailOf.get(row.referred_id) ?? '' })),
      withdrawals,
      topups,
      transactions,
      subscriptions,
      transfersSent: sent.map((row) => ({ ...row, email: emailOf.get(row.to_user_id) ?? '' })),
      transfersReceived: received.map((row) => ({ ...row, email: emailOf.get(row.from_user_id) ?? '' })),
      proxies,
      purchases,
      grants,
      sessions,
      audit,
      missing: [...missing],
    } });
  } catch (error) {
    console.error('Admin user details failed:', error instanceof Error ? error.message : error);
    return fail(res, 500, 'USER_DETAILS_UNAVAILABLE', 'تعذر تحميل تفاصيل المستخدم.');
  }
});

export default router;
