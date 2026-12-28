import { getPlatformSetting, savePlatformSetting } from './platformSettings';
import { getAppDownloadsConfig } from './appDownloads';

export const ANDROID_BROWSER_PLATFORM = 'android-browser';
export const MIN_VERSION_CODE_SETTING_KEY = 'android_browser_min_version_code';
export const UPDATE_URL_SETTING_KEY = 'android_browser_update_url';
export const UPDATE_MESSAGE_SETTING_KEY = 'android_browser_update_message';
export const APP_DISABLED_SETTING_KEY = 'android_browser_app_disabled';
export const APP_DISABLED_MESSAGE_SETTING_KEY = 'android_browser_app_disabled_message';

export const DESKTOP_BROWSER_PLATFORM = 'desktop-browser';
export const DESKTOP_MIN_VERSION_CODE_SETTING_KEY = 'desktop_browser_min_version_code';
export const DESKTOP_UPDATE_URL_SETTING_KEY = 'desktop_browser_update_url';
export const DESKTOP_UPDATE_MESSAGE_SETTING_KEY = 'desktop_browser_update_message';

export const DEFAULT_MIN_VERSION_CODE = 1;
export const MAX_VERSION_CODE = 2147483647;
export const DEFAULT_UPDATE_MESSAGE =
  'هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.';
export const DEFAULT_APP_DISABLED_MESSAGE =
  'التطبيق متوقف مؤقتًا من الإدارة. يرجى المحاولة لاحقًا.';

export interface AndroidBrowserVersionPolicy {
  platform: typeof ANDROID_BROWSER_PLATFORM;
  minVersionCode: number;
  updateUrl: string;
  updateMessage: string;
  appDisabled: boolean;
  appDisabledMessage: string;
}

export interface DesktopBrowserVersionPolicy {
  platform: typeof DESKTOP_BROWSER_PLATFORM;
  minVersionCode: number;
  updateUrl: string;
  updateMessage: string;
}

const CACHE_TTL_MS = 15_000;
let cachedPolicy: { value: AndroidBrowserVersionPolicy; expiresAt: number } | null = null;
let cachedDesktopPolicy: { value: DesktopBrowserVersionPolicy; expiresAt: number } | null = null;

export function invalidateAndroidBrowserVersionCache(): void {
  cachedPolicy = null;
}

export function invalidateDesktopBrowserVersionCache(): void {
  cachedDesktopPolicy = null;
}

export function parseVersionCode(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= MAX_VERSION_CODE ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d{1,10}$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_VERSION_CODE ? parsed : null;
  }
  return null;
}

