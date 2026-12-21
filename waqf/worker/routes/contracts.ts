import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../types';
import { can, requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, conflict, forbidden, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, bumpSequence, guardChanged, integrityGuard, nowIso, SEQ_VALUE } from '../lib/db';
import { addDays, isValidDate, todayRiyadh } from '../../shared/dates';
import { generateSchedule, type ScheduleItem } from '../../shared/schedule';
import { chargeStateOf, contractStateOf } from '../../shared/domain';
import { syncLedger } from '../lib/ledger';

export const contracts = new Hono<AppEnv>();

const date = (label = 'التاريخ') => z.string({ error: `${label} مطلوب` }).refine(isValidDate, `${label} غير صحيح (YYYY-MM-DD)`);
const optDate = () => z.preprocess((v) => (v === '' ? null : v), date().nullable().optional());
const money = (label: string) => z.number({ error: `${label} مطلوب` }).int().min(0).max(10_000_000_000);
const frequency = z.enum(['annual', 'semiannual', 'quarterly', 'monthly', 'custom'], { error: 'طريقة السداد مطلوبة' });
const customItem = z.object({ due_date: date('تاريخ الاستحقاق'), amount_halalas: z.number().int().positive('المبلغ يجب أن يكون أكبر من صفر') });

const termsSchema = z.object({
  start_date: date('تاريخ البداية'),
  end_date: date('تاريخ النهاية'),
  annual_rent_halalas: money('الإيجار السنوي').refine((v) => v > 0, 'الإيجار السنوي يجب أن يكون أكبر من صفر'),
  payment_frequency: frequency,
  custom_schedule: z.array(customItem).max(240).optional(),
  deposit_halalas: money('مبلغ التأمين').default(0),
  grace_days: z.number().int().min(0).max(365).default(0),
  business_activity: optText(200),
  payment_method_note: optText(200),
  terms: optText(10000),
  ejar_number: optText(40),
  ejar_status: z.enum(['not_registered', 'pending', 'documented', 'cancelled']).default('not_registered'),
  ejar_documented_at: optDate(),
  notes: optText(3000),
});
type Terms = z.infer<typeof termsSchema>;

/** يبني جدول الاستحقاقات من شروط العقد (تلقائي أو مخصص) ويتحقق منه. */
export function buildSchedule(t: Pick<Terms, 'start_date' | 'end_date' | 'annual_rent_halalas' | 'payment_frequency' | 'custom_schedule'>): ScheduleItem[] {
  if (t.end_date <= t.start_date) throw badRequest('تاريخ النهاية يجب أن يكون بعد تاريخ البداية', { end_date: 'يجب أن يكون بعد البداية' });
  if (t.payment_frequency !== 'custom') return generateSchedule(t.start_date, t.end_date, t.annual_rent_halalas, t.payment_frequency);
  const items = [...(t.custom_schedule ?? [])].sort((a, b) => a.due_date.localeCompare(b.due_date));
  if (!items.length) throw badRequest('أدخل دفعة واحدة على الأقل في الجدول المخصص', { custom_schedule: 'مطلوب' });
  const minDue = addDays(t.start_date, -90);
  for (const it of items) if (it.due_date < minDue || it.due_date > t.end_date) throw badRequest('تواريخ الدفعات المخصصة يجب أن تقع ضمن مدة العقد', { custom_schedule: 'تاريخ خارج المدة' });
  return items.map((it) => ({ due_date: it.due_date, period_start: null as any, period_end: null as any, amount_halalas: it.amount_halalas }));
}

const chargeInsert = (c: AppContext, contractId: string, seq: number, it: ScheduleItem, description?: string) =>
  c.env.DB.prepare(
    `INSERT INTO charges (id, contract_id, seq, charge_type, description, due_date, period_start, period_end, amount_halalas) VALUES (?, ?, ?, 'rent', ?, ?, ?, ?, ?)`,
  ).bind(uuid(), contractId, seq, description ?? null, it.due_date, it.period_start ?? null, it.period_end ?? null, it.amount_halalas);

