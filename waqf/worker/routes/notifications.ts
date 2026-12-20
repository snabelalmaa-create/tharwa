// مركز التنبيهات: تُحسب التنبيهات لحظياً من البيانات الفعلية (لا تُخزّن)،
// وتُصفّى بصلاحيات المستخدم وبالأدوار المحددة في الإعدادات. يُخزّن فقط "مقروء/مُخفى" لكل مستخدم.
// مفتاح التنبيه حتمي ويتضمن مستواه، فإذا تغيّر الوضع (مثلاً اقترب الانتهاء أكثر) يعود التنبيه للظهور.
// ملاحظة: الإرسال عبر البريد أو واتساب غير مفعّل؛ يتطلب مزوداً رسمياً لاحقاً.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../types';
import { can } from '../lib/auth';
import { parseBody } from '../lib/http';
import { getSetting, nowIso } from '../lib/db';
import { addDays, daysBetween, todayRiyadh } from '../../shared/dates';
import { ALERT_TYPES, mergeAlertSettings, type AlertSettings, type AlertType } from '../../shared/alerts';
import { formatSAR } from '../../shared/money';

export const notifications = new Hono<AppEnv>();

export interface Alert {
  key: string;
  type: AlertType;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  link: string;
  date: string;
}

const CAP = 100;

