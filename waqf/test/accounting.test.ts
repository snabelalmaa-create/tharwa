import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { adminClient, Client, userClient } from './helpers';
import { addDays, addMonths, todayRiyadh } from '../shared/dates';
import { syncLedger } from '../worker/lib/ledger';

const DB = () => (env as any).DB as D1Database;
const today = todayRiyadh();
let admin: Client;
let floorId: string;
let n = 0;

/** رصيد حساب بالطبيعة (مدين للأصول والمصروفات، دائن لغيرها). */
async function bal(key: string) {
  const r = await DB().prepare(
    `SELECT a.type, COALESCE(SUM(l.debit_halalas - l.credit_halalas), 0) AS net FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id
     WHERE a.system_key = ?1 OR a.id = ?1 GROUP BY a.id`,
  ).bind(key).first<any>();
  return (['asset', 'expense'].includes(r.type) ? r.net : -r.net) + 0;
}
const cash = () => bal('acc_ca_cash_main');
const entryCount = async () => (await DB().prepare('SELECT COUNT(*) AS n FROM journal_entries').first<any>()).n as number;

async function newUnit(type: 'apartment' | 'shop' = 'apartment') {
  const r = await admin.post('/api/units', { property_id: 'prop_main', floor_id: floorId, unit_type: type, unit_number: `A${++n}` });
  expect(r.status).toBe(201);
  return r.data.id as string;
}
async function newContract(over: Record<string, unknown> = {}) {
  const unit_id = (over.unit_id as string) ?? (await newUnit((over.type as any) ?? 'apartment'));
  delete over.type;
  const t = await admin.post('/api/tenants', { tenant_type: 'individual', name: `مستأجر ${++n}`, mobile: '0500000000' });
  const start = addMonths(today, -2);
  const r = await admin.post('/api/contracts', {
    unit_id, tenant_id: t.data.id, start_date: start, end_date: addDays(addMonths(start, 12), -1),
    annual_rent_halalas: 2_400_000, payment_frequency: 'semiannual', deposit_halalas: 200_000, ...over,
  });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return { id: r.data.id as string, unit_id, tenant_id: t.data.id as string };
}

beforeAll(async () => {
  admin = await adminClient();
  floorId = (await admin.post('/api/floors', { property_id: 'prop_main', name: 'دور المحاسبة', level: 1 })).data.id;
});