const eventStmt = (c: AppContext, contractId: string, event: string, summary: string, before?: unknown, after?: unknown) => {
  const u = c.get('user');
  return c.env.DB.prepare(
    'INSERT INTO contract_events (id, contract_id, event, user_id, username, summary, snapshot_before, snapshot_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(uuid(), contractId, event, u.id, u.full_name, summary, before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after));
};

const CONTRACT_COLS = ['contract_type', 'start_date', 'end_date', 'annual_rent_halalas', 'payment_frequency', 'deposit_halalas', 'grace_days', 'business_activity', 'payment_method_note', 'terms', 'ejar_number', 'ejar_status', 'ejar_documented_at', 'notes'] as const;

/** ينشئ جمل إنشاء عقد كامل (رقم تسلسلي + العقد + الاستحقاقات + الأثر) لتُنفذ ذرياً. */
async function createContractStatements(c: AppContext, input: Terms & { unit_id: string; tenant_id: string; previous_contract_id?: string | null }) {
  const db = c.env.DB;
  const [unit, tenant] = await db.batch([
    db.prepare('SELECT id, property_id, unit_type, unit_number, status, is_archived FROM units WHERE id = ?').bind(input.unit_id),
    db.prepare('SELECT id, name, is_archived FROM tenants WHERE id = ?').bind(input.tenant_id),
  ]);
  const u = unit.results[0] as any;
  const t = tenant.results[0] as any;
  if (!u) throw notFound('الوحدة');
  if (!t) throw notFound('المستأجر');
  if (u.is_archived) throw badRequest('الوحدة مؤرشفة');
  if (u.status === 'unavailable') throw badRequest('الوحدة مصنفة «غير قابلة للتأجير»');
  if (t.is_archived) throw badRequest('المستأجر مؤرشف');
  const contract_type = u.unit_type === 'shop' ? 'commercial' : 'residential';
  if (contract_type === 'residential') input.business_activity = null;
  const schedule = buildSchedule(input);
  const id = uuid();
  const user = c.get('user');
  const values: Record<string, unknown> = { ...input, contract_type, ejar_documented_at: input.ejar_documented_at ?? null };
  const stmts = [
    bumpSequence(db, 'contract'),
    db.prepare(
      `INSERT INTO contracts (id, contract_number, property_id, unit_id, tenant_id, previous_contract_id, ${CONTRACT_COLS.join(', ')}, created_by, updated_by)
       VALUES (?, ${SEQ_VALUE('contract')}, ?, ?, ?, ?, ${CONTRACT_COLS.map(() => '?').join(', ')}, ?, ?)`,
    ).bind(id, u.property_id, u.id, t.id, input.previous_contract_id ?? null, ...CONTRACT_COLS.map((k) => values[k] ?? null), user.id, user.id),
    ...schedule.map((it, i) => chargeInsert(c, id, i + 1, it)),
    eventStmt(c, id, 'create', `إنشاء العقد على الوحدة ${u.unit_number} للمستأجر ${t.name}`, undefined, { ...values, schedule }),
    auditStmt(c, { action: 'create', entity: 'contract', entityId: id, summary: `إنشاء عقد للوحدة ${u.unit_number} – ${t.name}`, after: { ...values, installments: schedule.length } }),
  ];
  return { id, stmts, schedule, unit: u, tenant: t };
}

function contractDbError(e: unknown) {
  const msg = String(e);
  if (msg.includes('UNIQUE') && msg.includes('ejar_number')) return conflict('رقم عقد إيجار مسجل لعقد آخر');
  if (msg.includes('UNIQUE') && msg.includes('charges')) return conflict('تعارض في أرقام الاستحقاقات (تم تعديل العقد بالتوازي)، أعد المحاولة');
  return mapDbError(e) ?? e;
}

async function loadContract(c: AppContext, id: string) {
  const k = await c.env.DB.prepare('SELECT * FROM contracts WHERE id = ?').bind(id).first<any>();
  if (!k) throw notFound('العقد');
  return k;
}

// ---------------------------------------------------------------- القراءة
contracts.get('/', requirePerm('contracts.view'), async (c) => {
  const q = c.req.query();
  const today = todayRiyadh();
  const where = ['1=1'];
  const args: unknown[] = [today];
  if (q.unit_id) { where.push('k.unit_id = ?'); args.push(q.unit_id); }
  if (q.tenant_id) { where.push('k.tenant_id = ?'); args.push(q.tenant_id); }
  if (q.type === 'residential' || q.type === 'commercial') { where.push('k.contract_type = ?'); args.push(q.type); }
  if (q.q) { where.push('(k.contract_number LIKE ? OR k.ejar_number LIKE ? OR t.name LIKE ? OR t.company_name LIKE ? OR u.unit_number LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s, s, s); }
  const { results } = await c.env.DB.prepare(
    `SELECT k.id, k.contract_number, k.ejar_number, k.ejar_status, k.contract_type, k.start_date, k.end_date, k.status, k.annual_rent_halalas, k.payment_frequency,
       k.unit_id, u.unit_number, u.unit_type, k.tenant_id, COALESCE(t.company_name, t.name) AS tenant_name,
       COALESCE(SUM(CASE WHEN ch.status = 'open' THEN ch.amount_halalas END), 0) AS total_halalas,
       COALESCE(SUM(CASE WHEN ch.status = 'open' THEN ch.paid_halalas END), 0) AS paid_halalas,
       COALESCE(SUM(CASE WHEN ch.status = 'open' AND date(ch.due_date, '+' || k.grace_days || ' days') < ?1 THEN ch.amount_halalas - ch.paid_halalas END), 0) AS overdue_halalas
     FROM contracts k JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id LEFT JOIN v_charges ch ON ch.contract_id = k.id
     WHERE ${where.join(' AND ')} GROUP BY k.id ORDER BY k.start_date DESC LIMIT 2000`,
  ).bind(...args).all();
  let list = (results as any[]).map((k) => ({ ...k, state: contractStateOf(k, today) }));
  if (q.state) list = list.filter((k) => k.state === q.state);
  return c.json({ contracts: list, today });
});

contracts.get('/:id', requirePerm('contracts.view'), async (c) => {
  const id = c.req.param('id');
  const today = todayRiyadh();
  const db = c.env.DB;
  const [k, ch, rc, ev, files, chain] = await db.batch([
    db.prepare(
      `SELECT k.*, u.unit_number, u.unit_type, u.floor_id, f.name AS floor_name, p.name AS property_name, t.name AS tenant_name, t.mobile AS tenant_mobile,
         t.id_type AS tenant_id_type, t.id_number AS tenant_id_number, t.company_name AS tenant_company, t.cr_number AS tenant_cr
       FROM contracts k JOIN units u ON u.id = k.unit_id JOIN floors f ON f.id = u.floor_id JOIN properties p ON p.id = k.property_id JOIN tenants t ON t.id = k.tenant_id WHERE k.id = ?`,
    ).bind(id),
    db.prepare('SELECT * FROM v_charges WHERE contract_id = ? ORDER BY due_date, seq').bind(id),
    db.prepare(
      `SELECT r.id, r.receipt_number, r.paid_on, r.amount_halalas, r.method, r.reference, r.voided_at, r.void_reason, r.created_by_name,
         (SELECT group_concat(ch.seq, ',') FROM receipt_allocations a JOIN charges ch ON ch.id = a.charge_id WHERE a.receipt_id = r.id) AS charge_seqs
       FROM receipts r WHERE r.contract_id = ? ORDER BY r.paid_on DESC, r.receipt_number DESC`,
    ).bind(id),
    db.prepare('SELECT * FROM contract_events WHERE contract_id = ? ORDER BY at DESC').bind(id),
    db.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'contract' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at DESC`).bind(id),
    db.prepare('SELECT id, contract_number, start_date, end_date, status, previous_contract_id FROM contracts WHERE previous_contract_id = ?1 OR id = (SELECT previous_contract_id FROM contracts WHERE id = ?1)').bind(id),
  ]);
  const contract = k.results[0] as any;
  if (!contract) throw notFound('العقد');
  const charges = (ch.results as any[]).map((x) => ({ ...x, outstanding_halalas: x.status === 'open' ? x.amount_halalas - x.paid_halalas : 0, state: chargeStateOf(x, contract.grace_days, today, addDays) }));
  const open = charges.filter((x) => x.status === 'open');
  const sum = (f: (x: any) => number) => open.reduce((s, x) => s + f(x), 0);
  return c.json({
    contract: { ...contract, state: contractStateOf(contract, today) },
    charges,
    receipts: rc.results,
    events: ev.results,
    files: files.results,
    previous: (chain.results as any[]).find((x) => x.id === contract.previous_contract_id) ?? null,
    renewals: (chain.results as any[]).filter((x) => x.previous_contract_id === id),
    totals: {
      contract_value_halalas: sum((x) => x.amount_halalas),
      paid_halalas: sum((x) => x.paid_halalas),
      remaining_halalas: sum((x) => x.amount_halalas - x.paid_halalas),
      due_halalas: sum((x) => (x.due_date <= today ? x.amount_halalas - x.paid_halalas : 0)),
      overdue_halalas: charges.filter((x) => x.state === 'overdue').reduce((s, x) => s + x.outstanding_halalas, 0),
      deposit_halalas: contract.deposit_halalas,
    },
    today,
  });
});

/** معاينة جدول الاستحقاقات قبل الحفظ (دون أي كتابة). */
contracts.post('/preview-schedule', requirePerm('contracts.view'), async (c) => {
  const body = await parseBody(c, termsSchema.pick({ start_date: true, end_date: true, annual_rent_halalas: true, payment_frequency: true, custom_schedule: true }));
  const schedule = buildSchedule(body);
  return c.json({ schedule, total_halalas: schedule.reduce((s, x) => s + x.amount_halalas, 0) });
});

// ---------------------------------------------------------------- الإنشاء
contracts.post('/', requirePerm('contracts.create'), async (c) => {
  const body = await parseBody(c, termsSchema.extend({ unit_id: z.string().min(1, 'الوحدة مطلوبة'), tenant_id: z.string().min(1, 'المستأجر مطلوب') }));
  const { id, stmts } = await createContractStatements(c, body);
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    throw contractDbError(e);
  }
  const k = await c.env.DB.prepare('SELECT contract_number FROM contracts WHERE id = ?').bind(id).first<any>();
  return c.json({ id, contract_number: k.contract_number }, 201);
});

// ---------------------------------------------------------------- تعديل البيانات غير المالية
contracts.put('/:id', requirePerm('contracts.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({
    grace_days: z.number().int().min(0).max(365),
    business_activity: optText(200), payment_method_note: optText(200), terms: optText(10000),
    ejar_number: optText(40), ejar_status: z.enum(['not_registered', 'pending', 'documented', 'cancelled']), ejar_documented_at: optDate(),
    notes: optText(3000), version: z.number().int(),
  }));
  const k = await loadContract(c, id);
  const fields = ['grace_days', 'business_activity', 'payment_method_note', 'terms', 'ejar_number', 'ejar_status', 'ejar_documented_at', 'notes'] as const;
  const after: Record<string, unknown> = Object.fromEntries(fields.map((f) => [f, (body as any)[f] ?? null]));
  if (k.contract_type === 'residential') after.business_activity = null;
  const before = Object.fromEntries(fields.map((f) => [f, k[f]]));
  const changed = fields.filter((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null));
  if (!changed.length) return c.json({ ok: true, unchanged: true });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE contracts SET ${fields.map((f) => `${f} = ?`).join(', ')}, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?`)
        .bind(...fields.map((f) => after[f]), nowIso(), c.get('user').id, id, body.version),
      guardChanged(c.env.DB),
      eventStmt(c, id, 'update', 'تعديل بيانات العقد', Object.fromEntries(changed.map((f) => [f, before[f]])), Object.fromEntries(changed.map((f) => [f, after[f]]))),
      auditStmt(c, { action: 'update', entity: 'contract', entityId: id, summary: `تعديل بيانات العقد ${k.contract_number}`, before: Object.fromEntries(changed.map((f) => [f, before[f]])), after: Object.fromEntries(changed.map((f) => [f, after[f]])) }),
    ]);
  } catch (e) {
    throw contractDbError(e);
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- التجديد
contracts.post('/:id/renew', requirePerm('contracts.create'), async (c) => {
  const id = c.req.param('id');
  const old = await loadContract(c, id);
  if (old.status === 'terminated') throw badRequest('لا يمكن تجديد عقد مفسوخ');
  const existing = await c.env.DB.prepare('SELECT contract_number FROM contracts WHERE previous_contract_id = ? AND status = ?').bind(id, 'active').first<any>();
  if (existing) throw conflict(`تم تجديد هذا العقد مسبقاً بالعقد ${existing.contract_number}`);
  const raw = await c.req.json().catch(() => ({}));
  const merged = { ...raw, start_date: raw.start_date || addDays(old.end_date, 1) };
  const r = termsSchema.extend({ tenant_id: z.string().optional() }).safeParse(merged);
  if (!r.success) throw badRequest('البيانات المدخلة غير صحيحة', Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message])));
  const { id: newId, stmts } = await createContractStatements(c, { ...r.data, unit_id: old.unit_id, tenant_id: r.data.tenant_id || old.tenant_id, previous_contract_id: id });
  stmts.push(eventStmt(c, id, 'renew', 'تجديد العقد بعقد جديد', undefined, { new_contract_id: newId, start_date: r.data.start_date, end_date: r.data.end_date, annual_rent_halalas: r.data.annual_rent_halalas }));
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    throw contractDbError(e);
  }
  const k = await c.env.DB.prepare('SELECT contract_number FROM contracts WHERE id = ?').bind(newId).first<any>();
  return c.json({ id: newId, contract_number: k.contract_number }, 201);
});

