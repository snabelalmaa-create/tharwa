import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { adminClient, Client, userClient } from './helpers';
import { addDays, addMonths, todayRiyadh } from '../shared/dates';
import { DEFAULT_ALERT_SETTINGS } from '../shared/alerts';
import { REPORTS } from '../shared/reports';

const DB = () => (env as any).DB as D1Database;
const today = todayRiyadh();
let admin: Client;
let floorId: string;
let maintAcc: string;
let vendorId: string;
let n = 0;

async function newUnit(type: 'apartment' | 'shop' = 'apartment') {
  const r = await admin.post('/api/units', { property_id: 'prop_main', floor_id: floorId, unit_type: type, unit_number: `P4-${++n}`, area_sqm: 100 });
  expect(r.status).toBe(201);
  return r.data.id as string;
}
async function newContract(type: 'apartment' | 'shop' = 'apartment', monthsAgo = 2, freq = 'semiannual') {
  const unit_id = await newUnit(type);
  const t = await admin.post('/api/tenants', { tenant_type: 'individual', name: `مستأجر المرحلة الرابعة ${++n}`, mobile: '0500000000' });
  const start = addMonths(today, -monthsAgo);
  const r = await admin.post('/api/contracts', {
    unit_id, tenant_id: t.data.id, start_date: start, end_date: addDays(addMonths(start, 12), -1),
    annual_rent_halalas: 1_200_000, payment_frequency: freq, deposit_halalas: 0,
  });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return { id: r.data.id as string, unit_id, tenant_id: t.data.id as string };
}
const alertSettings = (over: Record<string, unknown> = {}) => ({ ...DEFAULT_ALERT_SETTINGS, ...over });

beforeAll(async () => {
  admin = await adminClient();
  floorId = (await admin.post('/api/floors', { property_id: 'prop_main', name: 'دور المرحلة الرابعة', level: 2 })).data.id;
  maintAcc = (await admin.get('/api/expenses/accounts')).data.accounts.find((a: any) => a.system_key === 'exp_maintenance').id;
  vendorId = (await admin.post('/api/vendors', { name: 'مورد الاختبار', service: 'كهرباء' })).data.id;
});

