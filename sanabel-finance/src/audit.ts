import type { Ctx } from "./context";

/** يُعيد أمر إدراج في سجل التدقيق ليُنفذ ضمن نفس الدفعة (المعاملة) مع العملية. */
export function auditStmt(
  ctx: Ctx,
  action: string,
  table: string | null,
  rowId: string | number | null,
  before: unknown,
  after: unknown,
): D1PreparedStatement {
  return ctx.env.DB.prepare(
    `INSERT INTO audit_log (at, user_id, action, table_name, row_id, before_json, after_json, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    new Date().toISOString(),
    ctx.user?.id ?? null,
    action,
    table,
    rowId === null ? null : String(rowId),
    before === undefined || before === null ? null : JSON.stringify(before),
    after === undefined || after === null ? null : JSON.stringify(after),
    ctx.ip,
    ctx.ua,
  );
}
