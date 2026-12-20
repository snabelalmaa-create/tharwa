import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { effectivePermissions } from '../../shared/permissions';
import type { AppContext, AppEnv, AuthUser } from '../types';
import { randomToken, sha256Hex } from './crypto';
import { ApiError, forbidden } from './http';
import { nowIso } from './db';

export const SESSION_COOKIE = '__Host-waqf_session';
const IDLE_MS = 12 * 60 * 60 * 1000; // انتهاء بعد 12 ساعة من عدم النشاط
const ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000; // حد أقصى مطلق 7 أيام
const TOUCH_EVERY_MS = 5 * 60 * 1000;

export async function createSession(c: AppContext, userId: string): Promise<D1PreparedStatement> {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const now = Date.now();
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    maxAge: ABSOLUTE_MS / 1000,
  });
  return c.env.DB.prepare(
    `INSERT INTO sessions (id, user_id, created_at, expires_at, absolute_expires_at, last_seen_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id,
    userId,
    new Date(now).toISOString(),
    new Date(now + IDLE_MS).toISOString(),
    new Date(now + ABSOLUTE_MS).toISOString(),
    new Date(now).toISOString(),
    c.req.header('CF-Connecting-IP') ?? null,
    (c.req.header('User-Agent') ?? '').slice(0, 300),
  );
}

export async function currentSessionId(c: AppContext): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  return token ? sha256Hex(token) : null;
}

export function clearSessionCookie(c: AppContext) {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
}

export async function loadPermissions(db: D1Database, userId: string, roleId: string): Promise<string[]> {
  const [rp, ov] = await db.batch([
    db.prepare('SELECT permission FROM role_permissions WHERE role_id = ?').bind(roleId),
    db.prepare('SELECT permission, effect FROM user_permission_overrides WHERE user_id = ?').bind(userId),
  ]);
  return effectivePermissions(
    (rp.results as { permission: string }[]).map((r) => r.permission),
    ov.results as { permission: string; effect: 'grant' | 'deny' }[],
  );
}

/** حماية CSRF: الطلبات المعدِّلة يجب أن تحمل ترويسة مخصصة ومن نفس الأصل. */
export const csrfGuard = createMiddleware<AppEnv>(async (c, next) => {
  const m = c.req.method;
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
    if (c.req.header('X-Requested-With') !== 'waqf') throw new ApiError(403, 'طلب غير موثوق', 'csrf');
    const origin = c.req.header('Origin');
    if (origin && origin !== new URL(c.req.url).origin) throw new ApiError(403, 'طلب من مصدر غير مسموح', 'csrf');
  }
  await next();
});

/** يتحقق من الجلسة ويحمّل المستخدم وصلاحياته. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const sid = await currentSessionId(c);
  if (!sid) throw new ApiError(401, 'يجب تسجيل الدخول', 'unauthenticated');
  const row = await c.env.DB.prepare(
    `SELECT s.id AS sid, s.expires_at, s.absolute_expires_at, s.last_seen_at, s.revoked_at,
            u.id, u.username, u.full_name, u.role_id, u.is_active, u.must_change_password,
            r.code AS role_code, r.name AS role_name
       FROM sessions s JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id
      WHERE s.id = ?`,
  ).bind(sid).first<Record<string, any>>();
  const now = Date.now();
  if (!row || row.revoked_at || !row.is_active || Date.parse(row.expires_at) < now || Date.parse(row.absolute_expires_at) < now) {
    clearSessionCookie(c);
    throw new ApiError(401, 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً', 'unauthenticated');
  }
  if (now - Date.parse(row.last_seen_at) > TOUCH_EVERY_MS) {
    const exp = Math.min(now + IDLE_MS, Date.parse(row.absolute_expires_at));
    c.executionCtx.waitUntil(
      c.env.DB.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
        .bind(nowIso(), new Date(exp).toISOString(), sid).run(),
    );
  }
  const user: AuthUser = {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    role_id: row.role_id,
    role_code: row.role_code,
    role_name: row.role_name,
    must_change_password: row.must_change_password,
    sessionId: sid,
  };
  c.set('user', user);
  c.set('perms', new Set(await loadPermissions(c.env.DB, user.id, user.role_id)));
  await next();
});

export function can(c: AppContext, perm: string): boolean {
  return c.get('perms')?.has(perm) ?? false;
}

export const requirePerm = (...perms: string[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    for (const p of perms) if (!can(c, p)) throw forbidden();
    await next();
  });
