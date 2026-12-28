import { supabaseAdmin } from '../utils/supabase';

/** True when database/19_profile_transfer_and_retention.sql has not been applied yet. */
export function isFeatureMissing(error: any): boolean {
  return ['42P01', '42883', 'PGRST202', 'PGRST205'].includes(String(error?.code ?? ''));
}

export interface ProfileAccess {
  suspended: boolean;
  deleteAt: string | null;
  activeUntil: string | null;
}

const OPEN_ACCESS: ProfileAccess = { suspended: false, deleteAt: null, activeUntil: null };

/**
 * Whether the account's profiles are usable. Erases them first if the 30 day
 * window is already over, so the answer never depends on the hourly job.
 */
export async function loadProfileAccess(userId: string): Promise<ProfileAccess> {
  const purge = await supabaseAdmin.rpc('purge_expired_profiles', { p_user_id: userId });
  if (purge.error && !isFeatureMissing(purge.error)) throw new Error('PROFILE_ACCESS_UNAVAILABLE');
  const { data, error } = await supabaseAdmin.rpc('profile_access', { p_user_id: userId });
  if (error) {
    if (isFeatureMissing(error)) return OPEN_ACCESS;
    throw new Error('PROFILE_ACCESS_UNAVAILABLE');
  }
  const row: any = Array.isArray(data) ? data[0] : data;
  if (!row) return OPEN_ACCESS;
  return { suspended: row.suspended === true, deleteAt: row.delete_at ?? null, activeUntil: row.active_until ?? null };
}

/** Hourly sweep for accounts that never come back to trigger the check themselves. */
export async function purgeExpiredProfiles(): Promise<void> {
  const { error } = await supabaseAdmin.rpc('purge_expired_profiles', {});
  if (error && !isFeatureMissing(error)) console.error('Profile purge failed:', error.message);
}
