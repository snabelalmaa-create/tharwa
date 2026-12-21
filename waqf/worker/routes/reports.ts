// مركز التقارير: 18 تقريراً تُحسب من البيانات الفعلية فقط.
// كل تقرير يتطلب reports.view وصلاحية بياناته؛ والتصدير (CSV/Excel) يتطلب reports.export ويُسجّل في سجل التدقيق.
import { Hono } from 'hono';
import type { AppContext, AppEnv } from '../types';
import { can, requirePerm } from '../lib/auth';
import { badRequest, forbidden, notFound } from '../lib/http';
import { auditStmt, getSetting } from '../lib/db';
import { decorateUnit, loadLeasing, UNIT_SELECT } from '../lib/units';
import { addDays, daysBetween, isValidDate, todayRiyadh } from '../../shared/dates';
import { type DisplayStatus, CHARGE_STATES, CONTRACT_STATES, chargeStateOf, contractStateOf, DISPLAY_STATUSES, MAINT_CATEGORIES, MAINT_PRIORITIES, MAINT_STATUSES, PAYMENT_METHODS, UNIT_TYPES } from '../../shared/domain';
import { REPORTS, type ReportColumn, type ReportResult } from '../../shared/reports';

export const reports = new Hono<AppEnv>();

interface Params { from: string; to: string; date: string; type?: 'apartment' | 'shop'; unit_id?: string; status?: string; days: number; group: 'month' | 'year' | 'source'; periodGiven: boolean }

function readParams(q: Record<string, string>, today: string): Params {
  const periodGiven = !!(q.from || q.to);
  const from = q.from && isValidDate(q.from) ? q.from : `${today.slice(0, 4)}-01-01`;
  const to = q.to && isValidDate(q.to) ? q.to : today;
  if (from > to) throw badRequest('بداية الفترة بعد نهايتها');
  if (daysBetween(from, to) > 366 * 10) throw badRequest('الفترة طويلة جداً (الحد 10 سنوات)');
  return {
    from, to, periodGiven,
    date: q.date && isValidDate(q.date) ? q.date : today,
    type: q.type === 'apartment' || q.type === 'shop' ? q.type : undefined,
    unit_id: q.unit_id || undefined,
    status: q.status || undefined,
    days: Math.min(365, Math.max(1, Number(q.days) || 0)) || 0,
    group: q.group === 'year' ? 'year' : q.group === 'source' ? 'source' : 'month',
  };
}

const col = (key: string, label: string, type: ReportColumn['type'] = 'text', link?: string): ReportColumn => ({ key, label, type, ...(link ? { link } : {}) });
const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
const totalsOf = (rows: any[], keys: string[], label: Record<string, string>) => Object.fromEntries([...Object.entries(label), ...keys.map((k) => [k, sum(rows, k)])]);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const typeF = (p: Params, alias = 'u') => (p.type ? ` AND ${alias}.unit_type = '${p.type}'` : ''); // قيمة من قائمة مغلقة فقط
const unitF = (p: Params, alias = 'u') => (p.unit_id ? { sql: ` AND ${alias}.id = ?`, args: [p.unit_id] } : { sql: '', args: [] as unknown[] });
const SOURCE_LABELS: Record<string, string> = {
  receipt: 'تحصيل الإيجارات', receipt_void: 'إلغاء سندات قبض', payment: 'سداد المصروفات', payment_void: 'إلغاء سندات صرف',
  deposit: 'تأمينات العقود', deposit_void: 'إلغاء حركات تأمين', manual: 'قيود يدوية', reversal: 'قيود عكسية',
};

async function units(c: AppContext, p: Params, typeOverride?: 'apartment' | 'shop') {
  const ctx = await loadLeasing(c.env.DB);
  const t = typeOverride ?? p.type;
  const { results } = await c.env.DB.prepare(
    `SELECT ${UNIT_SELECT} FROM units u JOIN floors f ON f.id = u.floor_id WHERE u.is_archived = 0 ${t ? `AND u.unit_type = '${t}'` : ''} ORDER BY f.level, u.unit_number`,
  ).all();
  return { ctx, list: (results as any[]).map((u) => decorateUnit(u, ctx)) };
}

type Builder = (c: AppContext, p: Params, today: string) => Promise<Omit<ReportResult, 'key' | 'title' | 'params' | 'generated_at'>>;

const unitList = (type: 'apartment' | 'shop'): Builder => async (c, p) => {
  const { list } = await units(c, p, type);
  const rows = list.filter((u) => !p.status || u.display_status === p.status).map((u) => ({
    unit_id: u.id, unit_number: u.unit_number, floor: u.floor_name, area: u.area_sqm, rooms: type === 'apartment' ? u.rooms : u.allowed_activity,
    status: DISPLAY_STATUSES[u.display_status as DisplayStatus].label, tenant: u.tenant_name, contract_end: u.contract_end,
    listed_rent: u.annual_rent_halalas, contract_rent: u.contract_annual_rent_halalas, balance: u.balance_halalas, overdue: u.overdue_halalas,
  }));
  const rented = rows.filter((r) => r.status === DISPLAY_STATUSES.rented.label).length;
  return {
    columns: [col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('floor', 'الدور'), col('area', 'المساحة م²', 'number'), col('rooms', type === 'apartment' ? 'الغرف' : 'النشاط المسموح', type === 'apartment' ? 'number' : 'text'),
      col('status', 'الحالة'), col('tenant', 'المستأجر'), col('contract_end', 'نهاية العقد', 'date'), col('listed_rent', 'الإيجار المعلن سنوياً', 'money'),
      col('contract_rent', 'إيجار العقد سنوياً', 'money'), col('balance', 'المستحق غير المسدد', 'money'), col('overdue', 'المتأخر', 'money')],
    rows,
    totals: totalsOf(rows, ['contract_rent', 'balance', 'overdue'], { unit_number: `الإجمالي (${rows.length})` }),
    summary: [
      { label: 'عدد الوحدات', value: rows.length, type: 'number' },
      { label: 'المؤجرة', value: rented, type: 'number' },
      { label: 'الإيجارات التعاقدية السنوية', value: sum(rows, 'contract_rent'), type: 'money' },
      { label: 'المتأخرات', value: sum(rows, 'overdue'), type: 'money' },
    ],
  };
};

