// الموردون، المصروفات وسندات الصرف، وتأمينات العقود.
// كل عملية مالية ذرية ومرقمة تسلسلياً، ولا تُعدّل بعد حفظها؛ التصحيح بالإلغاء فقط.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../types';
import { can, requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, conflict, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, getSetting, bumpSequence, guardChanged, integrityGuard, nowIso, SEQ_VALUE } from '../lib/db';
import { syncLedger } from '../lib/ledger';
import { isValidDate, todayRiyadh } from '../../shared/dates';
import { amountInWords } from '../../shared/tafqit';
import { mergeAlertSettings } from '../../shared/alerts';
import { formatSAR } from '../../shared/money';

const METHODS = ['cash', 'bank_transfer', 'deposit', 'card', 'other'] as const;
const BANK_METHODS = ['bank_transfer', 'deposit', 'card'];
const pastDate = (label: string) => z.string().refine(isValidDate, `${label}: تاريخ غير صحيح`).refine((d) => d <= todayRiyadh(), `${label}: لا يمكن أن يكون تاريخاً مستقبلياً`);
const amount = z.number({ error: 'المبلغ مطلوب' }).int().positive('المبلغ يجب أن يكون أكبر من صفر').max(100_000_000_00);

/** يتحقق من الحساب النقدي وتوافقه مع طريقة الدفع. */
async function cashAccount(db: D1Database, id: string, method: string, reference?: string | null) {
  if (BANK_METHODS.includes(method) && !reference) throw badRequest('رقم المرجع البنكي مطلوب لهذه الطريقة', { reference: 'مطلوب' });
  const a = await db.prepare('SELECT * FROM cash_accounts WHERE id = ?').bind(id).first<any>();
  if (!a || !a.is_active) throw badRequest('الصندوق أو الحساب البنكي غير موجود أو موقوف');
  if (BANK_METHODS.includes(method) && a.kind !== 'bank') throw badRequest('التحويل/الإيداع/الشبكة يجب أن يكون على حساب بنكي');
  if (method === 'cash' && a.kind !== 'cash') throw badRequest('الدفع النقدي يجب أن يكون من صندوق نقدي');
  return a;
}
/** يرحّل فوراً بعد العملية (الترحيل متكرر الأمان؛ فشله لا يلغي العملية وسيُعاد لاحقاً). */
const postNow = (c: AppContext) => syncLedger(c.env).catch((e) => console.error('ledger sync', String(e)));

// ===========================================================================
// الموردون
// ===========================================================================
export const vendors = new Hono<AppEnv>();

const vendorSchema = z.object({
  name: reqText(150),
  vendor_type: z.enum(['company', 'individual']).default('company'),
  service: optText(150),
  cr_number: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().regex(/^\d{10}$/, 'السجل التجاري 10 أرقام').nullable().optional()),
  vat_number: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().regex(/^3\d{13}3$/, 'الرقم الضريبي 15 رقماً يبدأ وينتهي بـ 3').nullable().optional()),
  mobile: z.preprocess((v) => (typeof v === 'string' ? v.replace(/[\s-]/g, '') || null : v), z.string().regex(/^(05\d{8}|\+9665\d{8}|9665\d{8}|0\d{8,9})$/, 'رقم الجوال غير صحيح').nullable().optional()),
  email: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().email('البريد غير صحيح').nullable().optional()),
  contact_person: optText(100),
  bank_name: optText(100),
  iban: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() || null : v), z.string().regex(/^SA\d{22}$/, 'الآيبان السعودي يبدأ بـ SA ويتكون من 24 خانة').nullable().optional()),
  notes: optText(1000),
});

