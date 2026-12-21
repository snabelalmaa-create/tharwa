// محرك الترحيل المحاسبي: يحوّل العمليات الفعلية إلى قيود مزدوجة متوازنة.
// متكرر الأمان (idempotent): لكل مصدر قيد واحد فقط (فهرس فريد على source_type + source_id)،
// فتشغيله عدة مرات – بعد كل عملية، أو بالجدولة اليومية، أو يدوياً – لا يكرر أي إيراد أو تحصيل.
//
// السياسة المحاسبية (أساس الاستحقاق):
//  * استحقاق دفعة إيجار (تاريخ الاستحقاق ≤ اليوم): مدين ذمم المستأجرين / دائن إيراد الإيجار (شقق أو محلات).
//    إن كان قد قُبض جزء منها مسبقاً (إيراد مقدم) يُحوّل: مدين إيراد مقدم / دائن ذمم المستأجرين.
//  * إلغاء دفعة سبق استحقاقها: عكس الاستحقاق.
//  * سند قبض: مدين النقدية / دائن ذمم المستأجرين (للدفعات المستحقة) أو إيراد مقدم (للدفعات غير المستحقة بعد).
//  * إلغاء سند: عكس السند حسب وضع كل دفعة وقت الإلغاء.
//  * مصروف: مدين حساب المصروف / دائن ذمم الموردين. سند صرف: مدين ذمم الموردين / دائن النقدية.
//  * التأمين: تحصيل (مدين النقدية / دائن التأمينات)، رد (عكسه)، خصم (مدين التأمينات / دائن إيرادات أخرى).
import type { Env } from '../types';
import { uuid } from './crypto';
import { todayRiyadh } from '../../shared/dates';

export interface Line {
  account_id: string;
  debit?: number;
  credit?: number;
  description?: string | null;
  unit_id?: string | null;
  contract_id?: string | null;
  tenant_id?: string | null;
  vendor_id?: string | null;
  charge_id?: string | null;
}
export interface EntryDraft {
  date: string;
  description: string;
  source_type: string;
  source_id: string | null;
  reverses_entry_id?: string | null;
  lines: Line[];
  user?: { id: string; name: string } | null;
}

/** تاريخ الرياض من طابع زمني ISO. */
export const riyadhDate = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);

/** يتحقق من توازن القيد وصحة أسطره (قبل الوصول لقاعدة البيانات). */
export function validateLines(lines: Line[]) {
  if (lines.length < 2) throw new Error('القيد يحتاج سطرين على الأقل');
  let d = 0, c = 0;
  for (const l of lines) {
    const debit = l.debit ?? 0, credit = l.credit ?? 0;
    if (!Number.isInteger(debit) || !Number.isInteger(credit) || debit < 0 || credit < 0) throw new Error('مبلغ غير صحيح');
    if ((debit > 0) === (credit > 0)) throw new Error('كل سطر إما مدين أو دائن');
    d += debit; c += credit;
  }
  if (d !== c) throw new Error('القيد غير متوازن');
  return d;
}

/** جمل إدراج قيد كامل (رقم تسلسلي + رأس + أسطر + حارس توازن) لتُنفذ ضمن دفعة ذرية. */
export function entryStatements(db: D1Database, e: EntryDraft): { id: string; stmts: D1PreparedStatement[] } {
  const lines = e.lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
  const total = validateLines(lines);
  const id = uuid();
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE sequences SET value = value + 1 WHERE key = 'journal'"),
    db.prepare(
      `INSERT INTO journal_entries (id, entry_number, entry_date, description, source_type, source_id, reverses_entry_id, total_halalas, created_by, created_by_name)
       VALUES (?, (SELECT prefix || printf('%06d', value) FROM sequences WHERE key = 'journal'), ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, e.date, e.description, e.source_type, e.source_id, e.reverses_entry_id ?? null, total, e.user?.id ?? null, e.user?.name ?? 'النظام (ترحيل آلي)'),
    ...lines.map((l) =>
      db.prepare(
        `INSERT INTO journal_lines (entry_id, account_id, debit_halalas, credit_halalas, description, unit_id, contract_id, tenant_id, vendor_id, charge_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, l.account_id, l.debit ?? 0, l.credit ?? 0, l.description ?? null, l.unit_id ?? null, l.contract_id ?? null, l.tenant_id ?? null, l.vendor_id ?? null, l.charge_id ?? null),
    ),
    // ضمان نهائي داخل قاعدة البيانات: القيد متوازن
    db.prepare(
      `INSERT INTO _integrity_guard (ok) SELECT 0 WHERE (SELECT SUM(debit_halalas) - SUM(credit_halalas) FROM journal_lines WHERE entry_id = ?) <> 0`,
    ).bind(id),
  ];
  return { id, stmts };
}

