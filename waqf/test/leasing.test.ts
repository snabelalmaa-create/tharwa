import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { adminClient, Client, userClient } from './helpers';
import { addDays, addMonths, todayRiyadh } from '../shared/dates';

const DB = () => (env as any).DB as D1Database;
const today = todayRiyadh();
let admin: Client;
let floorId: string;
let n = 0;

async function newUnit(type: 'apartment' | 'shop' = 'apartment') {
  const r = await admin.post('/api/units', { property_id: 'prop_main', floor_id: floorId, unit_type: type, unit_number: `T${++n}` });
  expect(r.status).toBe(201);
  return r.data.id as string;
}
async function newTenant(extra: Record<string, unknown> = {}) {
  const r = await admin.post('/api/tenants', { tenant_type: 'individual', name: `مستأجر ${++n}`, mobile: '0500000000', ...extra });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.id as string;
}
async function newContract(over: Record<string, unknown> = {}) {
  const unit_id = (over.unit_id as string) ?? (await newUnit());
  const tenant_id = (over.tenant_id as string) ?? (await newTenant());
  const start = (over.start_date as string) ?? addMonths(today, -2);
  const r = await admin.post('/api/contracts', {
    unit_id, tenant_id, start_date: start, end_date: addDays(addMonths(start, 12), -1),
    annual_rent_halalas: 2_400_000, payment_frequency: 'semiannual', deposit_halalas: 200_000, ...over,
  });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return { id: r.data.id as string, number: r.data.contract_number as string, unit_id, tenant_id };
}
const detail = async (id: string) => (await admin.get('/api/contracts/' + id)).data;

beforeAll(async () => {
  admin = await adminClient();
  const f = await admin.post('/api/floors', { property_id: 'prop_main', name: 'دور الاختبار', level: 1 });
  floorId = f.data.id;
});

describe('المستأجرون', () => {
  it('التحقق من البيانات ومنع تكرار الهوية والسجل', async () => {
    expect((await admin.post('/api/tenants', { tenant_type: 'individual', name: 'خطأ', mobile: 'abc', id_type: 'national_id', id_number: '999' })).data.details)
      .toMatchObject({ mobile: expect.any(String), id_number: expect.any(String) });
    await newTenant({ id_type: 'national_id', id_number: '1012345678' });
    const dup = await admin.post('/api/tenants', { tenant_type: 'individual', name: 'مكرر', mobile: '0511111111', id_type: 'national_id', id_number: '1012345678' });
    expect(dup.status).toBe(409);
    expect((await admin.post('/api/tenants', { tenant_type: 'company', name: 'مسؤول', mobile: '0511111111' })).data.details.company_name).toBeDefined();
    await newTenant({ tenant_type: 'company', company_name: 'مؤسسة النور', cr_number: '1010101010' });
    expect((await admin.post('/api/tenants', { tenant_type: 'company', name: 'x', company_name: 'y', mobile: '0511111111', cr_number: '1010101010' })).status).toBe(409);
  });

  it('يمنع حذف مستأجر له عقد ويسمح بحذف مستأجر بلا عمليات', async () => {
    const k = await newContract();
    expect((await admin.del('/api/tenants/' + k.tenant_id)).status).toBe(409);
    expect((await admin.post(`/api/tenants/${k.tenant_id}/archive`)).status).toBe(409);
    const free = await newTenant();
    expect((await admin.del('/api/tenants/' + free)).status).toBe(200);
  });
});