export function isValidUpdateUrl(raw: string): boolean {
  if (!raw) return true;
  if (raw.length > 1000) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export async function getAndroidBrowserVersionPolicy(options?: { bypassCache?: boolean }): Promise<AndroidBrowserVersionPolicy> {
  const now = Date.now();
  if (!options?.bypassCache && cachedPolicy && cachedPolicy.expiresAt > now) {
    return cachedPolicy.value;
  }

  const [rawMinVersion, rawUpdateUrl, rawUpdateMessage, rawAppDisabled, rawAppDisabledMessage, downloads] = await Promise.all([
    getPlatformSetting(MIN_VERSION_CODE_SETTING_KEY),
    getPlatformSetting(UPDATE_URL_SETTING_KEY),
    getPlatformSetting(UPDATE_MESSAGE_SETTING_KEY),
    getPlatformSetting(APP_DISABLED_SETTING_KEY),
    getPlatformSetting(APP_DISABLED_MESSAGE_SETTING_KEY),
    getAppDownloadsConfig({ bypassCache: options?.bypassCache }),
  ]);

  const minVersionCode = parseVersionCode(rawMinVersion) ?? DEFAULT_MIN_VERSION_CODE;
  const explicitUpdateUrl = typeof rawUpdateUrl === 'string' && isValidUpdateUrl(rawUpdateUrl.trim()) ? rawUpdateUrl.trim() : '';
  const updateUrl = explicitUpdateUrl || downloads.landingPageUrl || '';
  const updateMessage = typeof rawUpdateMessage === 'string' ? rawUpdateMessage.trim().slice(0, 500) : '';
  const appDisabled = rawAppDisabled === 'true';
  const appDisabledMessage = typeof rawAppDisabledMessage === 'string' && rawAppDisabledMessage.trim()
    ? rawAppDisabledMessage.trim().slice(0, 500)
    : DEFAULT_APP_DISABLED_MESSAGE;

  const policy: AndroidBrowserVersionPolicy = {
    platform: ANDROID_BROWSER_PLATFORM,
    minVersionCode,
    updateUrl,
    updateMessage,
    appDisabled,
    appDisabledMessage,
  };

  cachedPolicy = { value: policy, expiresAt: now + CACHE_TTL_MS };
  return policy;
}

export async function saveAndroidBrowserVersionPolicy(
  input: { minVersionCode: number; updateUrl?: string; updateMessage?: string; appDisabled?: boolean; appDisabledMessage?: string },
  adminId: string,
): Promise<AndroidBrowserVersionPolicy> {
  const minVersionCode = parseVersionCode(input.minVersionCode);
  if (minVersionCode === null) {
    throw new Error('رقم الإصدار (versionCode) يجب أن يكون عددًا صحيحًا موجبًا.');
  }
  const updateUrl = typeof input.updateUrl === 'string' ? input.updateUrl.trim() : '';
  if (!isValidUpdateUrl(updateUrl)) {
    throw new Error('رابط التحديث يجب أن يكون رابط HTTPS صالحًا.');
  }
  const updateMessage = typeof input.updateMessage === 'string' ? input.updateMessage.trim().slice(0, 500) : '';
  const appDisabledMessage = typeof input.appDisabledMessage === 'string' ? input.appDisabledMessage.trim().slice(0, 500) : '';
  const writes = [
    savePlatformSetting(MIN_VERSION_CODE_SETTING_KEY, String(minVersionCode), false, adminId),
    savePlatformSetting(UPDATE_URL_SETTING_KEY, updateUrl, false, adminId),
    savePlatformSetting(UPDATE_MESSAGE_SETTING_KEY, updateMessage, false, adminId),
  ];
  if (input.appDisabled !== undefined) {
    writes.push(savePlatformSetting(APP_DISABLED_SETTING_KEY, input.appDisabled ? 'true' : 'false', false, adminId));
  }
  if (input.appDisabledMessage !== undefined) {
    writes.push(savePlatformSetting(APP_DISABLED_MESSAGE_SETTING_KEY, appDisabledMessage, false, adminId));
  }
  await Promise.all(writes);

  invalidateAndroidBrowserVersionCache();
  return getAndroidBrowserVersionPolicy({ bypassCache: true });
}

export async function getDesktopBrowserVersionPolicy(options?: { bypassCache?: boolean }): Promise<DesktopBrowserVersionPolicy> {
  const now = Date.now();
  if (!options?.bypassCache && cachedDesktopPolicy && cachedDesktopPolicy.expiresAt > now) {
    return cachedDesktopPolicy.value;
  }

  const [rawMinVersion, rawUpdateUrl, rawUpdateMessage, downloads] = await Promise.all([
    getPlatformSetting(DESKTOP_MIN_VERSION_CODE_SETTING_KEY),
    getPlatformSetting(DESKTOP_UPDATE_URL_SETTING_KEY),
    getPlatformSetting(DESKTOP_UPDATE_MESSAGE_SETTING_KEY),
    getAppDownloadsConfig({ bypassCache: options?.bypassCache }),
  ]);

  const minVersionCode = parseVersionCode(rawMinVersion) ?? DEFAULT_MIN_VERSION_CODE;
  const explicitUpdateUrl = typeof rawUpdateUrl === 'string' && isValidUpdateUrl(rawUpdateUrl.trim()) ? rawUpdateUrl.trim() : '';
  const updateUrl = explicitUpdateUrl || downloads.landingPageUrl || '';
  const updateMessage = typeof rawUpdateMessage === 'string' ? rawUpdateMessage.trim().slice(0, 500) : '';

  const policy: DesktopBrowserVersionPolicy = {
    platform: DESKTOP_BROWSER_PLATFORM,
    minVersionCode,
    updateUrl,
    updateMessage,
  };

  cachedDesktopPolicy = { value: policy, expiresAt: now + CACHE_TTL_MS };
  return policy;
}

export async function saveDesktopBrowserVersionPolicy(
  input: { minVersionCode: number; updateUrl?: string; updateMessage?: string },
  adminId: string,
): Promise<DesktopBrowserVersionPolicy> {
  const minVersionCode = parseVersionCode(input.minVersionCode);
  if (minVersionCode === null) {
    throw new Error('رقم الإصدار (versionCode) يجب أن يكون عددًا صحيحًا موجبًا.');
  }
  const updateUrl = typeof input.updateUrl === 'string' ? input.updateUrl.trim() : '';
  if (!isValidUpdateUrl(updateUrl)) {
    throw new Error('رابط التحديث يجب أن يكون رابط HTTPS صالحًا.');
  }
  const updateMessage = typeof input.updateMessage === 'string' ? input.updateMessage.trim().slice(0, 500) : '';

  await Promise.all([
    savePlatformSetting(DESKTOP_MIN_VERSION_CODE_SETTING_KEY, String(minVersionCode), false, adminId),
    savePlatformSetting(DESKTOP_UPDATE_URL_SETTING_KEY, updateUrl, false, adminId),
    savePlatformSetting(DESKTOP_UPDATE_MESSAGE_SETTING_KEY, updateMessage, false, adminId),
  ]);

  invalidateDesktopBrowserVersionCache();
  return getDesktopBrowserVersionPolicy({ bypassCache: true });
}