describe('محرك الترحيل', () => {
  it('الاستحقاق والتحصيل والإيراد المقدم دون تكرار', async () => {
    const k = await newContract();
    await admin.get('/api/accounting/journal'); // القراءة تُرحّل
    expect(await bal('ar')).toBe(1_200_000); // الدفعة الأولى مستحقة فقط
    expect(await bal('rev_apartment')).toBe(1_200_000);

    // سند يغطي الأولى وجزءاً من الثانية (غير المستحقة بعد) → إيراد مقدم لا إيراد
    const r = await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 1_500_000, method: 'cash', cash_account_id: 'cash_main' });
    expect(r.status).toBe(201);
    await admin.get('/api/accounting/journal');
    expect(await bal('ar')).toBe(0);
    expect(await bal('advance')).toBe(300_000);
    expect(await cash()).toBe(1_500_000);
    expect(await bal('rev_apartment')).toBe(1_200_000);

    // التكرار لا ينشئ قيوداً جديدة
    const before = await entryCount();
    await syncLedger(env as any);
    await syncLedger(env as any);
    expect(await entryCount()).toBe(before);

    // حلول موعد الدفعة الثانية: يُستحق الإيراد ويُحوّل المقدم إلى الذمة
    await syncLedger(env as any, { today: addMonths(today, 5) });
    expect(await bal('advance')).toBe(0);
    expect(await bal('ar')).toBe(900_000);
    expect(await bal('rev_apartment')).toBe(2_400_000);

    // إلغاء السند: قيد عكسي بتاريخ الإلغاء، والذمة تعود كاملة
    expect((await admin.post(`/api/receipts/${r.data.id}/void`, { reason: 'اختبار' })).status).toBe(200);
    await admin.get('/api/accounting/journal');
    expect(await bal('ar')).toBe(2_400_000);
    expect(await cash()).toBe(0);
    const src = await DB().prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_id = ? AND source_type IN ('receipt','receipt_void')").bind(r.data.id).first<any>();
    expect(src.n).toBe(2);
  });

  it('إيراد المحلات منفصل، وإلغاء استحقاق مستحق يعكس الإيراد', async () => {
    const k = await newContract({ type: 'shop' });
    await admin.get('/api/accounting/journal');
    expect(await bal('rev_shop')).toBe(1_200_000);
    const ch = (await admin.get('/api/contracts/' + k.id)).data.charges.find((x: any) => x.due_date <= today);
    expect((await admin.post(`/api/charges/${ch.id}/cancel`, { reason: 'تسوية' })).status).toBe(200);
    await admin.get('/api/accounting/journal');
    expect(await bal('rev_shop')).toBe(0);
  });

  it('رصيد الذمم يطابق الدفعات المستحقة غير المسددة، والإيراد المقدم يطابق المدفوع مقدماً', async () => {
    const k = await newContract();
    await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 400_000, method: 'cash', cash_account_id: 'cash_main' });
    await admin.get('/api/accounting/journal');
    const asOf = (await DB().prepare("SELECT MAX(entry_date) AS d FROM journal_entries WHERE source_type = 'accrual'").first<any>()).d;
    const accrued = await DB().prepare(
      `SELECT COALESCE(SUM(v.amount_halalas - v.paid_halalas), 0) AS ar FROM v_charges v WHERE v.status = 'open'
       AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'accrual' AND je.source_id = v.id)`,
    ).first<any>();
    const prepaid = await DB().prepare(
      `SELECT COALESCE(SUM(v.paid_halalas), 0) AS adv FROM v_charges v WHERE v.status = 'open'
       AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'accrual' AND je.source_id = v.id)`,
    ).first<any>();
    expect(asOf).toBeTruthy();
    expect(await bal('ar')).toBe(accrued.ar);
    expect(await bal('advance')).toBe(prepaid.adv);
  });
});

