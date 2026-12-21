// المحاسبة: دليل الحسابات، القيود اليومية، والتقارير المالية (ميزان المراجعة، دفتر الأستاذ،
// قائمة الدخل، المركز المالي). كل القراءات تسبقها مزامنة الترحيل حتى تعكس آخر العمليات.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, conflict, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, nowIso } from '../lib/db';
import { entryStatements, syncLedger, validateLines } from '../lib/ledger';
import { isValidDate, todayRiyadh } from '../../shared/dates';

export const accounting = new Hono<AppEnv>();

/** حسابات لها دفاتر فرعية يغذيها النظام آلياً؛ القيد اليدوي عليها يفسد التطابق. */
const MANUAL_BLOCKED = ['ar', 'advance', 'deposits', 'payables', 'rev_apartment', 'rev_shop'];
const DEBIT_NORMAL = new Set(['asset', 'expense']);
const TYPE_LABEL: Record<string, string> = { asset: 'أصول', liability: 'خصوم', equity: 'حقوق الوقف', revenue: 'إيرادات', expense: 'مصروفات' };

const dateParam = (v: string | undefined, fallback: string) => (v && isValidDate(v) ? v : fallback);

// مزامنة الترحيل قبل أي قراءة محاسبية
accounting.use('*', async (c, next) => {
  if (c.req.method === 'GET') await syncLedger(c.env);
  await next();
});

accounting.post('/sync', requirePerm('accounting.view'), async (c) => c.json(await syncLedger(c.env)));