describe('العقود وجدول الاستحقاقات', () => {
  it('إنشاء عقد يولّد الاستحقاقات تلقائياً (24,000 بدفعتين = 12,000 × 2) ورقماً تسلسلياً', async () => {
    const k = await newContract();
    expect(k.number).toMatch(/^C-\d{6}$/);
    const d = await detail(k.id);
    expect(d.charges.map((x: any) => x.amount_halalas)).toEqual([1_200_000, 1_200_000]);
    expect(d.totals).toMatchObject({ contract_value_halalas: 2_400_000, paid_halalas: 0, remaining_halalas: 2_400_000, deposit_halalas: 200_000 });
    expect(d.contract.contract_type).toBe('residential');
    expect(d.contract.state).toBe('active');
    // الوحدة تظهر مؤجرة مع اسم المستأجر
    const u = (await admin.get('/api/units/' + k.unit_id)).data.unit;
    expect(u.display_status).toBe('rented');
    expect(u.tenant_name).toBeTruthy();
    expect(u.flags).toContain('overdue'); // الدفعة الأولى مضى عليها شهران دون سداد
  });

  it('العقد التجاري يُشتق من نوع المحل، والدفعات المخصصة', async () => {
    const shop = await newUnit('shop');
    const k = await newContract({
      unit_id: shop, start_date: today, end_date: addDays(addMonths(today, 12), -1), payment_frequency: 'custom', business_activity: 'بقالة',
      custom_schedule: [{ due_date: today, amount_halalas: 1_000_000 }, { due_date: addMonths(today, 4), amount_halalas: 1_400_000 }],
    });
    const d = await detail(k.id);
    expect(d.contract.contract_type).toBe('commercial');
    expect(d.contract.business_activity).toBe('بقالة');
    expect(d.charges.map((x: any) => x.amount_halalas)).toEqual([1_000_000, 1_400_000]);
  });

  it('يمنع عقدين متداخلين على نفس الوحدة', async () => {
    const k = await newContract();
    const r = await admin.post('/api/contracts', { unit_id: k.unit_id, tenant_id: k.tenant_id, start_date: today, end_date: addMonths(today, 6), annual_rent_halalas: 100_000, payment_frequency: 'annual' });
    expect(r.status).toBe(409);
  });

  it('التمديد يضيف استحقاقات الفترة الجديدة فقط دون تكرار', async () => {
    const k = await newContract();
    const d = await detail(k.id);
    const newEnd = addMonths(d.contract.end_date, 6);
    expect((await admin.post(`/api/contracts/${k.id}/extend`, { new_end_date: newEnd, version: d.contract.version })).status).toBe(200);
    const d2 = await detail(k.id);
    expect(d2.contract.end_date).toBe(newEnd);
    expect(d2.charges).toHaveLength(3);
    expect(d2.totals.contract_value_halalas).toBe(3_600_000);
    // إعادة الطلب بنفس الإصدار القديم ترفض ولا تضيف شيئاً
    expect((await admin.post(`/api/contracts/${k.id}/extend`, { new_end_date: addMonths(newEnd, 6), version: d.contract.version })).status).toBe(409);
    expect((await detail(k.id)).charges).toHaveLength(3);
  });

  it('التجديد ينشئ عقداً مرتبطاً ولا يُكرر، وتعديل القيمة يستبدل الدفعات غير المدفوعة فقط', async () => {
    const k = await newContract({ start_date: today, payment_frequency: 'quarterly' });
    const d = await detail(k.id);
    const ren = await admin.post(`/api/contracts/${k.id}/renew`, { end_date: addDays(addMonths(addDays(d.contract.end_date, 1), 12), -1), annual_rent_halalas: 2_600_000, payment_frequency: 'annual' });
    expect(ren.status, JSON.stringify(ren.data)).toBe(201);
    expect((await admin.post(`/api/contracts/${k.id}/renew`, { end_date: addMonths(d.contract.end_date, 24), annual_rent_halalas: 1, payment_frequency: 'annual' })).status).toBe(409);
    const rd = await detail(ren.data.id);
    expect(rd.contract.start_date).toBe(addDays(d.contract.end_date, 1));
    expect(rd.previous.id).toBe(k.id);
    // تعديل القيمة من الدفعة الثالثة
    const rc = await admin.post(`/api/contracts/${k.id}/rent-change`, { from_seq: 3, new_annual_rent_halalas: 3_000_000, reason: 'اتفاق جديد', version: d.contract.version });
    expect(rc.status, JSON.stringify(rc.data)).toBe(200);
    const d2 = await detail(k.id);
    const open = d2.charges.filter((x: any) => x.status === 'open');
    expect(open.map((x: any) => x.amount_halalas)).toEqual([600_000, 600_000, 750_000, 750_000]);
    expect(d2.charges.filter((x: any) => x.status === 'cancelled')).toHaveLength(2);
    expect(d2.totals.contract_value_halalas).toBe(2_700_000);
    expect(d2.events.find((e: any) => e.event === 'rent_change').snapshot_before).toContain('2400000');
  });
});