vendors.get('/', requirePerm('vendors.view'), async (c) => {
  const q = c.req.query();
  const where = [q.archived === '1' ? 'v.is_archived = 1' : 'v.is_archived = 0'];
  const args: unknown[] = [];
  if (q.q) { where.push('(v.name LIKE ? OR v.service LIKE ? OR v.mobile LIKE ? OR v.cr_number LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s, s); }
  const { results } = await c.env.DB.prepare(
    `SELECT v.*, COALESCE(SUM(CASE WHEN e.voided_at IS NULL AND e.approval_status = 'approved' THEN e.amount_halalas END), 0) AS billed_halalas,
            COALESCE(SUM(CASE WHEN e.voided_at IS NULL THEN e.paid_halalas END), 0) AS paid_halalas, COUNT(e.id) AS expense_count
     FROM vendors v LEFT JOIN v_expenses e ON e.vendor_id = v.id WHERE ${where.join(' AND ')} GROUP BY v.id ORDER BY v.name`,
  ).bind(...args).all<any>();
  return c.json({ vendors: results.map((v) => ({ ...v, balance_halalas: v.billed_halalas - v.paid_halalas })) });
});

vendors.get('/:id', requirePerm('vendors.view'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const [v, files, ex, mr] = await db.batch([
    db.prepare('SELECT * FROM vendors WHERE id = ?').bind(id),
    db.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'vendor' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at`).bind(id),
    c.env.DB.prepare(`SELECT e.*, a.name AS account_name FROM v_expenses e JOIN accounts a ON a.id = e.account_id WHERE e.vendor_id = ? ORDER BY e.expense_date DESC, e.expense_number DESC`).bind(id),
    c.env.DB.prepare(`SELECT m.id, m.request_number, m.title, m.status, m.reported_on FROM maintenance_requests m WHERE m.vendor_id = ? ORDER BY m.reported_on DESC LIMIT 50`).bind(id),
  ]);
  const vendor = v.results[0] as any;
  if (!vendor) throw notFound('المورد');
  const live = (ex.results as any[]).filter((e) => !e.voided_at && e.approval_status === 'approved');
  const billed = live.reduce((s, e) => s + e.amount_halalas, 0), paid = live.reduce((s, e) => s + e.paid_halalas, 0);
  return c.json({ vendor: { ...vendor, billed_halalas: billed, paid_halalas: paid, balance_halalas: billed - paid }, expenses: ex.results, maintenance: mr.results, files: files.results });
});

vendors.post('/', requirePerm('vendors.create'), async (c) => {
  const body = await parseBody(c, vendorSchema);
  const id = uuid();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO vendors (id, name, vendor_type, service, cr_number, vat_number, mobile, email, contact_person, bank_name, iban, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, body.name, body.vendor_type, body.service ?? null, body.cr_number ?? null, body.vat_number ?? null, body.mobile ?? null, body.email ?? null, body.contact_person ?? null, body.bank_name ?? null, body.iban ?? null, body.notes ?? null),
      auditStmt(c, { action: 'create', entity: 'vendor', entityId: id, summary: `إضافة المورد ${body.name}`, after: body }),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw conflict('يوجد مورد مسجل بنفس رقم السجل التجاري');
    throw mapDbError(e) ?? e;
  }
  return c.json({ id }, 201);
});

vendors.put('/:id', requirePerm('vendors.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, vendorSchema.extend({ version: z.number().int(), is_archived: z.boolean().default(false) }));
  const before = await c.env.DB.prepare('SELECT * FROM vendors WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('المورد');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE vendors SET name = ?, vendor_type = ?, service = ?, cr_number = ?, vat_number = ?, mobile = ?, email = ?, contact_person = ?, bank_name = ?, iban = ?, notes = ?, is_archived = ?,
         version = version + 1, updated_at = ? WHERE id = ? AND version = ?`,
      ).bind(body.name, body.vendor_type, body.service ?? null, body.cr_number ?? null, body.vat_number ?? null, body.mobile ?? null, body.email ?? null, body.contact_person ?? null, body.bank_name ?? null, body.iban ?? null, body.notes ?? null, body.is_archived ? 1 : 0, nowIso(), id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'update', entity: 'vendor', entityId: id, summary: `تعديل المورد ${body.name}`, before, after: body }),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw conflict('يوجد مورد مسجل بنفس رقم السجل التجاري');
    throw mapDbError(e) ?? e;
  }
  return c.json({ ok: true });
});

vendors.delete('/:id', requirePerm('vendors.delete'), async (c) => {
  const id = c.req.param('id');
  const v = await c.env.DB.prepare(
    `SELECT v.*, (SELECT COUNT(*) FROM expenses WHERE vendor_id = v.id) + (SELECT COUNT(*) FROM maintenance_requests WHERE vendor_id = v.id) AS refs FROM vendors v WHERE v.id = ?`,
  ).bind(id).first<any>();
  if (!v) throw notFound('المورد');
  if (v.refs > 0) throw conflict('لا يمكن حذف مورد له مصروفات أو طلبات صيانة؛ يمكن أرشفته بدلاً من ذلك');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM vendors WHERE id = ? AND NOT EXISTS (SELECT 1 FROM expenses WHERE vendor_id = ?)').bind(id, id),
    guardChanged(c.env.DB),
    auditStmt(c, { action: 'delete', entity: 'vendor', entityId: id, summary: `حذف المورد ${v.name}`, before: v }),
  ]);
  return c.json({ ok: true });
});

