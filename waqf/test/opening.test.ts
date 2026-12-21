import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { adminClient, Client, userClient } from './helpers';
import { addDays, addMonths, todayRiyadh } from '../shared/dates';

const DB = () => (env as any).DB as D1Database;
const today = todayRiyadh();
let admin: Client;
let floorId: string;
let n = 0;

async function newContract() {
  const unit = await admin.post('/api/units', { property_id: 'prop_main', floor_id: floorId, unit_type: 'shop', unit_number: `OB-${++n}`, area_sqm: 50 });
  const t = await admin.post('/api/tenants', { tenant_type: 'individual', name: `مستأجر برصيد سابق ${n}`, mobile: '0522222222' });
  const k = await admin.post('/api/contracts', {
    unit_id: unit.data.id, tenant_id: t.data.id, start_date: today, end_date: addDays(addMonths(today, 12), -1),
    annual_rent_halalas: 1_200_000, payment_frequency: 'annual', deposit_halalas: 0,
  });
  expect(k.status, JSON.stringify(k.data)).toBe(201);
  return { id: k.data.id as string, tenant_id: t.data.id as string };
}
const balance = async (systemKey: string) => (await DB().prepare(
  `SELECT COALESCE(SUM(l.debit_halalas - l.credit_halalas), 0) AS v FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.system_key = ?`,
).bind(systemKey).first<any>()).v as number;
const revenue = async () => (await DB().prepare(
  `SELECT COALESCE(SUM(l.credit_halalas - l.debit_halalas), 0) AS v FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.type = 'revenue'`,
).first<any>()).v as number;

beforeAll(async () => {
  admin = await adminClient();
  floorId = (await admin.post('/api/floors', { property_id: 'prop_main', name: 'دور الأرصدة السابقة', level: 7 })).data.id;
});

describe('الرصيد السابق للمستأجر', () => {
  it('يُسجّل ذمة على المستأجر مقابل الأرصدة الافتتاحية دون أي إيراد، ولا يتكرر', async () => {
    const k = await newContract();
    await admin.get('/api/accounting/journal'); // ترحيل استحقاق العقد أولاً
    const [ar0, eq0, rev0] = [await balance('ar'), await balance('equity'), await revenue()];
    const asOf = addDays(today, -40);
    expect((await admin.post(`/api/contracts/${k.id}/opening-balance`, { amount_halalas: 500_000, as_of: addDays(today, 1), description: 'x' })).status).toBe(400);
    const r = await admin.post(`/api/contracts/${k.id}/opening-balance`, { amount_halalas: 500_000, as_of: asOf, description: 'متأخرات حتى بدء النظام' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect((await admin.post(`/api/contracts/${k.id}/opening-balance`, { amount_halalas: 1, as_of: asOf, description: 'مكرر' })).status).toBe(409);

    expect(await balance('ar')).toBe(ar0 + 500_000);
    expect(await balance('equity')).toBe(eq0 - 500_000); // دائن
    expect(await revenue()).toBe(rev0);
    const je = await DB().prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'accrual' AND source_id = ?").bind(r.data.id).first<any>();
    expect(je.n).toBe(1);

    // يظهر للمستأجر ومتأخراً، ولا يدخل في نسبة التحصيل الشهرية
    const t = (await admin.get(`/api/tenants/${k.tenant_id}`)).data.totals;
    expect(t.overdue_halalas).toBe(500_000);
    const arrears = (await admin.get('/api/reports/arrears')).data;
    expect(JSON.stringify(arrears.rows)).toContain(k.tenant_id);
  });

  it('التحصيل يسدد الرصيد السابق أولاً، وبعد السداد يُمنع تعديله أو حذفه', async () => {
    const k = await newContract();
    const ob = await admin.post(`/api/contracts/${k.id}/opening-balance`, { amount_halalas: 300_000, as_of: addDays(today, -10), description: 'رصيد سابق' });
    const rec = await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 100_000, method: 'cash', cash_account_id: 'cash_main' });
    expect(rec.status).toBe(201);
    const alloc = await DB().prepare('SELECT charge_id FROM receipt_allocations WHERE receipt_id = ?').bind(rec.data.id).all<any>();
    expect(alloc.results.map((a: any) => a.charge_id)).toEqual([ob.data.id]);
    expect((await admin.put(`/api/contracts/${k.id}/opening-balance/${ob.data.id}`, { amount_halalas: 200_000, as_of: today, description: 'x', reason: 'خطأ' })).status).toBe(409);
    expect((await admin.del(`/api/contracts/${k.id}/opening-balance/${ob.data.id}?reason=${encodeURIComponent('خطأ في المبلغ')}`)).status).toBe(409);
  });

  it('التعديل والحذف قبل السداد يعكسان الأثر المحاسبي، ويُسجلان في التدقيق', async () => {
    const k = await newContract();
    await admin.get('/api/accounting/journal'); // ترحيل استحقاقات العقد قبل القياس
    const ar0 = await balance('ar');
    const ob = await admin.post(`/api/contracts/${k.id}/opening-balance`, { amount_halalas: 400_000, as_of: addDays(today, -5), description: 'رصيد سابق' });
    expect(await balance('ar')).toBe(ar0 + 400_000);

    const ed = await admin.put(`/api/contracts/${k.id}/opening-balance/${ob.data.id}`, { amount_halalas: 250_000, as_of: addDays(today, -5), description: 'رصيد سابق مصحح', reason: 'المبلغ الصحيح حسب الكشف' });
    expect(ed.status, JSON.stringify(ed.data)).toBe(200);
    expect(await balance('ar')).toBe(ar0 + 250_000);
    const open = await DB().prepare("SELECT COUNT(*) AS n FROM charges WHERE contract_id = ? AND is_opening = 1 AND status = 'open'").bind(k.id).first<any>();
    expect(open.n).toBe(1);

    const acc = (await userClient(admin, 'ob_acc', 'role_accountant', [{ permission: 'collections.approve', effect: 'deny' }])).client;
    expect((await acc.del(`/api/contracts/${k.id}/opening-balance/${ed.data.id}?reason=test`)).status).toBe(403);
    expect((await admin.del(`/api/contracts/${k.id}/opening-balance/${ed.data.id}`)).status).toBe(400); // السبب مطلوب
    expect((await admin.del(`/api/contracts/${k.id}/opening-balance/${ed.data.id}?reason=${encodeURIComponent('سُجل بالخطأ')}`)).status).toBe(200);
    expect(await balance('ar')).toBe(ar0);
    const audit = await DB().prepare("SELECT action FROM audit_log WHERE entity = 'opening_balance' AND entity_id = ? ORDER BY id").bind(k.id).all<any>();
    expect(audit.results.map((a: any) => a.action)).toEqual(['create', 'update', 'delete']);
    // بعد الحذف يمكن تسجيل رصيد جديد
    expect((await admin.post(`/api/contracts/${k.id}/opening-balance`, { amount_halalas: 1000, as_of: today, description: 'جديد' })).status).toBe(201);
  });
});

