import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, conflict, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, bumpSequence, guardChanged, integrityGuard, nowIso, SEQ_VALUE } from '../lib/db';
import { isValidDate, todayRiyadh } from '../../shared/dates';
import { amountInWords } from '../../shared/tafqit';

export const receipts = new Hono<AppEnv>();

const BANK_METHODS = ['bank_transfer', 'deposit', 'card'];

/** توزيع تلقائي: الأقدم استحقاقاً أولاً (يشمل السداد المسبق للدفعات القادمة). */
export function allocateFifo(open: { id: string; outstanding: number }[], amount: number) {
  const out: { charge_id: string; amount_halalas: number }[] = [];
  let left = amount;
  for (const ch of open) {
    if (left <= 0) break;
    const take = Math.min(left, ch.outstanding);
    if (take > 0) out.push({ charge_id: ch.id, amount_halalas: take });
    left -= take;
  }
  return { allocations: out, unallocated: left };
}

receipts.get('/', requirePerm('collections.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.from) { where.push('r.paid_on >= ?'); args.push(q.from); }
  if (q.to) { where.push('r.paid_on <= ?'); args.push(q.to); }
  if (q.method) { where.push('r.method = ?'); args.push(q.method); }
  if (q.tenant_id) { where.push('r.tenant_id = ?'); args.push(q.tenant_id); }
  if (q.contract_id) { where.push('r.contract_id = ?'); args.push(q.contract_id); }
  if (q.cash_account_id) { where.push('r.cash_account_id = ?'); args.push(q.cash_account_id); }
  if (q.voided !== '1') where.push('r.voided_at IS NULL');
  if (q.q) { where.push('(r.receipt_number LIKE ? OR r.reference LIKE ? OR t.name LIKE ? OR t.company_name LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s, s); }
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.receipt_number, r.paid_on, r.amount_halalas, r.method, r.reference, r.voided_at, r.created_at, r.created_by_name,
       COALESCE(t.company_name, t.name) AS tenant_name, k.contract_number, u.unit_number, u.unit_type, a.name AS account_name
     FROM receipts r JOIN tenants t ON t.id = r.tenant_id JOIN contracts k ON k.id = r.contract_id JOIN units u ON u.id = r.unit_id JOIN cash_accounts a ON a.id = r.cash_account_id
     WHERE ${where.join(' AND ')} ORDER BY r.paid_on DESC, r.receipt_number DESC LIMIT 5000`,
  ).bind(...args).all();
  return c.json({ receipts: results });
});

receipts.get('/:id', requirePerm('collections.view'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const [r, al, files, st] = await db.batch([
    db.prepare(
      `SELECT r.*, COALESCE(t.company_name, t.name) AS tenant_name, t.mobile AS tenant_mobile, COALESCE(t.cr_number, t.id_number) AS tenant_id_number, k.contract_number, k.ejar_number,
         u.unit_number, u.unit_type, p.name AS property_name, a.name AS account_name, a.kind AS account_kind
       FROM receipts r JOIN tenants t ON t.id = r.tenant_id JOIN contracts k ON k.id = r.contract_id JOIN units u ON u.id = r.unit_id
       JOIN properties p ON p.id = k.property_id JOIN cash_accounts a ON a.id = r.cash_account_id WHERE r.id = ?`,
    ).bind(id),
    db.prepare('SELECT a.amount_halalas, ch.seq, ch.due_date, ch.period_start, ch.period_end, ch.amount_halalas AS charge_amount FROM receipt_allocations a JOIN charges ch ON ch.id = a.charge_id WHERE a.receipt_id = ? ORDER BY ch.due_date').bind(id),
    db.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'receipt' AND entity_id = ? AND deleted_at IS NULL`).bind(id),
    db.prepare("SELECT value FROM settings WHERE key = 'waqf_name'"),
  ]);
  const receipt = r.results[0] as any;
  if (!receipt) throw notFound('السند');
  // الرصيد المتبقي على العقد بعد هذا السند (حالياً)
  const bal = await db.prepare("SELECT COALESCE(SUM(amount_halalas - paid_halalas), 0) AS remaining FROM v_charges WHERE contract_id = ? AND status = 'open'").bind(receipt.contract_id).first<any>();
  return c.json({
    receipt: { ...receipt, amount_words: amountInWords(receipt.amount_halalas) },
    allocations: al.results,
    files: files.results,
    waqf_name: (st.results[0] as any)?.value ?? 'وقف الراجحي',
    contract_remaining_halalas: bal.remaining,
  });
});

