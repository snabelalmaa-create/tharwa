import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, conflict, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, diff, guardChanged, nowIso } from '../lib/db';
import { todayRiyadh } from '../../shared/dates';

export const tenants = new Hono<AppEnv>();

const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : typeof v === 'string' ? v.trim() : v);
const digits = (re: RegExp, msg: string) => z.preprocess(blankToNull, z.string().regex(re, msg).nullable().optional());

export const tenantSchema = z
  .object({
    tenant_type: z.enum(['individual', 'company'], { error: 'نوع المستأجر مطلوب' }),
    name: reqText(150),
    id_type: z.preprocess(blankToNull, z.enum(['national_id', 'iqama', 'passport', 'gcc_id', 'other']).nullable().optional()),
    id_number: optText(30),
    nationality: optText(60),
    mobile: digits(/^\+?[0-9]{9,15}$/, 'رقم الجوال غير صحيح (أرقام فقط، مثل 05xxxxxxxx)'),
    email: z.preprocess(blankToNull, z.email('بريد إلكتروني غير صحيح').max(200).nullable().optional()),
    address: optText(300),
    company_name: optText(200),
    cr_number: digits(/^\d{10}$/, 'رقم السجل التجاري 10 أرقام'),
    vat_number: digits(/^3\d{13}3$/, 'الرقم الضريبي 15 رقماً يبدأ وينتهي بالرقم 3'),
    contact_person: optText(150),
    contact_mobile: digits(/^\+?[0-9]{9,15}$/, 'رقم الجوال غير صحيح'),
    notes: optText(3000),
  })
  .superRefine((t, ctx) => {
    if (t.id_number && !t.id_type) ctx.addIssue({ code: 'custom', path: ['id_type'], message: 'حدد نوع الهوية' });
    if (t.id_type === 'national_id' && t.id_number && !/^1\d{9}$/.test(t.id_number)) ctx.addIssue({ code: 'custom', path: ['id_number'], message: 'رقم الهوية الوطنية 10 أرقام يبدأ بـ 1' });
    if (t.id_type === 'iqama' && t.id_number && !/^2\d{9}$/.test(t.id_number)) ctx.addIssue({ code: 'custom', path: ['id_number'], message: 'رقم الإقامة 10 أرقام يبدأ بـ 2' });
    if (t.tenant_type === 'company' && !t.company_name) ctx.addIssue({ code: 'custom', path: ['company_name'], message: 'اسم المنشأة مطلوب' });
    if (!t.mobile && !t.contact_mobile) ctx.addIssue({ code: 'custom', path: ['mobile'], message: 'رقم الجوال مطلوب' });
  });
type TenantInput = z.infer<typeof tenantSchema>;
const FIELDS: (keyof TenantInput)[] = ['tenant_type', 'name', 'id_type', 'id_number', 'nationality', 'mobile', 'email', 'address', 'company_name', 'cr_number', 'vat_number', 'contact_person', 'contact_mobile', 'notes'];

function normalize(b: TenantInput) {
  const v: Record<string, unknown> = Object.fromEntries(FIELDS.map((k) => [k, b[k] ?? null]));
  if (b.tenant_type === 'individual') { v.company_name = null; v.cr_number = null; v.vat_number = null; }
  return v;
}

function tenantDbError(e: unknown) {
  const msg = String(e);
  if (msg.includes('UNIQUE') && msg.includes('cr_number')) return conflict('رقم السجل التجاري مسجل لمستأجر آخر');
  if (msg.includes('UNIQUE') && msg.includes('id_number')) return conflict('رقم الهوية مسجل لمستأجر آخر');
  return mapDbError(e) ?? e;
}

/** ملخص مالي لكل مستأجر: المتعاقد عليه، المدفوع، المستحق غير المدفوع، المتأخر. */
const BALANCE_SQL = `
  SELECT k.tenant_id,
    SUM(ch.amount_halalas) AS total_halalas,
    SUM(ch.paid_halalas) AS paid_halalas,
    SUM(CASE WHEN ch.due_date <= ?1 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS due_halalas,
    SUM(CASE WHEN date(ch.due_date, '+' || k.grace_days || ' days') < ?1 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS overdue_halalas
  FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id
  WHERE ch.status = 'open'`;

