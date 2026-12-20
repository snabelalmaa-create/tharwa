// طلبات الصيانة: تسجيل، إسناد، متابعة الحالة بسجل زمني، وربط التكاليف بالمصروفات.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { can, requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, forbidden, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, bumpSequence, guardChanged, nowIso, SEQ_VALUE } from '../lib/db';
import { isValidDate, todayRiyadh } from '../../shared/dates';
import { MAINT_STATUSES, MAINT_TRANSITIONS, type MaintStatus } from '../../shared/domain';

export const maintenance = new Hono<AppEnv>();

const optId = () => z.preprocess((v) => (v === '' ? null : v), z.string().nullable().optional());
const optDay = () => z.preprocess((v) => (v === '' ? null : v), z.string().refine(isValidDate, 'تاريخ غير صحيح').nullable().optional());

const SELECT = `
  SELECT m.*, u.unit_number, u.unit_type, f.name AS floor_name, v.name AS vendor_name, au.full_name AS assigned_name,
         COALESCE(t.company_name, t.name) AS tenant_name,
         COALESCE((SELECT SUM(amount_halalas) FROM expenses e WHERE e.maintenance_id = m.id AND e.voided_at IS NULL), 0) AS actual_cost_halalas
  FROM maintenance_requests m LEFT JOIN units u ON u.id = m.unit_id LEFT JOIN floors f ON f.id = u.floor_id
  LEFT JOIN vendors v ON v.id = m.vendor_id LEFT JOIN users au ON au.id = m.assigned_user_id LEFT JOIN tenants t ON t.id = m.tenant_id`;

maintenance.get('/', requirePerm('maintenance.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.status === 'active') where.push("m.status IN ('open','in_progress','on_hold')");
  else if (q.status) { where.push('m.status = ?'); args.push(q.status); }
  if (q.priority) { where.push('m.priority = ?'); args.push(q.priority); }
  if (q.category) { where.push('m.category = ?'); args.push(q.category); }
  if (q.unit_id) { where.push('m.unit_id = ?'); args.push(q.unit_id); }
  if (q.vendor_id) { where.push('m.vendor_id = ?'); args.push(q.vendor_id); }
  if (q.mine === '1') { where.push('m.assigned_user_id = ?'); args.push(c.get('user').id); }
  if (q.q) { where.push('(m.request_number LIKE ? OR m.title LIKE ? OR u.unit_number LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s); }
  const { results } = await c.env.DB.prepare(
    `${SELECT} WHERE ${where.join(' AND ')}
     ORDER BY CASE m.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END,
              CASE m.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, m.reported_on DESC LIMIT 500`,
  ).bind(...args).all();
  const counts = await c.env.DB.prepare('SELECT status, COUNT(*) AS n FROM maintenance_requests GROUP BY status').all<any>();
  return c.json({ requests: results, counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])) });
});

/** المستخدمون الذين يمكن إسناد الطلبات إليهم. */
maintenance.get('/assignees', requirePerm('maintenance.view'), async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT u.id, u.full_name, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.is_active = 1 AND r.code IN ('admin','property_manager','maintenance','supervisor') ORDER BY u.full_name",
  ).all();
  return c.json({ users: results });
});

