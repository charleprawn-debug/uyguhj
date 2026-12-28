import { NextFunction, Request, Response } from 'express';
import {
  ANDROID_BROWSER_PLATFORM,
  DESKTOP_BROWSER_PLATFORM,
  DEFAULT_UPDATE_MESSAGE,
  getAndroidBrowserVersionPolicy,
  getDesktopBrowserVersionPolicy,
  parseVersionCode,
} from '../services/appVersionPolicy';

/**
 * Enforces the admin-configured minimum versionCode for Android and Desktop
 * browser clients. Requests from other clients (admin panel, etc.) are
 * unaffected unless they declare `X-Client-Platform: android-browser` or
 * `X-Client-Platform: desktop-browser`.
 */
export async function requireSupportedAndroidBrowserVersion(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const platformHeader = String(req.header('x-client-platform') ?? '').trim().toLowerCase();
  if (platformHeader !== ANDROID_BROWSER_PLATFORM && platformHeader !== DESKTOP_BROWSER_PLATFORM) {
    return next();
  }

  try {
    const policy =
      platformHeader === DESKTOP_BROWSER_PLATFORM
        ? await getDesktopBrowserVersionPolicy()
        : await getAndroidBrowserVersionPolicy();
    if (platformHeader === ANDROID_BROWSER_PLATFORM && 'appDisabled' in policy && policy.appDisabled) {
      return res.status(503).json({
        error: {
          code: 'APP_DISABLED',
          message: policy.appDisabledMessage,
          platform: platformHeader,
        },
      });
    }
    const clientVersionCode = parseVersionCode(req.header('x-app-version-code'));
    if (clientVersionCode === null || clientVersionCode < policy.minVersionCode) {
      return res.status(426).json({
        error: {
          code: 'APP_UPDATE_REQUIRED',
          message: policy.updateMessage || DEFAULT_UPDATE_MESSAGE,
          minVersionCode: policy.minVersionCode,
          currentVersionCode: clientVersionCode ?? 0,
          updateUrl: policy.updateUrl,
          platform: policy.platform,
        },
      });
    }
    return next();
  } catch {
    return next();
  }
}
