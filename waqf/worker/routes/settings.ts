import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { notFound, parseBody, reqText } from '../lib/http';
import { auditStmt, nowIso } from '../lib/db';
import { readUpload, serveObject } from './files';
import { loadObject, prepareStore } from '../lib/storage';

const PUBLIC_KEYS = ['system_name', 'waqf_name', 'primary_color', 'accent_color', 'logo_file_id'] as const;

async function readSettings(db: D1Database) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value])) as Record<string, string>;
}

/** هوية النظام – متاحة دون تسجيل دخول لعرضها في شاشة الدخول. */
export const publicRoutes = new Hono<AppEnv>();

publicRoutes.get('/settings', async (c) => {
  const s = await readSettings(c.env.DB);
  return c.json({
    system_name: s.system_name,
    waqf_name: s.waqf_name,
    primary_color: s.primary_color,
    accent_color: s.accent_color,
    has_logo: Boolean(s.logo_file_id),
    logo_version: s.logo_file_id ? s.logo_file_id.slice(0, 8) : null,
  });
});

publicRoutes.get('/logo', async (c) => {
  const s = await readSettings(c.env.DB);
  if (!s.logo_file_id) throw notFound('الشعار');
  const f = await c.env.DB.prepare("SELECT * FROM files WHERE id = ? AND category = 'logo'").bind(s.logo_file_id).first<any>();
  if (!f) throw notFound('الشعار');
  const body = await loadObject(c.env, f.storage, f.r2_key);
  if (!body) throw notFound('الشعار');
  return serveObject(body, f.mime_type, f.filename, true);
});

export const settings = new Hono<AppEnv>();

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'لون غير صحيح');

settings.put('/', requirePerm('settings.update'), async (c) => {
  const body = await parseBody(c, z.object({ system_name: reqText(120), waqf_name: reqText(120), primary_color: color, accent_color: color }));
  const before = await readSettings(c.env.DB);
  const changed = (Object.keys(body) as (keyof typeof body)[]).filter((k) => before[k] !== body[k]);
  if (!changed.length) return c.json({ ok: true, unchanged: true });
  const uid = c.get('user').id;
  await c.env.DB.batch([
    ...changed.map((k) => c.env.DB.prepare('UPDATE settings SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?').bind(body[k], nowIso(), uid, k)),
    auditStmt(c, {
      action: 'update', entity: 'settings', entityId: 'identity', summary: 'تعديل هوية النظام',
      before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, body[k]])),
    }),
  ]);
  return c.json({ ok: true });
});

settings.post('/logo', requirePerm('settings.update'), async (c) => {
  const up = await readUpload(c, { imagesOnly: true });
  if (up.bytes.byteLength > 2 * 1024 * 1024) return c.json({ error: 'حجم الشعار يجب ألا يتجاوز 2 ميجابايت' }, 400);
  const id = uuid();
  const key = `settings/logo/${id}`;
  const store = await prepareStore(c.env, key, up.bytes, up.mime);
  const before = await readSettings(c.env.DB);
  await c.env.DB.batch([
    ...store.stmts,
    c.env.DB.prepare(
      `INSERT INTO files (id, r2_key, storage, entity, entity_id, category, filename, mime_type, size_bytes, sha256, uploaded_by) VALUES (?, ?, ?, 'settings', 'logo', 'logo', ?, ?, ?, ?, ?)`,
    ).bind(id, key, store.kind, up.filename, up.mime, up.bytes.byteLength, up.sha, c.get('user').id),
    c.env.DB.prepare("UPDATE settings SET value = ?, updated_at = ?, updated_by = ? WHERE key = 'logo_file_id'").bind(id, nowIso(), c.get('user').id),
    auditStmt(c, { action: 'update', entity: 'settings', entityId: 'logo', summary: 'تغيير شعار النظام', before: { logo_file_id: before.logo_file_id }, after: { logo_file_id: id } }),
  ]);
  return c.json({ id }, 201);
});

settings.delete('/logo', requirePerm('settings.update'), async (c) => {
  const before = await readSettings(c.env.DB);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE settings SET value = '', updated_at = ?, updated_by = ? WHERE key = 'logo_file_id'").bind(nowIso(), c.get('user').id),
    auditStmt(c, { action: 'update', entity: 'settings', entityId: 'logo', summary: 'إزالة شعار النظام', before: { logo_file_id: before.logo_file_id }, after: { logo_file_id: '' } }),
  ]);
  return c.json({ ok: true });
});

export { PUBLIC_KEYS };

/** إعدادات الإيجار: مدة التنبيه قبل انتهاء العقود (بالأيام). */
settings.get('/leasing', async (c) => {
  const s = await readSettings(c.env.DB);
  return c.json({ expiry_warning_days: Number(s.expiry_warning_days ?? 90) });
});

settings.put('/leasing', requirePerm('settings.update'), async (c) => {
  const body = await parseBody(c, z.object({ expiry_warning_days: z.number({ error: 'مطلوب' }).int().min(7, 'الحد الأدنى 7 أيام').max(365, 'الحد الأقصى 365 يوماً') }));
  const before = await readSettings(c.env.DB);
  const value = String(body.expiry_warning_days);
  if (before.expiry_warning_days === value) return c.json({ ok: true, unchanged: true });
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE settings SET value = ?, updated_at = ?, updated_by = ? WHERE key = 'expiry_warning_days'").bind(value, nowIso(), c.get('user').id),
    auditStmt(c, { action: 'update', entity: 'settings', entityId: 'leasing', summary: 'تعديل مدة التنبيه قبل انتهاء العقود', before: { expiry_warning_days: before.expiry_warning_days }, after: { expiry_warning_days: value } }),
  ]);
  return c.json({ ok: true });
});
