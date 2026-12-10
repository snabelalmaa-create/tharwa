/**
 * محرك الدفتر مزدوج القيد.
 * - المبالغ أعداد صحيحة بالهللة.
 * - القيد متوازن إلزامياً (مجموع المدين = مجموع الدائن) ويُتحقق منه عند الإنشاء وعند الاعتماد.
 * - القيد المعتمد لا يُعدل ولا يُحذف (محمي أيضاً بمشغلات في قاعدة البيانات)؛ التصحيح بقيد عكسي.
 * - منع التكرار عبر مفتاح المصدر (source_code, source_external_id, source_version).
 * - الذكاء الاصطناعي لا يملك أي مسار للكتابة هنا.
 */
import { auditStmt } from "./audit";
import type { Ctx } from "./context";
import { sha256Hex } from "./crypto";
import { AppError } from "./errors";
import { assertHalalas, sumH, type Halalas } from "./money";
import { isIsoDate, riyadhToday } from "./time";

export const ENTRY_TYPES = ["manual", "opening", "transfer", "adjustment"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export interface LineInput {
  account_id: number;
  debit_h?: number;
  credit_h?: number;
  memo?: string;
  party_type?: string;
  party_id?: string;
}

export interface EntryInput {
  op_date: string;
  type: EntryType;
  memo?: string;
  branch_id?: number | null;
  source_code?: string;
  source_external_id?: string | null;
  source_version?: number;
  lines: LineInput[];
}

export interface EntryRow {
  id: string; ref_no: string; entity_id: number; branch_id: number | null; op_date: string; type: string;
  status: "draft" | "approved" | "reversed" | "cancelled"; memo: string | null; source_code: string;
  source_external_id: string | null; source_version: number; reverses_entry_id: string | null;
  reversed_by_entry_id: string | null; total_h: number; content_hash: string; created_by: string; created_at: string;
  approved_by: string | null; approved_at: string | null; cancelled_by: string | null; cancelled_at: string | null; reason: string | null;
}

export interface LineRow {
  id: number; entry_id: string; line_no: number; account_id: number; debit_h: number; credit_h: number;
  party_type: string | null; party_id: string | null; memo: string | null;
}

const ENTITY_ID = 1;

async function getSetting<T>(ctx: Ctx, key: string): Promise<T | null> {
  const r = await ctx.env.DB.prepare("SELECT value_json FROM settings WHERE key = ?").bind(key).first<{ value_json: string }>();
  return r ? (JSON.parse(r.value_json) as T) : null;
}

/** يرفض أي تاريخ قبل بدء التشغيل، أو في المستقبل، أو داخل فترة مقفلة. */
async function assertDateOpen(ctx: Ctx, opDate: string): Promise<void> {
  if (!isIsoDate(opDate)) throw new AppError(400, "invalid_date", "تاريخ العملية غير صحيح (YYYY-MM-DD)");
  const goLive = await getSetting<string>(ctx, "go_live_date");
  if (goLive && opDate < goLive) throw new AppError(400, "before_go_live", `لا يُقبل قيد قبل تاريخ بدء التشغيل ${goLive}`);
  if (opDate > riyadhToday()) throw new AppError(400, "future_date", "لا يُقبل قيد بتاريخ مستقبلي");
  const lock = await ctx.env.DB.prepare("SELECT locked_through FROM period_locks WHERE entity_id = ?").bind(ENTITY_ID)
    .first<{ locked_through: string }>();
  if (lock && opDate <= lock.locked_through) {
    throw new AppError(409, "period_locked", `الفترة مقفلة حتى ${lock.locked_through}`);
  }
}

type NormLine = LineInput & { debit_h: Halalas; credit_h: Halalas };

function normalizeLines(lines: unknown): NormLine[] {
  if (!Array.isArray(lines) || lines.length < 2) throw new AppError(400, "too_few_lines", "القيد يحتاج سطرين على الأقل");
  if (lines.length > 200) throw new AppError(400, "too_many_lines", "عدد السطور كبير");
  return lines.map((raw, i) => {
    const l = raw as LineInput;
    if (!l || typeof l !== "object" || !Number.isSafeInteger(l.account_id)) {
      throw new AppError(400, "invalid_line", `السطر ${i + 1}: الحساب غير محدد`);
    }
    const d = l.debit_h ?? 0;
    const c = l.credit_h ?? 0;
    assertHalalas(d, `debit_h[${i + 1}]`, { allowZero: true });
    assertHalalas(c, `credit_h[${i + 1}]`, { allowZero: true });
    if ((d > 0) === (c > 0)) throw new AppError(400, "invalid_line", `السطر ${i + 1}: يجب أن يكون مديناً أو دائناً فقط`);
    const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
    return { account_id: l.account_id, debit_h: d, credit_h: c, memo: text(l.memo, 300), party_type: text(l.party_type, 40), party_id: text(l.party_id, 80) };
  });
}

async function contentHash(input: { op_date: string; type: string; lines: { account_id: number; debit_h: number; credit_h: number }[] }): Promise<string> {
  const canon = JSON.stringify([input.op_date, input.type, input.lines.map((l) => [l.account_id, l.debit_h, l.credit_h])]);
  return sha256Hex(canon);
}

async function nextRefNo(ctx: Ctx): Promise<string> {
  const r = await ctx.env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'journal' RETURNING value").first<{ value: number }>();
  if (!r) throw new Error("journal counter missing");
  return `JE-${String(r.value).padStart(6, "0")}`;
}

export async function getEntry(ctx: Ctx, id: string): Promise<{ entry: EntryRow; lines: LineRow[] } | null> {
  const [e, l] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT * FROM journal_entries WHERE id = ?").bind(id),
    ctx.env.DB.prepare("SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY line_no").bind(id),
  ]);
  const entry = (e?.results?.[0] as EntryRow | undefined) ?? null;
  if (!entry) return null;
  return { entry, lines: (l?.results ?? []) as LineRow[] };
}