// ===========================================================================
// المصروفات وسندات الصرف
// ===========================================================================
export const expenses = new Hono<AppEnv>();

const EXPENSE_SELECT = `
  SELECT e.*, a.code AS account_code, a.name AS account_name, v.name AS vendor_name, u.unit_number, m.request_number,
         e.amount_halalas - e.paid_halalas AS remaining_halalas
  FROM v_expenses e JOIN accounts a ON a.id = e.account_id
  LEFT JOIN vendors v ON v.id = e.vendor_id LEFT JOIN units u ON u.id = e.unit_id LEFT JOIN maintenance_requests m ON m.id = e.maintenance_id`;

expenses.get('/', requirePerm('expenses.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.from) { where.push('e.expense_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('e.expense_date <= ?'); args.push(q.to); }
  if (q.vendor_id) { where.push('e.vendor_id = ?'); args.push(q.vendor_id); }
  if (q.account_id) { where.push('e.account_id = ?'); args.push(q.account_id); }
  if (q.unit_id) { where.push('e.unit_id = ?'); args.push(q.unit_id); }
  if (q.maintenance_id) { where.push('e.maintenance_id = ?'); args.push(q.maintenance_id); }
  if (q.status === 'unpaid') where.push("e.voided_at IS NULL AND e.approval_status = 'approved' AND e.paid_halalas < e.amount_halalas");
  else if (q.status === 'paid') where.push('e.voided_at IS NULL AND e.paid_halalas = e.amount_halalas');
  else if (q.status === 'voided') where.push('e.voided_at IS NOT NULL');
  else if (q.status === 'pending') where.push("e.voided_at IS NULL AND e.approval_status = 'pending'");
  else if (q.status === 'rejected') where.push("e.approval_status = 'rejected'");
  else if (q.voided !== '1') where.push("e.voided_at IS NULL AND e.approval_status <> 'rejected'");
  if (q.q) { where.push('(e.expense_number LIKE ? OR e.description LIKE ? OR e.invoice_number LIKE ? OR v.name LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s, s); }
  const { results } = await c.env.DB.prepare(`${EXPENSE_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.expense_date DESC, e.expense_number DESC LIMIT 1000`).bind(...args).all<any>();
  const live = results.filter((e) => !e.voided_at && e.approval_status === 'approved');
  return c.json({
    expenses: results,
    totals: { amount_halalas: live.reduce((s, e) => s + e.amount_halalas, 0), paid_halalas: live.reduce((s, e) => s + e.paid_halalas, 0), vat_halalas: live.reduce((s, e) => s + e.vat_halalas, 0) },
  });
});

/** حسابات المصروفات المتاحة للاختيار. */
expenses.get('/accounts', requirePerm('expenses.view'), async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, code, name, system_key FROM accounts WHERE type = 'expense' AND is_group = 0 AND is_active = 1 ORDER BY code").all();
  return c.json({ accounts: results });
});

