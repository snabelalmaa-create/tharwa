import { authenticate, bootstrap, changePin, isInitialized, login, logout, SESSION_MAX_AGE_SEC, sessionCookie, totpConfirm, totpSetup } from "./auth";
import type { Ctx } from "./context";
import type { Env } from "./env";
import { AppError } from "./errors";
import { assertCsrf, clientIp, errorResponse, json, readJson, SECURITY_HEADERS } from "./http";
import {
  accountBalances, approveEntry, cancelDraft, confirmZeroOpening, createDraft, createOpeningDraft, getEntry,
  listEntries, reverseEntry, trialBalanceCheck, type EntryInput,
} from "./ledger";
import { canSeeAccount, requirePerm } from "./permissions";
import { riyadhToday } from "./time";
import { createUser, listUsers, resetPin, setUserActive } from "./users";

type Handler = (ctx: Ctx, req: Request, params: string[]) => Promise<Response>;
interface Route { method: string; pattern: RegExp; handler: Handler; public?: boolean; anyStage?: boolean }

const routes: Route[] = [];
const route = (method: string, path: string, handler: Handler, opts: { public?: boolean; anyStage?: boolean } = {}) =>
  routes.push({ method, pattern: new RegExp(`^${path.replace(/:([a-z_]+)/g, "([A-Za-z0-9-]+)")}$`), handler, ...opts });

const visible = (ctx: Ctx) => (ctx.user!.scopeRestricted ? ctx.user!.scopes : null);

// ===================== عام =====================
route("GET", "/api/health", async (ctx) => json({ ok: true, env: ctx.env.APP_ENV, initialized: await isInitialized(ctx.env) }), { public: true });
route("POST", "/api/setup/bootstrap", async (ctx, req) => json({ ok: true, ...(await bootstrap(ctx, await readJson(req))) }, 201), { public: true });
route("POST", "/api/auth/login", async (ctx, req) => {
  const { token } = await login(ctx, await readJson(req));
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_MAX_AGE_SEC) });
}, { public: true });

// ===================== الجلسة (متاحة في كل المراحل) =====================
route("POST", "/api/auth/logout", async (ctx) => {
  await logout(ctx);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
}, { anyStage: true });
route("GET", "/api/auth/me", async (ctx) => {
  const u = ctx.user!;
  return json({
    ok: true,
    user: { id: u.id, username: u.username, display_name: u.displayName, roles: u.roles, stage: u.stage,
      totp_enabled: u.totpEnabled, requires_totp: u.requiresTotp, permissions: [...u.perms].sort() },
  });
}, { anyStage: true });
route("POST", "/api/auth/change-pin", async (ctx, req) => { await changePin(ctx, await readJson(req)); return json({ ok: true }); }, { anyStage: true });
route("POST", "/api/auth/totp/setup", async (ctx) => json({ ok: true, ...(await totpSetup(ctx)) }), { anyStage: true });
route("POST", "/api/auth/totp/confirm", async (ctx, req) => { await totpConfirm(ctx, await readJson(req)); return json({ ok: true }); }, { anyStage: true });

// ===================== الحسابات والأرصدة =====================
route("GET", "/api/accounts/balances", async (ctx, req) => {
  requirePerm(ctx.user, "accounts", "view");
  const asOf = new URL(req.url).searchParams.get("as_of") ?? riyadhToday();
  return json({ ok: true, as_of: asOf, accounts: await accountBalances(ctx, asOf, visible(ctx)) });
});
route("GET", "/api/ledger/integrity", async (ctx) => {
  requirePerm(ctx.user, "ledger", "view");
  return json({ ok: true, ...(await trialBalanceCheck(ctx)) });
});

