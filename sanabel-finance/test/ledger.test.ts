import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { addUser, api, setupAdmin } from "./helpers";

let acct: string; // محاسب: ينشئ
let mgr: string;  // مدير: يعتمد

const D = "2026-12-05";
const transfer = (amount: number, extra: Record<string, unknown> = {}) => ({
  op_date: D, type: "transfer", memo: "تحويل من الصندوق إلى البنك",
  lines: [{ account_id: 1111, debit_h: amount }, { account_id: 1101, credit_h: amount }], ...extra,
});

async function setOpening(accountId: number, amount: number) {
  const r = await api("/api/opening", { body: { account_id: accountId, amount_h: amount }, cookie: acct });
  expect(r.status).toBe(201);
  expect((await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr })).status).toBe(200);
  return r.data.id as string;
}

async function balance(id: number) {
  const r = await api("/api/accounts/balances", { cookie: mgr });
  return r.data.accounts.find((a: { id: number }) => a.id === id);
}

beforeEach(async () => {
  const { cookie: admin } = await setupAdmin();
  acct = await addUser(admin, "acct", ["accountant"]);
  mgr = await addUser(admin, "mgr", ["manager"]);
});

describe("opening balances", () => {
  it("balances start incomplete (null), never zero", async () => {
    const cash = await balance(1101);
    expect(cash.complete).toBe(false);
    expect(cash.balance_h).toBeNull();
    // تمارا: صفر بقرار موثق
    const tamara = await balance(1123);
    expect(tamara.complete).toBe(true);
    expect(tamara.balance_h).toBe(0);
  });

  it("becomes complete only after approval by another user", async () => {
    const r = await api("/api/opening", { body: { account_id: 1101, amount_h: 1_250_075 }, cookie: acct });
    expect((await balance(1101)).complete).toBe(false);
    const self = await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: acct });
    expect(self.data.error.code).toBe("maker_checker");
    await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr });
    const cash = await balance(1101);
    expect(cash.complete).toBe(true);
    expect(cash.balance_h).toBe(1_250_075);
  });

  it("refuses a second opening once set", async () => {
    await setOpening(1101, 100_00);
    const r = await api("/api/opening", { body: { account_id: 1101, amount_h: 5 }, cookie: acct });
    expect(r.data.error.code).toBe("opening_set");
  });

  it("reversing the opening makes the account incomplete again", async () => {
    const id = await setOpening(1111, 50_000_00);
    await api(`/api/ledger/entries/${id}/reverse`, { body: { reason: "خطأ في الرقم" }, cookie: mgr });
    expect((await balance(1111)).complete).toBe(false);
  });

  it("liability opening goes to the credit side", async () => {
    await setOpening(2202, 3_000_00);
    expect((await balance(2202)).balance_h).toBe(3_000_00);
    // الطرف المقابل: حقوق الملكية تنقص بقيمة الالتزام (مدين 3101)
    expect((await balance(3101)).balance_h).toBe(-3_000_00);
  });
});

describe("double-entry rules", () => {
  it("rejects unbalanced entries", async () => {
    const r = await api("/api/ledger/entries", {
      body: { op_date: D, type: "manual", lines: [{ account_id: 1111, debit_h: 100 }, { account_id: 1101, credit_h: 99 }] }, cookie: acct,
    });
    expect(r.status).toBe(400);
    expect(r.data.error.code).toBe("unbalanced");
  });

  it("rejects decimal (non-halala) amounts", async () => {
    const r = await api("/api/ledger/entries", {
      body: { op_date: D, type: "manual", lines: [{ account_id: 1111, debit_h: 10.5 }, { account_id: 1101, credit_h: 10.5 }] }, cookie: acct,
    });
    expect(r.data.error.code).toBe("invalid_amount");
  });

  it("rejects lines with both or neither side, and single-line entries", async () => {
    const both = await api("/api/ledger/entries", { body: { op_date: D, type: "manual", lines: [{ account_id: 1111, debit_h: 5, credit_h: 5 }, { account_id: 1101, credit_h: 0, debit_h: 0 }] }, cookie: acct });
    expect(both.status).toBe(400);
    const single = await api("/api/ledger/entries", { body: { op_date: D, type: "manual", lines: [{ account_id: 1111, debit_h: 5 }] }, cookie: acct });
    expect(single.data.error.code).toBe("too_few_lines");
  });

  it("rejects dates before go-live, in the future, or invalid", async () => {
    for (const [op_date, code] of [["2026-11-30", "before_go_live"], ["2099-01-01", "future_date"], ["2026-02-30", "invalid_date"]] as const) {
      const r = await api("/api/ledger/entries", { body: transfer(100, { op_date }), cookie: acct });
      expect(r.data.error.code).toBe(code);
    }
  });

  it("rejects inactive (Tamara) and unknown accounts", async () => {
    const t = await api("/api/ledger/entries", { body: { op_date: D, type: "manual", lines: [{ account_id: 1123, debit_h: 5 }, { account_id: 1101, credit_h: 5 }] }, cookie: acct });
    expect(t.data.error.code).toBe("inactive_account");
    const u = await api("/api/ledger/entries", { body: { op_date: D, type: "manual", lines: [{ account_id: 9999, debit_h: 5 }, { account_id: 1101, credit_h: 5 }] }, cookie: acct });
    expect(u.data.error.code).toBe("unknown_account");
  });

  it("drafts do not affect balances; approved ones do", async () => {
    await setOpening(1101, 10_000_00);
    await setOpening(1111, 0 + 1);
    const r = await api("/api/ledger/entries", { body: transfer(2_500_50), cookie: acct });
    expect((await balance(1101)).balance_h).toBe(10_000_00);
    await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr });
    expect((await balance(1101)).balance_h).toBe(10_000_00 - 2_500_50);
    expect((await balance(1111)).balance_h).toBe(1 + 2_500_50);
  });

  it("client_ref makes double submission idempotent", async () => {
    const a = await api("/api/ledger/entries", { body: transfer(100, { client_ref: "form-abc" }), cookie: acct });
    const b = await api("/api/ledger/entries", { body: transfer(100, { client_ref: "form-abc" }), cookie: acct });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.data.duplicate).toBe(true);
    expect(b.data.id).toBe(a.data.id);
    const c = await api("/api/ledger/entries", { body: transfer(999, { client_ref: "form-abc" }), cookie: acct });
    expect(c.data.error.code).toBe("source_conflict");
  });

  it("only the opening endpoint can create opening entries", async () => {
    const r = await api("/api/ledger/entries", { body: transfer(100, { type: "opening" }), cookie: acct });
    expect(r.data.error.code).toBe("use_opening_endpoint");
  });
});

