import { auditStmt } from "./audit";
import type { AuthUser, Ctx } from "./context";
import {
  PIN_ITERATIONS, base32Encode, bytesToB64url, decryptSecret, encryptSecret, hashPin,
  randomBytes, randomToken, sha256Hex, timingSafeEqualStr, verifyTotp,
} from "./crypto";
import type { Env } from "./env";
import { AppError } from "./errors";
import { getCookie, str } from "./http";
import { addMinutesIso } from "./time";

export const SESSION_COOKIE = "__Host-sf_session";
const SESSION_ABSOLUTE_MIN = 12 * 60;
const SESSION_IDLE_MIN = 30;
const TOUCH_EVERY_MS = 60_000;
const MAX_FAILS = 5;
const BASE_LOCK_MIN = 15;
const IP_WINDOW_MIN = 15;
const IP_MAX_FAILS = 20;

function pepper(env: Env): string {
  if (!env.PIN_PEPPER || env.PIN_PEPPER.length < 16) {
    throw new AppError(503, "not_configured", "النظام غير مهيأ: سر PIN_PEPPER غير موجود");
  }
  return env.PIN_PEPPER;
}

/** رقم سري من 6 إلى 12 رقماً، يُرفض المتكرر والمتسلسل. */
export function validatePin(pin: unknown): string {
  if (typeof pin !== "string" || !/^\d{6,12}$/.test(pin)) {
    throw new AppError(400, "weak_pin", "الرقم السري يجب أن يكون من 6 إلى 12 رقماً");
  }
  if (/^(\d)\1+$/.test(pin) || "01234567890123".includes(pin) || "98765432109876".includes(pin)) {
    throw new AppError(400, "weak_pin", "الرقم السري سهل التخمين");
  }
  return pin;
}

export async function makePinRecord(env: Env, pin: string): Promise<{ hash: string; salt: string; iters: number }> {
  const salt = bytesToB64url(randomBytes(16));
  return { hash: await hashPin(pin, pepper(env), salt, PIN_ITERATIONS), salt, iters: PIN_ITERATIONS };
}