receipts.post('/', requirePerm('collections.create'), async (c) => {
  const body = await parseBody(c, z.object({
    contract_id: z.string().min(1, 'العقد مطلوب'),
    paid_on: z.string({ error: 'تاريخ الدفع مطلوب' }).refine(isValidDate, 'تاريخ غير صحيح'),
    amount_halalas: z.number({ error: 'المبلغ مطلوب' }).int().positive('المبلغ يجب أن يكون أكبر من صفر'),
    method: z.enum(['cash', 'bank_transfer', 'deposit', 'card', 'other'], { error: 'طريقة الدفع مطلوبة' }),
    cash_account_id: z.string().min(1, 'الصندوق أو الحساب البنكي مطلوب'),
    reference: optText(100),
    notes: optText(1000),
    allocations: z.array(z.object({ charge_id: z.string(), amount_halalas: z.number().int().positive() })).max(500).optional(),
  }));
  const today = todayRiyadh();
  if (body.paid_on > today) throw badRequest('لا يمكن تسجيل دفعة بتاريخ مستقبلي', { paid_on: 'تاريخ مستقبلي' });
  if (BANK_METHODS.includes(body.method) && !body.reference) throw badRequest('رقم المرجع البنكي مطلوب لهذه الطريقة', { reference: 'مطلوب' });
  const db = c.env.DB;
  const [k, acc, open] = await db.batch([
    db.prepare('SELECT k.*, u.unit_number FROM contracts k JOIN units u ON u.id = k.unit_id WHERE k.id = ?').bind(body.contract_id),
    db.prepare('SELECT * FROM cash_accounts WHERE id = ? AND is_active = 1').bind(body.cash_account_id),
    db.prepare("SELECT id, seq, due_date, amount_halalas - paid_halalas AS outstanding FROM v_charges WHERE contract_id = ? AND status = 'open' AND amount_halalas > paid_halalas ORDER BY due_date, seq").bind(body.contract_id),
  ]);
  const contract = k.results[0] as any;
  const account = acc.results[0] as any;
  if (!contract) throw notFound('العقد');
  if (!account) throw badRequest('الصندوق أو الحساب غير موجود أو غير مفعّل', { cash_account_id: 'غير صالح' });
  if (body.method === 'cash' && account.kind !== 'cash') throw badRequest('التحصيل النقدي يُسجل في صندوق نقدي', { cash_account_id: 'اختر صندوقاً' });
  if (BANK_METHODS.includes(body.method) && account.kind !== 'bank') throw badRequest('التحويل والإيداع والشبكة تُسجل في حساب بنكي', { cash_account_id: 'اختر حساباً بنكياً' });
  const openList = open.results as { id: string; seq: number; outstanding: number }[];
  const totalOutstanding = openList.reduce((s, x) => s + x.outstanding, 0);
  if (body.amount_halalas > totalOutstanding) throw badRequest(`المبلغ يتجاوز إجمالي المتبقي على العقد (${(totalOutstanding / 100).toLocaleString('en-US')} ر.س)`, { amount_halalas: 'أكبر من المتبقي' });

  let allocations: { charge_id: string; amount_halalas: number }[];
  if (body.allocations?.length) {
    const byId = new Map(openList.map((x) => [x.id, x]));
    const seen = new Set<string>();
    for (const a of body.allocations) {
      const ch = byId.get(a.charge_id);
      if (!ch || seen.has(a.charge_id)) throw badRequest('توزيع غير صحيح: استحقاق غير موجود أو مكرر أو مسدد');
      if (a.amount_halalas > ch.outstanding) throw badRequest(`المبلغ الموزع على الدفعة ${ch.seq} يتجاوز المتبقي عليها`);
      seen.add(a.charge_id);
    }
    if (body.allocations.reduce((s, a) => s + a.amount_halalas, 0) !== body.amount_halalas) throw badRequest('مجموع التوزيع يجب أن يساوي مبلغ السند');
    allocations = body.allocations;
  } else {
    allocations = allocateFifo(openList, body.amount_halalas).allocations;
  }

  const id = uuid();
  const u = c.get('user');
  try {
    await db.batch([
      bumpSequence(db, 'receipt'),
      db.prepare(
        `INSERT INTO receipts (id, receipt_number, tenant_id, contract_id, unit_id, paid_on, amount_halalas, method, cash_account_id, reference, notes, created_by, created_by_name)
         VALUES (?, ${SEQ_VALUE('receipt')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, contract.tenant_id, contract.id, contract.unit_id, body.paid_on, body.amount_halalas, body.method, account.id, body.reference ?? null, body.notes ?? null, u.id, u.full_name),
      ...allocations.map((a) => db.prepare('INSERT INTO receipt_allocations (receipt_id, charge_id, amount_halalas) VALUES (?, ?, ?)').bind(id, a.charge_id, a.amount_halalas)),
      // ضمان نهائي: مجموع التوزيعات = مبلغ السند
      integrityGuard(db, '(SELECT COALESCE(SUM(amount_halalas), 0) FROM receipt_allocations WHERE receipt_id = ?) <> ?', id, body.amount_halalas),
      auditStmt(c, {
        action: 'create', entity: 'receipt', entityId: id, summary: `سند قبض بمبلغ ${(body.amount_halalas / 100).toLocaleString('en-US')} ر.س – العقد ${contract.contract_number} – الوحدة ${contract.unit_number}`,
        after: { ...body, allocations },
      }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  const r = await db.prepare('SELECT receipt_number FROM receipts WHERE id = ?').bind(id).first<any>();
  return c.json({ id, receipt_number: r.receipt_number, allocations }, 201);
});

/** إلغاء السند بموافقة مخولة: لا حذف، يبقى الرقم محجوزاً ويعود المبلغ للاستحقاقات. */
receipts.post('/:id/void', requirePerm('collections.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ reason: reqText(500) }));
  const r = await c.env.DB.prepare('SELECT receipt_number, amount_halalas, voided_at FROM receipts WHERE id = ?').bind(id).first<any>();
  if (!r) throw notFound('السند');
  if (r.voided_at) throw conflict('السند ملغي مسبقاً');
  const u = c.get('user');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE receipts SET voided_at = ?, voided_by = ?, voided_by_name = ?, void_reason = ? WHERE id = ? AND voided_at IS NULL').bind(nowIso(), u.id, u.full_name, body.reason, id),
    guardChanged(c.env.DB),
    auditStmt(c, { action: 'void', entity: 'receipt', entityId: id, summary: `إلغاء سند القبض ${r.receipt_number}`, before: { amount_halalas: r.amount_halalas }, after: { reason: body.reason } }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- الصناديق والحسابات البنكية
export const cashAccounts = new Hono<AppEnv>();

cashAccounts.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM cash_accounts ORDER BY kind DESC, created_at').all();
  return c.json({ accounts: results });
});

const accountSchema = z.object({
  name: reqText(100), kind: z.enum(['cash', 'bank']), bank_name: optText(100),
  iban: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() || null : v), z.string().regex(/^SA\d{22}$/, 'رقم الآيبان السعودي يبدأ بـ SA ويتكون من 24 خانة').nullable().optional()),
  is_active: z.boolean().default(true),
});

cashAccounts.post('/', requirePerm('settings.update'), async (c) => {
  const body = await parseBody(c, accountSchema);
  const id = uuid();
  try {
    await c.env.DB.batch([
      // كل صندوق/حساب بنكي يقابله حساب نقدية في دليل الحسابات (الرقم التالي تحت 11)
      c.env.DB.prepare(
        `INSERT INTO accounts (id, code, name, type, parent_id, is_group)
         VALUES (?, (SELECT CAST(COALESCE(MAX(CAST(code AS INTEGER)), 1100) + 1 AS TEXT) FROM accounts WHERE parent_id = 'acc_11'), ?, 'asset', 'acc_11', 0)`,
      ).bind(`acc_ca_${id}`, body.name),
      c.env.DB.prepare('INSERT INTO cash_accounts (id, name, kind, bank_name, iban, is_active, gl_account_id) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, body.name, body.kind, body.bank_name ?? null, body.iban ?? null, body.is_active ? 1 : 0, `acc_ca_${id}`),
      auditStmt(c, { action: 'create', entity: 'cash_account', entityId: id, summary: `إضافة ${body.kind === 'bank' ? 'حساب بنكي' : 'صندوق'}: ${body.name}`, after: body }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ id }, 201);
});

cashAccounts.put('/:id', requirePerm('settings.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, accountSchema);
  const before = await c.env.DB.prepare('SELECT * FROM cash_accounts WHERE id = ?').bind(id).first<any>();
  if (!before) throw notFound('الحساب');
  if (before.kind !== body.kind) {
    const used = await c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM receipts WHERE cash_account_id = ?1) + (SELECT COUNT(*) FROM expense_payments WHERE cash_account_id = ?1)
            + (SELECT COUNT(*) FROM deposit_transactions WHERE cash_account_id = ?1) AS n`,
    ).bind(id).first<{ n: number }>();
    if (used?.n) throw conflict('لا يمكن تغيير نوع حساب عليه عمليات');
  }
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE cash_accounts SET name = ?, kind = ?, bank_name = ?, iban = ?, is_active = ? WHERE id = ?').bind(body.name, body.kind, body.bank_name ?? null, body.iban ?? null, body.is_active ? 1 : 0, id),
      c.env.DB.prepare('UPDATE accounts SET name = ? WHERE id = (SELECT gl_account_id FROM cash_accounts WHERE id = ?)').bind(body.name, id),
      auditStmt(c, { action: 'update', entity: 'cash_account', entityId: id, summary: `تعديل الحساب ${before.name}`, before, after: body }),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return c.json({ ok: true });
});