describe('التحصيل وسندات القبض', () => {
  let accountBank: string;
  beforeAll(async () => {
    const r = await admin.post('/api/cash-accounts', { name: 'بنك الراجحي – الحساب الجاري', kind: 'bank', bank_name: 'مصرف الراجحي', iban: 'SA0380000000608010167519' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    accountBank = r.data.id;
  });

  it('تحصيل جزئي ثم كامل مع صحة المتبقي وتسلسل السندات وعدم التكرار', async () => {
    const k = await newContract();
    const pay = (amount: number, extra: Record<string, unknown> = {}) =>
      admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: amount, method: 'cash', cash_account_id: 'cash_main', ...extra });
    const r1 = await pay(500_000);
    expect(r1.status, JSON.stringify(r1.data)).toBe(201);
    let d = await detail(k.id);
    expect(d.charges[0]).toMatchObject({ paid_halalas: 500_000, state: 'overdue' });
    expect(d.totals).toMatchObject({ paid_halalas: 500_000, remaining_halalas: 1_900_000 });
    const r2 = await pay(700_000);
    d = await detail(k.id);
    expect(d.charges[0]).toMatchObject({ paid_halalas: 1_200_000, state: 'paid' });
    expect(d.totals.remaining_halalas).toBe(1_200_000);
    const num = (s: string) => Number(s.slice(2));
    expect(num(r2.data.receipt_number)).toBe(num(r1.data.receipt_number) + 1);
    // سداد مسبق للدفعة القادمة + لا يتجاوز المتبقي
    expect((await pay(1_200_001)).status).toBe(400);
    expect((await pay(1_200_000, { method: 'bank_transfer', cash_account_id: accountBank, reference: 'TRX-1' })).status).toBe(201);
    d = await detail(k.id);
    expect(d.totals.remaining_halalas).toBe(0);
    expect(d.charges.every((x: any) => x.state === 'paid')).toBe(true);
    expect((await pay(100)).status).toBe(400);
    // الوحدة لم تعد متأخرة
    expect((await admin.get('/api/units/' + k.unit_id)).data.unit.flags).not.toContain('overdue');
  });

  it('قواعد طرق الدفع والحسابات والتواريخ', async () => {
    const k = await newContract();
    const base = { contract_id: k.id, paid_on: today, amount_halalas: 1000 };
    expect((await admin.post('/api/receipts', { ...base, method: 'bank_transfer', cash_account_id: accountBank })).status).toBe(400); // بلا مرجع
    expect((await admin.post('/api/receipts', { ...base, method: 'cash', cash_account_id: accountBank })).status).toBe(400);
    expect((await admin.post('/api/receipts', { ...base, method: 'cash', cash_account_id: 'cash_main', paid_on: addDays(today, 3) })).status).toBe(400);
  });

  it('سداد عدة استحقاقات بدفعة واحدة مع توزيع يدوي', async () => {
    const k = await newContract({ payment_frequency: 'monthly', start_date: addMonths(today, -3) });
    const d = await detail(k.id);
    const [c1, c2, c3] = d.charges;
    const bad = await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 300_000, method: 'cash', cash_account_id: 'cash_main', allocations: [{ charge_id: c1.id, amount_halalas: 250_000 }, { charge_id: c2.id, amount_halalas: 50_000 }] });
    expect(bad.status).toBe(400); // 250,000 > 200,000
    const ok = await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 450_000, method: 'cash', cash_account_id: 'cash_main', allocations: [{ charge_id: c1.id, amount_halalas: 200_000 }, { charge_id: c2.id, amount_halalas: 200_000 }, { charge_id: c3.id, amount_halalas: 50_000 }] });
    expect(ok.status).toBe(201);
    const r = (await admin.get('/api/receipts/' + ok.data.id)).data;
    expect(r.allocations).toHaveLength(3);
    expect(r.receipt.amount_words).toBe('أربعة آلاف وخمسمائة ريال سعودي فقط لا غير');
    expect(r.waqf_name).toBe('وقف الراجحي');
  });

  it('قاعدة البيانات نفسها تمنع تجاوز قيمة الاستحقاق وتعديل أو حذف السندات', async () => {
    const k = await newContract();
    const d = await detail(k.id);
    const r = await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 1_200_000, method: 'cash', cash_account_id: 'cash_main' });
    await expect(DB().prepare('INSERT INTO receipt_allocations (receipt_id, charge_id, amount_halalas) VALUES (?, ?, 1)').bind(r.data.id, d.charges[0].id).run()).rejects.toThrow(/over_allocation|UNIQUE/);
    await expect(DB().prepare('UPDATE receipts SET amount_halalas = 1 WHERE id = ?').bind(r.data.id).run()).rejects.toThrow(/receipt_immutable/);
    await expect(DB().prepare('DELETE FROM receipts WHERE id = ?').bind(r.data.id).run()).rejects.toThrow(/receipt_immutable/);
    await expect(DB().prepare('DELETE FROM charges WHERE id = ?').bind(d.charges[0].id).run()).rejects.toThrow(/charge_immutable/);
  });

  it('إلغاء السند يتطلب صلاحية الاعتماد ويعيد المبلغ للمتبقي دون حذف الرقم', async () => {
    const k = await newContract();
    const r = await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 1_200_000, method: 'cash', cash_account_id: 'cash_main' });
    const { client: col } = await userClient(admin, 'collector_v', 'role_collector');
    expect((await col.post(`/api/receipts/${r.data.id}/void`, { reason: 'خطأ' })).status).toBe(403);
    expect((await col.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 100, method: 'cash', cash_account_id: 'cash_main' })).status).toBe(201);
    expect((await col.post('/api/contracts', {})).status).toBe(403);
    expect((await admin.post(`/api/receipts/${r.data.id}/void`, { reason: 'إدخال مكرر' })).status).toBe(200);
    expect((await admin.post(`/api/receipts/${r.data.id}/void`, { reason: 'مرة أخرى' })).status).toBe(409);
    const d = await detail(k.id);
    expect(d.totals.paid_halalas).toBe(100);
    const row = await DB().prepare('SELECT receipt_number, voided_at FROM receipts WHERE id = ?').bind(r.data.id).first<any>();
    expect(row.voided_at).not.toBeNull();
    // الدفعة تُعاد للسداد
    expect((await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 1_199_900, method: 'cash', cash_account_id: 'cash_main' })).status).toBe(201);
  });

  it('فسخ العقد يلغي الاستحقاقات المستقبلية غير المدفوعة ويتطلب صلاحية الاعتماد، ثم الإخلاء', async () => {
    const k = await newContract({ payment_frequency: 'quarterly' });
    const d = await detail(k.id);
    const { client: pm } = await userClient(admin, 'pm_close', 'role_property');
    expect((await pm.post(`/api/contracts/${k.id}/close`, { close_date: today, reason: 'رغبة المستأجر', version: d.contract.version })).status).toBe(403);
    expect((await admin.post(`/api/contracts/${k.id}/move-out`, { move_out_date: today, version: d.contract.version })).status).toBe(400);
    const r = await admin.post(`/api/contracts/${k.id}/close`, { close_date: today, reason: 'رغبة المستأجر', version: d.contract.version });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const d2 = await detail(k.id);
    expect(d2.contract.state).toBe('terminated');
    expect(d2.charges.filter((x: any) => x.status === 'open').every((x: any) => x.due_date <= today)).toBe(true);
    expect((await admin.post(`/api/contracts/${k.id}/move-out`, { move_out_date: today, handover_date: today, handover_notes: 'تم استلام المفاتيح', version: d2.contract.version })).status).toBe(200);
    const u = (await admin.get('/api/units/' + k.unit_id)).data.unit;
    expect(u.display_status).toBe('vacant');
    expect(u.flags).toContain('overdue'); // المتأخرات تبقى مستحقة بعد الفسخ
  });

  it('إلغاء استحقاق بموافقة مخولة، ولا يُلغى استحقاق مدفوع', async () => {
    const k = await newContract({ start_date: today });
    const d = await detail(k.id);
    await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: 100, method: 'cash', cash_account_id: 'cash_main' });
    expect((await admin.post(`/api/charges/${d.charges[0].id}/cancel`, { reason: 'x' })).status).toBe(409);
    expect((await admin.post(`/api/charges/${d.charges[1].id}/cancel`, { reason: 'خصم متفق عليه' })).status).toBe(200);
    expect((await detail(k.id)).charges[1].state).toBe('cancelled');
  });
});

