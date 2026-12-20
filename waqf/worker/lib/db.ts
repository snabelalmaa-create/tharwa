import type { AppContext } from '../types';

export const nowIso = () => new Date().toISOString();

export interface AuditEntry {
  action: string; // create | update | delete | archive | login | ...
  entity: string;
  entityId?: string | null;
  summary?: string;
  before?: unknown;
  after?: unknown;
}

/**
 * ينشئ جملة إدراج في سجل التدقيق تُنفَّذ ضمن نفس الدفعة الذرية (batch)
 * مع العملية نفسها، بحيث لا تُسجل عملية دون أثر ولا أثر دون عملية.
 * onlyIfChanged: لا يُسجَّل الأثر إلا إذا عدّلت الجملة السابقة صفاً فعلاً.
 */
export function auditStmt(c: AppContext, e: AuditEntry, onlyIfChanged = false): D1PreparedStatement {
  const user = c.get('user');
  const sql = `INSERT INTO audit_log (at, user_id, username, action, entity, entity_id, summary, before_json, after_json, ip)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?` + (onlyIfChanged ? ' WHERE changes() > 0' : '');
  return c.env.DB.prepare(sql).bind(
    nowIso(),
    user?.id ?? null,
    user?.username ?? null,
    e.action,
    e.entity,
    e.entityId ?? null,
    e.summary ?? null,
    e.before === undefined ? null : JSON.stringify(e.before),
    e.after === undefined ? null : JSON.stringify(e.after),
    c.req.header('CF-Connecting-IP') ?? null,
  );
}

/** يزيل الحقول غير المتغيرة لتسجيل الفرق فقط. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (k === 'updated_at' || k === 'version' || k === 'updated_by') continue;
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) {
      b[k] = before[k] ?? null;
      a[k] = after[k] ?? null;
    }
  }
  return { before: b, after: a, changed: Object.keys(a).length > 0 };
}

/**
 * يُلغي الدفعة الذرية كاملة إذا لم تُعدّل الجملة السابقة أي صف
 * (مثلاً تعارض الإصدار في التعديل المتزامن).
 */
export function guardChanged(db: D1Database): D1PreparedStatement {
  return db.prepare('INSERT INTO _batch_guard (ok) SELECT 0 WHERE changes() = 0');
}

/** يُلغي الدفعة كاملة إذا تحقق الشرط (جملة SQL تعيد صفاً عند الخلل). */
export function integrityGuard(db: D1Database, failWhereSql: string, ...args: unknown[]): D1PreparedStatement {
  return db.prepare(`INSERT INTO _integrity_guard (ok) SELECT 0 WHERE ${failWhereSql}`).bind(...args);
}

/** الرقم التسلسلي التالي (يُستخدم داخل نفس الدفعة بعد جملة bumpSequence). */
export const bumpSequence = (db: D1Database, key: string) => db.prepare('UPDATE sequences SET value = value + 1 WHERE key = ?').bind(key);
export const SEQ_VALUE = (key: string) => `(SELECT prefix || printf('%06d', value) FROM sequences WHERE key = '${key}')`;

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return r?.value ?? null;
}