// ===================== الدفتر =====================
route("GET", "/api/ledger/entries", async (ctx, req) => {
  requirePerm(ctx.user, "ledger", "view");
  const q = new URL(req.url).searchParams;
  const entries = await listEntries(ctx, {
    status: q.get("status") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined,
    account_id: q.get("account_id") ? Number(q.get("account_id")) : undefined,
    limit: q.get("limit") ? Number(q.get("limit")) : undefined, offset: q.get("offset") ? Number(q.get("offset")) : undefined,
  }, visible(ctx));
  return json({ ok: true, entries });
});
route("GET", "/api/ledger/entries/:id", async (ctx, _req, [id]) => {
  const user = requirePerm(ctx.user, "ledger", "view");
  const found = await getEntry(ctx, id!);
  if (!found || (user.scopeRestricted && !found.lines.some((l) => canSeeAccount(user, l.account_id)))) {
    throw new AppError(404, "not_found", "القيد غير موجود");
  }
  return json({ ok: true, ...found });
});
route("POST", "/api/ledger/entries", async (ctx, req) => {
  requirePerm(ctx.user, "ledger", "add");
  const b = await readJson<Record<string, unknown>>(req);
  if (b.type === "opening") throw new AppError(400, "use_opening_endpoint", "الأرصدة الافتتاحية من شاشة التهيئة فقط");
  const input: EntryInput = {
    op_date: String(b.op_date ?? ""), type: (b.type ?? "manual") as EntryInput["type"], memo: typeof b.memo === "string" ? b.memo : undefined,
    branch_id: typeof b.branch_id === "number" ? b.branch_id : null, lines: b.lines as EntryInput["lines"],
    // client_ref يمنع تكرار الإدخال عند الضغط مرتين
    source_code: "manual", source_external_id: typeof b.client_ref === "string" && b.client_ref ? b.client_ref.slice(0, 80) : null,
  };
  const r = await createDraft(ctx, input);
  return json({ ok: true, ...r }, r.duplicate ? 200 : 201);
});
route("POST", "/api/ledger/entries/:id/approve", async (ctx, _req, [id]) => {
  requirePerm(ctx.user, "ledger", "approve");
  await approveEntry(ctx, id!);
  return json({ ok: true });
});
route("POST", "/api/ledger/entries/:id/cancel", async (ctx, req, [id]) => {
  requirePerm(ctx.user, "ledger", "edit");
  const b = await readJson(req);
  await cancelDraft(ctx, id!, typeof b.reason === "string" ? b.reason : "");
  return json({ ok: true });
});
route("POST", "/api/ledger/entries/:id/reverse", async (ctx, req, [id]) => {
  requirePerm(ctx.user, "ledger", "approve");
  const b = await readJson(req);
  const r = await reverseEntry(ctx, id!, { op_date: typeof b.op_date === "string" ? b.op_date : undefined, reason: typeof b.reason === "string" ? b.reason : "" });
  return json({ ok: true, ...r }, 201);
});

// ===================== الأرصدة الافتتاحية =====================
route("POST", "/api/opening", async (ctx, req) => {
  requirePerm(ctx.user, "opening", "add");
  const b = await readJson(req);
  const r = await createOpeningDraft(ctx, Number(b.account_id), b.amount_h as number, typeof b.memo === "string" ? b.memo : undefined);
  return json({ ok: true, ...r }, 201);
});
route("POST", "/api/opening/confirm-zero", async (ctx, req) => {
  requirePerm(ctx.user, "opening", "approve");
  const b = await readJson(req);
  await confirmZeroOpening(ctx, Number(b.account_id), typeof b.note === "string" ? b.note : "");
  return json({ ok: true });
});

// ===================== المستخدمون والتدقيق =====================
route("GET", "/api/users", async (ctx) => { requirePerm(ctx.user, "users", "view"); return json({ ok: true, users: await listUsers(ctx) }); });
route("POST", "/api/users", async (ctx, req) => { requirePerm(ctx.user, "users", "add"); return json({ ok: true, ...(await createUser(ctx, await readJson(req))) }, 201); });
route("POST", "/api/users/:id/disable", async (ctx, _r, [id]) => { requirePerm(ctx.user, "users", "edit"); await setUserActive(ctx, id!, false); return json({ ok: true }); });
route("POST", "/api/users/:id/enable", async (ctx, _r, [id]) => { requirePerm(ctx.user, "users", "edit"); await setUserActive(ctx, id!, true); return json({ ok: true }); });
route("POST", "/api/users/:id/reset-pin", async (ctx, req, [id]) => { requirePerm(ctx.user, "users", "edit"); await resetPin(ctx, id!, await readJson(req)); return json({ ok: true }); });
route("GET", "/api/audit", async (ctx, req) => {
  requirePerm(ctx.user, "audit", "view");
  const limit = Math.min(Math.max(Number(new URL(req.url).searchParams.get("limit") ?? 100), 1), 500);
  const r = await ctx.env.DB.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").bind(limit).all();
  return json({ ok: true, entries: r.results });
});

export async function handleApi(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const ctx: Ctx = { env, ip: clientIp(req), ua: req.headers.get("user-agent") ?? "", user: null };
  try {
    assertCsrf(req);
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.pattern.exec(url.pathname);
      if (!m) continue;
      if (!r.public) {
        ctx.user = await authenticate(env, req);
        if (!ctx.user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
        if (!r.anyStage && ctx.user.stage !== "full") {
          throw new AppError(403, "stage_incomplete", "أكمل تغيير الرقم السري أو تفعيل التحقق الثنائي أولاً");
        }
      }
      return await r.handler(ctx, req, m.slice(1));
    }
    throw new AppError(404, "not_found", "المسار غير موجود");
  } catch (e) {
    return errorResponse(e);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return handleApi(req, env);
    const res = await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
} satisfies ExportedHandler<Env>;
