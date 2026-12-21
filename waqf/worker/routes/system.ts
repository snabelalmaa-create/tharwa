import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { can, requirePerm } from '../lib/auth';
import { forbidden } from '../lib/http';
import { auditStmt } from '../lib/db';
import { decorateUnit, loadLeasing, UNIT_SELECT } from '../lib/units';
import { daysBetween } from '../../shared/dates';

// ================================================================ سجل التدقيق
export const audit = new Hono<AppEnv>();

audit.get('/', requirePerm('audit.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.entity) { where.push('entity = ?'); args.push(q.entity); }
  if (q.entity_id) { where.push('entity_id = ?'); args.push(q.entity_id); }
  if (q.user_id) { where.push('user_id = ?'); args.push(q.user_id); }
  if (q.action) { where.push('action = ?'); args.push(q.action); }
  if (q.from) { where.push('at >= ?'); args.push(q.from); }
  if (q.to) { where.push('at < ?'); args.push(q.to + 'T23:59:59.999Z'); }
  if (q.q) { where.push('(summary LIKE ? OR username LIKE ? OR entity_id = ?)'); args.push(`%${q.q}%`, `%${q.q}%`, q.q); }
  if (q.format === 'csv') {
    // تصدير سجل التدقيق (حتى 10000 سطر للفلتر الحالي) – يُسجل التصدير نفسه
    if (!can(c, 'audit.export')) throw forbidden();
    const { results } = await c.env.DB.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 10000`).bind(...args).all<any>();
    await c.env.DB.batch([auditStmt(c, { action: 'export', entity: 'audit', summary: `تصدير سجل التدقيق (${results.length} سطر)`, after: q })]);
    const cell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['التاريخ والوقت (UTC)', 'المستخدم', 'العملية', 'الكيان', 'المعرف', 'الوصف', 'قبل', 'بعد', 'IP'];
    const lines = [head, ...results.map((r) => [r.at, r.username, r.action, r.entity, r.entity_id, r.summary, r.before_json, r.after_json, r.ip])];
    return new Response('\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n'), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="audit-log.csv"`, 'Cache-Control': 'no-store' },
    });
  }
  const page = Math.max(1, Number(q.page) || 1);
  const size = 50;
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE ${where.join(' AND ')}`).bind(...args),
  ]);
  return c.json({ entries: rows.results, total: (total.results[0] as any).n, page, page_size: size });
});

// ================================================================ لوحة التحكم
export const dashboard = new Hono<AppEnv>();

dashboard.get('/summary', requirePerm('dashboard.view'), async (c) => {
  const pid = c.req.query('property_id') || undefined;
  const type = ['apartment', 'shop'].includes(c.req.query('type') ?? '') ? c.req.query('type')! : undefined;
  const ctx = await loadLeasing(c.env.DB, pid);
  const today = ctx.today;
  const year = Number(c.req.query('year')) || Number(today.slice(0, 4));
  const yFrom = `${year}-01-01`, yTo = `${year}-12-31`;
  const month = today.slice(0, 7);

  const { results } = await c.env.DB.prepare(
    `SELECT ${UNIT_SELECT} FROM units u JOIN floors f ON f.id = u.floor_id WHERE u.is_archived = 0 ${pid ? 'AND u.property_id = ?' : ''}`,
  ).bind(...(pid ? [pid] : [])).all();
  const allUnits = (results as any[]).map((u) => decorateUnit(u, ctx));
  const units = type ? allUnits.filter((u) => u.unit_type === type) : allUnits;
  const by = (t?: string) => {
    const list = t ? allUnits.filter((u) => u.unit_type === t) : units;
    const rentable = list.filter((u) => u.display_status !== 'unavailable').length;
    const rented = list.filter((u) => u.display_status === 'rented').length;
    return {
      total: list.length, rented,
      vacant: list.filter((u) => u.display_status === 'vacant').length,
      reserved: list.filter((u) => u.display_status === 'reserved').length,
      maintenance: list.filter((u) => u.display_status === 'maintenance').length,
      unavailable: list.filter((u) => u.display_status === 'unavailable').length,
      occupancy_pct: rentable ? Math.round((rented / rentable) * 1000) / 10 : 0,
      contracted_annual_halalas: list.reduce((s, u) => s + (u.contract_annual_rent_halalas ?? 0), 0),
    };
  };

  // مرشحات مشتركة
  const uf = `${pid ? ' AND u.property_id = ?' : ''}${type ? ' AND u.unit_type = ?' : ''}`;
  const ua = [...(pid ? [pid] : []), ...(type ? [type] : [])];
  const db = c.env.DB;
  const [collM, accM, kp, byType, yearly, exp, late] = await db.batch([
    db.prepare(`SELECT substr(r.paid_on, 1, 7) AS m, SUM(r.amount_halalas) AS v FROM receipts r JOIN units u ON u.id = r.unit_id
      WHERE r.voided_at IS NULL AND r.paid_on BETWEEN ? AND ?${uf} GROUP BY m`).bind(yFrom, yTo, ...ua),
    db.prepare(`SELECT substr(ch.due_date, 1, 7) AS m, SUM(ch.amount_halalas) AS v FROM charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id
      WHERE ch.status = 'open' AND ch.is_opening = 0 AND ch.due_date BETWEEN ? AND ?${uf} GROUP BY m`).bind(yFrom, yTo, ...ua),
    db.prepare(`SELECT COALESCE(SUM(r.amount_halalas), 0) AS collected_month FROM receipts r JOIN units u ON u.id = r.unit_id
      WHERE r.voided_at IS NULL AND substr(r.paid_on, 1, 7) = ?${uf}`).bind(month, ...ua),
    db.prepare(`SELECT u.unit_type, COALESCE(SUM(r.amount_halalas), 0) AS v FROM receipts r JOIN units u ON u.id = r.unit_id
      WHERE r.voided_at IS NULL AND r.paid_on BETWEEN ? AND ?${pid ? ' AND u.property_id = ?' : ''} GROUP BY u.unit_type`).bind(yFrom, yTo, ...(pid ? [pid] : [])),
    db.prepare(`SELECT substr(r.paid_on, 1, 4) AS y, SUM(r.amount_halalas) AS v FROM receipts r JOIN units u ON u.id = r.unit_id
      WHERE r.voided_at IS NULL${uf} GROUP BY y ORDER BY y DESC LIMIT 6`).bind(...ua),
    db.prepare(`SELECT k.id, k.contract_number, k.end_date, COALESCE(t.company_name, t.name) AS tenant_name, u.unit_number, u.unit_type FROM contracts k
      JOIN tenants t ON t.id = k.tenant_id JOIN units u ON u.id = k.unit_id
      WHERE k.status = 'active' AND k.start_date <= ?1 AND k.end_date <= date(?1, '+' || ?2 || ' days')${uf}
        AND NOT EXISTS (SELECT 1 FROM contracts n WHERE n.unit_id = k.unit_id AND n.status = 'active' AND n.start_date > k.end_date)
      ORDER BY k.end_date LIMIT 50`).bind(today, ctx.warnDays, ...ua),
    db.prepare(`SELECT t.id, COALESCE(t.company_name, t.name) AS name, SUM(ch.amount_halalas - ch.paid_halalas) AS overdue FROM v_charges ch
      JOIN contracts k ON k.id = ch.contract_id JOIN tenants t ON t.id = k.tenant_id JOIN units u ON u.id = k.unit_id
      WHERE ch.status = 'open' AND date(ch.due_date, '+' || k.grace_days || ' days') < ?1 AND ch.amount_halalas > ch.paid_halalas${uf}
      GROUP BY t.id ORDER BY overdue DESC LIMIT 10`).bind(today, ...ua),
  ]);
  // المستحق والمحصل والمتأخر لاستحقاقات السنة المختارة حتى اليوم
  const coll = await db.prepare(`SELECT
      COALESCE(SUM(ch.amount_halalas), 0) AS due_total,
      COALESCE(SUM(MIN(ch.paid_halalas, ch.amount_halalas)), 0) AS paid_total,
      COALESCE(SUM(CASE WHEN substr(ch.due_date, 1, 7) = ?3 THEN ch.amount_halalas ELSE 0 END), 0) AS due_month
    FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id
    WHERE ch.status = 'open' AND ch.is_opening = 0 AND ch.due_date BETWEEN ?1 AND ?2${uf}`).bind(yFrom, today < yTo ? today : yTo, month, ...ua).first<any>();
  const dueMonth = await db.prepare(`SELECT COALESCE(SUM(ch.amount_halalas), 0) AS v FROM charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id
    WHERE ch.status = 'open' AND ch.is_opening = 0 AND substr(ch.due_date, 1, 7) = ?${uf}`).bind(month, ...ua).first<{ v: number }>();

  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const mapOf = (r: D1Result) => new Map((r.results as any[]).map((x) => [x.m ?? x.y ?? x.unit_type, x.v as number]));
  const cm = mapOf(collM), am = mapOf(accM), bt = mapOf(byType);
  const counts = await db.prepare(`SELECT (SELECT COUNT(*) FROM floors ${pid ? 'WHERE property_id = ?' : ''}) AS floors`).bind(...(pid ? [pid] : [])).first<any>();
  return c.json({
    generated_at: new Date().toISOString(), today, year, type: type ?? 'all',
    floors: counts.floors,
    all: by(), apartments: by('apartment'), shops: by('shop'),
    kpis: {
      contracted_annual_halalas: units.reduce((s, u) => s + (u.contract_annual_rent_halalas ?? 0), 0),
      collected_month_halalas: (kp.results[0] as any).collected_month,
      due_month_halalas: dueMonth?.v ?? 0,
      outstanding_due_halalas: units.reduce((s, u) => s + u.balance_halalas, 0),
      arrears_halalas: units.reduce((s, u) => s + u.overdue_halalas, 0),
      collection_rate_pct: coll.due_total ? Math.round((coll.paid_total / coll.due_total) * 1000) / 10 : null,
      collection_basis: { due_halalas: coll.due_total, paid_halalas: coll.paid_total, from: yFrom, to: today < yTo ? today : yTo },
    },
    monthly: months.map((m) => ({ month: m, accrued_halalas: am.get(m) ?? 0, collected_halalas: cm.get(m) ?? 0 })),
    collected_by_type: { apartment: bt.get('apartment') ?? 0, shop: bt.get('shop') ?? 0 },
    yearly: (yearly.results as any[]).map((x) => ({ year: x.y, collected_halalas: x.v })).reverse(),
    expiring: (exp.results as any[]).map((x) => ({ ...x, days_left: daysBetween(today, x.end_date) })),
    late_tenants: late.results,
    warn_days: ctx.warnDays,
  });
});

// ================================================================ النسخ الاحتياطي (تصدير)
export const backup = new Hono<AppEnv>();

/** تصدير بيانات الأعمال بصيغة JSON (دون كلمات المرور والجلسات). */
backup.get('/export', requirePerm('backup.export'), async (c) => {
  const tables = ['settings', 'roles', 'role_permissions', 'user_permission_overrides', 'properties', 'floors', 'units', 'files', 'cash_accounts', 'tenants', 'tenant_notes', 'contracts', 'contract_events', 'charges', 'receipts', 'receipt_allocations', 'accounts', 'journal_entries', 'journal_lines', 'vendors', 'expenses', 'expense_payments', 'deposit_transactions', 'maintenance_requests', 'maintenance_updates', 'governance_records', 'notification_state', 'assistant_log', 'sequences', 'audit_log'];
  const res = await c.env.DB.batch([
    ...tables.map((t) => c.env.DB.prepare(`SELECT * FROM ${t}`)),
    c.env.DB.prepare('SELECT id, username, full_name, email, phone, role_id, is_active, created_at, updated_at FROM users'),
    c.env.DB.prepare('SELECT id, tenant_id, username, is_active, last_login_at, created_at, updated_at FROM tenant_accounts'),
  ]);
  const data: Record<string, unknown[]> = {};
  tables.forEach((t, i) => (data[t] = res[i].results));
  data.users = res[tables.length].results;
  data.tenant_accounts = res[tables.length + 1].results; // دون كلمات المرور
  await auditStmt(c, { action: 'export', entity: 'backup', summary: 'تصدير نسخة احتياطية من البيانات' }).run();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return new Response(JSON.stringify({ format: 'waqf-backup', version: 4, exported_at: new Date().toISOString(), data }, null, 1), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="waqf-backup-${stamp}.json"`, 'Cache-Control': 'no-store' },
  });
});

export { UNIT_SELECT };