// ---------------------------------------------------------------- التمديد
contracts.post('/:id/extend', requirePerm('contracts.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ new_end_date: date('تاريخ النهاية الجديد'), payment_frequency: frequency.exclude(['custom']).optional(), version: z.number().int() }));
  const k = await loadContract(c, id);
  if (k.status !== 'active') throw badRequest('يمكن تمديد العقود السارية فقط');
  if (body.new_end_date <= k.end_date) throw badRequest('تاريخ النهاية الجديد يجب أن يكون بعد النهاية الحالية', { new_end_date: 'بعد النهاية الحالية' });
  const freq = body.payment_frequency ?? (k.payment_frequency === 'custom' ? 'monthly' : k.payment_frequency);
  const extra = generateSchedule(addDays(k.end_date, 1), body.new_end_date, k.annual_rent_halalas, freq);
  const maxSeq = (await c.env.DB.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM charges WHERE contract_id = ?').bind(id).first<{ m: number }>())!.m;
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE contracts SET end_date = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?').bind(body.new_end_date, nowIso(), c.get('user').id, id, body.version),
      guardChanged(c.env.DB),
      ...extra.map((it, i) => chargeInsert(c, id, maxSeq + i + 1, it, 'فترة التمديد')),
      eventStmt(c, id, 'extend', `تمديد العقد حتى ${body.new_end_date}`, { end_date: k.end_date }, { end_date: body.new_end_date, added_installments: extra }),
      auditStmt(c, { action: 'extend', entity: 'contract', entityId: id, summary: `تمديد العقد ${k.contract_number} حتى ${body.new_end_date}`, before: { end_date: k.end_date }, after: { end_date: body.new_end_date, added_installments: extra.length } }),
    ]);
  } catch (e) {
    throw contractDbError(e);
  }
  return c.json({ ok: true, added: extra.length });
});

