import express, { ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import config from './config';
import { testSupabaseConnection } from './utils/supabase';
import authRoutes from './routes/auth';
import productRoutes from './routes/products';
import meRoutes from './routes/me';
import browserProfileRoutes from './routes/browserProfiles';
import adminRoutes from './routes/admin';
import paymentRoutes from './routes/payments';
import referralRoutes from './routes/referrals';
import freeTrialRoutes from './routes/freeTrials';
import supportRoutes from './routes/support';
import appVersionRoutes from './routes/appVersion';
import { requireSupportedAndroidBrowserVersion } from './middleware/appVersion';
import { purgeExpiredProfiles } from './services/profileAccess';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  // Public read-only app endpoints (downloads & version check) must be reachable
  // from the standalone landing page hosted on a separate custom domain.
  const publicAppCors = cors({ origin: '*', credentials: false });
  const strictApiCors = cors({
    origin: (origin, callback) => (!origin || config.corsOrigins.includes(origin) ? callback(null, true) : callback(new Error('CORS policy violation'))),
    credentials: true,
  });
  app.use((req, res, next) => (req.path.startsWith('/api/v1/app/') || req.path === '/api/v1/app' ? publicAppCors(req, res, next) : strictApiCors(req, res, next)));
  app.use('/api/v1/payments/oxapay/webhook', express.raw({ type: 'application/json', limit: '256kb' }));
  app.use('/api/v1/me/browser-profiles/:profileId/state', express.json({ limit: '24mb' }));
  // Sharing a profile carries its re-encrypted archives in one atomic request.
  app.use(['/api/v1/me/browser-profiles/:profileId/transfer', '/api/v1/me/browser-profiles/transfer/claim/:transferId'], express.json({ limit: '48mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use('/admin', express.static('admin'));
  if (config.env !== 'test') app.use(morgan('combined', { skip: (req) => req.path === '/livez' }));
  // Authenticated browser sync is chatty by design (library uploads while
  // browsing, per-profile state); it gets its own generous bucket so the
  // general API limit cannot strangle sync, while auth stays strict.
  app.use('/api/v1/me/browser-profiles', rateLimit({ windowMs: 60000, max: 600, standardHeaders: true, legacyHeaders: false }));
  app.use('/api/v1/auth', rateLimit({ windowMs: 900000, max: 60, standardHeaders: true, legacyHeaders: false }));
  app.use('/api', rateLimit({ windowMs: config.rateLimit.windowMs, max: Math.max(config.rateLimit.max, 1000), standardHeaders: true, legacyHeaders: false }));
  app.get('/livez', (_req, res) => res.json({ status: 'ok' }));
  app.get('/readyz', async (_req, res) => { const ready = await testSupabaseConnection(); return res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready' }); });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', version: '1.0.0', environment: config.env, timestamp: new Date().toISOString() }));
  app.use('/api/v1/app', appVersionRoutes);
  app.use('/api/v1/auth', requireSupportedAndroidBrowserVersion, authRoutes);
  app.use('/api/v1/products', requireSupportedAndroidBrowserVersion, productRoutes);
  app.use('/api/v1/me/browser-profiles', requireSupportedAndroidBrowserVersion, browserProfileRoutes);
  app.use('/api/v1/me/referrals', requireSupportedAndroidBrowserVersion, referralRoutes);
  app.use('/api/v1/me/free-trials', requireSupportedAndroidBrowserVersion, freeTrialRoutes);
  app.use('/api/v1/me/support', requireSupportedAndroidBrowserVersion, supportRoutes);
  app.use('/api/v1/me', requireSupportedAndroidBrowserVersion, meRoutes);
  app.use('/api/v1/admin', adminRoutes);
  app.use('/api/v1/payments', requireSupportedAndroidBrowserVersion, paymentRoutes);
  app.get('/admin', (_req, res) => res.sendFile('index.html', { root: 'admin' }));
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } }));
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    const type = (error as any)?.type;
    const status = Number((error as any)?.status || (error as any)?.statusCode || 0);
    if (type === 'entity.too.large' || status === 413) {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'حجم البيانات يتجاوز الحد المسموح.' } });
    }
    if (type === 'entity.parse.failed' || (error instanceof SyntaxError && status === 400)) {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'بيانات الطلب غير صالحة.' } });
    }
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: config.env === 'development' ? error.message : 'Internal server error' } });
  };
  app.use(errors);
  return app;
}
export async function startServer() {
  const app = createApp();
  void purgeExpiredProfiles();
  setInterval(() => void purgeExpiredProfiles(), 60 * 60 * 1000).unref();
  return app.listen(config.port, () => console.log(`Proxy Platform API listening on port ${config.port}`));
}
if (require.main === module) startServer().catch((error) => { console.error(error); process.exit(1); });
export default createApp();
