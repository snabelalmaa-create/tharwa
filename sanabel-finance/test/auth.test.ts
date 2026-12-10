import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { addUser, api, cookieFrom, login, SETUP_CODE, setupAdmin, totpCode } from "./helpers";

describe("bootstrap", () => {
  it("reports not initialized, then creates the first admin exactly once", async () => {
    expect((await api("/api/health")).data.initialized).toBe(false);
    const bad = await api("/api/setup/bootstrap", { body: { setup_code: "wrong-code-xxxxxxxx", username: "admin", display_name: "م", pin: "482916" } });
    expect(bad.status).toBe(403);
    await setupAdmin();
    expect((await api("/api/health")).data.initialized).toBe(true);
    const again = await api("/api/setup/bootstrap", { body: { setup_code: SETUP_CODE, username: "x2", display_name: "xx", pin: "482916" } });
    expect(again.status).toBe(409);
  });

  it("rejects weak PINs", async () => {
    for (const pin of ["123456", "111111", "12345", "abcdef"]) {
      const r = await api("/api/setup/bootstrap", { body: { setup_code: SETUP_CODE, username: "admin", display_name: "مدير", pin } });
      expect(r.status).toBe(400);
    }
  });

  it("stores no plaintext PIN", async () => {
    await setupAdmin();
    const row = await env.DB.prepare("SELECT pin_hash, pin_iters FROM users").first<{ pin_hash: string; pin_iters: number }>();
    expect(row!.pin_hash).not.toContain("482916");
    expect(row!.pin_iters).toBe(10000);
  });
});

describe("login & sessions", () => {
  it("requires TOTP for admin after enrollment and rejects code reuse", async () => {
    const { secret } = await setupAdmin();
    const noCode = await login("admin", "482916");
    expect(noCode.data.error.code).toBe("totp_required");
    const code = await totpCode(secret, 1);
    const ok = await login("admin", "482916", code);
    expect(ok.status).toBe(200);
    const sc = ok.res.headers.get("set-cookie")!;
    expect(sc).toMatch(/HttpOnly/);
    expect(sc).toMatch(/Secure/);
    expect(sc).toMatch(/SameSite=Strict/);
    const replay = await login("admin", "482916", code);
    expect(replay.status).toBe(401);
  });

  it("locks the account after 5 wrong PINs", async () => {
    await setupAdmin();
    for (let i = 0; i < 5; i++) expect((await login("admin", "000999")).status).toBe(401);
    const locked = await login("admin", "482916");
    expect(locked.status).toBe(423);
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account_locked'").first<{ n: number }>();
    expect(audit!.n).toBe(1);
  });

  it("gives the same answer for unknown user and wrong PIN", async () => {
    await setupAdmin();
    const a = await login("nobody", "482916");
    const b = await login("admin", "999888");
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.data.error.message).toBe(b.data.error.message);
  });

  it("rejects requests without a session and revokes on logout", async () => {
    const { cookie } = await setupAdmin();
    expect((await api("/api/accounts/balances")).status).toBe(401);
    expect((await api("/api/accounts/balances", { cookie })).status).toBe(200);
    expect((await api("/api/auth/logout", { method: "POST", cookie })).status).toBe(200);
    expect((await api("/api/accounts/balances", { cookie })).status).toBe(401);
  });

  it("expires idle sessions after 30 minutes", async () => {
    const { cookie } = await setupAdmin();
    await env.DB.prepare("UPDATE sessions SET last_seen_at = ?").bind(new Date(Date.now() - 31 * 60_000).toISOString()).run();
    expect((await api("/api/auth/me", { cookie })).status).toBe(401);
  });
});

describe("CSRF", () => {
  it("rejects mutating requests without the custom header or with a foreign origin", async () => {
    const { cookie } = await setupAdmin();
    const noHeader = await api("/api/auth/logout", { method: "POST", cookie, csrf: false });
    expect(noHeader.status).toBe(403);
    const foreign = await api("/api/auth/logout", { method: "POST", cookie, origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
  });
});

describe("stages & permissions", () => {
  it("forces a new user to change the temporary PIN before anything else", async () => {
    const { cookie: admin } = await setupAdmin();
    await api("/api/users", { body: { username: "raed", display_name: "رائد", pin: "739152", roles: ["custody"], scope_account_ids: [1102] }, cookie: admin });
    const l = await login("raed", "739152");
    const c = cookieFrom(l.res);
    expect((await api("/api/auth/me", { cookie: c })).data.user.stage).toBe("pin_change");
    expect((await api("/api/accounts/balances", { cookie: c })).status).toBe(403);
  });

  it("re-opening TOTP setup returns the same pending key", async () => {
    await api("/api/setup/bootstrap", { body: { setup_code: SETUP_CODE, username: "admin", display_name: "مدير", pin: "482916" } });
    const c = cookieFrom((await login("admin", "482916")).res);
    const a = await api("/api/auth/totp/setup", { method: "POST", cookie: c });
    const b = await api("/api/auth/totp/setup", { method: "POST", cookie: c });
    expect(b.data.secret).toBe(a.data.secret);
  });

  it("admin works with username + PIN only (TOTP optional)", async () => {
    await api("/api/setup/bootstrap", { body: { setup_code: SETUP_CODE, username: "admin", display_name: "مدير", pin: "482916" } });
    const c = cookieFrom((await login("admin", "482916")).res);
    expect((await api("/api/auth/me", { cookie: c })).data.user.stage).toBe("full");
    expect((await api("/api/users", { cookie: c })).status).toBe(200);
  });

  it("scoped user sees only their own account", async () => {
    const { cookie: admin } = await setupAdmin();
    const raed = await addUser(admin, "raed", ["custody"], [1102]);
    const r = await api("/api/accounts/balances", { cookie: raed });
    expect(r.status).toBe(200);
    expect(r.data.accounts.map((a: { id: number }) => a.id)).toEqual([1102]);
    expect((await api("/api/users", { cookie: raed })).status).toBe(403);
    expect((await api("/api/audit", { cookie: raed })).status).toBe(403);
  });

  it("disabling a user revokes their sessions", async () => {
    const { cookie: admin } = await setupAdmin();
    const mgr = await addUser(admin, "mgr", ["manager"]);
    const users = (await api("/api/users", { cookie: admin })).data.users as { id: string; username: string }[];
    const id = users.find((u) => u.username === "mgr")!.id;
    expect((await api(`/api/users/${id}/disable`, { method: "POST", cookie: admin })).status).toBe(200);
    expect((await api("/api/auth/me", { cookie: mgr })).status).toBe(401);
  });
});

describe("audit log", () => {
  it("is append-only at the database level", async () => {
    await setupAdmin();
    await expect(env.DB.prepare("UPDATE audit_log SET action = 'x'").run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare("DELETE FROM audit_log").run()).rejects.toThrow(/append-only/);
  });
});
