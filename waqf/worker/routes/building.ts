import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { conflict, mapDbError, notFound, optDate, optInt, optPositive, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, diff, guardChanged, nowIso } from '../lib/db';
import { decorateUnit, loadLeasing, UNIT_SELECT } from '../lib/units';

// ================================================================ العقارات
export const properties = new Hono<AppEnv>();

const propertySchema = z.object({
  code: reqText(20),
  name: reqText(150),
  property_type: z.enum(['building', 'land', 'other']).default('building'),
  city: optText(80),
  district: optText(80),
  address: optText(300),
  deed_number: optText(60),
  deed_date: optDate(),
  plot_number: optText(60),
  land_area_sqm: optPositive(),
  year_built: optInt(1800, 2200),
  description: optText(2000),
});
const PROPERTY_FIELDS = Object.keys(propertySchema.shape) as (keyof z.infer<typeof propertySchema>)[];

properties.get('/', requirePerm('building.view'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*,
       (SELECT COUNT(*) FROM floors f WHERE f.property_id = p.id) AS floors_count,
       (SELECT COUNT(*) FROM units u WHERE u.property_id = p.id AND u.is_archived = 0) AS units_count
     FROM properties p WHERE p.is_active = 1 ORDER BY p.created_at`,
  ).all();
  return c.json({ properties: results });
});

properties.get('/:id', requirePerm('building.view'), async (c) => {
  const p = await c.env.DB.prepare('SELECT * FROM properties WHERE id = ?').bind(c.req.param('id')).first();
  if (!p) throw notFound('المبنى');
  return c.json({ property: p });
});

properties.post('/', requirePerm('building.create'), async (c) => {
  const body = await parseBody(c, propertySchema);
  const id = uuid();
  const vals = PROPERTY_FIELDS.map((k) => body[k] ?? null);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO properties (id, ${PROPERTY_FIELDS.join(', ')}) VALUES (?, ${PROPERTY_FIELDS.map(() => '?').join(', ')})`).bind(id, ...vals),
      auditStmt(c, { action: 'create', entity: 'property', entityId: id, summary: `إضافة المبنى ${body.name}`, after: body }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ id }, 201);
});