describe('المؤشرات', () => {
  it('لوحة التحكم ونظرة المبنى تعرض الأرقام الحقيقية دون تكرار الإيراد', async () => {
    const ov = (await admin.get('/api/properties/prop_main/overview')).data.stats;
    const sum = (await admin.get('/api/dashboard/summary?property_id=prop_main')).data;
    const dbPaid = await DB().prepare('SELECT COALESCE(SUM(amount_halalas), 0) AS v FROM receipts WHERE voided_at IS NULL AND substr(paid_on, 1, 7) = ?').bind(today.slice(0, 7)).first<any>();
    expect(sum.kpis.collected_month_halalas).toBe(dbPaid.v);
    const allocated = await DB().prepare('SELECT COALESCE(SUM(a.amount_halalas), 0) AS v FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE r.voided_at IS NULL').first<any>();
    const received = await DB().prepare('SELECT COALESCE(SUM(amount_halalas), 0) AS v FROM receipts WHERE voided_at IS NULL').first<any>();
    expect(allocated.v).toBe(received.v); // كل ريال محصل موزع مرة واحدة فقط
    expect(ov.rented).toBeGreaterThan(0);
    expect(ov.contracted_annual_rent_halalas).toBe(sum.kpis.contracted_annual_halalas);
    expect(ov.arrears_halalas).toBe(sum.kpis.arrears_halalas);
    expect(sum.monthly).toHaveLength(12);
  });

  it('الوحدة القريبة من الانتهاء تظهر بتنبيهين عند التأخر أيضاً', async () => {
    const start = addDays(addMonths(today, -11), 0);
    const k = await newContract({ start_date: start, end_date: addDays(today, 20) });
    const u = (await admin.get('/api/units/' + k.unit_id)).data.unit;
    expect(u.flags).toEqual(expect.arrayContaining(['expiring', 'overdue']));
    expect(u.display_status).toBe('rented');
    expect(u.days_to_expiry).toBe(20);
    const sum = (await admin.get('/api/dashboard/summary')).data;
    expect(sum.expiring.find((x: any) => x.id === k.id)?.days_left).toBe(20);
  });
});