expenses.get('/:id', requirePerm('expenses.view'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const [e, files, p] = await db.batch([
    db.prepare(`${EXPENSE_SELECT} WHERE e.id = ?`).bind(id),
    db.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'expense' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at`).bind(id),
    c.env.DB.prepare(`SELECT p.*, ca.name AS cash_account_name FROM expense_payments p JOIN cash_accounts ca ON ca.id = p.cash_account_id WHERE p.expense_id = ? ORDER BY p.paid_on, p.payment_number`).bind(id),
  ]);
  const expense = e.results[0] as any;
  if (!expense) throw notFound('المصروف');
  return c.json({ expense, payments: p.results, files: files.results });
});

const paymentPart = z.object({
  paid_on: pastDate('تاريخ الدفع'),
  amount_halalas: amount,
  method: z.enum(METHODS),
  cash_account_id: z.string().min(1, 'اختر الصندوق أو الحساب البنكي'),
  reference: optText(100),
  notes: optText(500),
});

const expenseSchema = z.object({
  expense_date: pastDate('تاريخ المصروف'),
  account_id: z.string().min(1, 'اختر بند المصروف'),
  vendor_id: z.string().nullable().optional(),
  unit_id: z.string().nullable().optional(),
  maintenance_id: z.string().nullable().optional(),
  description: reqText(300),
  invoice_number: optText(60),
  amount_halalas: amount,
  vat_halalas: z.number().int().min(0).default(0),
  notes: optText(1000),
  /** إن وُجد: يُسجل سند صرف فوري بنفس المبلغ (مصروف مدفوع). */
  payment: paymentPart.omit({ amount_halalas: true }).nullable().optional(),
});

expenses.post('/', requirePerm('expenses.create'), async (c) => {
  const body = await parseBody(c, expenseSchema);
  if (body.vat_halalas >= body.amount_halalas) throw badRequest('ضريبة القيمة المضافة يجب أن تكون أقل من إجمالي المصروف');
  const db = c.env.DB;
  const acc = await db.prepare("SELECT * FROM accounts WHERE id = ? AND type = 'expense' AND is_group = 0 AND is_active = 1").bind(body.account_id).first<any>();
  if (!acc) throw badRequest('بند المصروف غير صحيح');
  if (!body.payment && !body.vendor_id) throw badRequest('المصروف غير المدفوع يجب أن يرتبط بمورد (ذمة دائنة)');
  if (body.vendor_id && !(await db.prepare('SELECT 1 FROM vendors WHERE id = ?').bind(body.vendor_id).first())) throw badRequest('المورد غير موجود');
  let propertyId: string | null = null;
  if (body.unit_id) {
    const u = await db.prepare('SELECT property_id FROM units WHERE id = ?').bind(body.unit_id).first<any>();
    if (!u) throw badRequest('الوحدة غير موجودة');
    propertyId = u.property_id;
  }
  if (body.maintenance_id) {
    const m = await db.prepare('SELECT unit_id, property_id, status FROM maintenance_requests WHERE id = ?').bind(body.maintenance_id).first<any>();
    if (!m) throw badRequest('طلب الصيانة غير موجود');
    if (m.status === 'cancelled') throw badRequest('طلب الصيانة ملغي');
    if (body.unit_id && m.unit_id && m.unit_id !== body.unit_id) throw badRequest('الوحدة لا تطابق وحدة طلب الصيانة');
    body.unit_id = body.unit_id ?? m.unit_id;
    propertyId = propertyId ?? m.property_id;
  }
  if (!propertyId) propertyId = (await db.prepare('SELECT id FROM properties ORDER BY created_at LIMIT 1').first<any>())?.id ?? null;
  if (body.payment) {
    if (body.payment.paid_on < body.expense_date) throw badRequest('تاريخ الدفع لا يسبق تاريخ المصروف');
    await cashAccount(db, body.payment.cash_account_id, body.payment.method, body.payment.reference);
  }
  // اعتماد المصروفات: ما تجاوز الحد المضبوط ينتظر الاعتماد إلا إذا سجّله من يملك صلاحية الاعتماد
  const { expense_approval_threshold_halalas: threshold } = mergeAlertSettings(await getSetting(db, 'alerts'));
  const needsApproval = threshold > 0 && body.amount_halalas > threshold && !can(c, 'expenses.approve');
  if (needsApproval && body.payment) throw badRequest(`المصروفات التي تتجاوز ${formatSAR(threshold)} تحتاج اعتماداً قبل الدفع؛ سجّله آجلاً ليُعتمد ثم يُدفع`, { payment: 'غير متاح قبل الاعتماد' });
  if (needsApproval && !body.vendor_id) throw badRequest('المصروف الذي ينتظر الاعتماد يجب أن يرتبط بمورد', { vendor_id: 'مطلوب' });
  const u = c.get('user');
  const id = uuid();
  const pid = uuid();
  const stmts: D1PreparedStatement[] = [
    bumpSequence(db, 'expense'),
    db.prepare(
      `INSERT INTO expenses (id, expense_number, expense_date, account_id, vendor_id, property_id, unit_id, maintenance_id, description, invoice_number, amount_halalas, vat_halalas, notes, created_by, created_by_name, approval_status, approved_by, approved_by_name, approved_at)
       VALUES (?, ${SEQ_VALUE('expense')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, body.expense_date, body.account_id, body.vendor_id ?? null, propertyId, body.unit_id ?? null, body.maintenance_id ?? null, body.description, body.invoice_number ?? null, body.amount_halalas, body.vat_halalas, body.notes ?? null, u.id, u.full_name,
      needsApproval ? 'pending' : 'approved', needsApproval ? null : u.id, needsApproval ? null : u.full_name, needsApproval ? null : nowIso()),
  ];
  if (body.payment) {
    stmts.push(
      bumpSequence(db, 'payment'),
      db.prepare(
        `INSERT INTO expense_payments (id, payment_number, expense_id, paid_on, amount_halalas, method, cash_account_id, reference, notes, created_by, created_by_name)
         VALUES (?, ${SEQ_VALUE('payment')}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(pid, id, body.payment.paid_on, body.amount_halalas, body.payment.method, body.payment.cash_account_id, body.payment.reference ?? null, body.payment.notes ?? null, u.id, u.full_name),
    );
  }
  stmts.push(auditStmt(c, { action: 'create', entity: 'expense', entityId: id, summary: `تسجيل مصروف: ${body.description}${body.payment ? ' (مدفوع)' : ''}${needsApproval ? ' – بانتظار الاعتماد' : ''}`, after: body }));
  try { await db.batch(stmts); } catch (e) { throw mapDbError(e) ?? e; }
  await postNow(c);
  return c.json({ id, payment_id: body.payment ? pid : null, approval_status: needsApproval ? 'pending' : 'approved' }, 201);
});

/** اعتماد أو رفض مصروف ينتظر الاعتماد (قرار واحد نهائي، يُرحّل عند الاعتماد). */
expenses.post('/:id/decision', requirePerm('expenses.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ decision: z.enum(['approved', 'rejected']), note: optText(500) }));
  if (body.decision === 'rejected' && !body.note) throw badRequest('اذكر سبب الرفض', { note: 'مطلوب' });
  const e = await c.env.DB.prepare('SELECT * FROM expenses WHERE id = ?').bind(id).first<any>();
  if (!e) throw notFound('المصروف');
  if (e.approval_status !== 'pending' || e.voided_at) throw badRequest('المصروف ليس بانتظار الاعتماد');
  const u = c.get('user');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE expenses SET approval_status = ?, approved_by = ?, approved_by_name = ?, approved_at = ?, approval_note = ? WHERE id = ? AND approval_status = 'pending' AND voided_at IS NULL")
        .bind(body.decision, u.id, u.full_name, nowIso(), body.note ?? null, id),
      guardChanged(c.env.DB),
      auditStmt(c, { action: body.decision === 'approved' ? 'approve' : 'reject', entity: 'expense', entityId: id, summary: `${body.decision === 'approved' ? 'اعتماد' : 'رفض'} المصروف ${e.expense_number}`, before: { approval_status: 'pending' }, after: body }),
    ]);
  } catch (err) { throw mapDbError(err) ?? err; }
  await postNow(c);
  return c.json({ ok: true });
});

expenses.post('/:id/payments', requirePerm('expenses.create'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, paymentPart);
  const db = c.env.DB;
  const e = await db.prepare('SELECT * FROM v_expenses WHERE id = ?').bind(id).first<any>();
  if (!e) throw notFound('المصروف');
  if (e.voided_at) throw badRequest('المصروف ملغي');
  if (e.approval_status !== 'approved') throw badRequest('المصروف غير معتمد بعد');
  if (body.paid_on < e.expense_date) throw badRequest('تاريخ الدفع لا يسبق تاريخ المصروف');
  if (body.amount_halalas > e.amount_halalas - e.paid_halalas) throw badRequest('المبلغ يتجاوز المتبقي على المصروف');
  await cashAccount(db, body.cash_account_id, body.method, body.reference);
  const u = c.get('user');
  const pid = uuid();
  try {
    await db.batch([
      bumpSequence(db, 'payment'),
      db.prepare(
        `INSERT INTO expense_payments (id, payment_number, expense_id, paid_on, amount_halalas, method, cash_account_id, reference, notes, created_by, created_by_name)
         VALUES (?, ${SEQ_VALUE('payment')}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(pid, id, body.paid_on, body.amount_halalas, body.method, body.cash_account_id, body.reference ?? null, body.notes ?? null, u.id, u.full_name),
      auditStmt(c, { action: 'pay', entity: 'expense', entityId: id, summary: `سند صرف للمصروف ${e.expense_number}`, after: body }),
    ]);
  } catch (err) { throw mapDbError(err) ?? err; }
  await postNow(c);
  return c.json({ id: pid }, 201);
});

expenses.get('/payments/:pid', requirePerm('expenses.view'), async (c) => {
  const p = await c.env.DB.prepare(
    `SELECT p.*, ca.name AS cash_account_name, ca.kind AS cash_account_kind, ca.bank_name, e.expense_number, e.description AS expense_description, e.invoice_number,
            e.amount_halalas AS expense_amount_halalas, v.name AS vendor_name, v.vat_number AS vendor_vat, a.name AS account_name, u.unit_number
     FROM expense_payments p JOIN expenses e ON e.id = p.expense_id JOIN cash_accounts ca ON ca.id = p.cash_account_id JOIN accounts a ON a.id = e.account_id
     LEFT JOIN vendors v ON v.id = e.vendor_id LEFT JOIN units u ON u.id = e.unit_id WHERE p.id = ?`,
  ).bind(c.req.param('pid')).first<any>();
  if (!p) throw notFound('سند الصرف');
  return c.json({ payment: { ...p, amount_words: amountInWords(p.amount_halalas) } });
});

expenses.post('/payments/:pid/void', requirePerm('expenses.approve'), async (c) => {
  const pid = c.req.param('pid');
  const body = await parseBody(c, z.object({ reason: reqText(500) }));
  const p = await c.env.DB.prepare('SELECT p.*, e.expense_number FROM expense_payments p JOIN expenses e ON e.id = p.expense_id WHERE p.id = ?').bind(pid).first<any>();
  if (!p) throw notFound('سند الصرف');
  if (p.voided_at) throw badRequest('السند ملغي مسبقاً');
  const u = c.get('user');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE expense_payments SET voided_at = ?, voided_by = ?, voided_by_name = ?, void_reason = ? WHERE id = ? AND voided_at IS NULL').bind(nowIso(), u.id, u.full_name, body.reason, pid),
    guardChanged(c.env.DB),
    auditStmt(c, { action: 'void', entity: 'expense_payment', entityId: pid, summary: `إلغاء سند الصرف ${p.payment_number} (المصروف ${p.expense_number})`, before: { amount_halalas: p.amount_halalas }, after: { reason: body.reason } }),
  ]).catch((e) => { throw mapDbError(e) ?? e; });
  await postNow(c);
  return c.json({ ok: true });
});

/** إلغاء المصروف يلغي معه كل سندات صرفه في نفس العملية. */
expenses.post('/:id/void', requirePerm('expenses.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ reason: reqText(500) }));
  const e = await c.env.DB.prepare('SELECT * FROM v_expenses WHERE id = ?').bind(id).first<any>();
  if (!e) throw notFound('المصروف');
  if (e.voided_at) throw badRequest('المصروف ملغي مسبقاً');
  const u = c.get('user');
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE expense_payments SET voided_at = ?, voided_by = ?, voided_by_name = ?, void_reason = ? WHERE expense_id = ? AND voided_at IS NULL').bind(now, u.id, u.full_name, `إلغاء المصروف: ${body.reason}`, id),
    c.env.DB.prepare('UPDATE expenses SET voided_at = ?, voided_by = ?, voided_by_name = ?, void_reason = ? WHERE id = ? AND voided_at IS NULL').bind(now, u.id, u.full_name, body.reason, id),
    guardChanged(c.env.DB),
    auditStmt(c, { action: 'void', entity: 'expense', entityId: id, summary: `إلغاء المصروف ${e.expense_number}`, before: { amount_halalas: e.amount_halalas, paid_halalas: e.paid_halalas }, after: { reason: body.reason } }),
  ]).catch((err) => { throw mapDbError(err) ?? err; });
  await postNow(c);
  return c.json({ ok: true });
});

