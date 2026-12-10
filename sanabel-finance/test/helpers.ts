import { SELF } from "cloudflare:test";
import { base32Decode, totpAt } from "../src/crypto";

export const SETUP_CODE = "test-setup-code-0123456789";

export interface ApiResult { status: number; data: any; res: Response }

export async function api(
  path: string,
  opts: { method?: string; body?: unknown; cookie?: string; csrf?: boolean; ip?: string; origin?: string } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = { "cf-connecting-ip": opts.ip ?? "203.0.113.5" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.csrf !== false) headers["x-sf-csrf"] = "1";
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.origin) headers.origin = opts.origin;
  const res = await SELF.fetch(`https://sf.test${path}`, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const data = await res.clone().json().catch(() => null);
  return { status: res.status, data, res };
}

export function cookieFrom(res: Response): string {
  const sc = res.headers.get("set-cookie") ?? "";
  const m = /(__Host-sf_session=[^;]*)/.exec(sc);
  if (!m) throw new Error(`no session cookie in: ${sc}`);
  return m[1]!;
}

/** يولد رمز TOTP للخطوة الزمنية التالية لتفادي رفض إعادة الاستخدام. */
export async function totpCode(secretB32: string, offsetSteps = 0): Promise<string> {
  return totpAt(base32Decode(secretB32), Math.floor(Date.now() / 30_000) + offsetSteps);
}

export async function login(username: string, pin: string, totp?: string): Promise<ApiResult> {
  return api("/api/auth/login", { body: { username, pin, ...(totp ? { totp } : {}) } });
}

/** إنشاء المدير الأول + تفعيل التحقق الثنائي. يعيد الكوكي وسر TOTP. */
export async function setupAdmin(): Promise<{ cookie: string; secret: string }> {
  const b = await api("/api/setup/bootstrap", { body: { setup_code: SETUP_CODE, username: "admin", display_name: "مدير النظام", pin: "482916" } });
  if (b.status !== 201) throw new Error(`bootstrap failed ${JSON.stringify(b.data)}`);
  const l = await login("admin", "482916");
  if (l.status !== 200) throw new Error(`login failed ${JSON.stringify(l.data)}`);
  const cookie = cookieFrom(l.res);
  const s = await api("/api/auth/totp/setup", { method: "POST", cookie });
  const c = await api("/api/auth/totp/confirm", { body: { code: await totpCode(s.data.secret) }, cookie });
  if (c.status !== 200) throw new Error(`totp confirm failed ${JSON.stringify(c.data)}`);
  return { cookie, secret: s.data.secret };
}

/** ينشئ مستخدماً عبر المدير، ويدخل به، ويغير الرقم المؤقت، ويفعّل TOTP إن لزم. */
export async function addUser(adminCookie: string, username: string, roles: string[], scopes: number[] = []): Promise<string> {
  const c = await api("/api/users", { body: { username, display_name: username, pin: "739152", roles, scope_account_ids: scopes }, cookie: adminCookie });
  if (c.status !== 201) throw new Error(`create user failed ${JSON.stringify(c.data)}`);
  const l = await login(username, "739152");
  const cookie = cookieFrom(l.res);
  const p = await api("/api/auth/change-pin", { body: { current_pin: "739152", new_pin: "582047" }, cookie });
  if (p.status !== 200) throw new Error(`change pin failed ${JSON.stringify(p.data)}`);
  const me = await api("/api/auth/me", { cookie });
  if (me.data.user.stage === "totp_setup") {
    const s = await api("/api/auth/totp/setup", { method: "POST", cookie });
    await api("/api/auth/totp/confirm", { body: { code: await totpCode(s.data.secret) }, cookie });
  }
  return cookie;
}