// ---------------------------------------------------------------- تعديل القيمة الإيجارية
/** يعيد احتساب الدفعات غير المدفوعة ابتداءً من دفعة محددة بالقيمة الجديدة (يُلغى القديم ويُنشأ بديل – لا تكرار). */
contracts.post('/:id/rent-change', requirePerm('contracts.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({
    from_seq: z.number().int().positive('اختر الدفعة التي يبدأ منها التعديل'),
    new_annual_rent_halalas: z.number().int().positive('القيمة الجديدة يجب أن تكون أكبر من صفر'),
    reason: reqText(500), version: z.number().int(),
  }));
  const k = await loadContract(c, id);
  if (k.status !== 'active') throw badRequest('يمكن تعديل قيمة العقود السارية فقط');
  if (body.new_annual_rent_halalas === k.annual_rent_halalas) throw badRequest('القيمة الجديدة مطابقة للحالية');
  const { results } = await c.env.DB.prepare("SELECT * FROM v_charges WHERE contract_id = ? AND status = 'open' AND charge_type = 'rent' AND seq >= ? ORDER BY seq").bind(id, body.from_seq).all<any>();
  if (!results.length) throw badRequest('لا توجد دفعات مفتوحة من هذه الدفعة فصاعداً');
  if (results.some((x) => x.paid_halalas > 0)) throw conflict('توجد دفعات مدفوعة كلياً أو جزئياً ضمن النطاق؛ اختر دفعة لاحقة لم يُدفع منها شيء');
  const maxSeq = (await c.env.DB.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM charges WHERE contract_id = ?').bind(id).first<{ m: number }>())!.m;
  const replaced = results.map((x, i) => ({
    seq: maxSeq + i + 1,
    item: { due_date: x.due_date, period_start: x.period_start, period_end: x.period_end, amount_halalas: Math.round((x.amount_halalas * body.new_annual_rent_halalas) / k.annual_rent_halalas) },
  }));
  const now = nowIso();
  const uid = c.get('user').id;
  const reason = `تعديل القيمة الإيجارية: ${body.reason}`;
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE contracts SET annual_rent_halalas = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?').bind(body.new_annual_rent_halalas, now, uid, id, body.version),
      guardChanged(c.env.DB),
      c.env.DB.prepare(
        `UPDATE charges SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?
         WHERE contract_id = ? AND status = 'open' AND charge_type = 'rent' AND seq >= ?
           AND NOT EXISTS (SELECT 1 FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.charge_id = charges.id AND r.voided_at IS NULL)`,
      ).bind(now, uid, reason, id, body.from_seq),
      // يجب أن يُلغى بالضبط العدد المتوقع، وإلا تُلغى العملية (دفعة سُددت في اللحظة نفسها مثلاً)
      integrityGuard(c.env.DB, 'changes() <> ?', results.length),
      ...replaced.map((r) => chargeInsert(c, id, r.seq, r.item, 'بعد تعديل القيمة')),
      eventStmt(c, id, 'rent_change', reason, { annual_rent_halalas: k.annual_rent_halalas, installments: results.map((x) => ({ seq: x.seq, due_date: x.due_date, amount_halalas: x.amount_halalas })) },
        { annual_rent_halalas: body.new_annual_rent_halalas, installments: replaced.map((r) => ({ seq: r.seq, ...r.item })) }),
      auditStmt(c, { action: 'rent_change', entity: 'contract', entityId: id, summary: `تعديل قيمة العقد ${k.contract_number}`, before: { annual_rent_halalas: k.annual_rent_halalas }, after: { annual_rent_halalas: body.new_annual_rent_halalas, reason: body.reason } }),
    ]);
  } catch (e) {
    throw contractDbError(e);
  }
  return c.json({ ok: true, replaced: replaced.length });
});