// ===========================================================================
// تأمينات العقود (التزام مستقل عن الإيراد)
// ===========================================================================
export const deposits = new Hono<AppEnv>();

const DEPOSIT_BALANCE = `COALESCE((SELECT SUM(CASE kind WHEN 'collect' THEN amount_halalas ELSE -amount_halalas END) FROM deposit_transactions WHERE contract_id = ?1 AND voided_at IS NULL), 0)`;

async function depositState(db: D1Database, contractId: string) {
  const k = await db.prepare(
    `SELECT k.id, k.contract_number, k.tenant_id, k.deposit_halalas, k.status, ${DEPOSIT_BALANCE} AS balance,
            COALESCE((SELECT SUM(amount_halalas) FROM deposit_transactions WHERE contract_id = ?1 AND kind = 'collect' AND voided_at IS NULL), 0) AS collected
     FROM contracts k WHERE k.id = ?1`,
  ).bind(contractId).first<any>();
  if (!k) throw notFound('العقد');
  return k;
}

deposits.get('/contract/:contractId', requirePerm('contracts.view'), async (c) => {
  const id = c.req.param('contractId');
  const state = await depositState(c.env.DB, id);
  const { results } = await c.env.DB.prepare(
    `SELECT d.*, ca.name AS cash_account_name FROM deposit_transactions d LEFT JOIN cash_accounts ca ON ca.id = d.cash_account_id WHERE d.contract_id = ? ORDER BY d.txn_date, d.voucher_number`,
  ).bind(id).all();
  return c.json({ contract_deposit_halalas: state.deposit_halalas ?? 0, collected_halalas: state.collected, balance_halalas: state.balance, transactions: results });
});

