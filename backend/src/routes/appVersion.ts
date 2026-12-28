import { Router } from 'express';
import {
  DEFAULT_UPDATE_MESSAGE,
  getAndroidBrowserVersionPolicy,
  getDesktopBrowserVersionPolicy,
  parseVersionCode,
} from '../services/appVersionPolicy';
import { getAppDownloadsConfig, toPublicAppDownloads } from '../services/appDownloads';

const router = Router();

router.get('/downloads', async (_req, res) => {
  try {
    const config = await getAppDownloadsConfig();
    return res.json({ data: toPublicAppDownloads(config) });
  } catch {
    return res.status(500).json({
      error: {
        code: 'DOWNLOADS_UNAVAILABLE',
        message: 'تعذر تحميل روابط التنزيل حاليًا.',
      },
    });
  }
});

router.get('/android-browser/version', async (req, res) => {
  try {
    const policy = await getAndroidBrowserVersionPolicy();
    const requestedVersion = parseVersionCode(req.query.versionCode ?? req.header('x-app-version-code'));
    const updateRequired = requestedVersion !== null ? requestedVersion < policy.minVersionCode : false;
    return res.json({
      data: {
        platform: policy.platform,
        minVersionCode: policy.minVersionCode,
        updateUrl: policy.updateUrl,
        message: policy.updateMessage || DEFAULT_UPDATE_MESSAGE,
        updateRequired,
        appDisabled: policy.appDisabled,
        maintenanceEnabled: policy.appDisabled,
        maintenanceMessage: policy.appDisabledMessage,
      },
    });
  } catch {
    return res.status(500).json({
      error: {
        code: 'VERSION_POLICY_UNAVAILABLE',
        message: 'تعذر التحقق من إصدار التطبيق حاليًا.',
      },
    });
  }
});

router.get('/desktop-browser/version', async (req, res) => {
  try {
    const policy = await getDesktopBrowserVersionPolicy();
    const requestedVersion = parseVersionCode(req.query.versionCode ?? req.header('x-app-version-code'));
    const updateRequired = requestedVersion !== null ? requestedVersion < policy.minVersionCode : false;
    return res.json({
      data: {
        platform: policy.platform,
        minVersionCode: policy.minVersionCode,
        updateUrl: policy.updateUrl,
        message: policy.updateMessage || DEFAULT_UPDATE_MESSAGE,
        updateRequired,
      },
    });
  } catch {
    return res.status(500).json({
      error: {
        code: 'VERSION_POLICY_UNAVAILABLE',
        message: 'تعذر التحقق من إصدار نسخة اللابتوب حاليًا.',
      },
    });
  }
});

export default router;