describe('المصروفات والموردون', () => {
  it('مصروف آجل ثم سداد جزئي ثم إلغاء بالكامل', async () => {
    const v = await admin.post('/api/vendors', { name: 'مؤسسة الصيانة المتقدمة', service: 'سباكة', mobile: '0555555555', cr_number: '1010999999' });
    expect(v.status).toBe(201);
    expect((await admin.post('/api/vendors', { name: 'مكرر', cr_number: '1010999999' })).status).toBe(409);
    const accs = (await admin.get('/api/expenses/accounts')).data.accounts;
    const maint = accs.find((a: any) => a.system_key === 'exp_maintenance');
    // بلا مورد ولا دفع: مرفوض
    expect((await admin.post('/api/expenses', { expense_date: today, account_id: maint.id, description: 'x', amount_halalas: 1000 })).status).toBe(400);
    // حساب غير مصروف: مرفوض
    expect((await admin.post('/api/expenses', { expense_date: today, account_id: 'acc_1201', vendor_id: v.data.id, description: 'x', amount_halalas: 1000 })).status).toBe(400);

    const payBefore = await bal('payables');
    const expBefore = await bal('exp_maintenance');
    const cashBefore = await cash();
    const e = await admin.post('/api/expenses', { expense_date: today, account_id: maint.id, vendor_id: v.data.id, description: 'إصلاح تسريب', amount_halalas: 50_000, vat_halalas: 6_522, invoice_number: 'INV-1' });
    expect(e.status, JSON.stringify(e.data)).toBe(201);
    expect(await bal('payables')).toBe(payBefore + 50_000);
    expect(await bal('exp_maintenance')).toBe(expBefore + 50_000);

    expect((await admin.post(`/api/expenses/${e.data.id}/payments`, { paid_on: today, amount_halalas: 60_000, method: 'cash', cash_account_id: 'cash_main' })).status).toBe(400);
    const p = await admin.post(`/api/expenses/${e.data.id}/payments`, { paid_on: today, amount_halalas: 20_000, method: 'cash', cash_account_id: 'cash_main' });
    expect(p.status).toBe(201);
    expect(await bal('payables')).toBe(payBefore + 30_000);
    expect(await cash()).toBe(cashBefore - 20_000);
    const pv = (await admin.get(`/api/expenses/payments/${p.data.id}`)).data.payment;
    expect(pv.payment_number).toMatch(/^PV-\d{6}$/);
    expect(pv.amount_words).toContain('مائتا');

    const vend = (await admin.get('/api/vendors/' + v.data.id)).data.vendor;
    expect(vend.balance_halalas).toBe(30_000);
    expect((await admin.del('/api/vendors/' + v.data.id)).status).toBe(409);

    expect((await admin.post(`/api/expenses/${e.data.id}/void`, { reason: 'فاتورة خاطئة' })).status).toBe(200);
    expect((await admin.post(`/api/expenses/${e.data.id}/void`, { reason: 'مرة أخرى' })).status).toBe(400);
    expect(await bal('payables')).toBe(payBefore);
    expect(await bal('exp_maintenance')).toBe(expBefore);
    expect(await cash()).toBe(cashBefore);
    const d = (await admin.get('/api/expenses/' + e.data.id)).data;
    expect(d.payments.every((x: any) => x.voided_at)).toBe(true);
    // السجلات المالية لا تُعدّل مباشرة
    await expect(DB().prepare('UPDATE expenses SET amount_halalas = 1 WHERE id = ?').bind(e.data.id).run()).rejects.toThrow(/expense_immutable/);
  });

  it('مصروف مدفوع فوراً من حساب بنكي يتطلب حساباً بنكياً', async () => {
    const bank = await admin.post('/api/cash-accounts', { name: 'بنك الاختبار', kind: 'bank', bank_name: 'البنك', iban: 'SA0380000000608010167519' });
    expect(bank.status).toBe(201);
    const gl = await DB().prepare('SELECT a.code, a.name FROM cash_accounts c JOIN accounts a ON a.id = c.gl_account_id WHERE c.id = ?').bind(bank.data.id).first<any>();
    expect(gl.code).toBe('1102');
    expect((await admin.post('/api/expenses', { expense_date: today, account_id: 'acc_5102', description: 'فاتورة كهرباء', amount_halalas: 30_000, payment: { paid_on: today, method: 'bank_transfer', cash_account_id: 'cash_main' } })).status).toBe(400);
    const noRef = await admin.post('/api/expenses', { expense_date: today, account_id: 'acc_5102', description: 'فاتورة كهرباء', amount_halalas: 30_000, payment: { paid_on: today, method: 'bank_transfer', cash_account_id: bank.data.id } });
    expect(noRef.status).toBe(400);
    expect(noRef.data.details.reference).toBeDefined();
    const ok = await admin.post('/api/expenses', { expense_date: today, account_id: 'acc_5102', description: 'فاتورة كهرباء', amount_halalas: 30_000, payment: { paid_on: today, method: 'bank_transfer', cash_account_id: bank.data.id, reference: 'TRX1' } });
    expect(ok.status).toBe(201);
    expect(await bal('acc_ca_' + bank.data.id)).toBe(-30_000);
    // تعديل اسم الصندوق ينعكس على الدليل
    await admin.put('/api/cash-accounts/' + bank.data.id, { name: 'بنك الاختبار الجديد', kind: 'bank', bank_name: 'البنك', iban: 'SA0380000000608010167519', is_active: true });
    expect((await DB().prepare('SELECT name FROM accounts WHERE id = ?').bind('acc_ca_' + bank.data.id).first<any>()).name).toBe('بنك الاختبار الجديد');
  });
});