tenants.get('/', requirePerm('tenants.view'), async (c) => {
  const q = c.req.query();
  const today = todayRiyadh();
  const where = [q.archived === '1' ? 't.is_archived = 1' : 't.is_archived = 0'];
  const args: unknown[] = [today];
  if (q.q) {
    where.push('(t.name LIKE ? OR t.mobile LIKE ? OR t.id_number LIKE ? OR t.company_name LIKE ? OR t.cr_number LIKE ?)');
    const s = `%${q.q}%`;
    args.push(s, s, s, s, s);
  }
  const { results } = await c.env.DB.prepare(
    `WITH b AS (${BALANCE_SQL} GROUP BY k.tenant_id)
     SELECT t.id, t.tenant_type, t.name, t.company_name, t.mobile, t.id_type, t.id_number, t.cr_number, t.is_archived,
       (SELECT COUNT(*) FROM contracts k WHERE k.tenant_id = t.id AND k.status = 'active') AS active_contracts,
       (SELECT group_concat(u.unit_number, '، ') FROM contracts k JOIN units u ON u.id = k.unit_id WHERE k.tenant_id = t.id AND k.status = 'active') AS units,
       COALESCE(b.due_halalas, 0) AS due_halalas, COALESCE(b.overdue_halalas, 0) AS overdue_halalas
     FROM tenants t LEFT JOIN b ON b.tenant_id = t.id
     WHERE ${where.join(' AND ')} ORDER BY t.name LIMIT 2000`,
  ).bind(...args).all();
  return c.json({ tenants: results });
});

tenants.get('/:id', requirePerm('tenants.view'), async (c) => {
  const id = c.req.param('id');
  const today = todayRiyadh();
  const db = c.env.DB;
  const [t, contracts, bal, receipts, notes, files] = await db.batch([
    db.prepare('SELECT * FROM tenants WHERE id = ?').bind(id),
    db.prepare(
      `SELECT k.id, k.contract_number, k.contract_type, k.start_date, k.end_date, k.status, k.annual_rent_halalas, k.unit_id, u.unit_number, u.unit_type,
         COALESCE((SELECT SUM(amount_halalas) FROM v_charges WHERE contract_id = k.id AND status = 'open'), 0) AS total_halalas,
         COALESCE((SELECT SUM(paid_halalas) FROM v_charges WHERE contract_id = k.id AND status = 'open'), 0) AS paid_halalas
       FROM contracts k JOIN units u ON u.id = k.unit_id WHERE k.tenant_id = ? ORDER BY k.start_date DESC`,
    ).bind(id),
    db.prepare(`${BALANCE_SQL} AND k.tenant_id = ?2`).bind(today, id),
    db.prepare(
      `SELECT r.id, r.receipt_number, r.paid_on, r.amount_halalas, r.method, r.voided_at, k.contract_number, u.unit_number
       FROM receipts r JOIN contracts k ON k.id = r.contract_id JOIN units u ON u.id = r.unit_id WHERE r.tenant_id = ? ORDER BY r.paid_on DESC, r.receipt_number DESC LIMIT 500`,
    ).bind(id),
    db.prepare('SELECT * FROM tenant_notes WHERE tenant_id = ? ORDER BY created_at DESC').bind(id),
    db.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'tenant' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at DESC`).bind(id),
  ]);
  const tenant = t.results[0];
  if (!tenant) throw notFound('المستأجر');
  const b = (bal.results[0] ?? {}) as any;
  return c.json({
    tenant,
    contracts: contracts.results,
    totals: {
      total_halalas: b.total_halalas ?? 0,
      paid_halalas: b.paid_halalas ?? 0,
      remaining_halalas: (b.total_halalas ?? 0) - (b.paid_halalas ?? 0),
      due_halalas: b.due_halalas ?? 0,
      overdue_halalas: b.overdue_halalas ?? 0,
    },
    receipts: receipts.results,
    notes: notes.results,
    files: files.results,
  });
});

tenants.post('/', requirePerm('tenants.create'), async (c) => {
  const body = await parseBody(c, tenantSchema);
  const v = normalize(body);
  const id = uuid();
  const uid = c.get('user').id;
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO tenants (id, ${FIELDS.join(', ')}, created_by, updated_by) VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?, ?)`).bind(id, ...FIELDS.map((k) => v[k]), uid, uid),
      auditStmt(c, { action: 'create', entity: 'tenant', entityId: id, summary: `إضافة المستأجر ${body.name}`, after: v }),
    ]);
  } catch (e) {
    throw tenantDbError(e);
  }
  return c.json({ id }, 201);
});