/** يحسب التنبيهات المسموح بها للمستخدم الحالي. */
export async function computeAlerts(c: AppContext, s?: AlertSettings): Promise<Alert[]> {
  const db = c.env.DB;
  s ??= mergeAlertSettings(await getSetting(db, 'alerts'));
  const role = c.get('user').role_code;
  const allowed = (t: AlertType) => s!.enabled[t] && can(c, ALERT_TYPES[t].perm) && (s!.roles[t].length === 0 || s!.roles[t].includes(role));
  const today = todayRiyadh();
  const out: Alert[] = [];

  if (allowed('rent_due_soon')) {
    const { results } = await db.prepare(
      `SELECT ch.id, ch.due_date, ch.amount_halalas - ch.paid_halalas AS rest, k.id AS contract_id, k.contract_number, u.unit_number, COALESCE(t.company_name, t.name) AS tenant
       FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE ch.status = 'open' AND k.status = 'active' AND ch.amount_halalas > ch.paid_halalas AND ch.due_date BETWEEN ? AND ? ORDER BY ch.due_date LIMIT ${CAP}`,
    ).bind(today, addDays(today, s.due_soon_days)).all<any>();
    for (const r of results) {
      const d = daysBetween(today, r.due_date);
      out.push({ key: `due:${r.id}`, type: 'rent_due_soon', severity: 'info', date: r.due_date, link: `/contracts/${r.contract_id}`,
        title: `دفعة مستحقة ${d === 0 ? 'اليوم' : `خلال ${d} يوم`} – وحدة ${r.unit_number}`,
        body: `${r.tenant} – العقد ${r.contract_number} – المتبقي ${formatSAR(r.rest)} بتاريخ ${r.due_date}` });
    }
  }

  if (allowed('overdue')) {
    const { results } = await db.prepare(
      `SELECT k.id AS contract_id, k.contract_number, u.unit_number, COALESCE(t.company_name, t.name) AS tenant,
              SUM(ch.amount_halalas - ch.paid_halalas) AS overdue, MIN(ch.due_date) AS oldest, COUNT(*) AS n
       FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE ch.status = 'open' AND ch.amount_halalas > ch.paid_halalas AND date(ch.due_date, '+' || k.grace_days || ' days') < ?
       GROUP BY k.id ORDER BY oldest LIMIT ${CAP}`,
    ).bind(today).all<any>();
    for (const r of results) {
      const late = daysBetween(r.oldest, today);
      out.push({ key: `overdue:${r.contract_id}:${r.oldest}:${r.n}`, type: 'overdue', severity: late > 30 ? 'critical' : 'warning', date: r.oldest, link: `/contracts/${r.contract_id}`,
        title: `متأخرات ${formatSAR(r.overdue)} – وحدة ${r.unit_number}`,
        body: `${r.tenant} – العقد ${r.contract_number} – ${r.n} دفعة متأخرة، أقدمها منذ ${late} يوم (${r.oldest})` });
    }
  }

  if (allowed('contract_expiry')) {
    const warn = Number((await getSetting(db, 'expiry_warning_days')) ?? 90);
    const { results } = await db.prepare(
      `SELECT k.id, k.contract_number, k.end_date, u.unit_number, COALESCE(t.company_name, t.name) AS tenant
       FROM contracts k JOIN units u ON u.id = k.unit_id JOIN tenants t ON t.id = k.tenant_id
       WHERE k.status = 'active' AND k.start_date <= ?1 AND k.end_date <= date(?1, '+' || ?2 || ' days')
         AND NOT EXISTS (SELECT 1 FROM contracts n WHERE n.unit_id = k.unit_id AND n.status = 'active' AND n.start_date > k.end_date)
       ORDER BY k.end_date LIMIT ${CAP}`,
    ).bind(today, warn).all<any>();
    for (const r of results) {
      const d = daysBetween(today, r.end_date);
      const level = d < 0 ? 'expired' : d <= 7 ? '7' : d <= 30 ? '30' : 'warn';
      out.push({ key: `expiry:${r.id}:${level}`, type: 'contract_expiry', severity: d <= 7 ? 'critical' : d <= 30 ? 'warning' : 'info', date: r.end_date, link: `/contracts/${r.id}`,
        title: d < 0 ? `عقد منتهٍ لم يُغلق – وحدة ${r.unit_number}` : `ينتهي العقد خلال ${d} يوم – وحدة ${r.unit_number}`,
        body: `${r.tenant} – العقد ${r.contract_number} – تاريخ الانتهاء ${r.end_date}` });
    }
  }

  if (allowed('vacant_unit')) {
    // شاغرة = متاحة ولا يوجد عقد سارٍ بدأ؛ تُحسب مدة الشغور من آخر عقد (أو من إنشاء الوحدة)
    const { results } = await db.prepare(
      `SELECT u.id, u.unit_number, u.unit_type,
         COALESCE((SELECT MAX(COALESCE(k.move_out_date, k.end_date)) FROM contracts k WHERE k.unit_id = u.id AND k.status <> 'active'), substr(u.created_at, 1, 10)) AS since
       FROM units u WHERE u.is_archived = 0 AND u.status = 'available'
         AND NOT EXISTS (SELECT 1 FROM contracts k WHERE k.unit_id = u.id AND k.status = 'active' AND k.start_date <= ?)
       LIMIT ${CAP}`,
    ).bind(today).all<any>();
    for (const r of results) {
      const d = Math.max(0, daysBetween(r.since, today));
      if (d < s.vacant_days) continue;
      const bucket = Math.floor(d / s.vacant_days);
      out.push({ key: `vacant:${r.id}:${r.since}:${bucket}`, type: 'vacant_unit', severity: bucket >= 3 ? 'warning' : 'info', date: r.since, link: `/units/${r.id}`,
        title: `${r.unit_type === 'shop' ? 'محل' : 'شقة'} ${r.unit_number} شاغر منذ ${d} يوم`,
        body: `بدأ الشغور في ${r.since}` });
    }
  }

  if (allowed('maintenance_late')) {
    const { results } = await db.prepare(
      `SELECT id, request_number, title, status, reported_on, scheduled_date, priority FROM maintenance_requests
       WHERE status IN ('open','in_progress','on_hold')
         AND ((scheduled_date IS NOT NULL AND scheduled_date < ?1) OR (scheduled_date IS NULL AND reported_on <= date(?1, '-' || ?2 || ' days')))
       ORDER BY reported_on LIMIT ${CAP}`,
    ).bind(today, s.maintenance_late_days).all<any>();
    for (const r of results) {
      const ref = r.scheduled_date ?? r.reported_on;
      const d = daysBetween(ref, today);
      out.push({ key: `maint:${r.id}:${r.status}`, type: 'maintenance_late', severity: r.priority === 'urgent' || r.priority === 'high' ? 'critical' : 'warning', date: ref, link: `/maintenance/${r.id}`,
        title: `تأخر طلب الصيانة ${r.request_number}`,
        body: `${r.title} – ${r.scheduled_date ? `الموعد المجدول ${r.scheduled_date}` : `مفتوح منذ ${r.reported_on}`} (${d} يوم)` });
    }
  }

  if (allowed('expense_pending')) {
    const { results } = await db.prepare(
      `SELECT e.id, e.expense_number, e.description, e.amount_halalas, e.expense_date, e.created_by_name FROM expenses e
       WHERE e.approval_status = 'pending' AND e.voided_at IS NULL ORDER BY e.created_at LIMIT ${CAP}`,
    ).all<any>();
    for (const r of results) {
      out.push({ key: `exp_pending:${r.id}`, type: 'expense_pending', severity: 'warning', date: r.expense_date, link: `/expenses/${r.id}`,
        title: `مصروف بانتظار الاعتماد ${r.expense_number} – ${formatSAR(r.amount_halalas)}`,
        body: `${r.description} – سجّله ${r.created_by_name ?? ''}` });
    }
  }

  if (allowed('obligation_due')) {
    const { results } = await db.prepare(
      `SELECT id, record_number, title, due_date, amount_halalas, party FROM governance_records
       WHERE kind = 'obligation' AND status = 'active' AND due_date <= ? ORDER BY due_date LIMIT ${CAP}`,
    ).bind(addDays(today, s.obligation_days)).all<any>();
    for (const r of results) {
      const d = daysBetween(today, r.due_date);
      out.push({ key: `oblig:${r.id}:${d < 0 ? 'late' : d <= 7 ? '7' : 'soon'}`, type: 'obligation_due', severity: d < 0 ? 'critical' : d <= 7 ? 'warning' : 'info', date: r.due_date, link: `/governance/${r.id}`,
        title: d < 0 ? `التزام متأخر ${d * -1} يوم: ${r.title}` : `التزام يستحق خلال ${d} يوم: ${r.title}`,
        body: `${r.record_number}${r.amount_halalas ? ` – ${formatSAR(r.amount_halalas)}` : ''}${r.party ? ` – ${r.party}` : ''} – الاستحقاق ${r.due_date}` });
    }
  }

  if (allowed('low_collection')) {
    const y = today.slice(0, 4);
    const r = await db.prepare(
      `SELECT COALESCE(SUM(ch.amount_halalas), 0) AS due, COALESCE(SUM(MIN(ch.paid_halalas, ch.amount_halalas)), 0) AS paid
       FROM v_charges ch WHERE ch.status = 'open' AND ch.due_date BETWEEN ? AND ?`,
    ).bind(`${y}-01-01`, today).first<any>();
    if (r.due > 0) {
      const pct = Math.round((r.paid / r.due) * 1000) / 10;
      if (pct < s.low_collection_pct) {
        out.push({ key: `lowcoll:${today.slice(0, 7)}`, type: 'low_collection', severity: pct < s.low_collection_pct / 2 ? 'critical' : 'warning', date: today, link: '/reports?r=arrears',
          title: `نسبة التحصيل ${pct}% أقل من الحد (${s.low_collection_pct}%)`,
          body: `المستحق منذ بداية ${y} حتى اليوم ${formatSAR(r.due)}، المحصل منه ${formatSAR(r.paid)}` });
      }
    }
  }

  if (allowed('expense_spike')) {
    // مصروفات الشهر الحالي المعتمدة مقابل متوسط الأشهر الثلاثة السابقة
    const month = today.slice(0, 7);
    const from = addDays(`${month}-01`, -1).slice(0, 7);
    const { results } = await db.prepare(
      `SELECT substr(expense_date, 1, 7) AS m, SUM(amount_halalas) AS v FROM expenses
       WHERE voided_at IS NULL AND approval_status = 'approved' AND expense_date >= date(?, '-3 months') GROUP BY m`,
    ).bind(`${month}-01`).all<any>();
    const cur = results.find((r) => r.m === month)?.v ?? 0;
    const prev = results.filter((r) => r.m < month);
    const avg = prev.length === 3 ? prev.reduce((a, r) => a + r.v, 0) / 3 : 0;
    if (avg > 0 && cur > avg * (1 + s.expense_spike_pct / 100)) {
      const pct = Math.round(((cur - avg) / avg) * 100);
      out.push({ key: `spike:${month}:${Math.floor(pct / 25)}`, type: 'expense_spike', severity: 'warning', date: today, link: '/expenses',
        title: `مصروفات ${month} أعلى بـ ${pct}% من المعتاد`,
        body: `مصروفات الشهر ${formatSAR(cur)} مقابل متوسط ${formatSAR(Math.round(avg))} للأشهر الثلاثة السابقة (حتى ${from})` });
    }
  }

  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.date.localeCompare(b.date));
}