properties.put('/:id', requirePerm('building.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, propertySchema.extend({ version: z.number().int() }));
  const before = await c.env.DB.prepare('SELECT * FROM properties WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('المبنى');
  const after = Object.fromEntries(PROPERTY_FIELDS.map((k) => [k, body[k] ?? null]));
  const d = diff(before, after);
  if (!d.changed) return c.json({ ok: true, unchanged: true });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE properties SET ${PROPERTY_FIELDS.map((k) => `${k} = ?`).join(', ')}, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?`,
      ).bind(...PROPERTY_FIELDS.map((k) => after[k]), nowIso(), id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'update', entity: 'property', entityId: id, summary: `تعديل بيانات ${before.name}`, before: d.before, after: d.after }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ ok: true });
});

/** نظرة المبنى: الأدوار مع وحداتها والمؤشرات في طلب واحد. */
properties.get('/:id/overview', requirePerm('building.view'), async (c) => {
  const id = c.req.param('id');
  const [p, f, u] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM properties WHERE id = ?').bind(id),
    c.env.DB.prepare('SELECT id, name, level, notes, version FROM floors WHERE property_id = ? ORDER BY level DESC').bind(id),
    c.env.DB.prepare(`SELECT ${UNIT_SELECT} FROM units u JOIN floors f ON f.id = u.floor_id WHERE u.property_id = ? AND u.is_archived = 0 ORDER BY f.level DESC, u.unit_number`).bind(id),
  ]);
  const property = p.results[0];
  if (!property) throw notFound('المبنى');
  const ctx = await loadLeasing(c.env.DB, id);
  const units = (u.results as any[]).map((x) => decorateUnit(x, ctx));
  const floors = (f.results as any[]).map((fl) => ({ ...fl, units: units.filter((x) => x.floor_id === fl.id) }));
  const count = (pred: (x: (typeof units)[number]) => boolean) => units.filter(pred).length;
  const rentable = count((x) => x.display_status !== 'unavailable');
  const rented = count((x) => x.display_status === 'rented');
  return c.json({
    property,
    floors,
    stats: {
      floors: floors.length,
      units: units.length,
      apartments: count((x) => x.unit_type === 'apartment'),
      shops: count((x) => x.unit_type === 'shop'),
      rented,
      vacant: count((x) => x.display_status === 'vacant'),
      reserved: count((x) => x.display_status === 'reserved'),
      maintenance: count((x) => x.display_status === 'maintenance'),
      unavailable: count((x) => x.display_status === 'unavailable'),
      occupancy_pct: rentable ? Math.round((rented / rentable) * 1000) / 10 : 0,
      // القيمة الإيجارية المرجعية (المطلوبة) – ليست دخلاً متعاقداً عليه
      reference_annual_rent_halalas: units.reduce((s, x) => s + (x.annual_rent_halalas ?? 0), 0),
      // الدخل السنوي المتعاقد عليه = مجموع الإيجار السنوي للعقود السارية
      contracted_annual_rent_halalas: units.reduce((s, x) => s + (x.contract_annual_rent_halalas ?? 0), 0),
      expiring: count((x) => x.flags.includes('expiring') || x.flags.includes('expired')),
      overdue_units: count((x) => x.flags.includes('overdue')),
      arrears_halalas: units.reduce((s, x) => s + x.overdue_halalas, 0),
      due_outstanding_halalas: units.reduce((s, x) => s + x.balance_halalas, 0),
      warn_days: ctx.warnDays,
    },
  });
});

// ================================================================ الأدوار
export const floors = new Hono<AppEnv>();

const floorSchema = z.object({
  name: reqText(60),
  level: z.number({ error: 'رقم الدور مطلوب' }).int('رقم الدور عدد صحيح').min(-10).max(200),
  notes: optText(500),
});

floors.post('/', requirePerm('building.update'), async (c) => {
  const body = await parseBody(c, floorSchema.extend({ property_id: z.string().min(1) }));
  if (!(await c.env.DB.prepare('SELECT 1 FROM properties WHERE id = ?').bind(body.property_id).first())) throw notFound('المبنى');
  const id = uuid();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO floors (id, property_id, name, level, notes) VALUES (?, ?, ?, ?, ?)').bind(id, body.property_id, body.name, body.level, body.notes ?? null),
      auditStmt(c, { action: 'create', entity: 'floor', entityId: id, summary: `إضافة دور: ${body.name}`, after: body }),
    ]);
  } catch (e) {
    const m = mapDbError(e);
    if (m?.status === 409) throw conflict('يوجد دور بنفس الاسم أو الرقم في هذا المبنى');
    throw m ?? e;
  }
  return c.json({ id }, 201);
});

floors.put('/:id', requirePerm('building.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, floorSchema.extend({ version: z.number().int() }));
  const before = await c.env.DB.prepare('SELECT * FROM floors WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('الدور');
  const after = { name: body.name, level: body.level, notes: body.notes ?? null };
  const d = diff(before, after);
  if (!d.changed) return c.json({ ok: true, unchanged: true });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE floors SET name = ?, level = ?, notes = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?').bind(after.name, after.level, after.notes, nowIso(), id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'update', entity: 'floor', entityId: id, summary: `تعديل الدور ${before.name}`, before: d.before, after: d.after }),
    ]);
  } catch (e) {
    const m = mapDbError(e);
    if (m?.status === 409 && !String(e).includes('version_conflict')) throw conflict('يوجد دور بنفس الاسم أو الرقم في هذا المبنى');
    throw m ?? e;
  }
  return c.json({ ok: true });
});

floors.delete('/:id', requirePerm('building.delete'), async (c) => {
  const id = c.req.param('id');
  const f = await c.env.DB.prepare('SELECT * FROM floors WHERE id = ?').bind(id).first<any>();
  if (!f) throw notFound('الدور');
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM units WHERE floor_id = ?').bind(id).first<{ n: number }>();
  if (n?.n) throw conflict('لا يمكن حذف دور يحتوي على وحدات (بما فيها المؤرشفة). انقل الوحدات أولاً.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM floors WHERE id = ? AND NOT EXISTS (SELECT 1 FROM units WHERE floor_id = ?)').bind(id, id),
    guardChanged(c.env.DB),
    auditStmt(c, { action: 'delete', entity: 'floor', entityId: id, summary: `حذف الدور ${f.name}`, before: f }),
  ]);
  return c.json({ ok: true });
});

// ================================================================ الوحدات
export const units = new Hono<AppEnv>();

const unitSchema = z.object({
  property_id: z.string().min(1),
  floor_id: z.string().min(1, 'الدور مطلوب'),
  unit_type: z.enum(['apartment', 'shop'], { error: 'نوع الوحدة مطلوب' }),
  unit_number: reqText(20),
  area_sqm: optPositive(),
  status: z.enum(['available', 'reserved', 'maintenance', 'unavailable']).default('available'),
  annual_rent_halalas: optInt(0, 100_000_000_00),
  electricity_meter: optText(40),
  water_meter: optText(40),
  rooms: optInt(0, 50),
  bathrooms: optInt(0, 50),
  allowed_activity: optText(200),
  usage_terms: optText(3000),
  notes: optText(3000),
});
type UnitInput = z.infer<typeof unitSchema>;
const UNIT_FIELDS = Object.keys(unitSchema.shape) as (keyof UnitInput)[];

/** تفريغ الحقول التي لا تخص نوع الوحدة. */
function normalizeUnit(b: UnitInput): Record<string, unknown> {
  const out: Record<string, unknown> = Object.fromEntries(UNIT_FIELDS.map((k) => [k, b[k] ?? null]));
  if (b.unit_type === 'apartment') {
    out.allowed_activity = null;
    out.usage_terms = null;
  } else {
    out.rooms = null;
    out.bathrooms = null;
  }
  return out;
}

function unitDbError(e: unknown) {
  const m = mapDbError(e);
  if (m?.status === 409 && String(e).includes('units')) return conflict('رقم الوحدة مستخدم مسبقاً في هذا المبنى');
  return m ?? e;
}

units.get('/', requirePerm('units.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.property_id) { where.push('u.property_id = ?'); args.push(q.property_id); }
  if (q.floor_id) { where.push('u.floor_id = ?'); args.push(q.floor_id); }
  if (q.type === 'apartment' || q.type === 'shop') { where.push('u.unit_type = ?'); args.push(q.type); }
  if (q.archived === '1') where.push('u.is_archived = 1'); else where.push('u.is_archived = 0');
  if (q.q) { where.push('(u.unit_number LIKE ? OR u.notes LIKE ? OR u.electricity_meter LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s); }
  const { results } = await c.env.DB.prepare(
    `SELECT ${UNIT_SELECT} FROM units u JOIN floors f ON f.id = u.floor_id WHERE ${where.join(' AND ')} ORDER BY f.level DESC, u.unit_number LIMIT 2000`,
  ).bind(...args).all();
  const ctx = await loadLeasing(c.env.DB, q.property_id || undefined);
  let list = (results as any[]).map((x) => decorateUnit(x, ctx));
  if (q.status) list = list.filter((u) => u.display_status === q.status);
  return c.json({ units: list });
});

units.get('/:id', requirePerm('units.view'), async (c) => {
  const id = c.req.param('id');
  const [u, files, log] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT ${UNIT_SELECT}, p.name AS property_name FROM units u JOIN floors f ON f.id = u.floor_id JOIN properties p ON p.id = u.property_id WHERE u.id = ?`).bind(id),
    c.env.DB.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'unit' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at DESC`).bind(id),
    c.env.DB.prepare(`SELECT id, at, username, action, summary, before_json, after_json FROM audit_log WHERE entity = 'unit' AND entity_id = ? ORDER BY id DESC LIMIT 200`).bind(id),
  ]);
  const unit = u.results[0] as any;
  if (!unit) throw notFound('الوحدة');
  const ctx = await loadLeasing(c.env.DB, unit.property_id);
  return c.json({ unit: decorateUnit(unit, ctx), files: files.results, activity: log.results });
});

units.post('/', requirePerm('units.create'), async (c) => {
  const body = await parseBody(c, unitSchema);
  const vals = normalizeUnit(body);
  const id = uuid();
  const user = c.get('user');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO units (id, ${UNIT_FIELDS.join(', ')}, created_by, updated_by) VALUES (?, ${UNIT_FIELDS.map(() => '?').join(', ')}, ?, ?)`,
      ).bind(id, ...UNIT_FIELDS.map((k) => vals[k]), user.id, user.id),
      auditStmt(c, { action: 'create', entity: 'unit', entityId: id, summary: `إضافة ${body.unit_type === 'shop' ? 'محل' : 'شقة'} رقم ${body.unit_number}`, after: vals }),
    ]);
  } catch (e) {
    throw unitDbError(e);
  }
  return c.json({ id }, 201);
});

