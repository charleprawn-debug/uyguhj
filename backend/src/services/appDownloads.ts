import { getPlatformSetting, savePlatformSetting } from './platformSettings';

export const APP_DOWNLOADS_SETTING_KEY = 'app_downloads_config';

export type DownloadPlatformKey = 'android' | 'windows' | 'linux';
export const DOWNLOAD_PLATFORM_KEYS: readonly DownloadPlatformKey[] = ['android', 'windows', 'linux'];

export interface PlatformDownloadItem {
  enabled: boolean;
  downloadUrl: string;
  versionLabel: string;
  fileSize: string;
  notes: string;
}

export interface AppDownloadsConfig {
  landingPageUrl: string;
  platforms: Record<DownloadPlatformKey, PlatformDownloadItem>;
}

const CACHE_TTL_MS = 15_000;
let cachedConfig: { value: AppDownloadsConfig; expiresAt: number } | null = null;

export function invalidateAppDownloadsCache(): void {
  cachedConfig = null;
}

export function isValidHttpsUrl(raw: string): boolean {
  if (!raw) return true;
  if (raw.length > 1000) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function emptyPlatform(): PlatformDownloadItem {
  return {
    enabled: false,
    downloadUrl: '',
    versionLabel: '',
    fileSize: '',
    notes: '',
  };
}

export function defaultAppDownloadsConfig(): AppDownloadsConfig {
  return {
    landingPageUrl: '',
    platforms: {
      android: emptyPlatform(),
      windows: emptyPlatform(),
      linux: emptyPlatform(),
    },
  };
}

function sanitizePlatformItem(raw: any): PlatformDownloadItem {
  const url = typeof raw?.downloadUrl === 'string' ? raw.downloadUrl.trim() : '';
  const safeUrl = isValidHttpsUrl(url) ? url : '';
  const enabled = raw?.enabled === true && Boolean(safeUrl);
  return {
    enabled,
    downloadUrl: safeUrl,
    versionLabel: typeof raw?.versionLabel === 'string' ? raw.versionLabel.trim().slice(0, 60) : '',
    fileSize: typeof raw?.fileSize === 'string' ? raw.fileSize.trim().slice(0, 40) : '',
    notes: typeof raw?.notes === 'string' ? raw.notes.trim().slice(0, 300) : '',
  };
}

export async function getAppDownloadsConfig(options?: { bypassCache?: boolean }): Promise<AppDownloadsConfig> {
  const now = Date.now();
  if (!options?.bypassCache && cachedConfig && cachedConfig.expiresAt > now) {
    return cachedConfig.value;
  }

  const raw = await getPlatformSetting(APP_DOWNLOADS_SETTING_KEY);
  let parsed: any = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }

  const rawLanding = typeof parsed?.landingPageUrl === 'string' ? parsed.landingPageUrl.trim() : '';
  const config: AppDownloadsConfig = {
    landingPageUrl: isValidHttpsUrl(rawLanding) ? rawLanding : '',
    platforms: {
      android: sanitizePlatformItem(parsed?.platforms?.android),
      windows: sanitizePlatformItem(parsed?.platforms?.windows),
      linux: sanitizePlatformItem(parsed?.platforms?.linux),
    },
  };

  cachedConfig = { value: config, expiresAt: now + CACHE_TTL_MS };
  return config;
}

export function toPublicAppDownloads(config: AppDownloadsConfig): AppDownloadsConfig {
  const filterItem = (item: PlatformDownloadItem): PlatformDownloadItem => ({
    enabled: item.enabled && Boolean(item.downloadUrl),
    downloadUrl: item.enabled ? item.downloadUrl : '',
    versionLabel: item.versionLabel,
    fileSize: item.fileSize,
    notes: item.notes,
  });

  return {
    landingPageUrl: config.landingPageUrl,
    platforms: {
      android: filterItem(config.platforms.android),
      windows: filterItem(config.platforms.windows),
      linux: filterItem(config.platforms.linux),
    },
  };
}

const platformArabicNames: Record<DownloadPlatformKey, string> = {
  android: 'الأندرويد',
  windows: 'ويندوز',
  linux: 'لينكس',
};

export async function saveAppDownloadsConfig(
  input: any,
  adminId: string,
): Promise<AppDownloadsConfig> {
  const landingPageUrl = typeof input?.landingPageUrl === 'string' ? input.landingPageUrl.trim() : '';
  if (!isValidHttpsUrl(landingPageUrl)) {
    throw new Error('رابط صفحة الهبوط يجب أن يكون رابط HTTPS صالحًا.');
  }

  const nextPlatforms = {} as Record<DownloadPlatformKey, PlatformDownloadItem>;
  for (const key of DOWNLOAD_PLATFORM_KEYS) {
    const raw = input?.platforms?.[key] ?? {};
    const enabled = raw?.enabled === true;
    const downloadUrl = typeof raw?.downloadUrl === 'string' ? raw.downloadUrl.trim() : '';
    if (!isValidHttpsUrl(downloadUrl)) {
      throw new Error(`رابط تحميل نسخة ${platformArabicNames[key]} يجب أن يكون رابط HTTPS صالحًا.`);
    }
    if (enabled && !downloadUrl) {
      throw new Error(`أدخل رابط تحميل مباشر (HTTPS) قبل تفعيل نسخة ${platformArabicNames[key]}.`);
    }
    nextPlatforms[key] = {
      enabled,
      downloadUrl,
      versionLabel: typeof raw?.versionLabel === 'string' ? raw.versionLabel.trim().slice(0, 60) : '',
      fileSize: typeof raw?.fileSize === 'string' ? raw.fileSize.trim().slice(0, 40) : '',
      notes: typeof raw?.notes === 'string' ? raw.notes.trim().slice(0, 300) : '',
    };
  }

  const config: AppDownloadsConfig = {
    landingPageUrl,
    platforms: nextPlatforms,
  };

  await savePlatformSetting(APP_DOWNLOADS_SETTING_KEY, JSON.stringify(config), false, adminId);
  cachedConfig = { value: config, expiresAt: Date.now() + CACHE_TTL_MS };
  return config;
}
