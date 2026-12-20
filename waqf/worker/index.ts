import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { ApiError, mapDbError } from './lib/http';
import { csrfGuard, requireAuth } from './lib/auth';
import { auth } from './routes/auth';
import { roles, users } from './routes/users';
import { floors, properties, units } from './routes/building';
import { files } from './routes/files';
import { publicRoutes, settings } from './routes/settings';
import { audit, backup, dashboard } from './routes/system';
import { tenants } from './routes/tenants';
import { charges, contracts } from './routes/contracts';
import { cashAccounts, receipts } from './routes/receipts';
import { accounting } from './routes/accounting';
import { deposits, expenses, vendors } from './routes/finance';
import { maintenance } from './routes/maintenance';
import { governance } from './routes/governance';
import { notifications } from './routes/notifications';
import { reports } from './routes/reports';
import { assistant } from './routes/assistant';
import { integrations } from './routes/integrations';
import { portal } from './routes/portal';
import { syncLedger } from './lib/ledger';

const app = new Hono<AppEnv>();

// ترويسات أمان لكل استجابات الواجهة البرمجية
app.use('/api/*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('X-Frame-Options', 'DENY');
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
});
app.use('/api/*', csrfGuard);

const api = new Hono<AppEnv>();
api.route('/auth', auth);
api.route('/public', publicRoutes);
// بوابة المستأجر: جلسات مستقلة (لا تمر بمصادقة مستخدمي الإدارة)
api.route('/portal', portal as unknown as Hono<AppEnv>);

// كل ما يلي يتطلب جلسة صالحة
const secured = new Hono<AppEnv>();
secured.use('*', requireAuth);
secured.use('*', async (c, next) => {
  if (c.get('user').must_change_password) throw new ApiError(403, 'يجب تغيير كلمة المرور أولاً', 'password_change_required');
  await next();
});
secured.route('/settings', settings);
secured.route('/users', users);
secured.route('/roles', roles);
secured.route('/properties', properties);
secured.route('/floors', floors);
secured.route('/units', units);
secured.route('/files', files);
secured.route('/tenants', tenants);
secured.route('/contracts', contracts);
secured.route('/charges', charges);
secured.route('/receipts', receipts);
secured.route('/cash-accounts', cashAccounts);
secured.route('/accounting', accounting);
secured.route('/vendors', vendors);
secured.route('/expenses', expenses);
secured.route('/deposits', deposits);
secured.route('/maintenance', maintenance);
secured.route('/governance', governance);
secured.route('/notifications', notifications);
secured.route('/reports', reports);
secured.route('/assistant', assistant);
secured.route('/integrations', integrations);
secured.route('/audit', audit);
secured.route('/dashboard', dashboard);
secured.route('/backup', backup);
api.route('/', secured);

app.route('/api', api);
app.all('/api/*', (c) => c.json({ error: 'المسار غير موجود', code: 'not_found' }, 404));

app.onError((err, c) => {
  const e = err instanceof ApiError ? err : mapDbError(err);
  if (e) return c.json({ error: e.message, code: e.code, details: e.details }, e.status as any);
  console.error('Unhandled error', err);
  return c.json({ error: 'حدث خطأ غير متوقع في الخادم', code: 'internal' }, 500);
});

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    return app.fetch(req, env, ctx);
  },
  // مهمة يومية (00:05 بتوقيت الرياض): ترحيل استحقاقات اليوم آلياً حتى دون فتح النظام
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(syncLedger(env, { limit: 500 }).then((r) => console.log('ledger sync', JSON.stringify(r))));
  },
} satisfies ExportedHandler<Env>;

export { app };