describe('التأمينات', () => {
  it('تحصيل ورد وخصم بحدود العقد والرصيد', async () => {
    const k = await newContract();
    const base = { contract_id: k.id, txn_date: today, method: 'cash', cash_account_id: 'cash_main' };
    const depBefore = await bal('deposits');
    const otherBefore = await bal('rev_other');
    expect((await admin.post('/api/deposits', { ...base, kind: 'collect', amount_halalas: 250_000 })).status).toBe(400);
    const col = await admin.post('/api/deposits', { ...base, kind: 'collect', amount_halalas: 200_000 });
    expect(col.status).toBe(201);
    expect((await admin.post('/api/deposits', { ...base, kind: 'collect', amount_halalas: 1 })).status).toBe(400);
    expect((await admin.post('/api/deposits', { ...base, kind: 'refund', amount_halalas: 50_000 })).status).toBe(201);
    expect((await admin.post('/api/deposits', { contract_id: k.id, txn_date: today, kind: 'forfeit', amount_halalas: 30_000 })).status).toBe(400); // بلا سبب
    expect((await admin.post('/api/deposits', { contract_id: k.id, txn_date: today, kind: 'forfeit', amount_halalas: 30_000, notes: 'أضرار بالباب' })).status).toBe(201);
    expect((await admin.post('/api/deposits', { ...base, kind: 'refund', amount_halalas: 130_000 })).status).toBe(400);
    const st = (await admin.get('/api/deposits/contract/' + k.id)).data;
    expect(st.balance_halalas).toBe(120_000);
    expect(await bal('deposits')).toBe(depBefore + 120_000);
    expect(await bal('rev_other')).toBe(otherBefore + 30_000);
    // إلغاء التحصيل بعد الرد يجعل الرصيد سالباً: مرفوض
    expect((await admin.post(`/api/deposits/${col.data.id}/void`, { reason: 'x' })).status).toBe(409);
    // التأمين لا يدخل الإيراد الإيجاري ولا الذمم
    const v = (await admin.get('/api/deposits/' + col.data.id)).data.deposit;
    expect(v.voucher_number).toMatch(/^DP-\d{6}$/);
  });
});