describe('اعتماد المصروفات', () => {
  it('ما يتجاوز الحد ينتظر الاعتماد ولا يُرحّل ولا يُدفع حتى يُعتمد', async () => {
    expect((await admin.put('/api/settings/alerts', alertSettings({ expense_approval_threshold_halalas: 100_000 }))).status).toBe(200);
    const acc = (await userClient(admin, 'p4_acc', 'role_accountant', [{ permission: 'expenses.approve', effect: 'deny' }])).client;
    const base = { expense_date: today, account_id: maintAcc, description: 'إصلاح لوحة كهرباء', amount_halalas: 250_000, vat_halalas: 0 };

    // مع دفع فوري: مرفوض. بلا مورد: مرفوض
    expect((await acc.post('/api/expenses', { ...base, vendor_id: vendorId, payment: { paid_on: today, method: 'cash', cash_account_id: 'cash_main' } })).status).toBe(400);
    expect((await acc.post('/api/expenses', base)).status).toBe(400);

    const e = await acc.post('/api/expenses', { ...base, vendor_id: vendorId });
    expect(e.status, JSON.stringify(e.data)).toBe(201);
    expect(e.data.approval_status).toBe('pending');
    await admin.get('/api/accounting/journal');
    const posted = async () => (await DB().prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'expense' AND source_id = ?").bind(e.data.id).first<any>()).n;
    expect(await posted()).toBe(0);
    // الدفع قبل الاعتماد مرفوض (الخادم وقاعدة البيانات)
    expect((await admin.post(`/api/expenses/${e.data.id}/payments`, { paid_on: today, amount_halalas: 250_000, method: 'cash', cash_account_id: 'cash_main' })).status).toBe(400);
    await expect(DB().prepare("INSERT INTO expense_payments (id, payment_number, expense_id, paid_on, amount_halalas, method, cash_account_id) VALUES ('x', 'PV-X', ?, ?, 1, 'cash', 'cash_main')").bind(e.data.id, today).run()).rejects.toThrow(/expense_not_approved/);

    // من لا يملك الاعتماد لا يعتمد، والرفض يتطلب سبباً
    expect((await acc.post(`/api/expenses/${e.data.id}/decision`, { decision: 'approved' })).status).toBe(403);
    expect((await admin.post(`/api/expenses/${e.data.id}/decision`, { decision: 'rejected' })).status).toBe(400);

    // تنبيه "مصروف ينتظر الاعتماد" يظهر للمعتمد فقط
    const al = (await admin.get('/api/notifications')).data.alerts;
    expect(al.some((a: any) => a.type === 'expense_pending' && a.link === `/expenses/${e.data.id}`)).toBe(true);
    expect((await acc.get('/api/notifications')).data.alerts.some((a: any) => a.type === 'expense_pending')).toBe(false);

    expect((await admin.post(`/api/expenses/${e.data.id}/decision`, { decision: 'approved', note: 'معتمد' })).status).toBe(200);
    expect((await admin.post(`/api/expenses/${e.data.id}/decision`, { decision: 'rejected', note: 'x' })).status).toBe(400); // قرار واحد
    expect(await posted()).toBe(1);
    expect((await admin.post(`/api/expenses/${e.data.id}/payments`, { paid_on: today, amount_halalas: 250_000, method: 'cash', cash_account_id: 'cash_main' })).status).toBe(201);
    // لا تراجع عن الاعتماد على مستوى قاعدة البيانات
    await expect(DB().prepare("UPDATE expenses SET approval_status = 'pending' WHERE id = ?").bind(e.data.id).run()).rejects.toThrow(/expense_immutable/);

    // المرفوض لا يُرحّل أبداً ولا يظهر في الأرصدة
    const r = await acc.post('/api/expenses', { ...base, vendor_id: vendorId, description: 'طلب مرفوض' });
    expect((await admin.post(`/api/expenses/${r.data.id}/decision`, { decision: 'rejected', note: 'غير ضروري' })).status).toBe(200);
    await admin.get('/api/accounting/journal');
    expect((await DB().prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_id = ?").bind(r.data.id).first<any>()).n).toBe(0);
    const audit = await DB().prepare("SELECT action FROM audit_log WHERE entity = 'expense' AND entity_id = ? ORDER BY id").bind(r.data.id).all<any>();
    expect(audit.results.map((x: any) => x.action)).toEqual(['create', 'reject']);

    // من يملك الاعتماد يُسجل مباشرة معتمداً، وتعطيل الحد يعيد السلوك السابق
    expect((await admin.post('/api/expenses', { ...base, vendor_id: vendorId })).data.approval_status).toBe('approved');
    await admin.put('/api/settings/alerts', alertSettings());
    expect((await acc.post('/api/expenses', { ...base, vendor_id: vendorId })).data.approval_status).toBe('approved');
  });
});

describe('الحوكمة الوقفية', () => {
  it('السجلات والالتزامات المتكررة والأرشفة دون حذف', async () => {
    expect((await admin.post('/api/governance', { kind: 'obligation', title: 'زكاة', record_date: today })).status).toBe(400); // بلا استحقاق
    expect((await admin.post('/api/governance', { kind: 'decision', title: 'قرار', record_date: addDays(today, 3) })).status).toBe(400); // مستقبلي
    expect((await admin.post('/api/governance', { kind: 'decision', title: 'قرار', record_date: today, recurrence: 'monthly' })).status).toBe(400);

    const deed = await admin.post('/api/governance', { kind: 'deed', title: 'صك الوقف', reference: '123/أ', record_date: '2020-01-01' });
    expect(deed.status).toBe(201);
    const due = addDays(today, 10);
    const ob = await admin.post('/api/governance', { kind: 'obligation', title: 'صرف غلة المستحقين', record_date: today, due_date: due, recurrence: 'quarterly', amount_halalas: 500_000, party: 'المستحقون' });
    expect(ob.status).toBe(201);

    const list = (await admin.get('/api/governance')).data;
    expect(list.counts.obligation).toBe(1);
    const rec = list.records.find((r: any) => r.id === ob.data.id);
    expect(rec.record_number).toMatch(/^GV-/);

    // تنبيه اقتراب الالتزام
    expect((await admin.get('/api/notifications')).data.alerts.some((a: any) => a.type === 'obligation_due' && a.link === `/governance/${ob.data.id}`)).toBe(true);

    // المشاهد لا يُنشئ
    const viewer = (await userClient(admin, 'p4_viewer', 'role_viewer')).client;
    expect((await viewer.get('/api/governance')).status).toBe(200);
    expect((await viewer.post('/api/governance', { kind: 'decision', title: 'x', record_date: today })).status).toBe(403);

    // الإنجاز ينشئ الاستحقاق التالي ذرياً
    const done = await admin.post(`/api/governance/${ob.data.id}/complete`, { version: rec.version, note: 'تم الصرف' });
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    const next = (await admin.get('/api/governance/' + done.data.next_id)).data.record;
    expect(next.due_date).toBe(addMonths(due, 3));
    expect(next.status).toBe('active');
    expect((await admin.post(`/api/governance/${ob.data.id}/complete`, { version: rec.version + 1 })).status).toBe(400);
    expect((await admin.put('/api/governance/' + ob.data.id, { version: rec.version + 1, kind: 'obligation', title: 'x', record_date: today, due_date: due })).status).toBe(400);

    // تعارض الإصدار
    const d = (await admin.get('/api/governance/' + deed.data.id)).data.record;
    expect((await admin.put('/api/governance/' + deed.data.id, { version: d.version, kind: 'deed', title: 'صك الوقف المحدث', record_date: '2020-01-01' })).status).toBe(200);
    expect((await admin.put('/api/governance/' + deed.data.id, { version: d.version, kind: 'deed', title: 'قديم', record_date: '2020-01-01' })).status).toBe(409);

    // لا حذف، بل أرشفة بسبب
    await expect(DB().prepare('DELETE FROM governance_records WHERE id = ?').bind(deed.data.id).run()).rejects.toThrow(/governance_immutable/);
    expect((await admin.post(`/api/governance/${deed.data.id}/archive`, { version: d.version + 1 })).status).toBe(400);
    expect((await admin.post(`/api/governance/${deed.data.id}/archive`, { version: d.version + 1, reason: 'استُبدل بصك محدث' })).status).toBe(200);
    expect((await admin.get('/api/governance')).data.records.some((r: any) => r.id === deed.data.id)).toBe(false);
    expect((await admin.get('/api/governance?status=archived')).data.records.some((r: any) => r.id === deed.data.id)).toBe(true);

    // سجل الاعتمادات من سجل التدقيق
    const ap = (await admin.get('/api/governance/approvals')).data.entries;
    expect(ap.some((e: any) => e.action === 'complete' && e.entity_id === ob.data.id)).toBe(true);
    expect(ap.some((e: any) => e.action === 'archive' && e.entity_id === deed.data.id)).toBe(true);
    const hist = (await admin.get('/api/governance/' + deed.data.id)).data.history;
    expect(hist.map((h: any) => h.action)).toEqual(['create', 'update', 'archive']);
  });
});

describe('مركز التنبيهات', () => {
  it('يحسب من البيانات الفعلية ويحترم الصلاحيات والأدوار والحالة', async () => {
    const k = await newContract('apartment', 4, 'monthly'); // دفعات شهرية متأخرة
    let res = (await admin.get('/api/notifications')).data;
    const od = res.alerts.find((a: any) => a.type === 'overdue' && a.link === `/contracts/${k.id}`);
    expect(od).toBeTruthy();
    expect(res.channels).toEqual({ in_app: true, email: false, whatsapp: false });

    // المحصل يرى المتأخرات، ومسؤول الصيانة لا يراها
    const col = (await userClient(admin, 'p4_col', 'role_collector')).client;
    const tech = (await userClient(admin, 'p4_tech', 'role_maint')).client;
    expect((await col.get('/api/notifications')).data.alerts.some((a: any) => a.key === od.key)).toBe(true);
    expect((await tech.get('/api/notifications')).data.alerts.some((a: any) => a.type === 'overdue')).toBe(false);

    // حصر التنبيه في أدوار محددة من الإعدادات
    await admin.put('/api/settings/alerts', alertSettings({ roles: { ...DEFAULT_ALERT_SETTINGS.roles, overdue: ['admin'] } }));
    expect((await col.get('/api/notifications')).data.alerts.some((a: any) => a.type === 'overdue')).toBe(false);
    expect((await admin.get('/api/notifications')).data.alerts.some((a: any) => a.type === 'overdue')).toBe(true);
    expect((await admin.put('/api/settings/alerts', alertSettings({ roles: { ...DEFAULT_ALERT_SETTINGS.roles, overdue: ['nope'] } }))).status).toBe(400);
    expect((await col.put('/api/settings/alerts', alertSettings())).status).toBe(403);
    // تعطيل نوع
    await admin.put('/api/settings/alerts', alertSettings({ enabled: { ...DEFAULT_ALERT_SETTINGS.enabled, overdue: false } }));
    expect((await admin.get('/api/notifications')).data.alerts.some((a: any) => a.type === 'overdue')).toBe(false);
    await admin.put('/api/settings/alerts', alertSettings());

    // مقروء / مخفي لكل مستخدم على حدة
    const before = (await admin.get('/api/notifications/count')).data.unread;
    expect((await admin.post('/api/notifications/state', { keys: [od.key], state: 'read' })).status).toBe(200);
    expect((await admin.get('/api/notifications/count')).data.unread).toBe(before - 1);
    await admin.post('/api/notifications/state', { keys: [od.key], state: 'dismissed' });
    res = (await admin.get('/api/notifications')).data;
    expect(res.alerts.some((a: any) => a.key === od.key)).toBe(false);
    expect((await admin.get('/api/notifications?all=1')).data.alerts.find((a: any) => a.key === od.key).state).toBe('dismissed');
    expect((await col.get('/api/notifications')).data.alerts.find((a: any) => a.key === od.key).state).toBe('new');
    // مفاتيح غير موجودة لا تُخزّن
    expect((await admin.post('/api/notifications/state', { keys: ['fake:1'], state: 'read' })).data.updated).toBe(0);

    // سداد المتأخر يغيّر مفتاح التنبيه أو يزيله
    const ch = (await admin.get('/api/contracts/' + k.id)).data.charges.filter((x: any) => x.due_date < addDays(today, -10));
    const owed = ch.reduce((s: number, x: any) => s + x.amount_halalas - x.paid_halalas, 0);
    await admin.post('/api/receipts', { contract_id: k.id, paid_on: today, amount_halalas: owed, method: 'cash', cash_account_id: 'cash_main' });
    const after = (await admin.get('/api/notifications?all=1')).data.alerts.filter((a: any) => a.type === 'overdue' && a.link === `/contracts/${k.id}`);
    expect(after.every((a: any) => a.key !== od.key)).toBe(true);

    // الوحدة الشاغرة وتأخر الصيانة وقرب الاستحقاق
    await admin.put('/api/settings/alerts', alertSettings({ vacant_days: 1, maintenance_late_days: 1, due_soon_days: 40 }));
    await DB().prepare("UPDATE units SET created_at = '2024-01-01T00:00:00.000Z' WHERE id = ?").bind(await newUnit('shop')).run();
    const m = await admin.post('/api/maintenance', { title: 'إنارة الممر', reported_on: addDays(today, -5) });
    expect(m.status).toBe(201);
    res = (await admin.get('/api/notifications')).data;
    expect(res.alerts.some((a: any) => a.type === 'vacant_unit')).toBe(true);
    expect(res.alerts.some((a: any) => a.type === 'maintenance_late' && a.link === `/maintenance/${m.data.id}`)).toBe(true);
    expect(res.alerts.some((a: any) => a.type === 'rent_due_soon')).toBe(true);
    await admin.put('/api/settings/alerts', alertSettings());
  });

  it('تقييم المورد عند إنجاز طلب الصيانة', async () => {
    const m = await admin.post('/api/maintenance', { title: 'مضخة المياه', reported_on: today, vendor_id: vendorId });
    let d = (await admin.get('/api/maintenance/' + m.data.id)).data.request;
    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.version, status: 'in_progress', vendor_rating: 4 })).status).toBe(400);
    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.version, status: 'completed', resolution: 'تم', vendor_rating: 6 })).status).toBe(400);
    expect((await admin.post(`/api/maintenance/${m.data.id}/status`, { version: d.version, status: 'completed', resolution: 'تم', vendor_rating: 4 })).status).toBe(200);
    d = (await admin.get('/api/maintenance/' + m.data.id)).data.request;
    expect(d.vendor_rating).toBe(4);
    const vp = (await admin.get(`/api/reports/vendor_performance?from=${addDays(today, -30)}&to=${today}`)).data;
    expect(vp.rows.find((r: any) => r.vendor_id === vendorId).rating).toBe(4);
  });
});

