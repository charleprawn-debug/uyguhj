import { getPlatformSetting, savePlatformSetting } from './platformSettings';

/**
 * Support accounts set by the admin. Stored as a bare number or username and only
 * ever turned into wa.me / t.me links, so no other address can reach the app.
 */
export type SupportAccounts = { whatsapp: string; telegram: string };

const KEYS = { whatsapp: 'support_whatsapp', telegram: 'support_telegram' } as const;

/** International number as digits, '' to clear, or null when invalid. */
export function parseWhatsapp(input: string): string | null {
  const text = input.trim();
  if (!text) return '';
  const link = /^(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?phone=)\+?(\d+)\/?$/i.exec(text);
  const digits = link ? link[1] : text.replace(/[\s()+-]/g, '').replace(/^00/, '');
  // A leading zero means the country code is missing.
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** Username or +number, '' to clear, or null when invalid. */
export function parseTelegram(input: string): string | null {
  const text = input.trim().replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i, '').replace(/^@/, '').replace(/\/$/, '');
  if (!text) return '';
  if (text.startsWith('+')) {
    const digits = text.replace(/[\s()+-]/g, '');
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(text) ? text : null;
}

export async function getSupportAccounts(): Promise<SupportAccounts> {
  const [whatsapp, telegram] = await Promise.all([getPlatformSetting(KEYS.whatsapp), getPlatformSetting(KEYS.telegram)]);
  return { whatsapp: whatsapp ?? '', telegram: telegram ?? '' };
}

export async function saveSupportAccounts(accounts: SupportAccounts, adminId: string): Promise<void> {
  await savePlatformSetting(KEYS.whatsapp, accounts.whatsapp, false, adminId);
  await savePlatformSetting(KEYS.telegram, accounts.telegram, false, adminId);
}

export const supportLinks = ({ whatsapp, telegram }: SupportAccounts) => ({
  whatsapp: whatsapp ? `https://wa.me/${whatsapp}` : null,
  telegram: telegram ? `https://t.me/${telegram}` : null,
});
