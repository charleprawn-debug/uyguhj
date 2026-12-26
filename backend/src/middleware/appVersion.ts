import { NextFunction, Request, Response } from 'express';
import {
  ANDROID_BROWSER_PLATFORM,
  DEFAULT_UPDATE_MESSAGE,
  getAndroidBrowserVersionPolicy,
  parseVersionCode,
} from '../services/appVersionPolicy';

/**
 * Enforces the admin-configured minimum versionCode for Android browser clients.
 * Requests from other clients (admin panel, Windows/Linux desktop browser, etc.)
 * are unaffected unless they declare `X-Client-Platform: android-browser`.
 */
export async function requireSupportedAndroidBrowserVersion(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const platformHeader = String(req.header('x-client-platform') ?? '').trim().toLowerCase();
  if (platformHeader !== ANDROID_BROWSER_PLATFORM) {
    return next();
  }

  try {
    const policy = await getAndroidBrowserVersionPolicy();
    const clientVersionCode = parseVersionCode(req.header('x-app-version-code'));
    if (clientVersionCode === null || clientVersionCode < policy.minVersionCode) {
      return res.status(426).json({
        error: {
          code: 'APP_UPDATE_REQUIRED',
          message: policy.updateMessage || DEFAULT_UPDATE_MESSAGE,
          minVersionCode: policy.minVersionCode,
          currentVersionCode: clientVersionCode ?? 0,
          updateUrl: policy.updateUrl,
        },
      });
    }
    return next();
  } catch {
    return next();
  }
}