/** إنشاء قيد مسودة. يعيد القيد الموجود إذا تكرر نفس مفتاح المصدر بنفس المحتوى. */
export async function createDraft(ctx: Ctx, input: EntryInput): Promise<{ id: string; ref_no: string; duplicate: boolean }> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  if (!ENTRY_TYPES.includes(input.type)) throw new AppError(400, "invalid_type", "نوع القيد غير معروف");
  const lines = normalizeLines(input.lines);
  const debit = sumH(lines.map((l) => l.debit_h));
  const credit = sumH(lines.map((l) => l.credit_h));
  if (debit !== credit) {
    throw new AppError(400, "unbalanced", "القيد غير متوازن: مجموع المدين لا يساوي مجموع الدائن", { debit_h: debit, credit_h: credit });
  }
  await assertDateOpen(ctx, input.op_date);

  // الحسابات: موجودة، نشطة، لنفس المؤسسة
  const ids = [...new Set(lines.map((l) => l.account_id))];
  const accts = await ctx.env.DB.prepare(
    `SELECT id, is_active, entity_id FROM accounts WHERE id IN (${ids.map(() => "?").join(",")})`,
  ).bind(...ids).all<{ id: number; is_active: number; entity_id: number }>();
  const found = new Map(accts.results.map((a) => [a.id, a]));
  for (const id of ids) {
    const a = found.get(id);
    if (!a || a.entity_id !== ENTITY_ID) throw new AppError(400, "unknown_account", `الحساب ${id} غير موجود`);
    if (a.is_active !== 1) throw new AppError(400, "inactive_account", `الحساب ${id} غير نشط`);
  }
  if (input.branch_id != null) {
    const b = await ctx.env.DB.prepare("SELECT id FROM branches WHERE id = ? AND entity_id = ? AND is_active = 1").bind(input.branch_id, ENTITY_ID).first();
    if (!b) throw new AppError(400, "unknown_branch", "الفرع غير موجود");
  }

  const sourceCode = input.source_code ?? "manual";
  const sourceExt = input.source_external_id ?? null;
  const sourceVer = input.source_version ?? 1;
  const hash = await contentHash({ op_date: input.op_date, type: input.type, lines });

  if (sourceExt !== null) {
    const existing = await ctx.env.DB.prepare(
      "SELECT id, ref_no, content_hash FROM journal_entries WHERE source_code = ? AND source_external_id = ? AND source_version = ?",
    ).bind(sourceCode, sourceExt, sourceVer).first<{ id: string; ref_no: string; content_hash: string }>();
    if (existing) {
      if (existing.content_hash !== hash) {
        throw new AppError(409, "source_conflict", "يوجد قيد بنفس مرجع المصدر بمحتوى مختلف", { id: existing.id });
      }
      return { id: existing.id, ref_no: existing.ref_no, duplicate: true };
    }
  }

  const id = crypto.randomUUID();
  const refNo = await nextRefNo(ctx);
  const memo = typeof input.memo === "string" ? input.memo.trim().slice(0, 500) : null;
  const stmts: D1PreparedStatement[] = [
    ctx.env.DB.prepare(
      `INSERT INTO journal_entries (id, ref_no, entity_id, branch_id, op_date, type, status, memo, source_code,
         source_external_id, source_version, total_h, content_hash, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, refNo, ENTITY_ID, input.branch_id ?? null, input.op_date, input.type, memo, sourceCode, sourceExt, sourceVer,
      debit, hash, user.id, new Date().toISOString()),
    ...lines.map((l, i) =>
      ctx.env.DB.prepare(
        `INSERT INTO journal_lines (entry_id, line_no, account_id, debit_h, credit_h, party_type, party_id, memo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, i + 1, l.account_id, l.debit_h, l.credit_h, l.party_type ?? null, l.party_id ?? null, l.memo ?? null),
    ),
    auditStmt(ctx, "journal_create", "journal_entries", id, null, { ref_no: refNo, op_date: input.op_date, type: input.type, total_h: debit, lines }),
  ];
  try {
    await ctx.env.DB.batch(stmts);
  } catch (e) {
    if (String(e).includes("UNIQUE") && sourceExt !== null) {
      throw new AppError(409, "source_conflict", "تم إنشاء قيد بنفس مرجع المصدر في نفس اللحظة");
    }
    throw e;
  }
  return { id, ref_no: refNo, duplicate: false };
}