// ---------------------------------------------------------------- إنهاء / فسخ العقد
contracts.post('/:id/close', requirePerm('contracts.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ close_date: date('تاريخ الإنهاء'), reason: reqText(500), version: z.number().int() }));
  const k = await loadContract(c, id);
  if (k.status !== 'active') throw badRequest('العقد مغلق مسبقاً');
  if (body.close_date < k.start_date) throw badRequest('تاريخ الإنهاء قبل بداية العقد');
  const early = body.close_date < k.end_date;
  // الفسخ المبكر يلغي استحقاقات مستقبلية، لذلك يتطلب صلاحية الاعتماد
  if (early && !can(c, 'contracts.approve')) throw forbidden();
  const status = early ? 'terminated' : 'ended';
  const now = nowIso();
  const uid = c.get('user').id;
  const toCancel = early
    ? ((await c.env.DB.prepare("SELECT id, seq, due_date, amount_halalas, paid_halalas FROM v_charges WHERE contract_id = ? AND status = 'open' AND due_date > ?").bind(id, body.close_date).all<any>()).results)
    : [];
  const cancellable = toCancel.filter((x) => x.paid_halalas === 0);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE contracts SET status = ?, closed_at = ?, close_reason = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?').bind(status, body.close_date, body.reason, now, uid, id, body.version),
      guardChanged(c.env.DB),
      ...(early ? [c.env.DB.prepare(
        `UPDATE charges SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?
         WHERE contract_id = ? AND status = 'open' AND due_date > ?
           AND NOT EXISTS (SELECT 1 FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.charge_id = charges.id AND r.voided_at IS NULL)`,
      ).bind(now, uid, `فسخ العقد: ${body.reason}`, id, body.close_date)] : []),
      eventStmt(c, id, 'close', early ? `فسخ العقد بتاريخ ${body.close_date}: ${body.reason}` : `إنهاء العقد بتاريخ ${body.close_date}`, { status: k.status, end_date: k.end_date },
        { status, closed_at: body.close_date, reason: body.reason, cancelled_installments: cancellable.map((x) => x.seq) }),
      auditStmt(c, { action: early ? 'terminate' : 'end', entity: 'contract', entityId: id, summary: `${early ? 'فسخ' : 'إنهاء'} العقد ${k.contract_number}`, before: { status: k.status }, after: { status, closed_at: body.close_date, reason: body.reason, cancelled_installments: cancellable.length } }),
    ]);
  } catch (e) {
    throw contractDbError(e);
  }
  return c.json({ ok: true, status, cancelled: cancellable.length, kept_partially_paid: toCancel.length - cancellable.length });
});