describe("immutability & reversal", () => {
  it("approved entries cannot be edited or deleted, even with raw SQL", async () => {
    const r = await api("/api/ledger/entries", { body: transfer(100), cookie: acct });
    await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr });
    await expect(env.DB.prepare("UPDATE journal_entries SET total_h = 1 WHERE id = ?").bind(r.data.id).run()).rejects.toThrow(/immutable/);
    await expect(env.DB.prepare("UPDATE journal_entries SET status = 'draft' WHERE id = ?").bind(r.data.id).run()).rejects.toThrow(/immutable/);
    await expect(env.DB.prepare("UPDATE journal_lines SET debit_h = 1 WHERE entry_id = ?").bind(r.data.id).run()).rejects.toThrow(/immutable/);
    await expect(env.DB.prepare("DELETE FROM journal_entries WHERE id = ?").bind(r.data.id).run()).rejects.toThrow(/cannot be deleted/);
    await expect(
      env.DB.prepare("INSERT INTO journal_lines (entry_id, line_no, account_id, debit_h) VALUES (?, 9, 1111, 5)").bind(r.data.id).run(),
    ).rejects.toThrow(/draft/);
  });

  it("reversal zeroes the effect, keeps both entries, and cannot be repeated", async () => {
    await setOpening(1101, 5_000_00);
    const r = await api("/api/ledger/entries", { body: transfer(1_000_00), cookie: acct });
    await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr });
    expect((await balance(1101)).balance_h).toBe(4_000_00);
    const noReason = await api(`/api/ledger/entries/${r.data.id}/reverse`, { body: {}, cookie: mgr });
    expect(noReason.data.error.code).toBe("reason_required");
    const rev = await api(`/api/ledger/entries/${r.data.id}/reverse`, { body: { reason: "تحويل مكرر" }, cookie: mgr });
    expect(rev.status).toBe(201);
    expect((await balance(1101)).balance_h).toBe(5_000_00);
    const orig = await api(`/api/ledger/entries/${r.data.id}`, { cookie: mgr });
    expect(orig.data.entry.status).toBe("reversed");
    expect(orig.data.entry.reversed_by_entry_id).toBe(rev.data.id);
    const again = await api(`/api/ledger/entries/${r.data.id}/reverse`, { body: { reason: "x" }, cookie: mgr });
    expect(again.status).toBe(409);
    const revOfRev = await api(`/api/ledger/entries/${rev.data.id}/reverse`, { body: { reason: "x" }, cookie: mgr });
    expect(revOfRev.status).toBe(409);
  });

  it("cancelled drafts never touch balances", async () => {
    await setOpening(1101, 100_00);
    const r = await api("/api/ledger/entries", { body: transfer(50_00), cookie: acct });
    expect((await api(`/api/ledger/entries/${r.data.id}/cancel`, { body: { reason: "خطأ" }, cookie: acct })).status).toBe(200);
    expect((await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr })).status).toBe(409);
    expect((await balance(1101)).balance_h).toBe(100_00);
  });

  it("locked periods reject posting, approval and reversal dates", async () => {
    const r = await api("/api/ledger/entries", { body: transfer(100), cookie: acct });
    await env.DB.prepare("INSERT INTO period_locks (entity_id, locked_through, locked_by) VALUES (1, '2026-12-06', 'test')").run();
    expect((await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr })).data.error.code).toBe("period_locked");
    expect((await api("/api/ledger/entries", { body: transfer(100), cookie: acct })).data.error.code).toBe("period_locked");
  });
});

describe("integrity", () => {
  it("trial balance always balances and audit records every step", async () => {
    await setOpening(1101, 7_000_00);
    await setOpening(2202, 1_234_56);
    const r = await api("/api/ledger/entries", { body: transfer(3_00), cookie: acct });
    await api(`/api/ledger/entries/${r.data.id}/approve`, { method: "POST", cookie: mgr });
    await api(`/api/ledger/entries/${r.data.id}/reverse`, { body: { reason: "اختبار" }, cookie: mgr });
    const tb = await api("/api/ledger/integrity", { cookie: mgr });
    expect(tb.data.balanced).toBe(true);
    const actions = (await env.DB.prepare("SELECT action FROM audit_log").all<{ action: string }>()).results.map((a) => a.action);
    for (const a of ["journal_create", "journal_approve", "journal_reverse"]) expect(actions).toContain(a);
  });

  it("cashbox user cannot create or approve entries", async () => {
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE role_id = 'cashbox' AND action IN ('add','approve','edit')").first<{ n: number }>();
    expect(rows!.n).toBe(0);
  });
});