maintenance.get('/:id', requirePerm('maintenance.view'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const [files, m, ups, ex] = await db.batch([
    db.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'maintenance' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at`).bind(id),
    c.env.DB.prepare(`${SELECT} WHERE m.id = ?`).bind(id),
    c.env.DB.prepare('SELECT * FROM maintenance_updates WHERE request_id = ? ORDER BY at, rowid').bind(id),
    c.env.DB.prepare(`SELECT e.id, e.expense_number, e.expense_date, e.description, e.amount_halalas, e.paid_halalas, e.voided_at, v.name AS vendor_name
                      FROM v_expenses e LEFT JOIN vendors v ON v.id = e.vendor_id WHERE e.maintenance_id = ? ORDER BY e.expense_date`).bind(id),
  ]);
  const req = m.results[0] as any;
  if (!req) throw notFound('طلب الصيانة');
  return c.json({ request: req, updates: ups.results, expenses: ex.results, files: files.results, transitions: MAINT_TRANSITIONS[req.status as MaintStatus] });
});

const baseSchema = z.object({
  unit_id: optId(),
  title: reqText(200),
  description: optText(2000),
  category: z.enum(['plumbing', 'electrical', 'ac', 'carpentry', 'painting', 'cleaning', 'elevator', 'other']).default('other'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  reported_by: optText(100),
  tenant_id: optId(),
  reported_on: z.string().refine(isValidDate, 'تاريخ غير صحيح').refine((d) => d <= todayRiyadh(), 'تاريخ البلاغ لا يكون مستقبلياً'),
  assigned_user_id: optId(),
  vendor_id: optId(),
  scheduled_date: optDay(),
  estimated_cost_halalas: z.number().int().min(0).nullable().optional(),
});

async function checkRefs(db: D1Database, b: z.infer<typeof baseSchema>) {
  if (b.vendor_id && !(await db.prepare('SELECT 1 FROM vendors WHERE id = ?').bind(b.vendor_id).first())) throw badRequest('المورد غير موجود');
  if (b.tenant_id && !(await db.prepare('SELECT 1 FROM tenants WHERE id = ?').bind(b.tenant_id).first())) throw badRequest('المستأجر غير موجود');
  if (b.assigned_user_id && !(await db.prepare('SELECT 1 FROM users WHERE id = ? AND is_active = 1').bind(b.assigned_user_id).first())) throw badRequest('المستخدم المسند إليه غير موجود');
  if (b.unit_id) {
    const u = await db.prepare(
      `SELECT id, property_id, CASE WHEN status = 'available' AND EXISTS (SELECT 1 FROM contracts k WHERE k.unit_id = units.id AND k.status = 'active' AND k.end_date >= ?)
              THEN 'rented' ELSE status END AS status FROM units WHERE id = ?`,
    ).bind(todayRiyadh(), b.unit_id).first<any>();
    if (!u) throw badRequest('الوحدة غير موجودة');
    return u;
  }
  return null;
}

maintenance.post('/', requirePerm('maintenance.create'), async (c) => {
  const body = await parseBody(c, baseSchema.extend({ block_unit: z.boolean().default(false) }));
  const db = c.env.DB;
  const unit = await checkRefs(db, body);
  const propertyId = unit?.property_id ?? (await db.prepare('SELECT id FROM properties ORDER BY created_at LIMIT 1').first<any>())?.id;
  if (!propertyId) throw badRequest('لا يوجد مبنى معرّف');
  // تحويل الوحدة إلى "تحت الصيانة" اختياري، ولا يتم إلا لوحدة متاحة (لا يمس الوحدات المؤجرة)
  const block = body.block_unit && unit?.status === 'available';
  if (body.block_unit && unit && !block && unit.status !== 'maintenance') throw badRequest('لا يمكن تحويل الوحدة إلى "تحت الصيانة" إلا إذا كانت شاغرة ومتاحة (الوحدة المؤجرة تبقى مؤجرة)');
  const u = c.get('user');
  const id = uuid();
  const stmts: D1PreparedStatement[] = [
    bumpSequence(db, 'maintenance'),
    db.prepare(
      `INSERT INTO maintenance_requests (id, request_number, property_id, unit_id, title, description, category, priority, reported_by, tenant_id, reported_on, assigned_user_id, vendor_id, scheduled_date, estimated_cost_halalas, unit_blocked, created_by)
       VALUES (?, ${SEQ_VALUE('maintenance')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, propertyId, body.unit_id ?? null, body.title, body.description ?? null, body.category, body.priority, body.reported_by ?? null, body.tenant_id ?? null, body.reported_on,
      body.assigned_user_id ?? null, body.vendor_id ?? null, body.scheduled_date ?? null, body.estimated_cost_halalas ?? null, block ? 1 : 0, u.id),
    db.prepare("INSERT INTO maintenance_updates (id, request_id, kind, status_to, body, user_id, username) VALUES (?, ?, 'created', 'open', ?, ?, ?)").bind(uuid(), id, body.title, u.id, u.full_name),
  ];
  if (block) {
    stmts.push(
      db.prepare(
        `UPDATE units SET status = 'maintenance', version = version + 1, updated_at = ? WHERE id = ? AND status = 'available'
         AND NOT EXISTS (SELECT 1 FROM contracts k WHERE k.unit_id = units.id AND k.status = 'active' AND k.end_date >= ?)`,
      ).bind(nowIso(), body.unit_id, todayRiyadh()),
      guardChanged(db),
    );
  }
  stmts.push(auditStmt(c, { action: 'create', entity: 'maintenance', entityId: id, summary: `طلب صيانة: ${body.title}`, after: body }));
  try { await db.batch(stmts); } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ id }, 201);
});

maintenance.put('/:id', requirePerm('maintenance.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, baseSchema.extend({ version: z.number().int() }));
  const db = c.env.DB;
  const before = await db.prepare('SELECT * FROM maintenance_requests WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('طلب الصيانة');
  if (['completed', 'cancelled'].includes(before.status)) throw badRequest('لا يمكن تعديل طلب مغلق');
  if (before.unit_blocked && body.unit_id !== before.unit_id) throw badRequest('لا يمكن تغيير وحدة طلب حوّل حالتها إلى "تحت الصيانة"');
  await checkRefs(db, body);
  const u = c.get('user');
  try {
    await db.batch([
      db.prepare(
        `UPDATE maintenance_requests SET unit_id = ?, title = ?, description = ?, category = ?, priority = ?, reported_by = ?, tenant_id = ?, reported_on = ?, assigned_user_id = ?, vendor_id = ?,
         scheduled_date = ?, estimated_cost_halalas = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`,
      ).bind(body.unit_id ?? null, body.title, body.description ?? null, body.category, body.priority, body.reported_by ?? null, body.tenant_id ?? null, body.reported_on, body.assigned_user_id ?? null,
        body.vendor_id ?? null, body.scheduled_date ?? null, body.estimated_cost_halalas ?? null, nowIso(), id, body.version),
      guardChanged(db),
      db.prepare("INSERT INTO maintenance_updates (id, request_id, kind, body, user_id, username) VALUES (?, ?, 'update', 'تعديل بيانات الطلب', ?, ?)").bind(uuid(), id, u.id, u.full_name),
      auditStmt(c, { action: 'update', entity: 'maintenance', entityId: id, summary: `تعديل طلب الصيانة ${before.request_number}`, before, after: body }),
    ]);
  } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ ok: true });
});

