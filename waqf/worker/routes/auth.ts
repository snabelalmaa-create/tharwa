import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { hashPassword, timingSafeEqualStr, uuid, verifyPassword } from '../lib/crypto';
import { ApiError, badRequest, parseBody, reqText } from '../lib/http';
import { auditStmt, nowIso } from '../lib/db';
import { clearSessionCookie, createSession, currentSessionId, requireAuth } from '../lib/auth';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export const passwordSchema = z
  .string({ error: 'كلمة المرور مطلوبة' })
  .min(10, 'كلمة المرور يجب ألا تقل عن 10 أحرف')
  .max(128)
  .refine((p) => /[A-Za-z\u0600-\u06FF]/.test(p) && /\d/.test(p), 'يجب أن تحتوي كلمة المرور على حروف وأرقام');

const usernameSchema = z
  .string({ error: 'اسم المستخدم مطلوب' })
  .trim()
  .min(3, 'اسم المستخدم 3 أحرف على الأقل')
  .max(40)
  .regex(/^[a-zA-Z0-9._-]+$/, 'اسم المستخدم بحروف إنجليزية وأرقام فقط');

export const auth = new Hono<AppEnv>();

auth.get('/status', async (c) => {
  const row = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
  return c.json({ needsSetup: (row?.n ?? 0) === 0, setupEnabled: Boolean(c.env.SETUP_TOKEN) });
});

/** التهيئة الأولى: إنشاء مدير النظام – مرة واحدة فقط وبرمز سري من إعدادات الخادم. */
auth.post('/setup', async (c) => {
  const body = await parseBody(
    c,
    z.object({ setupToken: z.string().min(1, 'رمز التهيئة مطلوب'), username: usernameSchema, fullName: reqText(120), password: passwordSchema }),
  );
  if (!c.env.SETUP_TOKEN) throw new ApiError(403, 'التهيئة غير مفعلة على الخادم (SETUP_TOKEN غير مضبوط)', 'setup_disabled');
  if (!timingSafeEqualStr(body.setupToken, c.env.SETUP_TOKEN)) throw new ApiError(403, 'رمز التهيئة غير صحيح', 'bad_token');
  const id = uuid();
  const hash = await hashPassword(body.password);
  // الإدراج مشروط بعدم وجود أي مستخدم – ذري ويمنع إنشاء مديرين بالتوازي
  const res = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO users (id, username, full_name, role_id, password_hash)
       SELECT ?, ?, ?, 'role_admin', ? WHERE NOT EXISTS (SELECT 1 FROM users)`,
    ).bind(id, body.username, body.fullName, hash),
    c.env.DB.prepare(
      `INSERT INTO audit_log (user_id, username, action, entity, entity_id, summary)
       SELECT ?, ?, 'setup', 'user', ?, 'تهيئة النظام وإنشاء مدير النظام' WHERE changes() > 0`,
    ).bind(id, body.username, id),
  ]);
  if (!res[0].meta.changes) throw new ApiError(409, 'تمت تهيئة النظام مسبقاً', 'already_setup');
  return c.json({ ok: true }, 201);
});

auth.post('/login', async (c) => {
  const body = await parseBody(c, z.object({ username: z.string().trim().min(1, 'اسم المستخدم مطلوب').max(40), password: z.string().min(1, 'كلمة المرور مطلوبة').max(128) }));
  const user = await c.env.DB.prepare(
    'SELECT id, username, password_hash, is_active, failed_attempts, locked_until FROM users WHERE username = ?',
  ).bind(body.username).first<Record<string, any>>();
  const generic = new ApiError(401, 'اسم المستخدم أو كلمة المرور غير صحيحة', 'bad_credentials');
  if (!user) {
    await hashPassword(body.password); // توحيد زمن الاستجابة
    throw generic;
  }
  if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
    throw new ApiError(423, 'تم إيقاف الحساب مؤقتاً بسبب محاولات دخول خاطئة متكررة، حاول لاحقاً', 'locked');
  }
  const ok = await verifyPassword(body.password, user.password_hash);
  if (!ok) {
    const attempts = (user.failed_attempts ?? 0) + 1;
    const lock = attempts >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : attempts, lock, user.id),
      c.env.DB.prepare(
        `INSERT INTO audit_log (user_id, username, action, entity, entity_id, summary, ip) VALUES (?, ?, 'login_failed', 'user', ?, ?, ?)`,
      ).bind(user.id, user.username, user.id, lock ? 'محاولة دخول فاشلة – تم قفل الحساب مؤقتاً' : 'محاولة دخول فاشلة', c.req.header('CF-Connecting-IP') ?? null),
    ]);
    throw generic;
  }
  if (!user.is_active) throw new ApiError(403, 'الحساب موقوف، تواصل مع مدير النظام', 'inactive');
  const sessionStmt = await createSession(c, user.id);
  await c.env.DB.batch([
    sessionStmt,
    c.env.DB.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').bind(nowIso(), user.id),
    c.env.DB.prepare(
      `INSERT INTO audit_log (user_id, username, action, entity, entity_id, summary, ip) VALUES (?, ?, 'login', 'user', ?, 'تسجيل دخول', ?)`,
    ).bind(user.id, user.username, user.id, c.req.header('CF-Connecting-IP') ?? null),
  ]);
  return c.json({ ok: true });
});

auth.post('/logout', async (c) => {
  const sid = await currentSessionId(c);
  if (sid) await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(nowIso(), sid).run();
  clearSessionCookie(c);
  return c.json({ ok: true });
});

auth.get('/me', requireAuth, async (c) => {
  const u = c.get('user');
  return c.json({
    user: { id: u.id, username: u.username, full_name: u.full_name, role_code: u.role_code, role_name: u.role_name, must_change_password: !!u.must_change_password },
    permissions: [...c.get('perms')],
  });
});

auth.post('/change-password', requireAuth, async (c) => {
  const body = await parseBody(c, z.object({ currentPassword: z.string().min(1, 'كلمة المرور الحالية مطلوبة'), newPassword: passwordSchema }));
  const u = c.get('user');
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(body.currentPassword, row.password_hash))) throw badRequest('كلمة المرور الحالية غير صحيحة');
  if (body.currentPassword === body.newPassword) throw badRequest('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
  const hash = await hashPassword(body.newPassword);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ?, version = version + 1 WHERE id = ?').bind(hash, nowIso(), u.id),
    // إنهاء الجلسات الأخرى عند تغيير كلمة المرور
    c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL').bind(nowIso(), u.id, u.sessionId),
    auditStmt(c, { action: 'change_password', entity: 'user', entityId: u.id, summary: 'تغيير كلمة المرور' }),
  ]);
  return c.json({ ok: true });
});