// ---------------------------------------------------------------------------
// دليل الحسابات
// ---------------------------------------------------------------------------
accounting.get('/accounts', requirePerm('accounting.view'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT a.*, COALESCE(SUM(l.debit_halalas), 0) AS debit, COALESCE(SUM(l.credit_halalas), 0) AS credit,
            COUNT(l.id) AS line_count, (SELECT ca.id FROM cash_accounts ca WHERE ca.gl_account_id = a.id) AS cash_account_id
     FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id
     GROUP BY a.id ORDER BY a.code`,
  ).all<any>();
  // أرصدة التجميعيات = مجموع أبنائها
  const byId = new Map(results.map((a) => [a.id, a]));
  const rows = results.map((a) => ({ ...a, balance: 0 }));
  const rowById = new Map(rows.map((r) => [r.id, r]));
  for (const a of results) {
    if (a.is_group) continue;
    const bal = DEBIT_NORMAL.has(a.type) ? a.debit - a.credit : a.credit - a.debit;
    let cur: any = a;
    while (cur) { rowById.get(cur.id)!.balance += bal; cur = cur.parent_id ? byId.get(cur.parent_id) : null; }
  }
  return c.json({ accounts: rows.map((r) => ({ ...r, manual_blocked: MANUAL_BLOCKED.includes(r.system_key) ? 1 : 0, type_label: TYPE_LABEL[r.type] })) });
});

const accountSchema = z.object({
  code: z.string().trim().regex(/^\d{1,8}$/, 'رقم الحساب أرقام فقط (حتى 8 خانات)'),
  name: reqText(120),
  parent_id: z.string().min(1, 'اختر الحساب الرئيسي'),
  is_group: z.boolean().default(false),
  description: optText(500),
});

accounting.post('/accounts', requirePerm('accounting.approve'), async (c) => {
  const body = await parseBody(c, accountSchema);
  const parent = await c.env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(body.parent_id).first<any>();
  if (!parent || !parent.is_group) throw badRequest('الحساب الرئيسي يجب أن يكون تجميعياً');
  if (parent.system_key === 'cash_group') throw badRequest('حسابات النقدية والبنوك تُنشأ من الإعدادات ← الصناديق والحسابات البنكية');
  if (!body.code.startsWith(parent.code)) throw badRequest(`رقم الحساب يجب أن يبدأ برقم الحساب الرئيسي (${parent.code})`);
  const id = uuid();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO accounts (id, code, name, type, parent_id, is_group, description) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, body.code, body.name, parent.type, parent.id, body.is_group ? 1 : 0, body.description ?? null),
      auditStmt(c, { action: 'create', entity: 'account', entityId: id, summary: `إضافة الحساب ${body.code} ${body.name}`, after: { ...body, type: parent.type } }),
    ]);
  } catch (e) {
    const m = mapDbError(e);
    if (m?.code === 'conflict' && String(e).includes('UNIQUE')) throw conflict('رقم الحساب مستخدم مسبقاً');
    throw m ?? e;
  }
  return c.json({ id }, 201);
});

accounting.put('/accounts/:id', requirePerm('accounting.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ name: reqText(120), description: optText(500), is_active: z.boolean() }));
  const a = await c.env.DB.prepare(
    `SELECT a.*, (SELECT COALESCE(SUM(debit_halalas - credit_halalas), 0) FROM journal_lines WHERE account_id = a.id) AS net,
            (SELECT id FROM cash_accounts WHERE gl_account_id = a.id) AS cash_id FROM accounts a WHERE a.id = ?`,
  ).bind(id).first<any>();
  if (!a) throw notFound('الحساب');
  if (a.cash_id && body.name !== a.name) throw badRequest('اسم حساب النقدية يُعدّل من الإعدادات ← الصناديق والحسابات البنكية');
  if (!body.is_active && a.is_active) {
    if (a.system_key) throw badRequest('لا يمكن إيقاف حساب أساسي يستخدمه النظام');
    if (a.net !== 0) throw conflict('لا يمكن إيقاف حساب رصيده غير صفري');
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE accounts SET name = ?, description = ?, is_active = ? WHERE id = ?').bind(body.name, body.description ?? null, body.is_active ? 1 : 0, id),
    auditStmt(c, { action: 'update', entity: 'account', entityId: id, summary: `تعديل الحساب ${a.code}`, before: { name: a.name, is_active: a.is_active }, after: body }),
  ]);
  return c.json({ ok: true });
});

accounting.delete('/accounts/:id', requirePerm('accounting.approve'), async (c) => {
  const id = c.req.param('id');
  const a = await c.env.DB.prepare(
    `SELECT a.*, (SELECT COUNT(*) FROM journal_lines WHERE account_id = a.id) + (SELECT COUNT(*) FROM accounts WHERE parent_id = a.id)
              + (SELECT COUNT(*) FROM expenses WHERE account_id = a.id) + (SELECT COUNT(*) FROM cash_accounts WHERE gl_account_id = a.id) AS refs
     FROM accounts a WHERE a.id = ?`,
  ).bind(id).first<any>();
  if (!a) throw notFound('الحساب');
  if (a.system_key || a.parent_id === null) throw badRequest('لا يمكن حذف حساب أساسي');
  if (a.refs > 0) throw conflict('لا يمكن حذف حساب عليه حركات أو حسابات فرعية؛ يمكن إيقافه بدلاً من ذلك');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
    auditStmt(c, { action: 'delete', entity: 'account', entityId: id, summary: `حذف الحساب ${a.code} ${a.name}`, before: a }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// القيود اليومية
// ---------------------------------------------------------------------------
const SOURCE_LABEL: Record<string, string> = {
  manual: 'قيد يدوي', accrual: 'استحقاق إيجار', charge_cancel: 'إلغاء استحقاق', receipt: 'سند قبض', receipt_void: 'إلغاء سند قبض',
  expense: 'مصروف', expense_void: 'إلغاء مصروف', payment: 'سند صرف', payment_void: 'إلغاء سند صرف', deposit: 'تأمين', deposit_void: 'إلغاء حركة تأمين', reversal: 'قيد عكسي',
};

accounting.get('/journal', requirePerm('accounting.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.from) { where.push('e.entry_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('e.entry_date <= ?'); args.push(q.to); }
  if (q.source_type) { where.push('e.source_type = ?'); args.push(q.source_type); }
  if (q.q) { where.push('(e.entry_number LIKE ? OR e.description LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
  // افتراضياً تُخفى القيود اليدوية المحذوفة/المعدّلة وقيود إلغائها (أثرها معاً صفر)؛ show_cancelled=1 يعرضها
  if (q.show_cancelled !== '1') where.push("NOT (e.source_type = 'manual' AND EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_entry_id = e.id)) AND NOT (e.source_type = 'reversal' AND EXISTS (SELECT 1 FROM journal_entries o WHERE o.id = e.reverses_entry_id AND o.source_type = 'manual'))");
  const limit = Math.min(Number(q.limit) || 200, 500);
  const { results } = await c.env.DB.prepare(
    `SELECT e.*, (SELECT r.entry_number FROM journal_entries r WHERE r.reverses_entry_id = e.id) AS reversed_by_number,
            (SELECT o.entry_number FROM journal_entries o WHERE o.id = e.reverses_entry_id) AS reverses_number
     FROM journal_entries e WHERE ${where.join(' AND ')} ORDER BY e.entry_date DESC, e.entry_number DESC LIMIT ${limit}`,
  ).bind(...args).all<any>();
  return c.json({ entries: results.map((e) => ({ ...e, source_label: SOURCE_LABEL[e.source_type] })) });
});

accounting.get('/journal/:id', requirePerm('accounting.view'), async (c) => {
  const id = c.req.param('id');
  const [e, lines] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT e.*, (SELECT r.id FROM journal_entries r WHERE r.reverses_entry_id = e.id) AS reversed_by_id,
              (SELECT r.entry_number FROM journal_entries r WHERE r.reverses_entry_id = e.id) AS reversed_by_number,
              (SELECT o.entry_number FROM journal_entries o WHERE o.id = e.reverses_entry_id) AS reverses_number
       FROM journal_entries e WHERE e.id = ?`,
    ).bind(id),
    c.env.DB.prepare(
      `SELECT l.*, a.code AS account_code, a.name AS account_name, u.unit_number, k.contract_number,
              COALESCE(t.company_name, t.name) AS tenant_name, v.name AS vendor_name
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
       LEFT JOIN units u ON u.id = l.unit_id LEFT JOIN contracts k ON k.id = l.contract_id
       LEFT JOIN tenants t ON t.id = l.tenant_id LEFT JOIN vendors v ON v.id = l.vendor_id
       WHERE l.entry_id = ? ORDER BY l.id`,
    ).bind(id),
  ]);
  const entry = e.results[0] as any;
  if (!entry) throw notFound('القيد');
  return c.json({ entry: { ...entry, source_label: SOURCE_LABEL[entry.source_type] }, lines: lines.results });
});