maintenance.post('/:id/status', requirePerm('maintenance.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({
    version: z.number().int(), status: z.enum(['open', 'in_progress', 'on_hold', 'completed', 'cancelled']),
    note: optText(2000), completed_on: optDay(), resolution: optText(2000),
    vendor_rating: z.number().int().min(1, 'التقييم من 1 إلى 5').max(5, 'التقييم من 1 إلى 5').nullish(),
  }));
  const db = c.env.DB;
  const m = await db.prepare('SELECT * FROM maintenance_requests WHERE id = ?').bind(id).first<any>();
  if (!m) throw notFound('طلب الصيانة');
  if (!MAINT_TRANSITIONS[m.status as MaintStatus].includes(body.status)) throw badRequest(`لا يمكن الانتقال من "${MAINT_STATUSES[m.status as MaintStatus]}" إلى "${MAINT_STATUSES[body.status]}"`);
  // الإنجاز والإلغاء اعتماد: يحتاج صلاحية الاعتماد
  const closing = body.status === 'completed' || body.status === 'cancelled';
  if (closing && !can(c, 'maintenance.approve')) throw forbidden();
  if (body.status === 'completed' && !body.resolution) throw badRequest('اكتب وصف ما تم إنجازه');
  if (body.status === 'cancelled' && !body.note) throw badRequest('اذكر سبب الإلغاء');
  if (body.vendor_rating && (body.status !== 'completed' || !m.vendor_id)) throw badRequest('تقييم المورد يكون عند إنجاز طلب مسند إلى مورد');
  const completedOn = body.status === 'completed' ? body.completed_on ?? todayRiyadh() : null;
  if (completedOn && (completedOn > todayRiyadh() || completedOn < m.reported_on)) throw badRequest('تاريخ الإنجاز غير صحيح');
  const u = c.get('user');
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `UPDATE maintenance_requests SET status = ?, completed_on = COALESCE(?, completed_on), resolution = COALESCE(?, resolution), vendor_rating = COALESCE(?, vendor_rating), version = version + 1, updated_at = ? WHERE id = ? AND version = ?`,
    ).bind(body.status, completedOn, body.resolution ?? null, body.vendor_rating ?? null, now, id, body.version),
    guardChanged(db),
    db.prepare("INSERT INTO maintenance_updates (id, request_id, kind, status_from, status_to, body, user_id, username) VALUES (?, ?, 'status', ?, ?, ?, ?, ?)")
      .bind(uuid(), id, m.status, body.status, [body.note, body.resolution].filter(Boolean).join(' — ') || null, u.id, u.full_name),
  ];
  // إعادة الوحدة "متاحة" إن كان هذا الطلب هو من حوّلها ولم يبقَ طلب آخر يحجبها
  if (closing && m.unit_blocked && m.unit_id) {
    stmts.push(db.prepare(
      `UPDATE units SET status = 'available', version = version + 1, updated_at = ? WHERE id = ? AND status = 'maintenance'
       AND NOT EXISTS (SELECT 1 FROM maintenance_requests WHERE unit_id = ? AND id <> ? AND unit_blocked = 1 AND status IN ('open','in_progress','on_hold'))`,
    ).bind(now, m.unit_id, m.unit_id, id));
  }
  stmts.push(auditStmt(c, { action: 'status', entity: 'maintenance', entityId: id, summary: `طلب الصيانة ${m.request_number}: ${MAINT_STATUSES[m.status as MaintStatus]} ← ${MAINT_STATUSES[body.status]}`, before: { status: m.status }, after: body }));
  try { await db.batch(stmts); } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ ok: true });
});

maintenance.post('/:id/comments', requirePerm('maintenance.view'), async (c) => {
  const id = c.req.param('id');
  if (!can(c, 'maintenance.update') && !can(c, 'maintenance.create')) throw forbidden();
  const body = await parseBody(c, z.object({ body: reqText(2000) }));
  const m = await c.env.DB.prepare('SELECT request_number FROM maintenance_requests WHERE id = ?').bind(id).first<any>();
  if (!m) throw notFound('طلب الصيانة');
  const u = c.get('user');
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO maintenance_updates (id, request_id, kind, body, user_id, username) VALUES (?, ?, 'comment', ?, ?, ?)").bind(uuid(), id, body.body, u.id, u.full_name),
    auditStmt(c, { action: 'comment', entity: 'maintenance', entityId: id, summary: `ملاحظة على طلب الصيانة ${m.request_number}` }),
  ]);
  return c.json({ ok: true }, 201);
});