type SysKey = 'ar' | 'advance' | 'deposits' | 'payables' | 'rev_apartment' | 'rev_shop' | 'rev_other' | 'equity';

/** يرحّل كل العمليات التي لم تُرحّل بعد. يعيد عدد القيود المنشأة. */
export async function syncLedger(env: Env, opts: { today?: string; limit?: number } = {}): Promise<{ posted: number; failed: number }> {
  const db = env.DB;
  const today = opts.today ?? todayRiyadh();
  const limit = opts.limit ?? 300;
  const NOT_POSTED = (type: string, col: string) => `NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = '${type}' AND je.source_id = ${col})`;

  const [sys, cashMap, accrued, advance, accruals, cancels, receipts, allocs, rvoids, expenses, evoids, payments, pvoids, deposits, dvoids] = await db.batch([
    db.prepare('SELECT system_key, id FROM accounts WHERE system_key IS NOT NULL'),
    db.prepare('SELECT id, gl_account_id FROM cash_accounts'),
    db.prepare("SELECT source_id FROM journal_entries WHERE source_type = 'accrual'"),
    db.prepare(`SELECT l.charge_id, SUM(l.credit_halalas) - SUM(l.debit_halalas) AS bal FROM journal_lines l JOIN accounts a ON a.id = l.account_id
                WHERE a.system_key = 'advance' AND l.charge_id IS NOT NULL GROUP BY l.charge_id HAVING bal <> 0`),
    db.prepare(`SELECT ch.id, ch.seq, ch.due_date, ch.amount_halalas, ch.is_opening, k.id AS contract_id, k.contract_number, k.tenant_id, k.unit_id, u.unit_type, u.unit_number
                FROM charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id
                WHERE ch.status = 'open' AND ch.due_date <= ? AND ${NOT_POSTED('accrual', 'ch.id')} ORDER BY ch.due_date, ch.seq LIMIT ?`).bind(today, limit),
    db.prepare(`SELECT ch.id, ch.seq, ch.amount_halalas, ch.cancelled_at, ch.is_opening, k.id AS contract_id, k.contract_number, k.tenant_id, k.unit_id, u.unit_type
                FROM charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id
                WHERE ch.status = 'cancelled' AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'accrual' AND je.source_id = ch.id)
                  AND ${NOT_POSTED('charge_cancel', 'ch.id')} LIMIT ?`).bind(limit),
    db.prepare(`SELECT r.id, r.receipt_number, r.paid_on, r.amount_halalas, r.cash_account_id, r.tenant_id, r.contract_id, r.unit_id
                FROM receipts r WHERE ${NOT_POSTED('receipt', 'r.id')} ORDER BY r.paid_on, r.receipt_number LIMIT ?`).bind(limit),
    db.prepare(`SELECT a.receipt_id, a.charge_id, a.amount_halalas FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id
                WHERE ${NOT_POSTED('receipt', 'r.id')} OR (r.voided_at IS NOT NULL AND ${NOT_POSTED('receipt_void', 'r.id')})`),
    db.prepare(`SELECT r.id, r.receipt_number, r.voided_at, r.amount_halalas, r.cash_account_id, r.tenant_id, r.contract_id, r.unit_id
                FROM receipts r WHERE r.voided_at IS NOT NULL AND ${NOT_POSTED('receipt_void', 'r.id')} LIMIT ?`).bind(limit),
    // المصروف يُرحّل عند اعتماده فقط؛ وإلغاؤه يُعكس فقط إن كان قد رُحّل
    db.prepare(`SELECT e.* FROM expenses e WHERE e.approval_status = 'approved' AND (e.voided_at IS NULL OR EXISTS (SELECT 1 FROM expense_payments p WHERE p.expense_id = e.id)) AND ${NOT_POSTED('expense', 'e.id')} ORDER BY e.expense_date LIMIT ?`).bind(limit),
    db.prepare(`SELECT e.* FROM expenses e WHERE e.voided_at IS NOT NULL AND e.approval_status = 'approved' AND (EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'expense' AND je.source_id = e.id) OR EXISTS (SELECT 1 FROM expense_payments p WHERE p.expense_id = e.id)) AND ${NOT_POSTED('expense_void', 'e.id')} LIMIT ?`).bind(limit),
    db.prepare(`SELECT p.*, e.vendor_id, e.expense_number, e.unit_id FROM expense_payments p JOIN expenses e ON e.id = p.expense_id WHERE ${NOT_POSTED('payment', 'p.id')} ORDER BY p.paid_on LIMIT ?`).bind(limit),
    db.prepare(`SELECT p.*, e.vendor_id, e.expense_number, e.unit_id FROM expense_payments p JOIN expenses e ON e.id = p.expense_id WHERE p.voided_at IS NOT NULL AND ${NOT_POSTED('payment_void', 'p.id')} LIMIT ?`).bind(limit),
    db.prepare(`SELECT d.*, k.contract_number, k.unit_id FROM deposit_transactions d JOIN contracts k ON k.id = d.contract_id WHERE ${NOT_POSTED('deposit', 'd.id')} ORDER BY d.txn_date LIMIT ?`).bind(limit),
    db.prepare(`SELECT d.*, k.contract_number, k.unit_id FROM deposit_transactions d JOIN contracts k ON k.id = d.contract_id WHERE d.voided_at IS NOT NULL AND ${NOT_POSTED('deposit_void', 'd.id')} LIMIT ?`).bind(limit),
  ]);

  const acc = Object.fromEntries((sys.results as any[]).map((r) => [r.system_key, r.id])) as Record<SysKey, string>;
  const cashGl = new Map((cashMap.results as any[]).map((r) => [r.id, r.gl_account_id as string]));
  const isAccrued = new Set((accrued.results as any[]).map((r) => r.source_id as string));
  const advBal = new Map((advance.results as any[]).map((r) => [r.charge_id as string, r.bal as number]));
  const allocBy = new Map<string, { charge_id: string; amount_halalas: number }[]>();
  for (const a of allocs.results as any[]) allocBy.set(a.receipt_id, [...(allocBy.get(a.receipt_id) ?? []), a]);
  const rev = (t: string) => (t === 'shop' ? acc.rev_shop : acc.rev_apartment);
  // الرصيد السابق للمستأجر يقابله حساب الأرصدة الافتتاحية لا الإيراد
  const creditOf = (ch: { is_opening?: number; unit_type: string }) => (ch.is_opening ? acc.equity : rev(ch.unit_type));

  const drafts: EntryDraft[] = [];

  // 1) الاستحقاقات (مع تحويل المقبوض مقدماً)
  for (const ch of accruals.results as any[]) {
    const ctx = { unit_id: ch.unit_id, contract_id: ch.contract_id, tenant_id: ch.tenant_id, charge_id: ch.id };
    const lines: Line[] = [
      { account_id: acc.ar, debit: ch.amount_halalas, ...ctx },
      { account_id: creditOf(ch), credit: ch.amount_halalas, ...ctx },
    ];
    const prepaid = Math.min(advBal.get(ch.id) ?? 0, ch.amount_halalas);
    if (prepaid > 0) {
      lines.push({ account_id: acc.advance, debit: prepaid, description: 'تحويل المقبوض مقدماً', ...ctx }, { account_id: acc.ar, credit: prepaid, description: 'تحويل المقبوض مقدماً', ...ctx });
      advBal.set(ch.id, (advBal.get(ch.id) ?? 0) - prepaid);
    }
    drafts.push({ date: ch.due_date, description: ch.is_opening ? `رصيد سابق للمستأجر – العقد ${ch.contract_number} – الوحدة ${ch.unit_number}` : `استحقاق الدفعة ${ch.seq} – العقد ${ch.contract_number} – الوحدة ${ch.unit_number}`, source_type: 'accrual', source_id: ch.id, lines });
    isAccrued.add(ch.id);
  }
  // 2) عكس استحقاق الدفعات الملغاة
  for (const ch of cancels.results as any[]) {
    const ctx = { unit_id: ch.unit_id, contract_id: ch.contract_id, tenant_id: ch.tenant_id, charge_id: ch.id };
    drafts.push({
      date: riyadhDate(ch.cancelled_at ?? new Date().toISOString()), description: `عكس استحقاق الدفعة الملغاة ${ch.seq} – العقد ${ch.contract_number}`,
      source_type: 'charge_cancel', source_id: ch.id,
      lines: [{ account_id: creditOf(ch), debit: ch.amount_halalas, ...ctx }, { account_id: acc.ar, credit: ch.amount_halalas, ...ctx }],
    });
  }
  // 3) سندات القبض
  const receiptLines = (r: any, sign: 1 | -1) => {
    const base = { unit_id: r.unit_id, contract_id: r.contract_id, tenant_id: r.tenant_id };
    const lines: Line[] = [sign === 1 ? { account_id: cashGl.get(r.cash_account_id)!, debit: r.amount_halalas, ...base } : { account_id: cashGl.get(r.cash_account_id)!, credit: r.amount_halalas, ...base }];
    for (const a of allocBy.get(r.id) ?? []) {
      const target = isAccrued.has(a.charge_id) ? acc.ar : acc.advance;
      lines.push(sign === 1 ? { account_id: target, credit: a.amount_halalas, ...base, charge_id: a.charge_id } : { account_id: target, debit: a.amount_halalas, ...base, charge_id: a.charge_id });
      if (target === acc.advance) advBal.set(a.charge_id, (advBal.get(a.charge_id) ?? 0) + sign * a.amount_halalas);
    }
    return lines;
  };
  for (const r of receipts.results as any[]) drafts.push({ date: r.paid_on, description: `سند قبض ${r.receipt_number}`, source_type: 'receipt', source_id: r.id, lines: receiptLines(r, 1) });
  for (const r of rvoids.results as any[]) drafts.push({ date: riyadhDate(r.voided_at), description: `إلغاء سند القبض ${r.receipt_number}`, source_type: 'receipt_void', source_id: r.id, lines: receiptLines(r, -1) });

  // 4) المصروفات وسندات الصرف
  for (const e of expenses.results as any[]) drafts.push({
    date: e.expense_date, description: `مصروف ${e.expense_number}: ${e.description}`, source_type: 'expense', source_id: e.id,
    lines: [{ account_id: e.account_id, debit: e.amount_halalas, unit_id: e.unit_id, vendor_id: e.vendor_id }, { account_id: acc.payables, credit: e.amount_halalas, unit_id: e.unit_id, vendor_id: e.vendor_id }],
  });
  for (const p of payments.results as any[]) drafts.push({
    date: p.paid_on, description: `سند صرف ${p.payment_number} – المصروف ${p.expense_number}`, source_type: 'payment', source_id: p.id,
    lines: [{ account_id: acc.payables, debit: p.amount_halalas, vendor_id: p.vendor_id, unit_id: p.unit_id }, { account_id: cashGl.get(p.cash_account_id)!, credit: p.amount_halalas, vendor_id: p.vendor_id, unit_id: p.unit_id }],
  });
  for (const p of pvoids.results as any[]) drafts.push({
    date: riyadhDate(p.voided_at), description: `إلغاء سند الصرف ${p.payment_number}`, source_type: 'payment_void', source_id: p.id,
    lines: [{ account_id: cashGl.get(p.cash_account_id)!, debit: p.amount_halalas, vendor_id: p.vendor_id, unit_id: p.unit_id }, { account_id: acc.payables, credit: p.amount_halalas, vendor_id: p.vendor_id, unit_id: p.unit_id }],
  });
  for (const e of evoids.results as any[]) drafts.push({
    date: riyadhDate(e.voided_at), description: `إلغاء المصروف ${e.expense_number}`, source_type: 'expense_void', source_id: e.id,
    lines: [{ account_id: acc.payables, debit: e.amount_halalas, unit_id: e.unit_id, vendor_id: e.vendor_id }, { account_id: e.account_id, credit: e.amount_halalas, unit_id: e.unit_id, vendor_id: e.vendor_id }],
  });

  // 5) التأمينات
  const depLines = (d: any, sign: 1 | -1): Line[] => {
    const base = { contract_id: d.contract_id, tenant_id: d.tenant_id, unit_id: d.unit_id };
    const [dr, cr] = d.kind === 'collect' ? [cashGl.get(d.cash_account_id)!, acc.deposits]
      : d.kind === 'refund' ? [acc.deposits, cashGl.get(d.cash_account_id)!] : [acc.deposits, acc.rev_other];
    const [a, b] = sign === 1 ? [dr, cr] : [cr, dr];
    return [{ account_id: a, debit: d.amount_halalas, ...base }, { account_id: b, credit: d.amount_halalas, ...base }];
  };
  const DEP = { collect: 'تحصيل تأمين', refund: 'رد تأمين', forfeit: 'خصم من التأمين' } as Record<string, string>;
  for (const d of deposits.results as any[]) drafts.push({ date: d.txn_date, description: `${DEP[d.kind]} ${d.voucher_number} – العقد ${d.contract_number}`, source_type: 'deposit', source_id: d.id, lines: depLines(d, 1) });
  for (const d of dvoids.results as any[]) drafts.push({ date: riyadhDate(d.voided_at), description: `إلغاء ${DEP[d.kind]} ${d.voucher_number}`, source_type: 'deposit_void', source_id: d.id, lines: depLines(d, -1) });

  if (!drafts.length) return { posted: 0, failed: 0 };
  // دفعة واحدة لكل القيود (أقل استهلاكاً)؛ عند التعارض (ترحيل متزامن) يُعاد قيداً قيداً وتُتجاوز المرحّلة مسبقاً
  const built = drafts.map((d) => entryStatements(db, d));
  try {
    await db.batch(built.flatMap((b) => b.stmts));
    return { posted: drafts.length, failed: 0 };
  } catch {
    let posted = 0, failed = 0;
    for (const d of drafts) {
      try { await db.batch(entryStatements(db, d).stmts); posted++; }
      catch (e) { if (!String(e).includes('UNIQUE')) { failed++; console.error('ledger post failed', d.source_type, d.source_id, String(e)); } }
    }
    return { posted, failed };
  }
}