// ---------------------------------------------------------------- الإخلاء وتسليم الوحدة
contracts.post('/:id/move-out', requirePerm('contracts.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ move_out_date: date('تاريخ الإخلاء'), handover_date: optDate(), handover_notes: optText(3000), version: z.number().int() }));
  const k = await loadContract(c, id);
  if (k.status === 'active') throw badRequest('أنهِ العقد أولاً ثم سجّل الإخلاء');
  if (body.handover_date && body.handover_date < body.move_out_date) throw badRequest('تاريخ التسليم لا يسبق تاريخ الإخلاء');
  const after = { move_out_date: body.move_out_date, handover_date: body.handover_date ?? null, handover_notes: body.handover_notes ?? null };
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE contracts SET move_out_date = ?, handover_date = ?, handover_notes = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?')
      .bind(after.move_out_date, after.handover_date, after.handover_notes, nowIso(), c.get('user').id, id, body.version),
    guardChanged(c.env.DB),
    eventStmt(c, id, after.handover_date ? 'handover' : 'move_out', after.handover_date ? 'تسجيل الإخلاء وتسليم الوحدة' : 'تسجيل الإخلاء',
      { move_out_date: k.move_out_date, handover_date: k.handover_date, handover_notes: k.handover_notes }, after),
    auditStmt(c, { action: 'move_out', entity: 'contract', entityId: id, summary: `تسجيل إخلاء العقد ${k.contract_number}`, after }),
  ]).catch((e) => { throw contractDbError(e); });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- إلغاء استحقاق بموافقة مخولة
export const charges = new Hono<AppEnv>();