describe('إعدادات الإيجار', () => {
  it('تعديل مدة التنبيه ينعكس على الوحدات ويُسجل، ويُرفض لغير المخول وللقيم الخاطئة', async () => {
    expect((await admin.get('/api/settings/leasing')).data.expiry_warning_days).toBe(90);
    expect((await admin.put('/api/settings/leasing', { expiry_warning_days: 3 })).status).toBe(400);
    // عقد ينتهي بعد ~100 يوم: غير قريب الانتهاء عند 90، وقريب عند 120
    const start = addDays(addMonths(today, -12), 101);
    const k = await newContract({ start_date: start });
    const flags = async () => (await admin.get('/api/units/' + k.unit_id)).data.unit.flags as string[];
    expect(await flags()).not.toContain('expiring');
    expect((await admin.put('/api/settings/leasing', { expiry_warning_days: 120 })).status).toBe(200);
    expect(await flags()).toContain('expiring');
    const { client: viewer } = await userClient(admin, 'viewer_set', 'role_viewer');
    expect((await viewer.put('/api/settings/leasing', { expiry_warning_days: 60 })).status).toBe(403);
    const audit = await DB().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'settings' AND entity_id = 'leasing'").first<{ n: number }>();
    expect(audit!.n).toBe(1);
    await admin.put('/api/settings/leasing', { expiry_warning_days: 90 });
  });
});