const manualSchema = z.object({
  entry_date: z.string().refine(isValidDate, 'تاريخ غير صحيح'),
  description: reqText(300),
  lines: z.array(z.object({
    account_id: z.string().min(1),
    debit_halalas: z.number().int().min(0).default(0),
    credit_halalas: z.number().int().min(0).default(0),
    description: optText(200),
  })).min(2, 'القيد يحتاج سطرين على الأقل').max(50),
});

accounting.post('/journal', requirePerm('accounting.create'), async (c) => {
  const body = await parseBody(c, manualSchema);
  const lines = await manualLines(c, body);
  const u = c.get('user');
  const built = entryStatements(c.env.DB, { date: body.entry_date, description: body.description, source_type: 'manual', source_id: null, lines, user: { id: u.id, name: u.full_name } });
  await c.env.DB.batch([
    ...built.stmts,
    auditStmt(c, { action: 'create', entity: 'journal_entry', entityId: built.id, summary: `قيد يدوي: ${body.description}`, after: body }),
  ]);
  return c.json({ id: built.id }, 201);
});

/** قيد عكسي لقيد يدوي (القيود الآلية تُصحح بإلغاء العملية المصدر نفسها). */
accounting.post('/journal/:id/reverse', requirePerm('accounting.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ reason: reqText(300), entry_date: z.string().refine(isValidDate, 'تاريخ غير صحيح').optional() }));
  const e = await c.env.DB.prepare('SELECT * FROM journal_entries WHERE id = ?').bind(id).first<any>();
  if (!e) throw notFound('القيد');
  if (e.source_type !== 'manual') throw badRequest('القيود الآلية تُصحح بإلغاء العملية المصدر (السند أو المصروف أو الاستحقاق)');
  const { results: lines } = await c.env.DB.prepare('SELECT * FROM journal_lines WHERE entry_id = ?').bind(id).all<any>();
  const date = body.entry_date ?? todayRiyadh();
  if (date < e.entry_date) throw badRequest('تاريخ القيد العكسي لا يسبق تاريخ القيد الأصلي');
  const u = c.get('user');
  const built = entryStatements(c.env.DB, {
    date, description: `عكس القيد ${e.entry_number}: ${body.reason}`, source_type: 'reversal', source_id: id, reverses_entry_id: id,
    lines: lines.map((l) => ({ account_id: l.account_id, debit: l.credit_halalas, credit: l.debit_halalas, description: l.description })),
    user: { id: u.id, name: u.full_name },
  });
  try {
    await c.env.DB.batch([...built.stmts, auditStmt(c, { action: 'reverse', entity: 'journal_entry', entityId: id, summary: `عكس القيد ${e.entry_number}`, after: { reason: body.reason, reversal_id: built.id } })]);
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw conflict('هذا القيد معكوس مسبقاً');
    throw mapDbError(err) ?? err;
  }
  return c.json({ id: built.id }, 201);
});

