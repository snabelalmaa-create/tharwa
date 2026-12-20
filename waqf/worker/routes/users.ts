import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { hashPassword, uuid } from '../lib/crypto';
import { badRequest, conflict, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, diff, guardChanged, nowIso } from '../lib/db';
import { passwordSchema } from './auth';
import { ALL_PERMISSIONS, effectivePermissions, isKnownPermission } from '../../shared/permissions';

export const users = new Hono<AppEnv>();

const USER_COLS = `u.id, u.username, u.full_name, u.email, u.phone, u.role_id, r.name AS role_name, r.code AS role_code,
  u.is_active, u.must_change_password, u.last_login_at, u.created_at, u.updated_at, u.version`;

const overridesSchema = z
  .array(z.object({ permission: z.string().refine((p) => ALL_PERMISSIONS.includes(p), 'صلاحية غير معروفة'), effect: z.enum(['grant', 'deny']) }))
  .max(200)
  .default([]);

const emailSchema = z.preprocess((v) => (v === '' ? null : v), z.email('بريد إلكتروني غير صحيح').max(200).nullable().optional());

users.get('/', requirePerm('users.view'), async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.created_at`).all();
  return c.json({ users: results });
});

users.get('/:id', requirePerm('users.view'), async (c) => {
  const id = c.req.param('id');
  const user = await c.env.DB.prepare(`SELECT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`).bind(id).first<any>();
  if (!user) throw notFound('المستخدم');
  const [ov, rp] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT permission, effect FROM user_permission_overrides WHERE user_id = ? ORDER BY permission').bind(id),
    c.env.DB.prepare('SELECT permission FROM role_permissions WHERE role_id = ?').bind(user.role_id),
  ]);
  const overrides = ov.results as { permission: string; effect: 'grant' | 'deny' }[];
  return c.json({
    user,
    overrides,
    effective: effectivePermissions((rp.results as any[]).map((r) => r.permission), overrides),
  });
});

users.post('/', requirePerm('users.create'), async (c) => {
  const body = await parseBody(
    c,
    z.object({
      username: z.string().trim().min(3, 'اسم المستخدم 3 أحرف على الأقل').max(40).regex(/^[a-zA-Z0-9._-]+$/, 'اسم المستخدم بحروف إنجليزية وأرقام فقط'),
      full_name: reqText(120),
      email: emailSchema,
      phone: optText(30),
      role_id: z.string().min(1, 'الدور مطلوب'),
      password: passwordSchema,
      overrides: overridesSchema,
    }),
  );
  const role = await c.env.DB.prepare('SELECT id FROM roles WHERE id = ?').bind(body.role_id).first();
  if (!role) throw badRequest('الدور غير موجود');
  const id = uuid();
  const hash = await hashPassword(body.password);
  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO users (id, username, full_name, email, phone, role_id, password_hash, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    ).bind(id, body.username, body.full_name, body.email ?? null, body.phone ?? null, body.role_id, hash),
    ...body.overrides.map((o) =>
      c.env.DB.prepare('INSERT INTO user_permission_overrides (user_id, permission, effect) VALUES (?, ?, ?)').bind(id, o.permission, o.effect),
    ),
    auditStmt(c, {
      action: 'create', entity: 'user', entityId: id, summary: `إنشاء المستخدم ${body.username}`,
      after: { username: body.username, full_name: body.full_name, role_id: body.role_id, overrides: body.overrides },
    }),
  ];
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    const m = mapDbError(e);
    if (m?.status === 409) throw conflict('اسم المستخدم مستخدم مسبقاً');
    throw m ?? e;
  }
  return c.json({ id }, 201);
});

users.put('/:id', requirePerm('users.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(
    c,
    z.object({
      full_name: reqText(120),
      email: emailSchema,
      phone: optText(30),
      role_id: z.string().min(1),
      is_active: z.boolean(),
      overrides: overridesSchema,
      version: z.number().int(),
    }),
  );
  const me = c.get('user');
  const before = await c.env.DB.prepare('SELECT id, username, full_name, email, phone, role_id, is_active, version FROM users WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('المستخدم');
  if (before.version !== body.version) throw conflict('تم تعديل هذا السجل من مستخدم آخر، يرجى تحديث الصفحة');
  if (id === me.id && (!body.is_active || body.role_id !== before.role_id)) throw badRequest('لا يمكنك إيقاف حسابك أو تغيير دورك بنفسك');
  if (!(await c.env.DB.prepare('SELECT id FROM roles WHERE id = ?').bind(body.role_id).first())) throw badRequest('الدور غير موجود');
  // منع إزالة آخر مدير نظام فعّال
  if (before.role_id === 'role_admin' && (body.role_id !== 'role_admin' || !body.is_active)) {
    const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role_id = 'role_admin' AND is_active = 1 AND id <> ?").bind(id).first<{ n: number }>();
    if (!n?.n) throw badRequest('لا يمكن إزالة آخر مدير نظام فعّال');
  }
  const oldOv = (await c.env.DB.prepare('SELECT permission, effect FROM user_permission_overrides WHERE user_id = ? ORDER BY permission').bind(id).all()).results;
  const after = { full_name: body.full_name, email: body.email ?? null, phone: body.phone ?? null, role_id: body.role_id, is_active: body.is_active ? 1 : 0 };
  const d = diff(before, after);
  const ovChanged = JSON.stringify(oldOv) !== JSON.stringify([...body.overrides].sort((a, b) => a.permission.localeCompare(b.permission)));
  const stmts = [
    c.env.DB.prepare(
      `UPDATE users SET full_name = ?, email = ?, phone = ?, role_id = ?, is_active = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?`,
    ).bind(after.full_name, after.email, after.phone, after.role_id, after.is_active, nowIso(), id, body.version),
    guardChanged(c.env.DB),
    auditStmt(c, {
      action: 'update', entity: 'user', entityId: id, summary: `تعديل المستخدم ${before.username}`,
      before: { ...d.before, ...(ovChanged ? { overrides: oldOv } : {}) },
      after: { ...d.after, ...(ovChanged ? { overrides: body.overrides } : {}) },
    }),
    c.env.DB.prepare('DELETE FROM user_permission_overrides WHERE user_id = ?').bind(id),
    ...body.overrides.map((o) => c.env.DB.prepare('INSERT INTO user_permission_overrides (user_id, permission, effect) VALUES (?, ?, ?)').bind(id, o.permission, o.effect)),
  ];
  if (!body.is_active) stmts.push(c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), id));
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ ok: true });
});

users.post('/:id/reset-password', requirePerm('users.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ password: passwordSchema }));
  const u = await c.env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(id).first<{ username: string }>();
  if (!u) throw notFound('المستخدم');
  const hash = await hashPassword(body.password);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = ?, version = version + 1 WHERE id = ?').bind(hash, nowIso(), id),
    c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), id),
    auditStmt(c, { action: 'reset_password', entity: 'user', entityId: id, summary: `إعادة تعيين كلمة مرور ${u.username}` }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- الأدوار
export const roles = new Hono<AppEnv>();

roles.get('/', requirePerm('users.view'), async (c) => {
  const [r, p, n] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id, code, name, description, is_system FROM roles ORDER BY is_system DESC, created_at'),
    c.env.DB.prepare('SELECT role_id, permission FROM role_permissions'),
    c.env.DB.prepare('SELECT role_id, COUNT(*) AS n FROM users GROUP BY role_id'),
  ]);
  const perms = p.results as { role_id: string; permission: string }[];
  const counts = new Map((n.results as any[]).map((x) => [x.role_id, x.n]));
  return c.json({
    roles: (r.results as any[]).map((role) => ({
      ...role,
      users_count: counts.get(role.id) ?? 0,
      permissions: perms.filter((x) => x.role_id === role.id).map((x) => x.permission),
    })),
  });
});

const rolePermsSchema = z.array(z.string().refine((p) => isKnownPermission(p) && p !== '*', 'صلاحية غير معروفة')).max(500);

roles.post('/', requirePerm('users.create'), async (c) => {
  const body = await parseBody(c, z.object({
    code: z.string().trim().min(2).max(40).regex(/^[a-z0-9_]+$/, 'الرمز بحروف إنجليزية صغيرة وأرقام'),
    name: reqText(80), description: optText(300), permissions: rolePermsSchema,
  }));
  const id = 'role_' + uuid();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO roles (id, code, name, description) VALUES (?, ?, ?, ?)').bind(id, body.code, body.name, body.description ?? null),
      ...[...new Set(body.permissions)].map((p) => c.env.DB.prepare('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)').bind(id, p)),
      auditStmt(c, { action: 'create', entity: 'role', entityId: id, summary: `إنشاء الدور ${body.name}`, after: body }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ id }, 201);
});

roles.put('/:id', requirePerm('users.update'), async (c) => {
  const id = c.req.param('id');
  if (id === 'role_admin') throw badRequest('دور مدير النظام يملك جميع الصلاحيات ولا يمكن تعديله');
  const body = await parseBody(c, z.object({ name: reqText(80), description: optText(300), permissions: rolePermsSchema }));
  const role = await c.env.DB.prepare('SELECT id, name, description FROM roles WHERE id = ?').bind(id).first<any>();
  if (!role) throw notFound('الدور');
  const old = ((await c.env.DB.prepare('SELECT permission FROM role_permissions WHERE role_id = ? ORDER BY permission').bind(id).all()).results as any[]).map((r) => r.permission);
  const next = [...new Set(body.permissions)].sort();
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE roles SET name = ?, description = ?, updated_at = ? WHERE id = ?').bind(body.name, body.description ?? null, nowIso(), id),
    c.env.DB.prepare('DELETE FROM role_permissions WHERE role_id = ?').bind(id),
    ...next.map((p) => c.env.DB.prepare('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)').bind(id, p)),
    auditStmt(c, {
      action: 'update', entity: 'role', entityId: id, summary: `تعديل صلاحيات الدور ${body.name}`,
      before: { name: role.name, description: role.description, permissions: old },
      after: { name: body.name, description: body.description ?? null, permissions: next },
    }),
  ]);
  return c.json({ ok: true });
});

roles.delete('/:id', requirePerm('users.delete'), async (c) => {
  const id = c.req.param('id');
  const role = await c.env.DB.prepare('SELECT id, name, is_system FROM roles WHERE id = ?').bind(id).first<any>();
  if (!role) throw notFound('الدور');
  if (role.is_system) throw badRequest('لا يمكن حذف الأدوار الأساسية للنظام');
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE role_id = ?').bind(id).first<{ n: number }>();
  if (n?.n) throw conflict('لا يمكن حذف دور مرتبط بمستخدمين');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM roles WHERE id = ?').bind(id),
    auditStmt(c, { action: 'delete', entity: 'role', entityId: id, summary: `حذف الدور ${role.name}`, before: role }),
  ]);
  return c.json({ ok: true });
});