units.put('/:id', requirePerm('units.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, unitSchema.extend({ version: z.number().int() }));
  const before = await c.env.DB.prepare('SELECT * FROM units WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('الوحدة');
  if (before.is_archived) throw conflict('الوحدة مؤرشفة؛ استعدها أولاً لتعديلها');
  if (body.unit_type !== before.unit_type) {
    const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM contracts WHERE unit_id = ?').bind(id).first<{ n: number }>();
    if (n?.n) throw conflict('لا يمكن تغيير نوع وحدة لها عقود مسجلة');
  }
  const after = normalizeUnit(body);
  const d = diff(before, after);
  if (!d.changed) return c.json({ ok: true, unchanged: true });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE units SET ${UNIT_FIELDS.map((k) => `${k} = ?`).join(', ')}, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?`,
      ).bind(...UNIT_FIELDS.map((k) => after[k]), nowIso(), c.get('user').id, id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'update', entity: 'unit', entityId: id, summary: `تعديل الوحدة ${before.unit_number}`, before: d.before, after: d.after }),
    ]);
  } catch (e) {
    throw unitDbError(e);
  }
  return c.json({ ok: true });
});

/** أرشفة بدلاً من الحذف: تبقى الوحدة وسجلها محفوظين ويمكن استعادتها. */
units.post('/:id/archive', requirePerm('units.delete'), async (c) => {
  const id = c.req.param('id');
  const u = await c.env.DB.prepare('SELECT id, unit_number, is_archived FROM units WHERE id = ?').bind(id).first<any>();
  if (!u) throw notFound('الوحدة');
  if (u.is_archived) return c.json({ ok: true });
  const active = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM contracts WHERE unit_id = ? AND status = 'active'").bind(id).first<{ n: number }>();
  if (active?.n) throw conflict('لا يمكن أرشفة وحدة عليها عقد سارٍ');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE units SET is_archived = 1, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND is_archived = 0').bind(nowIso(), c.get('user').id, id),
    guardChanged(c.env.DB),
    auditStmt(c, { action: 'archive', entity: 'unit', entityId: id, summary: `أرشفة الوحدة ${u.unit_number}` }),
  ]);
  return c.json({ ok: true });
});

units.post('/:id/restore', requirePerm('units.delete'), async (c) => {
  const id = c.req.param('id');
  const u = await c.env.DB.prepare('SELECT id, unit_number, is_archived FROM units WHERE id = ?').bind(id).first<any>();
  if (!u) throw notFound('الوحدة');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE units SET is_archived = 0, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND is_archived = 1').bind(nowIso(), c.get('user').id, id),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'restore', entity: 'unit', entityId: id, summary: `استعادة الوحدة ${u.unit_number}` }),
    ]);
  } catch (e) {
    throw unitDbError(e);
  }
  return c.json({ ok: true });
});

/** إضافة عدة وحدات دفعة واحدة (ذرياً: تنجح كلها أو لا يُضاف شيء). */
units.post('/bulk', requirePerm('units.create'), async (c) => {
  const body = await parseBody(
    c,
    unitSchema.omit({ unit_number: true }).extend({
      unit_numbers: z.array(reqText(20)).min(1, 'أدخل رقم وحدة واحداً على الأقل').max(100, 'الحد الأقصى 100 وحدة في المرة'),
    }),
  );
  const numbers = body.unit_numbers.map((n) => n.trim());
  if (new Set(numbers).size !== numbers.length) throw conflict('توجد أرقام وحدات مكررة في القائمة');
  const user = c.get('user');
  const ids: string[] = [];
  const stmts = numbers.flatMap((num) => {
    const vals = normalizeUnit({ ...body, unit_number: num } as UnitInput);
    const id = uuid();
    ids.push(id);
    return [
      c.env.DB.prepare(
        `INSERT INTO units (id, ${UNIT_FIELDS.join(', ')}, created_by, updated_by) VALUES (?, ${UNIT_FIELDS.map(() => '?').join(', ')}, ?, ?)`,
      ).bind(id, ...UNIT_FIELDS.map((k) => vals[k]), user.id, user.id),
      auditStmt(c, { action: 'create', entity: 'unit', entityId: id, summary: `إضافة ${body.unit_type === 'shop' ? 'محل' : 'شقة'} رقم ${num} (إضافة متعددة)`, after: vals }),
    ];
  });
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    throw unitDbError(e);
  }
  return c.json({ ids }, 201);
});