describe('القيود اليدوية والتقارير', () => {
  it('يمنع القيد غير المتوازن وعلى الحسابات الآلية، ويصحح بالقيد العكسي فقط', async () => {
    const line = (account_id: string, d: number, c: number) => ({ account_id, debit_halalas: d, credit_halalas: c });
    expect((await admin.post('/api/accounting/journal', { entry_date: today, description: 'x', lines: [line('acc_ca_cash_main', 100, 0), line('acc_3101', 0, 90)] })).status).toBe(400);
    expect((await admin.post('/api/accounting/journal', { entry_date: today, description: 'x', lines: [line('acc_1201', 100, 0), line('acc_3101', 0, 100)] })).status).toBe(400);
    expect((await admin.post('/api/accounting/journal', { entry_date: today, description: 'x', lines: [line('acc_1', 100, 0), line('acc_3101', 0, 100)] })).status).toBe(400);
    expect((await admin.post('/api/accounting/journal', { entry_date: addDays(today, 1), description: 'x', lines: [line('acc_ca_cash_main', 100, 0), line('acc_3101', 0, 100)] })).status).toBe(400);

    const cashBefore = await cash();
    const j = await admin.post('/api/accounting/journal', { entry_date: today, description: 'رصيد افتتاحي للصندوق', lines: [line('acc_ca_cash_main', 500_000, 0), line('acc_3101', 0, 500_000)] });
    expect(j.status).toBe(201);
    expect(await cash()).toBe(cashBefore + 500_000);
    const e = (await admin.get('/api/accounting/journal/' + j.data.id)).data;
    expect(e.entry.entry_number).toMatch(/^JE-\d{6}$/);
    expect(e.lines).toHaveLength(2);

    await expect(DB().prepare('UPDATE journal_lines SET debit_halalas = 1 WHERE entry_id = ?').bind(j.data.id).run()).rejects.toThrow(/journal_immutable/);
    await expect(DB().prepare('DELETE FROM journal_entries WHERE id = ?').bind(j.data.id).run()).rejects.toThrow(/journal_immutable/);

    expect((await admin.post(`/api/accounting/journal/${j.data.id}/reverse`, { reason: 'خطأ' })).status).toBe(201);
    expect(await cash()).toBe(cashBefore);
    expect((await admin.post(`/api/accounting/journal/${j.data.id}/reverse`, { reason: 'مرة أخرى' })).status).toBe(409);
    // القيود الآلية لا تُعكس يدوياً
    const auto = await DB().prepare("SELECT id FROM journal_entries WHERE source_type = 'accrual' LIMIT 1").first<any>();
    expect((await admin.post(`/api/accounting/journal/${auto.id}/reverse`, { reason: 'x' })).status).toBe(400);
  });

  it('ميزان المراجعة والمركز المالي متوازنان، وقائمة الدخل صحيحة', async () => {
    const far = addMonths(today, 12);
    const tb = (await admin.get(`/api/accounting/reports/trial-balance?from=2000-01-01&to=${far}`)).data;
    expect(tb.balanced).toBe(true);
    expect(tb.totals.debit).toBe(tb.totals.credit);
    const bs = (await admin.get(`/api/accounting/reports/balance-sheet?as_of=${far}`)).data;
    expect(bs.balanced).toBe(true);
    const is = (await admin.get(`/api/accounting/reports/income-statement?from=2000-01-01&to=${far}`)).data;
    expect(is.total_revenue).toBe((await bal('rev_apartment')) + (await bal('rev_shop')) + (await bal('rev_other')));
    expect(is.net).toBe(bs.surplus);
    const led = (await admin.get(`/api/accounting/reports/ledger/acc_ca_cash_main?from=2000-01-01&to=${far}`)).data;
    expect(led.closing).toBe(await cash());
    expect((await admin.get('/api/accounting/reports/ledger/acc_1')).status).toBe(400);
  });

  it('دليل الحسابات: إضافة وإيقاف وحذف بقيود', async () => {
    expect((await admin.post('/api/accounting/accounts', { code: '5110', name: 'اشتراكات', parent_id: 'acc_51' })).status).toBe(201);
    expect((await admin.post('/api/accounting/accounts', { code: '5110', name: 'مكرر', parent_id: 'acc_51' })).status).toBe(409);
    expect((await admin.post('/api/accounting/accounts', { code: '4999', name: 'خطأ', parent_id: 'acc_51' })).status).toBe(400); // لا يبدأ برقم الرئيسي
    expect((await admin.post('/api/accounting/accounts', { code: '1150', name: 'صندوق', parent_id: 'acc_11' })).status).toBe(400);
    expect((await admin.post('/api/accounting/accounts', { code: '1201', name: 'x', parent_id: 'acc_1201' })).status).toBe(400); // الرئيسي ليس تجميعياً
    const list = (await admin.get('/api/accounting/accounts')).data.accounts;
    const sub = list.find((a: any) => a.code === '5110');
    expect(sub.type).toBe('expense');
    expect((await admin.put('/api/accounting/accounts/acc_1201', { name: 'ذمم المستأجرين', is_active: false })).status).toBe(400);
    expect((await admin.del('/api/accounting/accounts/acc_1201')).status).toBe(400);
    expect((await admin.del('/api/accounting/accounts/' + sub.id)).status).toBe(200);
    // رصيد الحساب التجميعي = مجموع أبنائه
    const root = list.find((a: any) => a.id === 'acc_1');
    const leaves = list.filter((a: any) => a.type === 'asset' && !a.is_group);
    expect(root.balance).toBe(leaves.reduce((s: number, a: any) => s + a.balance, 0));
  });

  it('الصلاحيات: المستعرض يطّلع ولا يقيّد، والمحصّل لا يرى المحاسبة', async () => {
    const viewer = (await userClient(admin, 'acc_viewer', 'role_viewer')).client;
    expect((await viewer.get('/api/accounting/reports/trial-balance')).status).toBe(200);
    expect((await viewer.post('/api/accounting/journal', { entry_date: today, description: 'x', lines: [] })).status).toBe(403);
    expect((await viewer.post('/api/expenses', {})).status).toBe(403);
    const col = (await userClient(admin, 'acc_collector', 'role_collector')).client;
    expect((await col.get('/api/accounting/journal')).status).toBe(403);
    expect((await col.get('/api/expenses')).status).toBe(403);
  });
});

