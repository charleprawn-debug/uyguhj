import { supabaseAdmin } from '../utils/supabase';
import { encryptionService } from '../utils/encryption';

export async function getPlatformSetting(key: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('platform_settings')
    .select('value_encrypted,is_secret')
    .eq('key', key)
    .maybeSingle();
  if (error || !data?.value_encrypted) return null;
  try {
    return data.is_secret ? encryptionService.decrypt(data.value_encrypted) : data.value_encrypted;
  } catch {
    return null;
  }
}

export async function savePlatformSetting(key: string, value: string, isSecret: boolean, adminId: string): Promise<void> {
  const storedValue = isSecret ? encryptionService.encrypt(value) : value;
  const { error } = await supabaseAdmin.from('platform_settings').upsert({
    key,
    value_encrypted: storedValue,
    is_secret: isSecret,
    updated_by: adminId,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'key' });
  if (error) throw new Error('تعذر حفظ إعدادات المنصة.');
}
