import { displayStatusOf, type DisplayStatus, type UnitFlag, type UnitStatus } from '../../shared/domain';
import { daysBetween, todayRiyadh } from '../../shared/dates';
import { getSetting } from './db';

export interface UnitLeasing {
  contract_id: string;
  contract_number: string;
  tenant_id: string;
  tenant_name: string;
  start_date: string;
  end_date: string;
  annual_rent_halalas: number;
  unit_type?: string;
}

export interface LeasingContext {
  today: string;
  warnDays: number;
  current: Map<string, UnitLeasing>;
  upcoming: Map<string, UnitLeasing>;
  balances: Map<string, { due: number; overdue: number }>;
}

/** يحمّل العقود السارية وأرصدة الوحدات مرة واحدة لكل طلب. */
export async function loadLeasing(db: D1Database, propertyId?: string): Promise<LeasingContext> {
  const today = todayRiyadh();
  const warnDays = Number((await getSetting(db, 'expiry_warning_days')) ?? 90);
  const pf = propertyId ? 'AND c.property_id = ?' : '';
  const args = propertyId ? [propertyId] : [];
  const [contracts, bal] = await db.batch([
    db.prepare(
      `SELECT c.id AS contract_id, c.contract_number, c.unit_id, c.tenant_id, COALESCE(t.company_name, t.name) AS tenant_name, c.start_date, c.end_date, c.annual_rent_halalas
         FROM contracts c JOIN tenants t ON t.id = c.tenant_id WHERE c.status = 'active' ${pf} ORDER BY c.start_date`,
    ).bind(...args),
    db.prepare(
      `SELECT c.unit_id,
          SUM(CASE WHEN ch.due_date <= ?1 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS due,
          SUM(CASE WHEN date(ch.due_date, '+' || c.grace_days || ' days') < ?1 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS overdue
         FROM v_charges ch JOIN contracts c ON c.id = ch.contract_id
        WHERE ch.status = 'open' ${propertyId ? 'AND c.property_id = ?2' : ''}
        GROUP BY c.unit_id`,
    ).bind(today, ...args),
  ]);
  const current = new Map<string, UnitLeasing>();
  const upcoming = new Map<string, UnitLeasing>();
  for (const c of contracts.results as any[]) {
    if (c.start_date <= today) current.set(c.unit_id, c); // المرتبة تصاعدياً: الأحدث يطغى
    else if (!upcoming.has(c.unit_id)) upcoming.set(c.unit_id, c);
  }
  const balances = new Map((bal.results as any[]).map((b) => [b.unit_id, { due: b.due ?? 0, overdue: b.overdue ?? 0 }]));
  return { today, warnDays, current, upcoming, balances };
}

/**
 * المكان الوحيد لاشتقاق حالة الوحدة المعروضة وتنبيهاتها.
 * مؤجرة = يوجد عقد سارٍ بدأ (حتى لو انتهت مدته ولم يُغلق بعد).
 * التنبيهات لا تخفي الحالة، ويمكن ظهور أكثر من تنبيه معاً.
 */
export function decorateUnit<T extends { id: string; status: UnitStatus }>(u: T, ctx?: LeasingContext) {
  const cur = ctx?.current.get(u.id);
  const next = ctx?.upcoming.get(u.id);
  const bal = ctx?.balances.get(u.id);
  const flags: UnitFlag[] = [];
  let days_to_expiry: number | null = null;
  if (cur && ctx) {
    days_to_expiry = daysBetween(ctx.today, cur.end_date);
    if (days_to_expiry < 0) flags.push('expired');
    else if (days_to_expiry <= ctx.warnDays && !next) flags.push('expiring');
  }
  if (bal && bal.overdue > 0) flags.push('overdue');
  return {
    ...u,
    display_status: displayStatusOf(u.status, !!cur) as DisplayStatus,
    flags,
    contract_id: cur?.contract_id ?? null,
    contract_number: cur?.contract_number ?? null,
    tenant_id: cur?.tenant_id ?? null,
    tenant_name: cur?.tenant_name ?? null,
    contract_start: cur?.start_date ?? null,
    contract_end: cur?.end_date ?? null,
    contract_annual_rent_halalas: cur?.annual_rent_halalas ?? null,
    days_to_expiry,
    next_contract_start: next?.start_date ?? null,
    balance_halalas: bal?.due ?? 0,
    overdue_halalas: bal?.overdue ?? 0,
  };
}

export const UNIT_SELECT = `
  u.id, u.property_id, u.floor_id, f.name AS floor_name, f.level AS floor_level,
  u.unit_type, u.unit_number, u.area_sqm, u.status, u.annual_rent_halalas,
  u.electricity_meter, u.water_meter, u.rooms, u.bathrooms, u.allowed_activity, u.usage_terms,
  u.notes, u.is_archived, u.created_at, u.updated_at, u.version`;
