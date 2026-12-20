import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { auditStmt } from '../lib/db';
import { decorateUnit, UNIT_SELECT } from '../lib/units';

// ================================================================ سجل التدقيق
export const audit = new Hono<AppEnv>();

audit.get('/', requirePerm('audit.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.entity) { where.push('entity = ?'); args.push(q.entity); }
  if (q.entity_id) { where.push('entity_id = ?'); args.push(q.entity_id); }
  if (q.user_id) { where.push('user_id = ?'); args.push(q.user_id); }
  if (q.action) { where.push('action = ?'); args.push(q.action); }
  if (q.from) { where.push('at >= ?'); args.push(q.from); }
  if (q.to) { where.push('at < ?'); args.push(q.to + 'T23:59:59.999Z'); }
  const page = Math.max(1, Number(q.page) || 1);
  const size = 50;
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE ${where.join(' AND ')}`).bind(...args),
  ]);
  return c.json({ entries: rows.results, total: (total.results[0] as any).n, page, page_size: size });
});

// ================================================================ لوحة التحكم
export const dashboard = new Hono<AppEnv>();

dashboard.get('/summary', requirePerm('dashboard.view'), async (c) => {
  const pid = c.req.query('property_id');
  const { results } = await c.env.DB.prepare(
    `SELECT ${UNIT_SELECT} FROM units u JOIN floors f ON f.id = u.floor_id WHERE u.is_archived = 0 ${pid ? 'AND u.property_id = ?' : ''}`,
  ).bind(...(pid ? [pid] : [])).all();
  const units = (results as any[]).map(decorateUnit);
  const by = (type?: string) => {
    const list = type ? units.filter((u) => u.unit_type === type) : units;
    const rentable = list.filter((u) => u.display_status !== 'unavailable').length;
    const rented = list.filter((u) => u.display_status === 'rented').length;
    return {
      total: list.length,
      rented,
      vacant: list.filter((u) => u.display_status === 'vacant').length,
      reserved: list.filter((u) => u.display_status === 'reserved').length,
      maintenance: list.filter((u) => u.display_status === 'maintenance').length,
      unavailable: list.filter((u) => u.display_status === 'unavailable').length,
      occupancy_pct: rentable ? Math.round((rented / rentable) * 1000) / 10 : 0,
    };
  };
  const counts = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM properties WHERE is_active = 1) AS properties, (SELECT COUNT(*) FROM floors ${pid ? 'WHERE property_id = ?' : ''}) AS floors`,
  ).bind(...(pid ? [pid] : [])).first<any>();
  return c.json({ generated_at: new Date().toISOString(), properties: counts.properties, floors: counts.floors, all: by(), apartments: by('apartment'), shops: by('shop') });
});

// ================================================================ النسخ الاحتياطي (تصدير)
export const backup = new Hono<AppEnv>();

/** تصدير بيانات الأعمال بصيغة JSON (دون كلمات المرور والجلسات). */
backup.get('/export', requirePerm('backup.export'), async (c) => {
  const tables = ['settings', 'roles', 'role_permissions', 'user_permission_overrides', 'properties', 'floors', 'units', 'files', 'audit_log'];
  const res = await c.env.DB.batch([
    ...tables.map((t) => c.env.DB.prepare(`SELECT * FROM ${t}`)),
    c.env.DB.prepare('SELECT id, username, full_name, email, phone, role_id, is_active, created_at, updated_at FROM users'),
  ]);
  const data: Record<string, unknown[]> = {};
  tables.forEach((t, i) => (data[t] = res[i].results));
  data.users = res[tables.length].results;
  await auditStmt(c, { action: 'export', entity: 'backup', summary: 'تصدير نسخة احتياطية من البيانات' }).run();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return new Response(JSON.stringify({ format: 'waqf-backup', version: 1, exported_at: new Date().toISOString(), data }, null, 1), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="waqf-backup-${stamp}.json"`, 'Cache-Control': 'no-store' },
  });
});

export { UNIT_SELECT };