/** اعتماد مسودة. يُعاد التحقق من التوازن من قاعدة البيانات. فصل المُدخل عن المعتمد. */
export async function approveEntry(ctx: Ctx, id: string): Promise<void> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  const found = await getEntry(ctx, id);
  if (!found) throw new AppError(404, "not_found", "القيد غير موجود");
  const { entry, lines } = found;
  if (entry.status !== "draft") throw new AppError(409, "not_draft", "القيد ليس مسودة");
  const makerChecker = (await getSetting<boolean>(ctx, "ledger.maker_checker")) ?? true;
  if (makerChecker && entry.created_by === user.id) {
    throw new AppError(403, "maker_checker", "لا يجوز اعتماد قيد أنشأته بنفسك؛ يعتمده مستخدم آخر");
  }
  const d = sumH(lines.map((l) => l.debit_h));
  const c = sumH(lines.map((l) => l.credit_h));
  if (d !== c || d !== entry.total_h || lines.length < 2) throw new AppError(409, "integrity", "سلامة القيد غير مؤكدة؛ لم يُعتمد");
  await assertDateOpen(ctx, entry.op_date);

  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    ctx.env.DB.prepare("UPDATE journal_entries SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'draft'")
      .bind(user.id, now, id),
    auditStmt(ctx, "journal_approve", "journal_entries", id, { status: "draft" }, { status: "approved", ref_no: entry.ref_no }),
  ];
  if (entry.type === "opening") {
    for (const accId of new Set(lines.map((l) => l.account_id))) {
      stmts.push(
        ctx.env.DB.prepare(
          "UPDATE opening_status SET status = 'set', entry_id = ?, set_by = ?, set_at = ? WHERE account_id = ? AND status = 'pending'",
        ).bind(id, user.id, now, accId),
      );
    }
  }
  const res = await ctx.env.DB.batch(stmts);
  if ((res[0]?.meta.changes ?? 0) !== 1) throw new AppError(409, "not_draft", "تغيرت حالة القيد أثناء الاعتماد");
}