charges.post('/:id/cancel', requirePerm('collections.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ reason: reqText(500) }));
  const ch = await c.env.DB.prepare('SELECT v.*, k.contract_number FROM v_charges v JOIN contracts k ON k.id = v.contract_id WHERE v.id = ?').bind(id).first<any>();
  if (!ch) throw notFound('الاستحقاق');
  if (ch.status !== 'open') throw badRequest('الاستحقاق ملغي مسبقاً');
  if (ch.paid_halalas > 0) throw conflict('لا يمكن إلغاء استحقاق عليه دفعات؛ ألغِ السندات أولاً');
  const now = nowIso();
  const u = c.get('user');
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE charges SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ? AND status = 'open'
       AND NOT EXISTS (SELECT 1 FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.charge_id = charges.id AND r.voided_at IS NULL)`,
    ).bind(now, u.id, body.reason, id),
    guardChanged(c.env.DB),
    eventStmt(c, ch.contract_id, 'cancel_charge', `إلغاء الدفعة رقم ${ch.seq}: ${body.reason}`, { seq: ch.seq, amount_halalas: ch.amount_halalas, due_date: ch.due_date }, { status: 'cancelled' }),
    auditStmt(c, { action: 'cancel_charge', entity: 'contract', entityId: ch.contract_id, summary: `إلغاء الدفعة ${ch.seq} من العقد ${ch.contract_number}`, before: { amount_halalas: ch.amount_halalas }, after: { reason: body.reason } }),
  ]).catch((e) => { throw contractDbError(e); });
  return c.json({ ok: true });
});

/** قائمة الاستحقاقات لمركز التحصيل (مستحق/متأخر/جزئي/قادم/مدفوع). */
charges.get('/', requirePerm('collections.view'), async (c) => {
  const q = c.req.query();
  const today = todayRiyadh();
  const where = ["k.status <> 'x'"];
  const args: unknown[] = [];
  if (q.from) { where.push('v.due_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('v.due_date <= ?'); args.push(q.to); }
  if (q.tenant_id) { where.push('k.tenant_id = ?'); args.push(q.tenant_id); }
  if (q.type === 'apartment' || q.type === 'shop') { where.push('u.unit_type = ?'); args.push(q.type); }
  const { results } = await c.env.DB.prepare(
    `SELECT v.*, k.contract_number, k.grace_days, k.tenant_id, COALESCE(t.company_name, t.name) AS tenant_name, t.mobile AS tenant_mobile, u.unit_number, u.unit_type
     FROM v_charges v JOIN contracts k ON k.id = v.contract_id JOIN tenants t ON t.id = k.tenant_id JOIN units u ON u.id = k.unit_id
     WHERE ${where.join(' AND ')} ORDER BY v.due_date, u.unit_number LIMIT 5000`,
  ).bind(...args).all<any>();
  let list = results.map((x) => ({ ...x, outstanding_halalas: x.status === 'open' ? x.amount_halalas - x.paid_halalas : 0, state: chargeStateOf(x, x.grace_days, today, addDays) }));
  if (q.state === 'unpaid') list = list.filter((x) => ['due', 'partial', 'overdue'].includes(x.state));
  else if (q.state) list = list.filter((x) => x.state === q.state);
  return c.json({ charges: list, today });
});

// ---------------------------------------------------------------- الرصيد السابق للمستأجر (رصيد افتتاحي)
// دفعة واحدة على العقد بتاريخ الرصيد؛ تُرحّل: مدين ذمم المستأجرين / دائن الأرصدة الافتتاحية (3101) – ليست إيراداً.
// التعديل = إلغاء القديم وإنشاء البديل في معاملة واحدة؛ والحذف = إلغاء مع السبب. كلاهما مسموح ما لم يُسدد منه شيء.
const openingSchema = z.object({
  amount_halalas: z.number({ error: 'المبلغ مطلوب' }).int().positive('المبلغ يجب أن يكون أكبر من صفر').max(100_000_000_00),
  as_of: z.string({ error: 'تاريخ الرصيد مطلوب' }).refine(isValidDate, 'تاريخ غير صحيح'),
  description: reqText(300),
});

async function loadOpening(c: AppContext, contractId: string, chargeId: string) {
  const ch = await c.env.DB.prepare('SELECT v.*, k.contract_number FROM v_charges v JOIN contracts k ON k.id = v.contract_id WHERE v.id = ? AND v.contract_id = ? AND v.is_opening = 1').bind(chargeId, contractId).first<any>();
  if (!ch) throw notFound('الرصيد السابق');
  if (ch.status !== 'open') throw badRequest('هذا الرصيد ملغي مسبقاً');
  if (ch.paid_halalas > 0) throw conflict('لا يمكن تعديل أو حذف رصيد سابق سُدد منه مبلغ؛ ألغِ سندات القبض المرتبطة أولاً');
  return ch;
}

const openingInsert = (c: AppContext, id: string, contractId: string, body: z.infer<typeof openingSchema>) =>
  c.env.DB.prepare(
    `INSERT INTO charges (id, contract_id, seq, charge_type, description, due_date, amount_halalas, is_opening)
     VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM charges WHERE contract_id = ?), 'other', ?, ?, ?, 1)`,
  ).bind(id, contractId, contractId, body.description, body.as_of, body.amount_halalas);

const openingDbError = (e: unknown) => (String(e).includes('uq_charges_opening') || (String(e).includes('UNIQUE') && String(e).includes('is_opening'))
  ? conflict('يوجد رصيد سابق مسجل لهذا العقد؛ عدّله بدلاً من إضافة رصيد جديد') : contractDbError(e));

contracts.post('/:id/opening-balance', requirePerm('collections.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, openingSchema);
  if (body.as_of > todayRiyadh()) throw badRequest('تاريخ الرصيد السابق لا يكون في المستقبل', { as_of: 'تاريخ مستقبلي' });
  const k = await loadContract(c, id);
  const exists = await c.env.DB.prepare("SELECT 1 FROM charges WHERE contract_id = ? AND is_opening = 1 AND status = 'open'").bind(id).first();
  if (exists) throw conflict('يوجد رصيد سابق مسجل لهذا العقد؛ عدّله بدلاً من إضافة رصيد جديد');
  const cid = uuid();
  await c.env.DB.batch([
    openingInsert(c, cid, id, body),
    eventStmt(c, id, 'update', `تسجيل رصيد سابق على المستأجر: ${body.description}`, undefined, body),
    auditStmt(c, { action: 'create', entity: 'opening_balance', entityId: id, summary: `رصيد سابق على العقد ${k.contract_number}`, after: body }),
  ]).catch((e) => { throw openingDbError(e); });
  await syncLedger(c.env).catch((e) => console.error('ledger sync', String(e)));
  return c.json({ id: cid }, 201);
});

contracts.put('/:id/opening-balance/:chargeId', requirePerm('collections.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, openingSchema.extend({ reason: reqText(300) }));
  if (body.as_of > todayRiyadh()) throw badRequest('تاريخ الرصيد السابق لا يكون في المستقبل', { as_of: 'تاريخ مستقبلي' });
  const old = await loadOpening(c, id, c.req.param('chargeId'));
  const u = c.get('user');
  const cid = uuid();
  const before = { amount_halalas: old.amount_halalas, as_of: old.due_date, description: old.description };
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE charges SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ? AND status = 'open'
       AND NOT EXISTS (SELECT 1 FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.charge_id = charges.id AND r.voided_at IS NULL)`,
    ).bind(nowIso(), u.id, `تعديل الرصيد السابق: ${body.reason}`, old.id),
    guardChanged(c.env.DB),
    openingInsert(c, cid, id, body),
    eventStmt(c, id, 'update', `تعديل الرصيد السابق: ${body.reason}`, before, body),
    auditStmt(c, { action: 'update', entity: 'opening_balance', entityId: id, summary: `تعديل الرصيد السابق على العقد ${old.contract_number}`, before, after: body }),
  ]).catch((e) => { throw openingDbError(e); });
  await syncLedger(c.env).catch((e) => console.error('ledger sync', String(e)));
  return c.json({ id: cid });
});