describe('الصيانة', () => {
  it('دورة الطلب، حجب الوحدة وإعادتها، وربط التكلفة', async () => {
    const unit = await newUnit();
    const m = await admin.post('/api/maintenance', { unit_id: unit, title: 'تسريب في المطبخ', category: 'plumbing', priority: 'urgent', reported_on: today, block_unit: true });
    expect(m.status, JSON.stringify(m.data)).toBe(201);
    expect((await DB().prepare('SELECT status FROM units WHERE id = ?').bind(unit).first<any>()).status).toBe('maintenance');
    let d = (await admin.get('/api/maintenance/' + m.data.id)).data;
    expect(d.request.request_number).toMatch(/^MR-\d{6}$/);
    expect(d.updates).toHaveLength(1);

    const tech = (await userClient(admin, 'tech1', 'role_maint')).client;
    expect((await tech.post(`/api/maintenance/${m.data.id}/status`, { version: d.request.version, status: 'in_progress', note: 'بدأ العمل' })).status).toBe(200);
    d = (await admin.get('/api/maintenance/' + m.data.id)).data;
    // الإنجاز يحتاج صلاحية اعتماد
    expect((await tech.post(`/api/maintenance/${m.data.id}/status`, { version: d.request.version, status: 'completed', resolution: 'تم' })).status).toBe(403);
    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.request.version, status: 'completed' })).status).toBe(400); // بلا وصف
    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.request.version - 1, status: 'completed', resolution: 'x' })).status).toBe(409);

    const e = await admin.post('/api/expenses', { expense_date: today, account_id: 'acc_5101', maintenance_id: m.data.id, description: 'قطع غيار', amount_halalas: 15_000, payment: { paid_on: today, method: 'cash', cash_account_id: 'cash_main' } });
    expect(e.status).toBe(201);
    expect((await admin.get('/api/expenses/' + e.data.id)).data.expense.unit_id).toBe(unit);

    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.request.version, status: 'completed', resolution: 'تم تغيير المحبس' })).status).toBe(200);
    expect((await DB().prepare('SELECT status FROM units WHERE id = ?').bind(unit).first<any>()).status).toBe('available');
    d = (await admin.get('/api/maintenance/' + m.data.id)).data;
    expect(d.request.actual_cost_halalas).toBe(15_000);
    expect(d.transitions).toEqual([]);
    expect(d.updates.map((u: any) => u.kind)).toEqual(['created', 'status', 'status']);
    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.request.version, status: 'open' })).status).toBe(400);
  });

  it('لا يحجب وحدة مؤجرة', async () => {
    const k = await newContract();
    expect((await admin.post('/api/maintenance', { unit_id: k.unit_id, title: 'مكيف', reported_on: today, block_unit: true })).status).toBe(400);
    expect((await admin.post('/api/maintenance', { unit_id: k.unit_id, title: 'مكيف', reported_on: today })).status).toBe(201);
  });
});