tenants.put('/:id', requirePerm('tenants.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, tenantSchema.and(z.object({ version: z.number().int() })));
  const before = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('المستأجر');
  const after = normalize(body);
  const d = diff(before, after);
  if (!d.changed) return c.json({ ok: true, unchanged: true });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE tenants SET ${FIELDS.map((k) => `${k} = ?`).join(', ')}, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?`)
        .bind(...FIELDS.map((k) => after[k]), nowIso(), c.get('user').id, id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'update', entity: 'tenant', entityId: id, summary: `تعديل بيانات المستأجر ${before.name}`, before: d.before, after: d.after }),
    ]);
  } catch (e) {
    throw tenantDbError(e);
  }
  return c.json({ ok: true });
});

for (const [path, val, label] of [['archive', 1, 'أرشفة'], ['restore', 0, 'استعادة']] as const) {
  tenants.post(`/:id/${path}`, requirePerm('tenants.delete'), async (c) => {
    const id = c.req.param('id');
    const t = await c.env.DB.prepare('SELECT name FROM tenants WHERE id = ?').bind(id).first<any>();
    if (!t) throw notFound('المستأجر');
    if (val === 1) {
      const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM contracts WHERE tenant_id = ? AND status = 'active'").bind(id).first<{ n: number }>();
      if (n?.n) throw conflict('لا يمكن أرشفة مستأجر لديه عقد سارٍ');
    }
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE tenants SET is_archived = ?, updated_at = ?, version = version + 1 WHERE id = ? AND is_archived <> ?').bind(val, nowIso(), id, val),
      guardChanged(c.env.DB),
      auditStmt(c, { action: path, entity: 'tenant', entityId: id, summary: `${label} المستأجر ${t.name}` }),
    ]);
    return c.json({ ok: true });
  });
}

/** الحذف مسموح فقط لمستأجر لا يرتبط بأي عقد أو عملية مالية. */
tenants.delete('/:id', requirePerm('tenants.delete'), async (c) => {
  const id = c.req.param('id');
  const t = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(id).first<any>();
  if (!t) throw notFound('المستأجر');
  const links = await c.env.DB.prepare(
    'SELECT (SELECT COUNT(*) FROM contracts WHERE tenant_id = ?1) + (SELECT COUNT(*) FROM receipts WHERE tenant_id = ?1) AS n',
  ).bind(id).first<{ n: number }>();
  if (links?.n) throw conflict('لا يمكن حذف مستأجر لديه عقود أو عمليات مالية مرتبطة. يمكنك أرشفته بدلاً من ذلك.');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM tenant_notes WHERE tenant_id = ?').bind(id),
      c.env.DB.prepare('DELETE FROM tenants WHERE id = ? AND NOT EXISTS (SELECT 1 FROM contracts WHERE tenant_id = ?) AND NOT EXISTS (SELECT 1 FROM receipts WHERE tenant_id = ?)').bind(id, id, id),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'delete', entity: 'tenant', entityId: id, summary: `حذف المستأجر ${t.name}`, before: t }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ ok: true });
});

tenants.post('/:id/notes', requirePerm('tenants.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ kind: z.enum(['note', 'violation']), body: reqText(3000) }));
  if (!(await c.env.DB.prepare('SELECT 1 FROM tenants WHERE id = ?').bind(id).first())) throw notFound('المستأجر');
  const u = c.get('user');
  const nid = uuid();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO tenant_notes (id, tenant_id, kind, body, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?)').bind(nid, id, body.kind, body.body, u.id, u.full_name),
    auditStmt(c, { action: 'create', entity: 'tenant', entityId: id, summary: body.kind === 'violation' ? 'تسجيل مخالفة' : 'إضافة ملاحظة', after: body }),
  ]);
  return c.json({ id: nid }, 201);
});

export { badRequest };