contracts.delete('/:id/opening-balance/:chargeId', requirePerm('collections.approve'), async (c) => {
  const id = c.req.param('id');
  const reason = (c.req.query('reason') ?? '').trim();
  if (reason.length < 3) throw badRequest('سبب الحذف مطلوب');
  const old = await loadOpening(c, id, c.req.param('chargeId'));
  const u = c.get('user');
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE charges SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ? AND status = 'open'
       AND NOT EXISTS (SELECT 1 FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.charge_id = charges.id AND r.voided_at IS NULL)`,
    ).bind(nowIso(), u.id, `حذف الرصيد السابق: ${reason.slice(0, 300)}`, old.id),
    guardChanged(c.env.DB),
    eventStmt(c, id, 'cancel_charge', `حذف الرصيد السابق: ${reason.slice(0, 300)}`, { amount_halalas: old.amount_halalas, as_of: old.due_date, description: old.description }, { status: 'cancelled' }),
    auditStmt(c, { action: 'delete', entity: 'opening_balance', entityId: id, summary: `حذف الرصيد السابق على العقد ${old.contract_number}`, before: { amount_halalas: old.amount_halalas, as_of: old.due_date, description: old.description }, after: { reason } }),
  ]).catch((e) => { throw contractDbError(e); });
  await syncLedger(c.env).catch((e) => console.error('ledger sync', String(e)));
  return c.json({ ok: true });
});
