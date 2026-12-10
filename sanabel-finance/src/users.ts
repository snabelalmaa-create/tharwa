import { auditStmt } from "./audit";
import { makePinRecord, validatePin } from "./auth";
import type { Ctx } from "./context";
import { AppError } from "./errors";
import { str } from "./http";

const ROLE_IDS = ["admin", "manager", "accountant", "cashbox", "custody", "viewer"];

export async function listUsers(ctx: Ctx) {
  const r = await ctx.env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.is_active, u.scope_restricted, u.totp_enabled, u.must_change_pin, u.locked_until,
            (SELECT GROUP_CONCAT(role_id) FROM user_roles WHERE user_id = u.id) AS roles,
            (SELECT GROUP_CONCAT(account_id) FROM user_scopes WHERE user_id = u.id) AS scopes
       FROM users u ORDER BY u.created_at`,
  ).all<Record<string, unknown>>();
  return r.results.map((u) => ({
    ...u,
    roles: typeof u.roles === "string" ? u.roles.split(",") : [],
    scopes: typeof u.scopes === "string" ? u.scopes.split(",").map(Number) : [],
  }));
}

/** إنشاء مستخدم برقم سري مؤقت يجب تغييره عند أول دخول. */
export async function createUser(ctx: Ctx, body: Record<string, unknown>): Promise<{ id: string }> {
  const username = str(body.username, "username", { min: 3, max: 40 });
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) throw new AppError(400, "invalid_field", "اسم المستخدم بحروف إنجليزية وأرقام فقط");
  const displayName = str(body.display_name, "display_name", { min: 2, max: 80 });
  const pin = validatePin(body.pin);
  const roles = Array.isArray(body.roles) ? [...new Set(body.roles.map(String))] : [];
  if (roles.length === 0 || roles.some((r) => !ROLE_IDS.includes(r))) throw new AppError(400, "invalid_roles", "الأدوار غير صحيحة");
  const scopes = Array.isArray(body.scope_account_ids) ? [...new Set(body.scope_account_ids.map(Number))] : [];
  if (scopes.some((s) => !Number.isSafeInteger(s))) throw new AppError(400, "invalid_scopes", "الحسابات المحددة غير صحيحة");
  if (scopes.length) {
    const n = await ctx.env.DB.prepare(`SELECT COUNT(*) AS n FROM accounts WHERE id IN (${scopes.map(() => "?").join(",")})`)
      .bind(...scopes).first<{ n: number }>();
    if (n?.n !== scopes.length) throw new AppError(400, "invalid_scopes", "حساب غير موجود ضمن النطاق");
  }
  const exists = await ctx.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
  if (exists) throw new AppError(409, "username_taken", "اسم المستخدم مستخدم مسبقاً");

  const rec = await makePinRecord(ctx.env, pin);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT INTO users (id, username, display_name, pin_hash, pin_salt, pin_iters, must_change_pin, scope_restricted, created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    ).bind(id, username, displayName, rec.hash, rec.salt, rec.iters, scopes.length ? 1 : 0, now, ctx.user!.id, now),
    ...roles.map((r) => ctx.env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(id, r)),
    ...scopes.map((a) => ctx.env.DB.prepare("INSERT INTO user_scopes (user_id, account_id) VALUES (?, ?)").bind(id, a)),
    auditStmt(ctx, "user_create", "users", id, null, { username, display_name: displayName, roles, scopes }),
  ]);
  return { id };
}

export async function setUserActive(ctx: Ctx, userId: string, active: boolean): Promise<void> {
  if (userId === ctx.user!.id && !active) throw new AppError(400, "self_disable", "لا يمكنك تعطيل حسابك");
  const now = new Date().toISOString();
  const res = await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?").bind(active ? 1 : 0, now, userId),
    ctx.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND ? = 0").bind(now, userId, active ? 1 : 0),
    auditStmt(ctx, active ? "user_enable" : "user_disable", "users", userId, null, { is_active: active }),
  ]);
  if ((res[0]?.meta.changes ?? 0) !== 1) throw new AppError(404, "not_found", "المستخدم غير موجود");
}

/** إعادة تعيين الرقم السري برقم مؤقت + إلغاء جلساته + إلزامه بالتغيير. */
export async function resetPin(ctx: Ctx, userId: string, body: Record<string, unknown>): Promise<void> {
  const pin = validatePin(body.pin);
  const rec = await makePinRecord(ctx.env, pin);
  const now = new Date().toISOString();
  const res = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      "UPDATE users SET pin_hash = ?, pin_salt = ?, pin_iters = ?, must_change_pin = 1, failed_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?",
    ).bind(rec.hash, rec.salt, rec.iters, now, userId),
    ctx.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, userId),
    auditStmt(ctx, "user_reset_pin", "users", userId, null, null),
  ]);
  if ((res[0]?.meta.changes ?? 0) !== 1) throw new AppError(404, "not_found", "المستخدم غير موجود");
}