/** إلغاء مسودة لم تُعتمد (لا تؤثر على الأرصدة). */
export async function cancelDraft(ctx: Ctx, id: string, reason: string): Promise<void> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  if (!reason.trim()) throw new AppError(400, "reason_required", "سبب الإلغاء مطلوب");
  const now = new Date().toISOString();
  const res = await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE journal_entries SET status = 'cancelled', cancelled_by = ?, cancelled_at = ?, reason = ? WHERE id = ? AND status = 'draft'")
      .bind(user.id, now, reason.slice(0, 500), id),
    auditStmt(ctx, "journal_cancel", "journal_entries", id, { status: "draft" }, { status: "cancelled", reason }),
  ]);
  if ((res[0]?.meta.changes ?? 0) !== 1) throw new AppError(409, "not_draft", "لا يُلغى إلا قيد مسودة");
}

/** عكس قيد معتمد بقيد معاكس معتمد بتاريخ مفتوح. القيد الأصلي يبقى ويُعلَّم «معكوس». */
export async function reverseEntry(ctx: Ctx, id: string, opts: { op_date?: string; reason: string }): Promise<{ id: string; ref_no: string }> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  if (!opts.reason?.trim()) throw new AppError(400, "reason_required", "سبب العكس مطلوب");
  const found = await getEntry(ctx, id);
  if (!found) throw new AppError(404, "not_found", "القيد غير موجود");
  const { entry, lines } = found;
  if (entry.status !== "approved") throw new AppError(409, "not_approved", "لا يُعكس إلا قيد معتمد وغير معكوس");
  if (entry.reverses_entry_id) throw new AppError(409, "is_reversal", "هذا قيد عكسي؛ لا يُعكس مرة أخرى");
  const opDate = opts.op_date ?? riyadhToday();
  await assertDateOpen(ctx, opDate);
  if (opDate < entry.op_date) throw new AppError(400, "invalid_date", "تاريخ العكس لا يسبق تاريخ القيد الأصلي");

  const revId = crypto.randomUUID();
  const refNo = await nextRefNo(ctx);
  const revLines = lines.map((l) => ({ account_id: l.account_id, debit_h: l.credit_h, credit_h: l.debit_h, party_type: l.party_type, party_id: l.party_id, memo: l.memo }));
  const hash = await contentHash({ op_date: opDate, type: entry.type, lines: revLines });
  const now = new Date().toISOString();
  const reason = opts.reason.trim().slice(0, 500);

  const stmts: D1PreparedStatement[] = [
    // يُنشأ مسودة ثم تُضاف السطور ثم يُعتمد — داخل معاملة واحدة
    ctx.env.DB.prepare(
      `INSERT INTO journal_entries (id, ref_no, entity_id, branch_id, op_date, type, status, memo, source_code, source_external_id,
         source_version, reverses_entry_id, total_h, content_hash, created_by, created_at, reason)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, 'reversal', ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).bind(revId, refNo, entry.entity_id, entry.branch_id, opDate, entry.type, `عكس القيد ${entry.ref_no}`, entry.id, entry.id,
      entry.total_h, hash, user.id, now, reason),
    ...revLines.map((l, i) =>
      ctx.env.DB.prepare(
        "INSERT INTO journal_lines (entry_id, line_no, account_id, debit_h, credit_h, party_type, party_id, memo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(revId, i + 1, l.account_id, l.debit_h, l.credit_h, l.party_type, l.party_id, l.memo),
    ),
    ctx.env.DB.prepare("UPDATE journal_entries SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'draft'")
      .bind(user.id, now, revId),
    ctx.env.DB.prepare("UPDATE journal_entries SET status = 'reversed', reversed_by_entry_id = ? WHERE id = ? AND status = 'approved'")
      .bind(revId, entry.id),
    auditStmt(ctx, "journal_reverse", "journal_entries", entry.id, { status: "approved" }, { status: "reversed", reversed_by: refNo, reason }),
  ];
  if (entry.type === "opening") {
    // عكس الرصيد الافتتاحي يعيد الحساب إلى «غير مكتمل»
    stmts.push(ctx.env.DB.prepare(
      "UPDATE opening_status SET status = 'pending', entry_id = NULL, set_by = NULL, set_at = NULL WHERE entry_id = ?",
    ).bind(entry.id));
  }
  const res = await ctx.env.DB.batch(stmts);
  const markIdx = 1 + revLines.length + 1;
  if ((res[markIdx]?.meta.changes ?? 0) !== 1) throw new AppError(409, "conflict", "تغيرت حالة القيد أثناء العكس");
  return { id: revId, ref_no: refNo };
}

export interface ListFilter { status?: string; from?: string; to?: string; account_id?: number; limit?: number; offset?: number }

export async function listEntries(ctx: Ctx, f: ListFilter, visibleAccounts: Set<number> | null): Promise<EntryRow[]> {
  const where: string[] = ["e.entity_id = ?"];
  const args: unknown[] = [ENTITY_ID];
  if (f.status) { where.push("e.status = ?"); args.push(f.status); }
  if (f.from && isIsoDate(f.from)) { where.push("e.op_date >= ?"); args.push(f.from); }
  if (f.to && isIsoDate(f.to)) { where.push("e.op_date <= ?"); args.push(f.to); }
  if (f.account_id) { where.push("EXISTS (SELECT 1 FROM journal_lines l WHERE l.entry_id = e.id AND l.account_id = ?)"); args.push(f.account_id); }
  if (visibleAccounts) {
    const ids = [...visibleAccounts];
    if (ids.length === 0) return [];
    where.push(`EXISTS (SELECT 1 FROM journal_lines l WHERE l.entry_id = e.id AND l.account_id IN (${ids.map(() => "?").join(",")}))`);
    args.push(...ids);
  }
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const offset = Math.max(f.offset ?? 0, 0);
  const r = await ctx.env.DB.prepare(
    `SELECT e.* FROM journal_entries e WHERE ${where.join(" AND ")} ORDER BY e.op_date DESC, e.ref_no DESC LIMIT ? OFFSET ?`,
  ).bind(...args, limit, offset).all<EntryRow>();
  return r.results;
}

export interface BalanceRow {
  id: number; code: string; name_ar: string; class: string; kind: string; liquidity: string; is_active: number;
  custodian_label: string | null;
  /** الرصيد بالهللة — null إذا كان الرصيد الافتتاحي غير مكتمل (لا يُعتبر صفراً) */
  balance_h: number | null;
  /** صافي الحركات المعتمدة المعروفة (للاطلاع فقط) */
  movements_h: number;
  complete: boolean;
}

/** الأرصدة كما في تاريخ معين، محسوبة من القيود المعتمدة (والمعكوسة مع عكسها). */
export async function accountBalances(ctx: Ctx, asOf: string, visibleAccounts: Set<number> | null): Promise<BalanceRow[]> {
  if (!isIsoDate(asOf)) throw new AppError(400, "invalid_date", "التاريخ غير صحيح");
  const r = await ctx.env.DB.prepare(
    `SELECT a.id, a.code, a.name_ar, a.class, a.kind, a.liquidity, a.is_active, a.custodian_label, os.status AS opening_state,
            COALESCE(SUM(t.debit_h), 0) AS d, COALESCE(SUM(t.credit_h), 0) AS c
       FROM accounts a
       LEFT JOIN opening_status os ON os.account_id = a.id
       LEFT JOIN (SELECT l.account_id, l.debit_h, l.credit_h FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
                   WHERE e.status IN ('approved','reversed') AND e.op_date <= ?) t ON t.account_id = a.id
      WHERE a.entity_id = ?
      GROUP BY a.id ORDER BY a.code`,
  ).bind(asOf, ENTITY_ID).all<{
    id: number; code: string; name_ar: string; class: string; kind: string; liquidity: string; is_active: number;
    custodian_label: string | null; opening_state: string | null; d: number; c: number;
  }>();
  return r.results
    .filter((a) => !visibleAccounts || visibleAccounts.has(a.id))
    .map((a) => {
      const debitNormal = a.class === "asset" || a.class === "expense";
      const movements = debitNormal ? a.d - a.c : a.c - a.d;
      const complete = a.opening_state === null || a.opening_state === "set";
      return {
        id: a.id, code: a.code, name_ar: a.name_ar, class: a.class, kind: a.kind, liquidity: a.liquidity, is_active: a.is_active,
        custodian_label: a.custodian_label, balance_h: complete ? movements : null, movements_h: movements, complete,
      };
    });
}

/** ميزان المراجعة: مجموع المدين يجب أن يساوي مجموع الدائن دائماً. */
export async function trialBalanceCheck(ctx: Ctx): Promise<{ debit_h: number; credit_h: number; balanced: boolean }> {
  const r = await ctx.env.DB.prepare(
    `SELECT COALESCE(SUM(l.debit_h),0) AS d, COALESCE(SUM(l.credit_h),0) AS c
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.status IN ('approved','reversed')`,
  ).first<{ d: number; c: number }>();
  const d = r?.d ?? 0, c = r?.c ?? 0;
  return { debit_h: d, credit_h: c, balanced: d === c };
}

/** إنشاء مسودة رصيد افتتاحي لحساب. المبلغ الموجب = في الجانب الطبيعي للحساب. */
export async function createOpeningDraft(ctx: Ctx, accountId: number, amountH: number, memo?: string) {
  assertHalalas(amountH, "amount_h", { allowNegative: true });
  const acc = await ctx.env.DB.prepare(
    "SELECT a.id, a.class, a.is_active, os.status FROM accounts a JOIN opening_status os ON os.account_id = a.id WHERE a.id = ?",
  ).bind(accountId).first<{ id: number; class: string; is_active: number; status: string }>();
  if (!acc) throw new AppError(400, "no_opening", "هذا الحساب لا يحتاج رصيداً افتتاحياً");
  if (acc.status === "set") throw new AppError(409, "opening_set", "الرصيد الافتتاحي معتمد مسبقاً؛ للتصحيح اعكس قيده");
  const pending = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n, MAX(source_version) AS v FROM journal_entries WHERE source_code = 'opening' AND source_external_id = ?",
  ).bind(`acct:${accountId}`).first<{ n: number; v: number | null }>();
  const draft = await ctx.env.DB.prepare(
    "SELECT id FROM journal_entries WHERE source_code = 'opening' AND source_external_id = ? AND status = 'draft'",
  ).bind(`acct:${accountId}`).first();
  if (draft) throw new AppError(409, "opening_draft_exists", "توجد مسودة رصيد افتتاحي لهذا الحساب بانتظار الاعتماد");
  const goLive = (await getSetting<string>(ctx, "go_live_date")) ?? riyadhToday();
  const debitNormal = acc.class === "asset";
  const abs = Math.abs(amountH);
  const accountOnDebit = (amountH > 0) === debitNormal;
  const lines: LineInput[] = accountOnDebit
    ? [{ account_id: accountId, debit_h: abs }, { account_id: 3101, credit_h: abs }]
    : [{ account_id: accountId, credit_h: abs }, { account_id: 3101, debit_h: abs }];
  return createDraft(ctx, {
    op_date: goLive, type: "opening", memo: memo ?? "رصيد افتتاحي", source_code: "opening",
    source_external_id: `acct:${accountId}`, source_version: (pending?.v ?? 0) + 1, lines,
  });
}

/** تأكيد أن الرصيد الافتتاحي صفر فعلاً (قرار موثق)، دون قيد. */
export async function confirmZeroOpening(ctx: Ctx, accountId: number, note: string): Promise<void> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  if (!note.trim()) throw new AppError(400, "reason_required", "اذكر سبب/مرجع تأكيد الصفر");
  const now = new Date().toISOString();
  const res = await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE opening_status SET status = 'set', note = ?, set_by = ?, set_at = ? WHERE account_id = ? AND status = 'pending'")
      .bind(note.slice(0, 300), user.id, now, accountId),
    auditStmt(ctx, "opening_confirm_zero", "opening_status", accountId, { status: "pending" }, { status: "set", amount_h: 0, note }),
  ]);
  if ((res[0]?.meta.changes ?? 0) !== 1) throw new AppError(409, "opening_set", "الحساب غير موجود أو رصيده الافتتاحي محدد مسبقاً");
}