const BUILDERS: Record<string, Builder> = {
  // 1) التقرير الشامل للمبنى
  building: async (c, p) => {
    const db = c.env.DB;
    const { list } = await units(c, p);
    const floors = new Map<string, any>();
    for (const u of list) {
      const f = floors.get(u.floor_id) ?? { floor: u.floor_name, level: u.floor_level, apartments: 0, shops: 0, rented: 0, vacant: 0, other: 0, rentable: 0, contract_rent: 0, overdue: 0 };
      u.unit_type === 'shop' ? f.shops++ : f.apartments++;
      if (u.display_status === 'rented') f.rented++; else if (u.display_status === 'vacant') f.vacant++; else f.other++;
      if (u.display_status !== 'unavailable') f.rentable++;
      f.contract_rent += u.contract_annual_rent_halalas ?? 0;
      f.overdue += u.overdue_halalas;
      floors.set(u.floor_id, f);
    }
    const rows = [...floors.values()].sort((a, b) => a.level - b.level).map((f) => ({ ...f, occupancy: pct(f.rented, f.rentable) }));
    const [col1, acc, exp, maint] = await db.batch([
      db.prepare('SELECT COALESCE(SUM(amount_halalas), 0) AS v FROM receipts WHERE voided_at IS NULL AND paid_on BETWEEN ? AND ?').bind(p.from, p.to),
      db.prepare(`SELECT COALESCE(SUM(CASE WHEN a.type = 'revenue' THEN l.credit_halalas - l.debit_halalas END), 0) AS rev,
                         COALESCE(SUM(CASE WHEN a.type = 'expense' THEN l.debit_halalas - l.credit_halalas END), 0) AS exp
                  FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.entry_date BETWEEN ? AND ?`).bind(p.from, p.to),
      db.prepare(`SELECT COALESCE(SUM(amount_halalas), 0) AS v FROM expenses WHERE voided_at IS NULL AND approval_status = 'approved' AND expense_date BETWEEN ? AND ?`).bind(p.from, p.to),
      db.prepare(`SELECT COUNT(*) AS n FROM maintenance_requests WHERE status IN ('open','in_progress','on_hold')`),
    ]);
    const due = await db.prepare(`SELECT COALESCE(SUM(amount_halalas), 0) AS due, COALESCE(SUM(MIN(paid_halalas, amount_halalas)), 0) AS paid FROM v_charges WHERE status = 'open' AND is_opening = 0 AND due_date BETWEEN ? AND ?`)
      .bind(p.from, p.to < todayRiyadh() ? p.to : todayRiyadh()).first<any>();
    const rentable = list.filter((u) => u.display_status !== 'unavailable').length;
    const rented = list.filter((u) => u.display_status === 'rented').length;
    const a = acc.results[0] as any;
    const summary: NonNullable<ReportResult['summary']> = [
      { label: 'إجمالي الوحدات', value: list.length, type: 'number' },
      { label: 'الشقق / المحلات', value: `${list.filter((u) => u.unit_type === 'apartment').length} / ${list.filter((u) => u.unit_type === 'shop').length}`, type: 'text' },
      { label: 'نسبة الإشغال', value: pct(rented, rentable), type: 'pct' },
      { label: 'الإيجارات التعاقدية السنوية', value: sum(rows, 'contract_rent'), type: 'money' },
      { label: 'المحصل خلال الفترة', value: (col1.results[0] as any).v, type: 'money' },
      { label: 'نسبة التحصيل للفترة', value: pct(due.paid, due.due), type: 'pct' },
      { label: 'المتأخرات الحالية', value: sum(rows, 'overdue'), type: 'money' },
      { label: 'طلبات صيانة مفتوحة', value: (maint.results[0] as any).n, type: 'number' },
    ];
    if (can(c, 'accounting.view')) {
      summary.push({ label: 'الإيرادات (محاسبياً)', value: a.rev, type: 'money' }, { label: 'المصروفات (محاسبياً)', value: a.exp, type: 'money' }, { label: 'صافي الدخل', value: a.rev - a.exp, type: 'money' });
    } else if (can(c, 'expenses.view')) {
      summary.push({ label: 'المصروفات المعتمدة', value: (exp.results[0] as any).v, type: 'money' });
    }
    return {
      columns: [col('floor', 'الدور'), col('apartments', 'الشقق', 'number'), col('shops', 'المحلات', 'number'), col('rented', 'مؤجرة', 'number'), col('vacant', 'شاغرة', 'number'),
        col('other', 'أخرى', 'number'), col('occupancy', 'الإشغال', 'pct'), col('contract_rent', 'الإيجار التعاقدي السنوي', 'money'), col('overdue', 'المتأخرات', 'money')],
      rows,
      totals: { ...totalsOf(rows, ['apartments', 'shops', 'rented', 'vacant', 'other', 'contract_rent', 'overdue'], { floor: 'الإجمالي' }), occupancy: pct(rented, rentable) },
      summary,
      notes: ['الإشغال = المؤجرة ÷ الوحدات القابلة للتأجير.', 'الإيرادات والمصروفات المحاسبية من دفتر الأستاذ على أساس الاستحقاق.'],
    };
  },
  // 2، 3) الشقق والمحلات
  apartments: unitList('apartment'),
  shops: unitList('shop'),
  // 4) المؤجرة والشاغرة
  occupancy: async (c, p, today) => {
    const { list } = await units(c, p);
    const db = c.env.DB;
    const { results: last } = await db.prepare(`SELECT unit_id, MAX(COALESCE(move_out_date, end_date)) AS since FROM contracts WHERE status <> 'active' GROUP BY unit_id`).all<any>();
    const lastEnd = new Map(last.map((r: any) => [r.unit_id, r.since]));
    const rows = list.filter((u) => u.display_status === 'rented' || u.display_status === 'vacant').filter((u) => !p.status || u.display_status === p.status).map((u) => {
      const since = u.display_status === 'vacant' ? lastEnd.get(u.id) ?? u.created_at.slice(0, 10) : u.contract_start;
      return { unit_id: u.id, unit_number: u.unit_number, type: UNIT_TYPES[u.unit_type as 'apartment'], floor: u.floor_name, status: DISPLAY_STATUSES[u.display_status as DisplayStatus].label,
        tenant: u.tenant_name, since, days: since ? Math.max(0, daysBetween(since, today)) : null, contract_end: u.contract_end, rent: u.contract_annual_rent_halalas ?? u.annual_rent_halalas };
    });
    const vacant = rows.filter((r) => r.status === DISPLAY_STATUSES.vacant.label);
    return {
      columns: [col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('type', 'النوع'), col('floor', 'الدور'), col('status', 'الحالة'), col('tenant', 'المستأجر'),
        col('since', 'منذ', 'date'), col('days', 'المدة (يوم)', 'number'), col('contract_end', 'نهاية العقد', 'date'), col('rent', 'الإيجار السنوي', 'money')],
      rows,
      summary: [
        { label: 'المؤجرة', value: rows.length - vacant.length, type: 'number' },
        { label: 'الشاغرة', value: vacant.length, type: 'number' },
        { label: 'متوسط مدة الشغور (يوم)', value: vacant.length ? Math.round(sum(vacant, 'days') / vacant.length) : null, type: 'number' },
        { label: 'الإيجار المعلن للوحدات الشاغرة سنوياً', value: sum(vacant, 'rent'), type: 'money' },
      ],
      notes: ['مدة الشغور تُحسب من نهاية آخر عقد للوحدة (أو من تاريخ إضافتها إن لم تؤجر من قبل).', 'الإيجار للوحدة الشاغرة هو الإيجار المعلن في بطاقة الوحدة.'],
    };
  },
  // 5) العقود
  contracts: async (c, p, today) => {
    const u = unitF(p);
    const { results } = await c.env.DB.prepare(
      `SELECT k.id, k.contract_number, k.status, k.start_date, k.end_date, k.annual_rent_halalas, k.payment_frequency, k.ejar_status, k.deposit_halalas,
              u.id AS unit_id, u.unit_number, u.unit_type, COALESCE(t.company_name, t.name) AS tenant, t.id AS tenant_id
       FROM contracts k JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE 1=1 ${p.periodGiven ? 'AND k.start_date <= ? AND k.end_date >= ?' : ''}${typeF(p)}${u.sql} ORDER BY k.start_date DESC LIMIT 2000`,
    ).bind(...(p.periodGiven ? [p.to, p.from] : []), ...u.args).all<any>();
    const rows = results.map((k) => ({ ...k, state: contractStateOf(k, today) })).filter((k) => !p.status || k.state === p.status).map((k) => ({
      contract_id: k.id, contract_number: k.contract_number, tenant: k.tenant, tenant_id: k.tenant_id, unit_id: k.unit_id, unit_number: k.unit_number, type: UNIT_TYPES[k.unit_type as 'apartment'],
      start_date: k.start_date, end_date: k.end_date, rent: k.annual_rent_halalas, deposit: k.deposit_halalas, state: CONTRACT_STATES[k.state as 'active'].label,
      ejar: ({ not_registered: 'غير مسجل', pending: 'قيد التوثيق', documented: 'موثق', cancelled: 'ملغي' } as Record<string, string>)[k.ejar_status] ?? k.ejar_status,
    }));
    return {
      columns: [col('contract_number', 'رقم العقد', 'link', '/contracts/{contract_id}'), col('tenant', 'المستأجر', 'link', '/tenants/{tenant_id}'), col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('type', 'النوع'),
        col('start_date', 'البداية', 'date'), col('end_date', 'النهاية', 'date'), col('rent', 'الإيجار السنوي', 'money'), col('deposit', 'التأمين', 'money'), col('state', 'الحالة'), col('ejar', 'حالة التوثيق (مسجلة يدوياً)')],
      rows,
      totals: totalsOf(rows, ['rent', 'deposit'], { contract_number: `الإجمالي (${rows.length})` }),
      notes: [p.periodGiven ? `العقود السارية في أي جزء من الفترة ${p.from} – ${p.to}.` : 'جميع العقود (لم تُحدد فترة).', 'حالة التوثيق في إيجار تُسجل يدوياً؛ لا يوجد ربط آلي مع منصة إيجار.'],
    };
  },
  // 6) المنتهية والقريبة من الانتهاء
  expiring: async (c, p, today) => {
    const days = p.days || Number((await getSetting(c.env.DB, 'expiry_warning_days')) ?? 90);
    const { results } = await c.env.DB.prepare(
      `SELECT k.id, k.contract_number, k.start_date, k.end_date, k.annual_rent_halalas, u.id AS unit_id, u.unit_number, u.unit_type, COALESCE(t.company_name, t.name) AS tenant, t.mobile,
              (SELECT n.contract_number FROM contracts n WHERE n.unit_id = k.unit_id AND n.status = 'active' AND n.start_date > k.end_date ORDER BY n.start_date LIMIT 1) AS renewal
       FROM contracts k JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE k.status = 'active' AND k.start_date <= ?1 AND k.end_date <= date(?1, '+' || ?2 || ' days')${typeF(p)} ORDER BY k.end_date`,
    ).bind(today, days).all<any>();
    const rows = results.map((k) => {
      const left = daysBetween(today, k.end_date);
      return { contract_id: k.id, contract_number: k.contract_number, tenant: k.tenant, mobile: k.mobile, unit_id: k.unit_id, unit_number: k.unit_number, type: UNIT_TYPES[k.unit_type as 'apartment'],
        end_date: k.end_date, days_left: left, state: left < 0 ? 'منتهٍ – لم يُغلق' : 'قريب الانتهاء', renewal: k.renewal ?? '—', rent: k.annual_rent_halalas };
    });
    return {
      columns: [col('contract_number', 'رقم العقد', 'link', '/contracts/{contract_id}'), col('tenant', 'المستأجر'), col('mobile', 'الجوال'), col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('type', 'النوع'),
        col('end_date', 'تاريخ الانتهاء', 'date'), col('days_left', 'الأيام المتبقية', 'number'), col('state', 'الحالة'), col('renewal', 'عقد لاحق'), col('rent', 'الإيجار السنوي', 'money')],
      rows,
      summary: [
        { label: 'منتهية لم تُغلق', value: rows.filter((r) => r.days_left < 0).length, type: 'number' },
        { label: `تنتهي خلال ${days} يوم`, value: rows.filter((r) => r.days_left >= 0).length, type: 'number' },
        { label: 'لها عقد لاحق', value: rows.filter((r) => r.renewal !== '—').length, type: 'number' },
      ],
    };
  },
  // 7) الإيجارات المستحقة
  due: async (c, p, today) => {
    const u = unitF(p);
    const { results } = await c.env.DB.prepare(
      `SELECT ch.id, ch.seq, ch.due_date, ch.amount_halalas, ch.paid_halalas, ch.status, k.grace_days, k.id AS contract_id, k.contract_number,
              u.id AS unit_id, u.unit_number, COALESCE(t.company_name, t.name) AS tenant, t.mobile
       FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE ch.status = 'open' AND ch.amount_halalas > ch.paid_halalas AND ch.due_date BETWEEN ? AND ?${typeF(p)}${u.sql} ORDER BY ch.due_date LIMIT 5000`,
    ).bind(p.from, p.to, ...u.args).all<any>();
    const rows = results.map((ch) => ({ ...ch, state: chargeStateOf(ch, ch.grace_days, today, addDays) })).filter((ch) => !p.status || ch.state === p.status).map((ch) => ({
      contract_id: ch.contract_id, due_date: ch.due_date, contract_number: ch.contract_number, seq: ch.seq, tenant: ch.tenant, mobile: ch.mobile, unit_id: ch.unit_id, unit_number: ch.unit_number,
      amount: ch.amount_halalas, paid: ch.paid_halalas, remaining: ch.amount_halalas - ch.paid_halalas, state: CHARGE_STATES[ch.state as 'due'].label,
      late_days: ch.state === 'overdue' ? daysBetween(ch.due_date, today) : null,
    }));
    return {
      columns: [col('due_date', 'تاريخ الاستحقاق', 'date'), col('contract_number', 'العقد', 'link', '/contracts/{contract_id}'), col('seq', 'الدفعة', 'number'), col('tenant', 'المستأجر'), col('mobile', 'الجوال'),
        col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('amount', 'المبلغ', 'money'), col('paid', 'المدفوع', 'money'), col('remaining', 'المتبقي', 'money'), col('state', 'الحالة'), col('late_days', 'أيام التأخير', 'number')],
      rows,
      totals: totalsOf(rows, ['amount', 'paid', 'remaining'], { due_date: `الإجمالي (${rows.length})` }),
    };
  },
  // 8) التحصيل اليومي
  daily_collection: async (c, p) => {
    const { results } = await c.env.DB.prepare(
      `SELECT r.id, r.receipt_number, r.created_at, r.amount_halalas, r.method, r.reference, r.created_by_name, ca.name AS account, u.unit_number, u.id AS unit_id, COALESCE(t.company_name, t.name) AS tenant
       FROM receipts r JOIN units u ON u.id = r.unit_id JOIN tenants t ON t.id = r.tenant_id LEFT JOIN cash_accounts ca ON ca.id = r.cash_account_id
       WHERE r.voided_at IS NULL AND r.paid_on = ?${typeF(p)} ORDER BY r.receipt_number`,
    ).bind(p.date).all<any>();
    const rows = results.map((r) => ({ receipt_id: r.id, receipt_number: r.receipt_number, tenant: r.tenant, unit_id: r.unit_id, unit_number: r.unit_number,
      method: PAYMENT_METHODS[r.method as 'cash'] ?? r.method, account: r.account, reference: r.reference, collector: r.created_by_name, amount: r.amount_halalas }));
    const byMethod = new Map<string, number>();
    for (const r of rows) byMethod.set(r.method, (byMethod.get(r.method) ?? 0) + r.amount);
    return {
      columns: [col('receipt_number', 'رقم السند', 'link', '/receipts/{receipt_id}'), col('tenant', 'المستأجر'), col('unit_number', 'الوحدة'), col('method', 'الطريقة'), col('account', 'الصندوق/الحساب'),
        col('reference', 'المرجع'), col('collector', 'المحصِّل'), col('amount', 'المبلغ', 'money')],
      rows,
      totals: totalsOf(rows, ['amount'], { receipt_number: `الإجمالي (${rows.length} سند)` }),
      summary: [{ label: `إجمالي تحصيل ${p.date}`, value: sum(rows, 'amount'), type: 'money' }, ...[...byMethod].map(([m, v]) => ({ label: m, value: v, type: 'money' as const }))],
      notes: ['السندات الملغاة مستبعدة.'],
    };
  },
  // 9) التحصيل الشهري والسنوي
  periodic_collection: async (c, p, today) => {
    const len = p.group === 'year' ? 4 : 7;
    const db = c.env.DB;
    const [coll, due] = await db.batch([
      db.prepare(`SELECT substr(r.paid_on, 1, ${len}) AS k, u.unit_type, COUNT(*) AS n, SUM(r.amount_halalas) AS v FROM receipts r JOIN units u ON u.id = r.unit_id
        WHERE r.voided_at IS NULL AND r.paid_on BETWEEN ? AND ?${typeF(p)} GROUP BY k, u.unit_type`).bind(p.from, p.to),
      db.prepare(`SELECT substr(ch.due_date, 1, ${len}) AS k, SUM(ch.amount_halalas) AS due, SUM(MIN(ch.paid_halalas, ch.amount_halalas)) AS paid FROM v_charges ch
        JOIN contracts k2 ON k2.id = ch.contract_id JOIN units u ON u.id = k2.unit_id WHERE ch.status = 'open' AND ch.is_opening = 0 AND ch.due_date BETWEEN ? AND ?${typeF(p)} GROUP BY k`).bind(p.from, p.to < today ? p.to : today),
    ]);
    const map = new Map<string, any>();
    const row = (k: string) => map.get(k) ?? (map.set(k, { period: k, receipts: 0, apartments: 0, shops: 0, collected: 0, due: 0, due_paid: 0 }), map.get(k));
    for (const r of coll.results as any[]) { const x = row(r.k); x.receipts += r.n; x.collected += r.v; r.unit_type === 'shop' ? (x.shops += r.v) : (x.apartments += r.v); }
    for (const r of due.results as any[]) { const x = row(r.k); x.due = r.due; x.due_paid = r.paid; }
    const rows = [...map.values()].sort((a, b) => a.period.localeCompare(b.period)).map((x) => ({ ...x, rate: pct(x.due_paid, x.due) }));
    return {
      columns: [col('period', p.group === 'year' ? 'السنة' : 'الشهر'), col('receipts', 'عدد السندات', 'number'), col('apartments', 'تحصيل الشقق', 'money'), col('shops', 'تحصيل المحلات', 'money'),
        col('collected', 'إجمالي المحصل', 'money'), col('due', 'المستحق في الفترة', 'money'), col('due_paid', 'المسدد من المستحق', 'money'), col('rate', 'نسبة التحصيل', 'pct')],
      rows,
      totals: { ...totalsOf(rows, ['receipts', 'apartments', 'shops', 'collected', 'due', 'due_paid'], { period: 'الإجمالي' }), rate: pct(sum(rows, 'due_paid'), sum(rows, 'due')) },
      notes: ['"المحصل" بتاريخ السند (يشمل الدفعات المقدمة والمتأخرة)، و"نسبة التحصيل" = ما سُدد من الدفعات التي استحقت في الفترة حتى اليوم.'],
    };
  },
  // 10) المتأخرات حسب المستأجر
  arrears: async (c, p, today) => {
    const { results } = await c.env.DB.prepare(
      `SELECT t.id AS tenant_id, COALESCE(t.company_name, t.name) AS tenant, t.mobile, GROUP_CONCAT(DISTINCT u.unit_number) AS units,
              COUNT(*) AS n, MIN(ch.due_date) AS oldest,
              SUM(ch.amount_halalas - ch.paid_halalas) AS overdue,
              SUM(CASE WHEN julianday(?1) - julianday(ch.due_date) <= 30 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS b30,
              SUM(CASE WHEN julianday(?1) - julianday(ch.due_date) BETWEEN 31 AND 60 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS b60,
              SUM(CASE WHEN julianday(?1) - julianday(ch.due_date) BETWEEN 61 AND 90 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS b90,
              SUM(CASE WHEN julianday(?1) - julianday(ch.due_date) > 90 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS b90p
       FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE ch.status = 'open' AND ch.amount_halalas > ch.paid_halalas AND date(ch.due_date, '+' || k.grace_days || ' days') < ?1${typeF(p)}
       GROUP BY t.id ORDER BY overdue DESC`,
    ).bind(today).all<any>();
    const rows = results.map((r) => ({ ...r, late_days: daysBetween(r.oldest, today) }));
    return {
      columns: [col('tenant', 'المستأجر', 'link', '/tenants/{tenant_id}'), col('mobile', 'الجوال'), col('units', 'الوحدات'), col('n', 'عدد الدفعات', 'number'), col('oldest', 'أقدم استحقاق', 'date'),
        col('late_days', 'أقدم تأخير (يوم)', 'number'), col('b30', 'حتى 30 يوماً', 'money'), col('b60', '31–60', 'money'), col('b90', '61–90', 'money'), col('b90p', 'أكثر من 90', 'money'), col('overdue', 'إجمالي المتأخر', 'money')],
      rows,
      totals: totalsOf(rows, ['n', 'b30', 'b60', 'b90', 'b90p', 'overdue'], { tenant: `الإجمالي (${rows.length} مستأجر)` }),
      notes: ['المتأخر = الدفعات التي تجاوزت تاريخ استحقاقها مع فترة السماح ولم تُسدد كاملة. أعمار الديون من تاريخ الاستحقاق.'],
    };
  },
  // 11) الإيرادات حسب الوحدة
  revenue_by_unit: async (c, p) => {
    const db = c.env.DB;
    const { list } = await units(c, p);
    const [rev, coll] = await db.batch([
      db.prepare(`SELECT l.unit_id, SUM(l.credit_halalas - l.debit_halalas) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
                  WHERE a.type = 'revenue' AND l.unit_id IS NOT NULL AND e.entry_date BETWEEN ? AND ? GROUP BY l.unit_id`).bind(p.from, p.to),
      db.prepare(`SELECT unit_id, SUM(amount_halalas) AS v FROM receipts WHERE voided_at IS NULL AND paid_on BETWEEN ? AND ? GROUP BY unit_id`).bind(p.from, p.to),
    ]);
    const rm = new Map((rev.results as any[]).map((r) => [r.unit_id, r.v])), cm = new Map((coll.results as any[]).map((r) => [r.unit_id, r.v]));
    const rows = list.map((u) => ({ unit_id: u.id, unit_number: u.unit_number, type: UNIT_TYPES[u.unit_type as 'apartment'], floor: u.floor_name, tenant: u.tenant_name,
      revenue: rm.get(u.id) ?? 0, collected: cm.get(u.id) ?? 0, balance: u.balance_halalas }));
    return {
      columns: [col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('type', 'النوع'), col('floor', 'الدور'), col('tenant', 'المستأجر الحالي'),
        col('revenue', 'الإيراد المستحق (محاسبياً)', 'money'), col('collected', 'المحصل في الفترة', 'money'), col('balance', 'الرصيد المستحق الآن', 'money')],
      rows,
      totals: totalsOf(rows, ['revenue', 'collected', 'balance'], { unit_number: 'الإجمالي' }),
      notes: ['الإيراد المستحق من قيود الاستحقاق في دفتر الأستاذ (يشمل إيراد التأمين المصادر)، والمحصل بتاريخ سندات القبض.'],
    };
  },
  // 12) المصروفات حسب الوحدة
  expenses_by_unit: async (c, p) => {
    const { results } = await c.env.DB.prepare(
      `SELECT e.unit_id, u.unit_number, u.unit_type, COUNT(*) AS n, SUM(e.amount_halalas) AS amount, SUM(e.vat_halalas) AS vat, SUM(e.paid_halalas) AS paid,
              SUM(CASE WHEN e.maintenance_id IS NOT NULL THEN e.amount_halalas ELSE 0 END) AS maint
       FROM v_expenses e LEFT JOIN units u ON u.id = e.unit_id
       WHERE e.voided_at IS NULL AND e.approval_status = 'approved' AND e.expense_date BETWEEN ? AND ? ${p.type ? `AND u.unit_type = '${p.type}'` : ''}
       GROUP BY e.unit_id ORDER BY e.unit_id IS NULL, amount DESC`,
    ).bind(p.from, p.to).all<any>();
    const rows = results.map((r) => ({ unit_id: r.unit_id, unit_number: r.unit_id ? r.unit_number : 'مصروفات عامة للمبنى', type: r.unit_type ? UNIT_TYPES[r.unit_type as 'apartment'] : '—',
      n: r.n, maint: r.maint, amount: r.amount, vat: r.vat, paid: r.paid, unpaid: r.amount - r.paid }));
    return {
      columns: [col('unit_number', 'الوحدة', 'link', '/units/{unit_id}'), col('type', 'النوع'), col('n', 'عدد المصروفات', 'number'), col('maint', 'منها صيانة', 'money'),
        col('amount', 'الإجمالي', 'money'), col('vat', 'منها ضريبة', 'money'), col('paid', 'المدفوع', 'money'), col('unpaid', 'غير المدفوع', 'money')],
      rows,
      totals: totalsOf(rows, ['n', 'maint', 'amount', 'vat', 'paid', 'unpaid'], { unit_number: 'الإجمالي' }),
      notes: ['المصروفات المعتمدة غير الملغاة فقط. المصروفات غير المرتبطة بوحدة تظهر كمصروفات عامة للمبنى.'],
    };
  },
  // 13) صافي دخل المبنى
  net_income: async (c, p) => {
    const len = p.group === 'year' ? 4 : 7;
    const { results } = await c.env.DB.prepare(
      `SELECT substr(e.entry_date, 1, ${len}) AS k,
              COALESCE(SUM(CASE WHEN a.type = 'revenue' THEN l.credit_halalas - l.debit_halalas END), 0) AS revenue,
              COALESCE(SUM(CASE WHEN a.type = 'expense' THEN l.debit_halalas - l.credit_halalas END), 0) AS expenses
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       WHERE a.type IN ('revenue','expense') AND e.entry_date BETWEEN ? AND ? GROUP BY k ORDER BY k`,
    ).bind(p.from, p.to).all<any>();
    const rows = results.map((r) => ({ period: r.k, revenue: r.revenue, expenses: r.expenses, net: r.revenue - r.expenses, margin: pct(r.revenue - r.expenses, r.revenue) }));
    const R = sum(rows, 'revenue'), E = sum(rows, 'expenses');
    return {
      columns: [col('period', p.group === 'year' ? 'السنة' : 'الشهر'), col('revenue', 'الإيرادات', 'money'), col('expenses', 'المصروفات', 'money'), col('net', 'صافي الدخل', 'money'), col('margin', 'هامش الصافي', 'pct')],
      rows,
      totals: { period: 'الإجمالي', revenue: R, expenses: E, net: R - E, margin: pct(R - E, R) },
      summary: [{ label: 'الإيرادات', value: R, type: 'money' }, { label: 'المصروفات', value: E, type: 'money' }, { label: 'صافي الدخل', value: R - E, type: 'money' }],
      notes: ['من دفتر الأستاذ على أساس الاستحقاق؛ يطابق قائمة الدخل لنفس الفترة.'],
    };
  },
  // 14) مقارنة الشقق والمحلات
  type_comparison: async (c, p) => {
    const db = c.env.DB;
    const { list } = await units(c, p);
    const [rev, coll, exp] = await db.batch([
      db.prepare(`SELECT u.unit_type, SUM(l.credit_halalas - l.debit_halalas) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
                  JOIN units u ON u.id = l.unit_id WHERE a.type = 'revenue' AND e.entry_date BETWEEN ? AND ? GROUP BY u.unit_type`).bind(p.from, p.to),
      db.prepare(`SELECT u.unit_type, SUM(r.amount_halalas) AS v FROM receipts r JOIN units u ON u.id = r.unit_id WHERE r.voided_at IS NULL AND r.paid_on BETWEEN ? AND ? GROUP BY u.unit_type`).bind(p.from, p.to),
      db.prepare(`SELECT u.unit_type, SUM(e.amount_halalas) AS v FROM expenses e JOIN units u ON u.id = e.unit_id WHERE e.voided_at IS NULL AND e.approval_status = 'approved' AND e.expense_date BETWEEN ? AND ? GROUP BY u.unit_type`).bind(p.from, p.to),
    ]);
    const m = (r: D1Result) => new Map((r.results as any[]).map((x) => [x.unit_type, x.v as number]));
    const rm = m(rev), cm = m(coll), em = m(exp);
    const rows = (['apartment', 'shop'] as const).map((t) => {
      const l = list.filter((u) => u.unit_type === t);
      const rentable = l.filter((u) => u.display_status !== 'unavailable').length;
      const rented = l.filter((u) => u.display_status === 'rented').length;
      const area = l.reduce((a, u) => a + (u.area_sqm ?? 0), 0);
      const contract = l.reduce((a, u) => a + (u.contract_annual_rent_halalas ?? 0), 0);
      return { type: UNIT_TYPES[t], units: l.length, rented, vacant: l.filter((u) => u.display_status === 'vacant').length, occupancy: pct(rented, rentable),
        contract_rent: contract, rent_per_sqm: area ? Math.round(contract / area) : null, revenue: rm.get(t) ?? 0, collected: cm.get(t) ?? 0,
        overdue: l.reduce((a, u) => a + u.overdue_halalas, 0), expenses: em.get(t) ?? 0, net: (rm.get(t) ?? 0) - (em.get(t) ?? 0) };
    });
    return {
      columns: [col('type', 'النوع'), col('units', 'الوحدات', 'number'), col('rented', 'المؤجرة', 'number'), col('vacant', 'الشاغرة', 'number'), col('occupancy', 'الإشغال', 'pct'),
        col('contract_rent', 'الإيجار التعاقدي السنوي', 'money'), col('rent_per_sqm', 'الإيجار/م² سنوياً', 'money'), col('revenue', 'الإيراد المستحق', 'money'), col('collected', 'المحصل', 'money'),
        col('overdue', 'المتأخرات', 'money'), col('expenses', 'المصروفات المباشرة', 'money'), col('net', 'الصافي المباشر', 'money')],
      rows,
      totals: totalsOf(rows, ['units', 'rented', 'vacant', 'contract_rent', 'revenue', 'collected', 'overdue', 'expenses', 'net'], { type: 'الإجمالي' }),
      notes: ['المصروفات المباشرة = المرتبطة بوحدة من النوع؛ المصروفات العامة للمبنى غير موزعة هنا.', 'الإيجار/م² = الإيجار التعاقدي السنوي ÷ إجمالي مساحة وحدات النوع (للوحدات المسجلة مساحتها).'],
    };
  },
  // 15) التدفقات النقدية
  cash_flow: async (c, p) => {
    const db = c.env.DB;
    const cashIds = `(SELECT gl_account_id FROM cash_accounts WHERE gl_account_id IS NOT NULL)`;
    const keyExpr = p.group === 'source' ? 'e.source_type' : `substr(e.entry_date, 1, ${p.group === 'year' ? 4 : 7})`;
    const [opening, flows] = await db.batch([
      db.prepare(`SELECT COALESCE(SUM(l.debit_halalas - l.credit_halalas), 0) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id IN ${cashIds} AND e.entry_date < ?`).bind(p.from),
      db.prepare(`SELECT ${keyExpr} AS k, SUM(l.debit_halalas) AS inflow, SUM(l.credit_halalas) AS outflow FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
                  WHERE l.account_id IN ${cashIds} AND e.entry_date BETWEEN ? AND ? GROUP BY k ORDER BY k`).bind(p.from, p.to),
    ]);
    let running = (opening.results[0] as any).v as number;
    const open = running;
    const rows = (flows.results as any[]).map((r) => {
      running += r.inflow - r.outflow;
      return { period: p.group === 'source' ? SOURCE_LABELS[r.k] ?? r.k : r.k, inflow: r.inflow, outflow: r.outflow, net: r.inflow - r.outflow, ...(p.group === 'source' ? {} : { closing: running }) };
    });
    const I = sum(rows, 'inflow'), O = sum(rows, 'outflow');
    return {
      columns: [col('period', p.group === 'source' ? 'المصدر' : p.group === 'year' ? 'السنة' : 'الشهر'), col('inflow', 'المقبوضات', 'money'), col('outflow', 'المدفوعات', 'money'), col('net', 'صافي التدفق', 'money'),
        ...(p.group === 'source' ? [] : [col('closing', 'الرصيد في نهاية الفترة', 'money')])],
      rows,
      totals: { period: 'الإجمالي', inflow: I, outflow: O, net: I - O, ...(p.group === 'source' ? {} : { closing: open + I - O }) },
      summary: [{ label: `الرصيد الافتتاحي (${p.from})`, value: open, type: 'money' }, { label: 'المقبوضات', value: I, type: 'money' }, { label: 'المدفوعات', value: O, type: 'money' }, { label: `الرصيد الختامي (${p.to})`, value: open + I - O, type: 'money' }],
      notes: ['من حركة حسابات الصناديق والبنوك في دفتر الأستاذ (تشمل التأمينات المستلمة والمستردة).'],
    };
  },
  // 16) الصيانة
  maintenance: async (c, p, today) => {
    const where = ['m.reported_on BETWEEN ? AND ?'];
    const args: unknown[] = [p.from, p.to];
    if (p.status) { where.push('m.status = ?'); args.push(p.status); }
    if (p.unit_id) { where.push('m.unit_id = ?'); args.push(p.unit_id); }
    const { results } = await c.env.DB.prepare(
      `SELECT m.*, u.unit_number, v.name AS vendor,
              (SELECT COALESCE(SUM(e.amount_halalas), 0) FROM expenses e WHERE e.maintenance_id = m.id AND e.voided_at IS NULL AND e.approval_status = 'approved') AS cost
       FROM maintenance_requests m LEFT JOIN units u ON u.id = m.unit_id LEFT JOIN vendors v ON v.id = m.vendor_id
       WHERE ${where.join(' AND ')} ORDER BY m.reported_on DESC LIMIT 3000`,
    ).bind(...args).all<any>();
    const rows = results.map((m) => ({
      maintenance_id: m.id, request_number: m.request_number, title: m.title, unit: m.unit_number ?? 'مرافق عامة', category: MAINT_CATEGORIES[m.category as 'other'] ?? m.category,
      priority: MAINT_PRIORITIES[m.priority as 'normal'], status: MAINT_STATUSES[m.status as 'open'], reported_on: m.reported_on, completed_on: m.completed_on,
      days: m.completed_on ? daysBetween(m.reported_on, m.completed_on) : ['completed', 'cancelled'].includes(m.status) ? null : daysBetween(m.reported_on, today),
      vendor: m.vendor, estimated: m.estimated_cost_halalas, cost: m.cost, rating: m.vendor_rating,
    }));
    const done = rows.filter((r) => r.completed_on);
    return {
      columns: [col('request_number', 'رقم الطلب', 'link', '/maintenance/{maintenance_id}'), col('title', 'العنوان'), col('unit', 'الوحدة'), col('category', 'التصنيف'), col('priority', 'الأولوية'), col('status', 'الحالة'),
        col('reported_on', 'تاريخ البلاغ', 'date'), col('completed_on', 'تاريخ الإنجاز', 'date'), col('days', 'المدة (يوم)', 'number'), col('vendor', 'المورد'), col('estimated', 'التكلفة التقديرية', 'money'),
        col('cost', 'التكلفة الفعلية', 'money'), col('rating', 'تقييم المورد', 'number')],
      rows,
      totals: totalsOf(rows, ['estimated', 'cost'], { request_number: `الإجمالي (${rows.length})` }),
      summary: [
        { label: 'إجمالي الطلبات', value: rows.length, type: 'number' },
        { label: 'المكتملة', value: done.length, type: 'number' },
        { label: 'متوسط مدة الإنجاز (يوم)', value: done.length ? Math.round((sum(done, 'days') / done.length) * 10) / 10 : null, type: 'number' },
        { label: 'التكلفة الفعلية', value: sum(rows, 'cost'), type: 'money' },
      ],
      notes: ['المدة للطلبات المفتوحة = الأيام منذ البلاغ حتى اليوم. التكلفة الفعلية = المصروفات المعتمدة المرتبطة بالطلب.'],
    };
  },
  // 17) أداء الموردين
  vendor_performance: async (c, p, today) => {
    const db = c.env.DB;
    const [m, e] = await db.batch([
      db.prepare(`SELECT vendor_id, COUNT(*) AS n, SUM(status = 'completed') AS done, SUM(status IN ('open','in_progress','on_hold')) AS open_n,
                    AVG(CASE WHEN completed_on IS NOT NULL THEN julianday(completed_on) - julianday(reported_on) END) AS avg_days,
                    SUM(CASE WHEN scheduled_date IS NOT NULL AND ((completed_on IS NOT NULL AND completed_on > scheduled_date) OR (completed_on IS NULL AND status IN ('open','in_progress','on_hold') AND scheduled_date < ?3)) THEN 1 ELSE 0 END) AS late,
                    AVG(vendor_rating) AS rating, COUNT(vendor_rating) AS rated
                  FROM maintenance_requests WHERE vendor_id IS NOT NULL AND reported_on BETWEEN ?1 AND ?2 GROUP BY vendor_id`).bind(p.from, p.to, today),
      db.prepare(`SELECT vendor_id, COUNT(*) AS n, SUM(amount_halalas) AS billed, SUM(paid_halalas) AS paid FROM v_expenses
                  WHERE vendor_id IS NOT NULL AND voided_at IS NULL AND approval_status = 'approved' AND expense_date BETWEEN ? AND ? GROUP BY vendor_id`).bind(p.from, p.to),
    ]);
    const mm = new Map((m.results as any[]).map((r) => [r.vendor_id, r])), em = new Map((e.results as any[]).map((r) => [r.vendor_id, r]));
    const ids = [...new Set([...mm.keys(), ...em.keys()])];
    const { results: vendors } = ids.length
      ? await db.prepare(`SELECT id, name, service FROM vendors WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<any>()
      : { results: [] as any[] };
    const rows = vendors.map((v) => {
      const a = mm.get(v.id) ?? {}, b = em.get(v.id) ?? {};
      return { vendor_id: v.id, name: v.name, category: v.service, requests: a.n ?? 0, done: a.done ?? 0, open_n: a.open_n ?? 0,
        avg_days: a.avg_days != null ? Math.round(a.avg_days * 10) / 10 : null, late: a.late ?? 0, on_time: a.n ? pct(a.n - (a.late ?? 0), a.n) : null,
        rating: a.rated ? Math.round(a.rating * 10) / 10 : null, bills: b.n ?? 0, billed: b.billed ?? 0, paid: b.paid ?? 0, balance: (b.billed ?? 0) - (b.paid ?? 0) };
    }).sort((x, y) => y.billed - x.billed);
    return {
      columns: [col('name', 'المورد', 'link', '/vendors/{vendor_id}'), col('category', 'الخدمة'), col('requests', 'طلبات الصيانة', 'number'), col('done', 'المكتملة', 'number'), col('open_n', 'المفتوحة', 'number'),
        col('avg_days', 'متوسط الإنجاز (يوم)', 'number'), col('late', 'المتأخرة عن الموعد', 'number'), col('on_time', 'الالتزام بالموعد', 'pct'), col('rating', 'متوسط التقييم (من 5)', 'number'),
        col('bills', 'الفواتير', 'number'), col('billed', 'المبالغ', 'money'), col('paid', 'المدفوع', 'money'), col('balance', 'المستحق له', 'money')],
      rows,
      totals: totalsOf(rows, ['requests', 'done', 'open_n', 'late', 'bills', 'billed', 'paid', 'balance'], { name: 'الإجمالي' }),
      notes: ['التأخر يُحسب للطلبات التي لها موعد مجدول فقط. التقييم يُسجل عند إنجاز الطلب.'],
    };
  },
  // 18) أرصدة البنوك والصندوق
  cash_balances: async (c, p) => {
    const { results } = await c.env.DB.prepare(
      `SELECT ca.id, ca.name, ca.kind, ca.bank_name, ca.iban, ca.is_active, a.code,
              COALESCE(SUM(CASE WHEN e.entry_date < ?1 THEN l.debit_halalas - l.credit_halalas END), 0) AS opening,
              COALESCE(SUM(CASE WHEN e.entry_date BETWEEN ?1 AND ?2 THEN l.debit_halalas END), 0) AS inflow,
              COALESCE(SUM(CASE WHEN e.entry_date BETWEEN ?1 AND ?2 THEN l.credit_halalas END), 0) AS outflow
       FROM cash_accounts ca LEFT JOIN accounts a ON a.id = ca.gl_account_id
       LEFT JOIN journal_lines l ON l.account_id = ca.gl_account_id LEFT JOIN journal_entries e ON e.id = l.entry_id
       GROUP BY ca.id ORDER BY a.code`,
    ).bind(p.from, p.to).all<any>();
    const rows = results.map((r) => ({ name: r.name, kind: r.kind === 'bank' ? 'حساب بنكي' : 'صندوق نقدي', bank: r.bank_name, iban: r.iban, code: r.code,
      opening: r.opening, inflow: r.inflow, outflow: r.outflow, closing: r.opening + r.inflow - r.outflow, active: r.is_active ? 'نشط' : 'موقوف' }));
    return {
      columns: [col('code', 'رمز الحساب'), col('name', 'الاسم'), col('kind', 'النوع'), col('bank', 'البنك'), col('iban', 'الآيبان'), col('opening', `الرصيد في ${p.from}`, 'money'),
        col('inflow', 'المقبوضات', 'money'), col('outflow', 'المدفوعات', 'money'), col('closing', `الرصيد في ${p.to}`, 'money'), col('active', 'الحالة')],
      rows,
      totals: totalsOf(rows, ['opening', 'inflow', 'outflow', 'closing'], { code: 'الإجمالي' }),
      notes: ['الأرصدة من دفتر الأستاذ. لا يوجد ربط آلي مع البنوك؛ المطابقة البنكية تتم يدوياً بمقارنة كشف البنك.'],
    };
  },
};

function allowedReport(c: AppContext, key: string) {
  const def = REPORTS[key];
  return !!def && can(c, 'reports.view') && can(c, def.perm);
}

reports.get('/', requirePerm('reports.view'), (c) => {
  const list = Object.entries(REPORTS).filter(([k]) => allowedReport(c, k)).map(([key, d]) => ({ key, ...d }));
  return c.json({ reports: list, can_export: can(c, 'reports.export'), can_print: can(c, 'reports.print') });
});

export async function runReport(c: AppContext, key: string, q: Record<string, string>): Promise<ReportResult> {
  const def = REPORTS[key];
  if (!def || !BUILDERS[key]) throw notFound('التقرير');
  if (!allowedReport(c, key)) throw forbidden();
  const today = todayRiyadh();
  const p = readParams(q, today);
  const res = await BUILDERS[key](c, p, today);
  const used: Record<string, string> = {};
  if (def.filters.includes('period') && (key !== 'contracts' || p.periodGiven)) { used.from = p.from; used.to = p.to; }
  if (def.filters.includes('date')) used.date = p.date;
  if (def.filters.includes('type') && p.type) used.type = p.type;
  if (def.filters.includes('unit') && p.unit_id) used.unit_id = p.unit_id;
  if (def.filters.includes('status') && p.status) used.status = p.status;
  if (def.filters.includes('days') && p.days) used.days = String(p.days);
  if (def.filters.includes('group')) used.group = p.group;
  return { key, title: def.title, ...res, params: used, generated_at: new Date().toISOString() };
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const cellText = (v: unknown, type: string) => (v == null ? '' : type === 'money' ? (Number(v) / 100).toFixed(2) : type === 'pct' ? `${v}%` : v);

reports.get('/:key', async (c) => {
  const key = c.req.param('key');
  const res = await runReport(c, key, c.req.query());
  if (c.req.query('format') !== 'csv') return c.json(res);
  // تصدير Excel (CSV بترميز UTF-8 مع BOM) – يتطلب صلاحية التصدير ويُسجل
  if (!can(c, 'reports.export')) throw forbidden();
  const u = c.get('user');
  const waqf = (await getSetting(c.env.DB, 'waqf_name')) ?? '';
  const lines = [
    [waqf], [res.title], [`تاريخ الإصدار: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', hour12: false })}`], [`المستخدم: ${u.full_name}`],
    ...Object.entries(res.params).map(([k, v]) => [`${k}: ${v}`]), [],
    ...(res.summary ?? []).map((s) => [s.label, String(cellText(s.value, s.type))]), ...(res.summary?.length ? [[]] : []),
    res.columns.map((x) => x.label + (x.type === 'money' ? ' (ر.س)' : '')),
    ...res.rows.map((r) => res.columns.map((x) => cellText(r[x.key], x.type))),
    ...(res.totals ? [res.columns.map((x) => cellText(res.totals![x.key], x.type))] : []),
    ...(res.notes ?? []).map((n) => [n]),
  ];
  await c.env.DB.batch([auditStmt(c, { action: 'export', entity: 'report', entityId: key, summary: `تصدير تقرير: ${res.title}`, after: res.params })]);
  const csv = '\uFEFF' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n');
  return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="report-${key}-${todayRiyadh()}.csv"`, 'Cache-Control': 'no-store' } });
});