deposits.get('/:id', requirePerm('contracts.view'), async (c) => {
  const d = await c.env.DB.prepare(
    `SELECT d.*, ca.name AS cash_account_name, ca.kind AS cash_account_kind, k.contract_number, u.unit_number, COALESCE(t.company_name, t.name) AS tenant_name,
            COALESCE(t.cr_number, t.id_number) AS tenant_id_number
     FROM deposit_transactions d JOIN contracts k ON k.id = d.contract_id JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = d.tenant_id
     LEFT JOIN cash_accounts ca ON ca.id = d.cash_account_id WHERE d.id = ?`,
  ).bind(c.req.param('id')).first<any>();
  if (!d) throw notFound('سند التأمين');
  return c.json({ deposit: { ...d, amount_words: amountInWords(d.amount_halalas) } });
});

const depositSchema = z.object({
  contract_id: z.string().min(1),
  kind: z.enum(['collect', 'refund', 'forfeit']),
  txn_date: pastDate('التاريخ'),
  amount_halalas: amount,
  method: z.enum(METHODS).nullable().optional(),
  cash_account_id: z.string().nullable().optional(),
  reference: optText(100),
  notes: optText(500),
});

deposits.post('/', requirePerm('expenses.create'), async (c) => {
  const body = await parseBody(c, depositSchema);
  const db = c.env.DB;
  const k = await depositState(db, body.contract_id);
  if (body.kind === 'forfeit') {
    if (!body.notes) throw badRequest('اذكر سبب الخصم من التأمين في الملاحظات');
    body.method = null; body.cash_account_id = null;
  } else {
    if (!body.method || !body.cash_account_id) throw badRequest('اختر طريقة الدفع والصندوق أو الحساب البنكي');
    await cashAccount(db, body.cash_account_id, body.method, body.reference);
  }
  if (body.kind === 'collect' && k.collected + body.amount_halalas > (k.deposit_halalas ?? 0)) throw badRequest('المبلغ يتجاوز قيمة التأمين المتفق عليها في العقد');
  if (body.kind !== 'collect' && body.amount_halalas > k.balance) throw badRequest('المبلغ يتجاوز رصيد التأمين المحصّل');
  const u = c.get('user');
  const id = uuid();
  // حارس داخل الدفعة: لا يتجاوز التحصيل قيمة العقد ولا يصبح الرصيد سالباً حتى مع العمليات المتزامنة
  const guardSql = body.kind === 'collect'
    ? `COALESCE((SELECT SUM(amount_halalas) FROM deposit_transactions WHERE contract_id = ?1 AND kind = 'collect' AND voided_at IS NULL), 0) > COALESCE((SELECT deposit_halalas FROM contracts WHERE id = ?1), 0)`
    : `${DEPOSIT_BALANCE} < 0`;
  try {
    await db.batch([
      bumpSequence(db, 'deposit'),
      db.prepare(
        `INSERT INTO deposit_transactions (id, voucher_number, contract_id, tenant_id, kind, txn_date, amount_halalas, method, cash_account_id, reference, notes, created_by, created_by_name)
         VALUES (?, ${SEQ_VALUE('deposit')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, k.id, k.tenant_id, body.kind, body.txn_date, body.amount_halalas, body.method ?? null, body.cash_account_id ?? null, body.reference ?? null, body.notes ?? null, u.id, u.full_name),
      integrityGuard(db, guardSql, k.id),
      auditStmt(c, { action: `deposit_${body.kind}`, entity: 'contract', entityId: k.id, summary: `${{ collect: 'تحصيل تأمين', refund: 'رد تأمين', forfeit: 'خصم من التأمين' }[body.kind]} – العقد ${k.contract_number}`, after: body }),
    ]);
  } catch (e) { throw mapDbError(e) ?? e; }
  await postNow(c);
  return c.json({ id }, 201);
});

deposits.post('/:id/void', requirePerm('expenses.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ reason: reqText(500) }));
  const d = await c.env.DB.prepare('SELECT * FROM deposit_transactions WHERE id = ?').bind(id).first<any>();
  if (!d) throw notFound('سند التأمين');
  if (d.voided_at) throw badRequest('السند ملغي مسبقاً');
  const u = c.get('user');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE deposit_transactions SET voided_at = ?, voided_by = ?, voided_by_name = ?, void_reason = ? WHERE id = ? AND voided_at IS NULL').bind(nowIso(), u.id, u.full_name, body.reason, id),
      guardChanged(c.env.DB),
      // إلغاء تحصيل سبق رده سيجعل الرصيد سالباً: ممنوع (ألغِ الرد أولاً)
      integrityGuard(c.env.DB, `${DEPOSIT_BALANCE} < 0`, d.contract_id),
      auditStmt(c, { action: 'void', entity: 'deposit', entityId: id, summary: `إلغاء سند التأمين ${d.voucher_number}`, before: { amount_halalas: d.amount_halalas, kind: d.kind }, after: { reason: body.reason } }),
    ]);
  } catch (e) {
    if (String(e).includes('integrity_violation')) throw conflict('لا يمكن إلغاء هذا التحصيل لأن جزءاً منه رُد أو خُصم؛ ألغِ تلك الحركات أولاً');
    throw mapDbError(e) ?? e;
  }
  await postNow(c);
  return c.json({ ok: true });
});