/** قيد يدوي قائم (غير معكوس) أو خطأ واضح. */
async function loadEditableManual(c: AppContext, id: string) {
  const e = await c.env.DB.prepare('SELECT e.*, (SELECT 1 FROM journal_entries r WHERE r.reverses_entry_id = e.id) AS reversed FROM journal_entries e WHERE e.id = ?').bind(id).first<any>();
  if (!e) throw notFound('القيد');
  if (e.source_type !== 'manual') throw badRequest('القيود الآلية تُعدّل من العملية المصدر نفسها (السند أو المصروف أو العقد)');
  if (e.reversed) throw conflict('هذا القيد محذوف أو معدّل مسبقاً');
  const { results: lines } = await c.env.DB.prepare('SELECT * FROM journal_lines WHERE entry_id = ?').bind(id).all<any>();
  return { e, lines };
}

/** يتحقق من حسابات القيد اليدوي ويعيد أسطره. */
async function manualLines(c: AppContext, body: z.infer<typeof manualSchema>) {
  if (body.entry_date > todayRiyadh()) throw badRequest('لا يمكن تسجيل قيد بتاريخ مستقبلي');
  const lines = body.lines.map((l) => ({ account_id: l.account_id, debit: l.debit_halalas, credit: l.credit_halalas, description: l.description ?? null }));
  try { validateLines(lines); } catch (e) { throw badRequest((e as Error).message); }
  const ids = [...new Set(lines.map((l) => l.account_id))];
  const { results: accs } = await c.env.DB.prepare(`SELECT id, code, name, system_key, is_group, is_active FROM accounts WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<any>();
  if (accs.length !== ids.length) throw badRequest('حساب غير موجود');
  for (const a of accs) {
    if (a.is_group || !a.is_active) throw badRequest(`الحساب ${a.code} تجميعي أو موقوف`);
    if (MANUAL_BLOCKED.includes(a.system_key)) throw badRequest(`الحساب ${a.code} ${a.name} يُرحّل إليه آلياً من العمليات فقط (العقود، السندات، المصروفات، التأمينات)`);
  }
  return lines;
}

/**
 * تعديل قيد يدوي: يُلغى القيد الأصلي بقيد عكسي بنفس تاريخه ويُنشأ القيد المصحح، في معاملة واحدة.
 * النتيجة في التقارير كأن القيد عُدّل، مع بقاء الأثر كاملاً في الدفاتر وسجل التدقيق.
 */
accounting.put('/journal/:id', requirePerm('accounting.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, manualSchema.extend({ reason: reqText(300) }));
  const { e, lines: oldLines } = await loadEditableManual(c, id);
  const lines = await manualLines(c, body);
  const u = c.get('user');
  const user = { id: u.id, name: u.full_name };
  const fresh = entryStatements(c.env.DB, { date: body.entry_date, description: body.description, source_type: 'manual', source_id: null, lines, user });
  const rev = entryStatements(c.env.DB, {
    date: e.entry_date, description: `تعديل القيد ${e.entry_number}: ${body.reason}`, source_type: 'reversal', source_id: id, reverses_entry_id: id,
    lines: oldLines.map((l: any) => ({ account_id: l.account_id, debit: l.credit_halalas, credit: l.debit_halalas, description: l.description })), user,
  });
  try {
    await c.env.DB.batch([
      ...rev.stmts, ...fresh.stmts,
      auditStmt(c, { action: 'update', entity: 'journal_entry', entityId: id, summary: `تعديل القيد اليدوي ${e.entry_number}: ${body.reason}`,
        before: { entry_date: e.entry_date, description: e.description, lines: oldLines.map((l: any) => ({ account_id: l.account_id, debit_halalas: l.debit_halalas, credit_halalas: l.credit_halalas })) },
        after: { ...body, replacement_id: fresh.id } }),
    ]);
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw conflict('هذا القيد معدّل أو محذوف مسبقاً');
    throw mapDbError(err) ?? err;
  }
  return c.json({ id: fresh.id });
});

/** حذف قيد يدوي: يُلغى بقيد عكسي بنفس تاريخه (أثره في التقارير صفر)، ويبقى في السجل للمراجعة. */
accounting.delete('/journal/:id', requirePerm('accounting.approve'), async (c) => {
  const id = c.req.param('id');
  const reason = (c.req.query('reason') ?? '').trim().slice(0, 300);
  if (reason.length < 3) throw badRequest('سبب الحذف مطلوب');
  const { e, lines } = await loadEditableManual(c, id);
  const u = c.get('user');
  const rev = entryStatements(c.env.DB, {
    date: e.entry_date, description: `حذف القيد ${e.entry_number}: ${reason}`, source_type: 'reversal', source_id: id, reverses_entry_id: id,
    lines: lines.map((l: any) => ({ account_id: l.account_id, debit: l.credit_halalas, credit: l.debit_halalas, description: l.description })), user: { id: u.id, name: u.full_name },
  });
  try {
    await c.env.DB.batch([...rev.stmts, auditStmt(c, { action: 'delete', entity: 'journal_entry', entityId: id, summary: `حذف القيد اليدوي ${e.entry_number}: ${reason}`, before: { entry_date: e.entry_date, description: e.description } })]);
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw conflict('هذا القيد معدّل أو محذوف مسبقاً');
    throw mapDbError(err) ?? err;
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// التقارير المالية
// ---------------------------------------------------------------------------
async function balances(db: D1Database, from: string | null, to: string) {
  const { results } = await db.prepare(
    `SELECT a.id, a.code, a.name, a.type, a.parent_id, a.is_group, a.system_key,
       COALESCE(SUM(CASE WHEN e.entry_date < ?1 THEN l.debit_halalas END), 0) AS open_debit,
       COALESCE(SUM(CASE WHEN e.entry_date < ?1 THEN l.credit_halalas END), 0) AS open_credit,
       COALESCE(SUM(CASE WHEN e.entry_date >= ?1 AND e.entry_date <= ?2 THEN l.debit_halalas END), 0) AS debit,
       COALESCE(SUM(CASE WHEN e.entry_date >= ?1 AND e.entry_date <= ?2 THEN l.credit_halalas END), 0) AS credit
     FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id LEFT JOIN journal_entries e ON e.id = l.entry_id
     GROUP BY a.id ORDER BY a.code`,
  ).bind(from ?? '0000-00-00', to).all<any>();
  return results;
}

accounting.get('/reports/trial-balance', requirePerm('accounting.view'), async (c) => {
  const to = dateParam(c.req.query('to'), todayRiyadh());
  const from = dateParam(c.req.query('from'), `${to.slice(0, 4)}-01-01`);
  const rows = (await balances(c.env.DB, from, to)).filter((a) => !a.is_group).map((a) => {
    const open = a.open_debit - a.open_credit;
    const close = open + a.debit - a.credit;
    return {
      id: a.id, code: a.code, name: a.name, type: a.type,
      opening_debit: open > 0 ? open : 0, opening_credit: open < 0 ? -open : 0,
      debit: a.debit, credit: a.credit,
      closing_debit: close > 0 ? close : 0, closing_credit: close < 0 ? -close : 0,
    };
  }).filter((r) => r.opening_debit || r.opening_credit || r.debit || r.credit);
  const sum = (k: keyof (typeof rows)[number]) => rows.reduce((s, r) => s + (r[k] as number), 0);
  const totals = {
    opening_debit: sum('opening_debit'), opening_credit: sum('opening_credit'), debit: sum('debit'), credit: sum('credit'),
    closing_debit: sum('closing_debit'), closing_credit: sum('closing_credit'),
  };
  return c.json({ from, to, rows, totals, balanced: totals.debit === totals.credit && totals.closing_debit === totals.closing_credit });
});

accounting.get('/reports/ledger/:accountId', requirePerm('accounting.view'), async (c) => {
  const id = c.req.param('accountId');
  const to = dateParam(c.req.query('to'), todayRiyadh());
  const from = dateParam(c.req.query('from'), `${to.slice(0, 4)}-01-01`);
  const a = await c.env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first<any>();
  if (!a) throw notFound('الحساب');
  if (a.is_group) throw badRequest('اختر حساباً فرعياً لعرض دفتر الأستاذ');
  const sign = DEBIT_NORMAL.has(a.type) ? 1 : -1;
  const [open, lines] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT COALESCE(SUM(l.debit_halalas - l.credit_halalas), 0) AS net FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = ? AND e.entry_date < ?').bind(id, from),
    c.env.DB.prepare(
      `SELECT l.id, l.debit_halalas, l.credit_halalas, l.description AS line_description, e.id AS entry_id, e.entry_number, e.entry_date, e.description, e.source_type,
              u.unit_number, COALESCE(t.company_name, t.name) AS tenant_name, v.name AS vendor_name
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
       LEFT JOIN units u ON u.id = l.unit_id LEFT JOIN tenants t ON t.id = l.tenant_id LEFT JOIN vendors v ON v.id = l.vendor_id
       WHERE l.account_id = ? AND e.entry_date >= ? AND e.entry_date <= ? ORDER BY e.entry_date, e.entry_number, l.id LIMIT 5000`,
    ).bind(id, from, to),
  ]);
  const opening = sign * ((open.results[0] as any).net as number);
  let bal = opening;
  const rows = (lines.results as any[]).map((l) => {
    bal += sign * (l.debit_halalas - l.credit_halalas);
    return { ...l, source_label: SOURCE_LABEL[l.source_type], balance: bal };
  });
  return c.json({ account: { ...a, type_label: TYPE_LABEL[a.type], normal: sign === 1 ? 'debit' : 'credit' }, from, to, opening, closing: bal, rows });
});

accounting.get('/reports/income-statement', requirePerm('accounting.view'), async (c) => {
  const to = dateParam(c.req.query('to'), todayRiyadh());
  const from = dateParam(c.req.query('from'), `${to.slice(0, 4)}-01-01`);
  const all = await balances(c.env.DB, from, to);
  const leaves = (type: string) => all.filter((a) => !a.is_group && a.type === type)
    .map((a) => ({ id: a.id, code: a.code, name: a.name, parent_id: a.parent_id, amount: type === 'revenue' ? a.credit - a.debit : a.debit - a.credit }))
    .filter((a) => a.amount !== 0);
  const revenue = leaves('revenue');
  const expenses = leaves('expense');
  const groups = Object.fromEntries(all.filter((a) => a.is_group).map((a) => [a.id, a.name]));
  const total_revenue = revenue.reduce((s, a) => s + a.amount, 0);
  const total_expenses = expenses.reduce((s, a) => s + a.amount, 0);
  return c.json({ from, to, revenue, expenses: expenses.map((e) => ({ ...e, group_name: groups[e.parent_id] })), total_revenue, total_expenses, net: total_revenue - total_expenses });
});

accounting.get('/reports/balance-sheet', requirePerm('accounting.view'), async (c) => {
  const asOf = dateParam(c.req.query('as_of'), todayRiyadh());
  const all = await balances(c.env.DB, null, asOf);
  const leaf = (type: string) => all.filter((a) => !a.is_group && a.type === type)
    .map((a) => ({ id: a.id, code: a.code, name: a.name, system_key: a.system_key, amount: DEBIT_NORMAL.has(type) ? a.debit - a.credit : a.credit - a.debit }))
    .filter((a) => a.amount !== 0);
  const assets = leaf('asset'), liabilities = leaf('liability'), equity = leaf('equity');
  const sum = (x: { amount: number }[]) => x.reduce((s, a) => s + a.amount, 0);
  const surplus = sum(leaf('revenue')) - sum(leaf('expense'));
  const total_assets = sum(assets), total_liabilities = sum(liabilities), total_equity = sum(equity) + surplus;
  return c.json({ as_of: asOf, assets, liabilities, equity, surplus, total_assets, total_liabilities, total_equity, balanced: total_assets === total_liabilities + total_equity });
});

/** ملخص مالي مختصر للوحة التحكم. */
accounting.get('/summary', requirePerm('accounting.view'), async (c) => {
  const today = todayRiyadh();
  const from = c.req.query('from') && isValidDate(c.req.query('from')!) ? c.req.query('from')! : `${today.slice(0, 4)}-01-01`;
  const r = await c.env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN a.type = 'revenue' THEN l.credit_halalas - l.debit_halalas END), 0) AS revenue,
       COALESCE(SUM(CASE WHEN a.type = 'expense' THEN l.debit_halalas - l.credit_halalas END), 0) AS expenses
     FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
     WHERE e.entry_date >= ? AND e.entry_date <= ?`,
  ).bind(from, today).first<any>();
  const bal = await c.env.DB.prepare(
    `SELECT a.system_key, SUM(l.debit_halalas - l.credit_halalas) AS net FROM journal_lines l JOIN accounts a ON a.id = l.account_id
     WHERE a.system_key IN ('ar','advance','deposits','payables') OR a.parent_id = 'acc_11' GROUP BY COALESCE(a.system_key, 'cash')`,
  ).all<any>();
  const m = Object.fromEntries(bal.results.map((x: any) => [x.system_key ?? 'cash', x.net]));
  return c.json({
    from, to: today, revenue: r.revenue, expenses: r.expenses, net: r.revenue - r.expenses,
    cash: m.cash ?? 0, receivables: m.ar ?? 0, advance: -(m.advance ?? 0), deposits: -(m.deposits ?? 0), payables: -(m.payables ?? 0),
    generated_at: nowIso(),
  });
});
