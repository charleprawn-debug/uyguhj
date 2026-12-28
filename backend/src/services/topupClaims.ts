import { supabaseAdmin } from '../utils/supabase';

/**
 * A transaction number belongs to a request only once it is being credited, so a
 * failed attempt never blocks its real owner. UNIQUE(method_code,
 * transaction_reference) in the database keeps it to a single credit.
 */
export async function alreadyCredited(methodCode: string, reference: string, requestId: string): Promise<boolean> {
  let query = supabaseAdmin.from('wallet_topup_requests').select('id').eq('method_code', methodCode).neq('id', requestId).eq('status', 'verified');
  query = methodCode === 'usdt_bep20'
    ? query.or(`transaction_reference.ilike.${reference},provider_reference.ilike.${reference}`)
    : query.eq('transaction_reference', reference);
  const { data, error } = await query.limit(1);
  if (error) throw new Error('lookup_failed');
  return Boolean(data?.length);
}

export async function claimReference(methodCode: string, reference: string, requestId: string): Promise<'ok' | 'duplicate' | 'failed'> {
  // Older versions stored the number on unverified requests; free it from those.
  const { data: holders, error: holdersError } = await supabaseAdmin.from('wallet_topup_requests').select('id,provider_payload')
    .eq('method_code', methodCode).neq('id', requestId).neq('status', 'verified').ilike('transaction_reference', reference);
  if (holdersError) return 'failed';
  for (const holder of holders ?? []) {
    const { error } = await supabaseAdmin.from('wallet_topup_requests')
      .update({ transaction_reference: `pending-${holder.id}`, provider_payload: { ...(holder.provider_payload ?? {}), claimedTxid: reference } })
      .eq('id', holder.id).neq('status', 'verified');
    if (error) return 'failed';
  }
  const { data, error } = await supabaseAdmin.from('wallet_topup_requests').update({ transaction_reference: reference, updated_at: new Date().toISOString() })
    .eq('id', requestId).eq('status', 'pending').select('id').maybeSingle();
  if (error) return error.code === '23505' ? 'duplicate' : 'failed';
  return data ? 'ok' : 'failed';
}

/** The number a user submitted for this request, if any. */
export function submittedTxid(row: { transaction_reference?: string; provider_payload?: any }): string | null {
  const claimed = row.provider_payload?.claimedTxid;
  if (typeof claimed === 'string' && claimed) return claimed;
  const stored = String(row.transaction_reference ?? '');
  return stored && !stored.startsWith('pending-') ? stored : null;
}