notifications.get('/', async (c) => {
  const alerts = await computeAlerts(c);
  const { results } = await c.env.DB.prepare('SELECT alert_key, state FROM notification_state WHERE user_id = ?').bind(c.get('user').id).all<any>();
  const st = new Map(results.map((r: any) => [r.alert_key, r.state]));
  const showAll = c.req.query('all') === '1';
  const list = alerts.map((a) => ({ ...a, state: (st.get(a.key) ?? 'new') as 'new' | 'read' | 'dismissed' })).filter((a) => showAll || a.state !== 'dismissed');
  return c.json({
    alerts: list,
    unread: list.filter((a) => a.state === 'new').length,
    dismissed: alerts.length - alerts.filter((a) => st.get(a.key) !== 'dismissed').length,
    channels: { in_app: true, email: false, whatsapp: false },
  });
});

/** عدد غير المقروء فقط (للشارة في القائمة). */
notifications.get('/count', async (c) => {
  const alerts = await computeAlerts(c);
  const { results } = await c.env.DB.prepare('SELECT alert_key FROM notification_state WHERE user_id = ?').bind(c.get('user').id).all<any>();
  const seen = new Set(results.map((r: any) => r.alert_key));
  return c.json({ unread: alerts.filter((a) => !seen.has(a.key)).length });
});

notifications.post('/state', async (c) => {
  const body = await parseBody(c, z.object({ keys: z.array(z.string().max(200)).min(1).max(500), state: z.enum(['read', 'dismissed', 'new']) }));
  const uid = c.get('user').id;
  const db = c.env.DB;
  // لا تُخزّن إلا مفاتيح تنبيهات موجودة فعلاً لهذا المستخدم
  const valid = new Set((await computeAlerts(c)).map((a) => a.key));
  const keys = body.keys.filter((k) => valid.has(k) || body.state === 'new');
  if (!keys.length) return c.json({ ok: true, updated: 0 });
  await db.batch(keys.map((k) => body.state === 'new'
    ? db.prepare('DELETE FROM notification_state WHERE user_id = ? AND alert_key = ?').bind(uid, k)
    : db.prepare(`INSERT INTO notification_state (user_id, alert_key, state, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, alert_key) DO UPDATE SET state = CASE WHEN notification_state.state = 'dismissed' AND excluded.state = 'read' THEN 'dismissed' ELSE excluded.state END, at = excluded.at`).bind(uid, k, body.state, nowIso())));
  return c.json({ ok: true, updated: keys.length });
});