describe('تعديل وحذف القيود اليدوية', () => {
  const cashGl = async () => (await DB().prepare("SELECT gl_account_id AS id FROM cash_accounts WHERE id = 'cash_main'").first<any>()).id as string;
  const accBal = async (id: string) => (await DB().prepare('SELECT COALESCE(SUM(debit_halalas - credit_halalas), 0) AS v FROM journal_lines WHERE account_id = ?').bind(id).first<any>()).v as number;
  const entry = (cash: string, amount: number, date = today) => ({
    entry_date: date, description: 'رصيد افتتاحي للصندوق',
    lines: [{ account_id: cash, debit_halalas: amount, credit_halalas: 0 }, { account_id: 'acc_3101', debit_halalas: 0, credit_halalas: amount }],
  });

  it('رصيد افتتاحي للصندوق ثم تعديل مبلغه ثم حذفه – الأثر النهائي صحيح والسجل محفوظ', async () => {
    const cash = await cashGl();
    await admin.get('/api/accounting/journal');
    const b0 = await accBal(cash);
    const date = addDays(today, -30);
    const r = await admin.post('/api/accounting/journal', entry(cash, 1_000_000, date));
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(await accBal(cash)).toBe(b0 + 1_000_000);

    expect((await admin.put(`/api/accounting/journal/${r.data.id}`, entry(cash, 1_500_000, date))).status).toBe(400); // السبب مطلوب
    const ed = await admin.put(`/api/accounting/journal/${r.data.id}`, { ...entry(cash, 1_500_000, date), reason: 'المبلغ حسب كشف البنك' });
    expect(ed.status, JSON.stringify(ed.data)).toBe(200);
    expect(await accBal(cash)).toBe(b0 + 1_500_000);
    // الرصيد في تاريخ القيد نفسه صحيح (العكس بنفس تاريخ الأصل)
    const atDate = await DB().prepare('SELECT COALESCE(SUM(l.debit_halalas - l.credit_halalas), 0) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = ? AND e.entry_date <= ?').bind(cash, date).first<any>();
    expect(atDate.v).toBeGreaterThanOrEqual(1_500_000);

    // القيد الأصلي لم يعد قابلاً للتعديل، والقائمة الافتراضية تخفيه مع قيد إلغائه
    expect((await admin.put(`/api/accounting/journal/${r.data.id}`, { ...entry(cash, 1, date), reason: 'مرة ثانية' })).status).toBe(409);
    const list = (await admin.get('/api/accounting/journal?source_type=manual')).data.entries.map((e: any) => e.id);
    expect(list).toContain(ed.data.id);
    expect(list).not.toContain(r.data.id);
    const all = (await admin.get('/api/accounting/journal?show_cancelled=1')).data.entries.map((e: any) => e.id);
    expect(all).toContain(r.data.id);

    const viewer = (await userClient(admin, 'je_view', 'role_accountant', [{ permission: 'accounting.approve', effect: 'deny' }])).client;
    expect((await viewer.del(`/api/accounting/journal/${ed.data.id}?reason=test`)).status).toBe(403);
    expect((await admin.del(`/api/accounting/journal/${ed.data.id}?reason=${encodeURIComponent('أُدخل بالخطأ')}`)).status).toBe(200);
    expect(await accBal(cash)).toBe(b0);
    expect((await admin.del(`/api/accounting/journal/${ed.data.id}?reason=again`)).status).toBe(409);

    const audit = await DB().prepare("SELECT action FROM audit_log WHERE entity = 'journal_entry' AND entity_id IN (?, ?) ORDER BY id").bind(r.data.id, ed.data.id).all<any>();
    expect(audit.results.map((a: any) => a.action)).toEqual(['create', 'update', 'create', 'delete'].filter((x, i) => i !== 2));
  });

  it('القيود الآلية لا تُعدل ولا تُحذف من هنا', async () => {
    await admin.get('/api/accounting/journal');
    const auto = await DB().prepare("SELECT id FROM journal_entries WHERE source_type = 'accrual' LIMIT 1").first<any>();
    expect((await admin.del(`/api/accounting/journal/${auto.id}?reason=test`)).status).toBe(400);
  });
});