export function sessionCookie(token: string, maxAgeSec: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

// ===================== التهيئة الأولى =====================
export async function bootstrap(ctx: Ctx, body: Record<string, unknown>): Promise<{ user_id: string }> {
  const { env } = ctx;
  if (!env.SETUP_CODE || env.SETUP_CODE.length < 16) {
    throw new AppError(503, "not_configured", "النظام غير مهيأ: سر SETUP_CODE غير موجود");
  }
  const code = str(body.setup_code, "setup_code", { max: 200 });
  if (!timingSafeEqualStr(code, env.SETUP_CODE)) {
    await env.DB.prepare("INSERT INTO login_attempts (at, ip, username, success, reason) VALUES (?, ?, ?, 0, 'bad_setup_code')")
      .bind(new Date().toISOString(), ctx.ip, null).run();
    throw new AppError(403, "bad_setup_code", "رمز التهيئة غير صحيح");
  }
  if (await isInitialized(env)) throw new AppError(409, "already_initialized", "تمت التهيئة مسبقاً");
  const username = str(body.username, "username", { min: 3, max: 40 });
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) throw new AppError(400, "invalid_field", "اسم المستخدم بحروف إنجليزية وأرقام فقط");
  const displayName = str(body.display_name, "display_name", { min: 2, max: 80 });
  const pin = validatePin(body.pin);
  const rec = await makePinRecord(env, pin);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  // الإدراج مشروط بعدم وجود أي مستخدم — يمنع السباق بين طلبين متزامنين
  const res = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (id, username, display_name, pin_hash, pin_salt, pin_iters, created_at, created_by, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, 'bootstrap', ? WHERE NOT EXISTS (SELECT 1 FROM users)`,
    ).bind(id, username, displayName, rec.hash, rec.salt, rec.iters, now, now),
    env.DB.prepare("INSERT INTO user_roles (user_id, role_id) SELECT ?, 'admin' WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)").bind(id, id),
  ]);
  if ((res[0]?.meta.changes ?? 0) !== 1) throw new AppError(409, "already_initialized", "تمت التهيئة مسبقاً");
  await auditStmt({ ...ctx, user: { id } as AuthUser }, "bootstrap_admin", "users", id, null, { username, display_name: displayName, roles: ["admin"] }).run();
  return { user_id: id };
}

export async function isInitialized(env: Env): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 AS x FROM users LIMIT 1").first()) !== null;
}

// ===================== الدخول =====================
interface UserRow {
  id: string; username: string; display_name: string; pin_hash: string; pin_salt: string; pin_iters: number;
  totp_secret_enc: string | null; totp_enabled: number; totp_last_step: number | null; is_active: number;
  failed_count: number; locked_until: string | null; lock_level: number; must_change_pin: number;
}

async function recordAttempt(env: Env, ip: string, username: string | null, success: boolean, reason: string) {
  await env.DB.prepare("INSERT INTO login_attempts (at, ip, username, success, reason) VALUES (?, ?, ?, ?, ?)")
    .bind(new Date().toISOString(), ip, username, success ? 1 : 0, reason).run();
}

async function registerFailure(ctx: Ctx, u: UserRow, reason: string): Promise<never> {
  const fails = u.failed_count + 1;
  if (fails >= MAX_FAILS) {
    const minutes = Math.min(BASE_LOCK_MIN * 2 ** u.lock_level, 24 * 60);
    const until = addMinutesIso(new Date().toISOString(), minutes);
    await ctx.env.DB.batch([
      ctx.env.DB.prepare("UPDATE users SET failed_count = 0, lock_level = lock_level + 1, locked_until = ? WHERE id = ?").bind(until, u.id),
      auditStmt(ctx, "account_locked", "users", u.id, null, { until, reason }),
    ]);
  } else {
    await ctx.env.DB.prepare("UPDATE users SET failed_count = ? WHERE id = ?").bind(fails, u.id).run();
  }
  await recordAttempt(ctx.env, ctx.ip, u.username, false, reason);
  throw new AppError(401, "bad_credentials", "بيانات الدخول غير صحيحة");
}

export async function login(ctx: Ctx, body: Record<string, unknown>): Promise<{ token: string; user_id: string }> {
  const { env } = ctx;
  const since = addMinutesIso(new Date().toISOString(), -IP_WINDOW_MIN);
  const ipFails = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND success = 0 AND at > ?")
    .bind(ctx.ip, since).first<{ n: number }>();
  if ((ipFails?.n ?? 0) >= IP_MAX_FAILS) throw new AppError(429, "too_many_attempts", "محاولات كثيرة. حاول لاحقاً");

  const username = str(body.username, "username", { max: 40 });
  const pin = typeof body.pin === "string" ? body.pin : "";
  const u = await env.DB.prepare("SELECT * FROM users WHERE username = ?").bind(username).first<UserRow>();

  if (!u || u.is_active !== 1) {
    // اشتقاق وهمي لتوحيد زمن الاستجابة
    await hashPin(pin || "000000", pepper(env), "AAAAAAAAAAAAAAAAAAAAAA", PIN_ITERATIONS);
    await recordAttempt(env, ctx.ip, username, false, u ? "inactive" : "no_user");
    throw new AppError(401, "bad_credentials", "بيانات الدخول غير صحيحة");
  }
  if (u.locked_until && u.locked_until > new Date().toISOString()) {
    await recordAttempt(env, ctx.ip, username, false, "locked");
    throw new AppError(423, "locked", "الحساب مقفل مؤقتاً بسبب محاولات خاطئة");
  }
  const hash = await hashPin(pin, pepper(env), u.pin_salt, u.pin_iters);
  if (!timingSafeEqualStr(hash, u.pin_hash)) return registerFailure(ctx, u, "bad_pin");

  let totpStep: number | null = null;
  if (u.totp_enabled === 1) {
    const code = typeof body.totp === "string" ? body.totp.trim() : "";
    if (!code) throw new AppError(401, "totp_required", "أدخل رمز التحقق من تطبيق المصادقة");
    const secret = await decryptSecret(u.totp_secret_enc!, totpKey(env), `totp:${u.id}`);
    totpStep = await verifyTotp(secret, code);
    if (totpStep === null || (u.totp_last_step !== null && totpStep <= u.totp_last_step)) {
      return registerFailure(ctx, u, "bad_totp");
    }
  }

  const token = randomToken(32);
  const sid = await sha256Hex(token);
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET failed_count = 0, lock_level = 0, locked_until = NULL, totp_last_step = COALESCE(?, totp_last_step) WHERE id = ?")
      .bind(totpStep, u.id),
    env.DB.prepare("INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(sid, u.id, now, now, addMinutesIso(now, SESSION_ABSOLUTE_MIN), ctx.ip, ctx.ua.slice(0, 300)),
    env.DB.prepare("INSERT INTO login_attempts (at, ip, username, success, reason) VALUES (?, ?, ?, 1, 'ok')").bind(now, ctx.ip, username),
    auditStmt({ ...ctx, user: { id: u.id } as AuthUser }, "login", "sessions", null, null, { ip: ctx.ip }),
  ]);
  return { token, user_id: u.id };
}

export const SESSION_MAX_AGE_SEC = SESSION_ABSOLUTE_MIN * 60;

// ===================== التحقق من الجلسة =====================
export async function authenticate(env: Env, req: Request): Promise<AuthUser | null> {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  const sid = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT s.id AS sid, s.last_seen_at, s.expires_at, s.revoked_at,
            u.id, u.username, u.display_name, u.is_active, u.scope_restricted, u.must_change_pin, u.totp_enabled
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  ).bind(sid).first<{
    sid: string; last_seen_at: string; expires_at: string; revoked_at: string | null; id: string; username: string;
    display_name: string; is_active: number; scope_restricted: number; must_change_pin: number; totp_enabled: number;
  }>();
  if (!row || row.revoked_at || row.is_active !== 1) return null;
  const nowMs = Date.now();
  if (new Date(row.expires_at).getTime() <= nowMs) return null;
  if (new Date(row.last_seen_at).getTime() + SESSION_IDLE_MIN * 60_000 <= nowMs) return null;

  const [roles, perms, scopes] = await env.DB.batch([
    env.DB.prepare("SELECT ur.role_id, r.requires_totp FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?").bind(row.id),
    env.DB.prepare("SELECT DISTINCT rp.section, rp.action FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = ?").bind(row.id),
    env.DB.prepare("SELECT account_id FROM user_scopes WHERE user_id = ?").bind(row.id),
  ]);
  const roleRows = (roles?.results ?? []) as { role_id: string; requires_totp: number }[];
  const needTotp = roleRows.some((r) => r.requires_totp === 1);
  const stage: AuthUser["stage"] = row.must_change_pin === 1 ? "pin_change" : needTotp && row.totp_enabled !== 1 ? "totp_setup" : "full";

  if (nowMs - new Date(row.last_seen_at).getTime() > TOUCH_EVERY_MS) {
    await env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").bind(new Date(nowMs).toISOString(), sid).run();
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    roles: roleRows.map((r) => r.role_id),
    perms: new Set(((perms?.results ?? []) as { section: string; action: string }[]).map((p) => `${p.section}:${p.action}`)),
    scopeRestricted: row.scope_restricted === 1,
    scopes: new Set(((scopes?.results ?? []) as { account_id: number }[]).map((s) => s.account_id)),
    requiresTotp: needTotp,
    totpEnabled: row.totp_enabled === 1,
    mustChangePin: row.must_change_pin === 1,
    stage,
    sessionId: sid,
  };
}

export async function logout(ctx: Ctx): Promise<void> {
  if (!ctx.user) return;
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(new Date().toISOString(), ctx.user.sessionId),
    auditStmt(ctx, "logout", "sessions", null, null, null),
  ]);
}

export async function changePin(ctx: Ctx, body: Record<string, unknown>): Promise<void> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  const { env } = ctx;
  const u = await env.DB.prepare("SELECT pin_hash, pin_salt, pin_iters FROM users WHERE id = ?").bind(user.id)
    .first<{ pin_hash: string; pin_salt: string; pin_iters: number }>();
  if (!u) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  const current = typeof body.current_pin === "string" ? body.current_pin : "";
  if (!timingSafeEqualStr(await hashPin(current, pepper(env), u.pin_salt, u.pin_iters), u.pin_hash)) {
    throw new AppError(400, "bad_current_pin", "الرقم السري الحالي غير صحيح");
  }
  const next = validatePin(body.new_pin);
  if (next === current) throw new AppError(400, "same_pin", "الرقم السري الجديد مطابق للحالي");
  const rec = await makePinRecord(env, next);
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET pin_hash = ?, pin_salt = ?, pin_iters = ?, must_change_pin = 0, updated_at = ? WHERE id = ?")
      .bind(rec.hash, rec.salt, rec.iters, now, user.id),
    env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL").bind(now, user.id, user.sessionId),
    auditStmt(ctx, "change_pin", "users", user.id, null, null),
  ]);
}

// ===================== التحقق الثنائي =====================
function totpKey(env: Env): string {
  if (!env.TOTP_KEY) throw new AppError(503, "not_configured", "النظام غير مهيأ: سر TOTP_KEY غير موجود");
  return env.TOTP_KEY;
}

export async function totpSetup(ctx: Ctx): Promise<{ secret: string; otpauth: string }> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  if (user.totpEnabled) throw new AppError(409, "totp_already_enabled", "التحقق الثنائي مفعل مسبقاً");
  // إن وُجد مفتاح معلّق لم يُفعّل بعد يُعاد نفسه، حتى لا يتعطل المفتاح المضاف في التطبيق عند إعادة فتح الصفحة
  const row = await ctx.env.DB.prepare("SELECT totp_secret_enc FROM users WHERE id = ?").bind(user.id)
    .first<{ totp_secret_enc: string | null }>();
  let secret: Uint8Array;
  if (row?.totp_secret_enc) {
    secret = await decryptSecret(row.totp_secret_enc, totpKey(ctx.env), `totp:${user.id}`);
  } else {
    secret = randomBytes(20);
    const blob = await encryptSecret(secret, totpKey(ctx.env), `totp:${user.id}`);
    await ctx.env.DB.prepare("UPDATE users SET totp_secret_enc = ?, totp_enabled = 0 WHERE id = ? AND totp_enabled = 0")
      .bind(blob, user.id).run();
  }
  const b32 = base32Encode(secret);
  const label = encodeURIComponent(`Sanabel Finance:${user.username}`);
  return { secret: b32, otpauth: `otpauth://totp/${label}?secret=${b32}&issuer=Sanabel%20Finance&digits=6&period=30` };
}

export async function totpConfirm(ctx: Ctx, body: Record<string, unknown>): Promise<void> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  const row = await ctx.env.DB.prepare("SELECT totp_secret_enc, totp_enabled FROM users WHERE id = ?").bind(user.id)
    .first<{ totp_secret_enc: string | null; totp_enabled: number }>();
  if (!row?.totp_secret_enc || row.totp_enabled === 1) throw new AppError(409, "totp_not_pending", "ابدأ إعداد التحقق الثنائي أولاً");
  const secret = await decryptSecret(row.totp_secret_enc, totpKey(ctx.env), `totp:${user.id}`);
  const step = await verifyTotp(secret, typeof body.code === "string" ? body.code.trim() : "");
  if (step === null) throw new AppError(400, "bad_totp", "رمز التحقق غير صحيح");
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?").bind(step, user.id),
    auditStmt(ctx, "totp_enabled", "users", user.id, null, null),
  ]);
}

