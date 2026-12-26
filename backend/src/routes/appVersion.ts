import { Router } from 'express';
import {
  DEFAULT_UPDATE_MESSAGE,
  getAndroidBrowserVersionPolicy,
  parseVersionCode,
} from '../services/appVersionPolicy';

const router = Router();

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

export default router;