describe('مركز التقارير', () => {
  it('التقارير الثمانية عشر تعمل وأرقامها تطابق المحاسبة', async () => {
    await newContract('shop', 3);
    await admin.get('/api/accounting/journal');
    const cat = (await admin.get('/api/reports')).data;
    expect(cat.reports.length).toBe(18);
    expect(Object.keys(REPORTS).length).toBe(18);
    const from = `${today.slice(0, 4)}-01-01`;
    for (const key of Object.keys(REPORTS)) {
      const r = await admin.get(`/api/reports/${key}?from=${addMonths(from, -12)}&to=${today}&group=month`);
      expect(r.status, key + ' ' + JSON.stringify(r.data)).toBe(200);
      expect(r.data.title).toBe(REPORTS[key].title);
      expect(Array.isArray(r.data.rows)).toBe(true);
      for (const row of r.data.rows) for (const c of r.data.columns) if (c.type === 'money' && row[c.key] != null) expect(Number.isInteger(row[c.key]), `${key}.${c.key}`).toBe(true);
    }
    const q = `from=${addMonths(from, -12)}&to=${today}`;
    // صافي الدخل = قائمة الدخل
    const ni = (await admin.get(`/api/reports/net_income?${q}`)).data;
    const is = (await admin.get(`/api/accounting/reports/income-statement?${q}`)).data;
    expect(ni.totals.revenue).toBe(is.total_revenue);
    expect(ni.totals.expenses).toBe(is.total_expenses);
    // أرصدة النقد = مجموع حسابات النقد في الأستاذ، والتدفقات تنتهي بنفس الرصيد
    const cb = (await admin.get(`/api/reports/cash_balances?${q}`)).data;
    const gl = await DB().prepare('SELECT COALESCE(SUM(l.debit_halalas - l.credit_halalas), 0) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id IN (SELECT gl_account_id FROM cash_accounts) AND e.entry_date <= ?').bind(today).first<any>();
    expect(cb.totals.closing).toBe(gl.v);
    expect((await admin.get(`/api/reports/cash_flow?${q}`)).data.totals.closing).toBe(gl.v);
    expect((await admin.get(`/api/reports/cash_flow?${q}&group=source`)).data.totals.net).toBe(gl.v - cb.totals.opening);
    // المتأخرات حسب المستأجر = متأخرات لوحة التحكم
    const ar = (await admin.get('/api/reports/arrears')).data;
    const dash = (await admin.get('/api/dashboard/summary')).data;
    expect(ar.totals.overdue).toBe(dash.kpis.arrears_halalas);
    // مقارنة الأنواع = مجموع الإيرادات حسب الوحدة
    const tc = (await admin.get(`/api/reports/type_comparison?${q}`)).data;
    const rbu = (await admin.get(`/api/reports/revenue_by_unit?${q}`)).data;
    expect(tc.totals.revenue).toBe(rbu.totals.revenue);
    expect(tc.totals.units).toBe(rbu.rows.length);
    // المرشحات
    const shops = (await admin.get('/api/reports/occupancy?type=shop')).data;
    expect(shops.rows.every((r: any) => r.type === 'محل')).toBe(true);
    expect((await admin.get('/api/reports/due?from=2026-05-01&to=2026-01-01')).status).toBe(400);
    expect((await admin.get('/api/reports/nope')).status).toBe(404);
  });

  it('الصلاحيات والتصدير المسجل', async () => {
    const tech = (await userClient(admin, 'p4_tech2', 'role_maint')).client;
    const keys = (await tech.get('/api/reports')).data.reports.map((r: any) => r.key);
    expect(keys).toContain('maintenance');
    expect(keys).not.toContain('arrears');
    expect((await tech.get('/api/reports/arrears')).status).toBe(403);
    expect((await tech.get('/api/reports/maintenance?format=csv')).status).toBe(403); // بلا صلاحية تصدير

    const csv = await admin.req('GET', '/api/reports/arrears?format=csv');
    expect(csv.status).toBe(200);
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csv.data as ArrayBuffer);
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('المتأخرات حسب المستأجر');
    expect(text).toContain('المستخدم: مدير النظام');
    const log = await DB().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'export' AND entity = 'report' AND entity_id = 'arrears'").first<any>();
    expect(log.n).toBe(1);
  });
});

describe('سجل التدقيق', () => {
  it('البحث والتصدير المسجل بصلاحية', async () => {
    const r = (await admin.get('/api/audit?q=' + encodeURIComponent('صرف غلة'))).data;
    expect(r.entries.length).toBeGreaterThan(0);
    expect(r.entries.every((e: any) => /صرف غلة/.test(e.summary))).toBe(true);
    const csv = await admin.req('GET', '/api/audit?format=csv&entity=governance');
    expect(csv.status).toBe(200);
    expect(new TextDecoder().decode(csv.data as ArrayBuffer)).toContain('صك الوقف');
    expect((await DB().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'export' AND entity = 'audit'").first<any>()).n).toBe(1);
    const viewer = (await userClient(admin, 'p4_aud', 'role_supervisor', [{ permission: 'audit.export', effect: 'deny' }])).client;
    expect((await viewer.req('GET', '/api/audit?format=csv')).status).toBe(403);
  });
});
