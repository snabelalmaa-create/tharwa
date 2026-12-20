// الحوكمة الوقفية: وثيقة الوقف، النظارة، القرارات، المحاضر، الموافقات، الالتزامات، المستندات، التقارير الدورية،
// وسجل الاعتمادات (مستخرج من سجل التدقيق غير القابل للتعديل).
// السجلات لا تُحذف؛ تُؤرشف. كل تعديل ذري ومُدقق ومحمي بالإصدار.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { requirePerm } from '../lib/auth';
import { uuid } from '../lib/crypto';
import { badRequest, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { auditStmt, bumpSequence, guardChanged, nowIso, SEQ_VALUE } from '../lib/db';
import { addMonths, isValidDate, todayRiyadh } from '../../shared/dates';
import { GOV_KINDS, GOV_RECURRENCE, type GovKind } from '../../shared/domain';

export const governance = new Hono<AppEnv>();

const day = z.string().refine(isValidDate, 'تاريخ غير صحيح');
const kinds = Object.keys(GOV_KINDS) as [GovKind, ...GovKind[]];
const recs = Object.keys(GOV_RECURRENCE) as [string, ...string[]];
const RECUR_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

const recordSchema = z.object({
  kind: z.enum(kinds),
  title: reqText(200),
  reference: optText(100),
  record_date: day,
  due_date: day.nullish(),
  recurrence: z.enum(recs).default('none'),
  amount_halalas: z.number().int().min(0).max(100_000_000_00).nullish(),
  party: optText(200),
  description: optText(5000),
}).superRefine((v, ctx) => {
  if (v.kind === 'obligation' && !v.due_date) ctx.addIssue({ code: 'custom', path: ['due_date'], message: 'تاريخ الاستحقاق مطلوب للالتزام' });
  if (v.recurrence !== 'none' && v.kind !== 'obligation') ctx.addIssue({ code: 'custom', path: ['recurrence'], message: 'التكرار للالتزامات فقط' });
  if (v.record_date > todayRiyadh()) ctx.addIssue({ code: 'custom', path: ['record_date'], message: 'تاريخ السجل لا يكون مستقبلياً' });
});

/** الإجراءات التي تُعد اعتمادات وقرارات تنفيذية في سجل التدقيق. */
const APPROVAL_ACTIONS = ['approve', 'reject', 'void', 'cancel_charge', 'reverse', 'status', 'extend', 'rent_change', 'move_out', 'complete', 'archive'];

governance.get('/', requirePerm('governance.view'), async (c) => {
  const q = c.req.query();
  const where = ['1=1'];
  const args: unknown[] = [];
  if (q.kind && q.kind in GOV_KINDS) { where.push('kind = ?'); args.push(q.kind); }
  if (q.status === 'active' || q.status === 'done' || q.status === 'archived') { where.push('status = ?'); args.push(q.status); }
  else if (q.status !== 'all') where.push("status <> 'archived'");
  if (q.q) { where.push('(title LIKE ? OR reference LIKE ? OR party LIKE ? OR record_number LIKE ?)'); const s = `%${q.q}%`; args.push(s, s, s, s); }
  const { results } = await c.env.DB.prepare(
    `SELECT g.*, (SELECT COUNT(*) FROM files f WHERE f.entity = 'governance' AND f.entity_id = g.id AND f.deleted_at IS NULL) AS files_count
     FROM governance_records g WHERE ${where.join(' AND ')} ORDER BY CASE WHEN kind = 'obligation' AND status = 'active' THEN due_date END IS NULL, due_date, record_date DESC LIMIT 500`,
  ).bind(...args).all<any>();
  const { results: counts } = await c.env.DB.prepare("SELECT kind, COUNT(*) AS n FROM governance_records WHERE status <> 'archived' GROUP BY kind").all<any>();
  return c.json({ records: results, counts: Object.fromEntries(counts.map((r: any) => [r.kind, r.n])), today: todayRiyadh() });
});

/** سجل الاعتمادات: الإجراءات المعتمِدة من سجل التدقيق (قراءة فقط). */
governance.get('/approvals', requirePerm('governance.view'), async (c) => {
  const q = c.req.query();
  const where = [`action IN (${APPROVAL_ACTIONS.map(() => '?').join(',')})`];
  const args: unknown[] = [...APPROVAL_ACTIONS];
  if (q.from && isValidDate(q.from)) { where.push('at >= ?'); args.push(q.from); }
  if (q.to && isValidDate(q.to)) { where.push('at <= ?'); args.push(q.to + 'T23:59:59.999Z'); }
  if (q.entity) { where.push('entity = ?'); args.push(q.entity); }
  const { results } = await c.env.DB.prepare(`SELECT id, at, username, action, entity, entity_id, summary FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 500`).bind(...args).all();
  return c.json({ entries: results });
});

governance.get('/:id', requirePerm('governance.view'), async (c) => {
  const id = c.req.param('id');
  const [g, files, hist] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM governance_records WHERE id = ?').bind(id),
    c.env.DB.prepare(`SELECT id, category, filename, mime_type, size_bytes, uploaded_at FROM files WHERE entity = 'governance' AND entity_id = ? AND deleted_at IS NULL ORDER BY uploaded_at`).bind(id),
    c.env.DB.prepare(`SELECT id, at, username, action, summary FROM audit_log WHERE entity = 'governance' AND entity_id = ? ORDER BY id`).bind(id),
  ]);
  const rec = g.results[0];
  if (!rec) throw notFound('السجل');
  return c.json({ record: rec, files: files.results, history: hist.results });
});

governance.post('/', requirePerm('governance.create'), async (c) => {
  const body = await parseBody(c, recordSchema);
  const u = c.get('user');
  const id = uuid();
  try {
    await c.env.DB.batch([
      bumpSequence(c.env.DB, 'governance'),
      c.env.DB.prepare(
        `INSERT INTO governance_records (id, record_number, kind, title, reference, record_date, due_date, recurrence, amount_halalas, party, description, created_by, created_by_name)
         VALUES (?, ${SEQ_VALUE('governance')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, body.kind, body.title, body.reference ?? null, body.record_date, body.due_date ?? null, body.recurrence, body.amount_halalas ?? null, body.party ?? null, body.description ?? null, u.id, u.full_name),
      auditStmt(c, { action: 'create', entity: 'governance', entityId: id, summary: `${GOV_KINDS[body.kind]}: ${body.title}`, after: body }),
    ]);
  } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ id }, 201);
});

governance.put('/:id', requirePerm('governance.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ version: z.number().int() }).and(recordSchema));
  const g = await c.env.DB.prepare('SELECT * FROM governance_records WHERE id = ?').bind(id).first<any>();
  if (!g) throw notFound('السجل');
  if (g.status !== 'active') throw badRequest('لا يُعدّل سجل منجز أو مؤرشف');
  if (body.kind !== g.kind) throw badRequest('لا يمكن تغيير نوع السجل؛ أنشئ سجلاً جديداً');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE governance_records SET title = ?, reference = ?, record_date = ?, due_date = ?, recurrence = ?, amount_halalas = ?, party = ?, description = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND version = ? AND status = 'active'`,
      ).bind(body.title, body.reference ?? null, body.record_date, body.due_date ?? null, body.recurrence, body.amount_halalas ?? null, body.party ?? null, body.description ?? null, nowIso(), id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'update', entity: 'governance', entityId: id, summary: `تعديل ${GOV_KINDS[g.kind as GovKind]} ${g.record_number}`, before: g, after: body }),
    ]);
  } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ ok: true });
});

/** إنجاز التزام (أو اعتماد/إقفال سجل). الالتزام المتكرر يُنشئ الاستحقاق التالي في نفس العملية. */
governance.post('/:id/complete', requirePerm('governance.approve'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ version: z.number().int(), note: optText(2000) }));
  const g = await c.env.DB.prepare('SELECT * FROM governance_records WHERE id = ?').bind(id).first<any>();
  if (!g) throw notFound('السجل');
  if (g.status !== 'active') throw badRequest('السجل ليس نشطاً');
  const u = c.get('user');
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [
    db.prepare(`UPDATE governance_records SET status = 'done', completed_at = ?, completed_by_name = ?, completion_note = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ? AND status = 'active'`)
      .bind(nowIso(), u.full_name, body.note ?? null, nowIso(), id, body.version),
    guardChanged(db),
  ];
  let nextId: string | null = null;
  if (g.kind === 'obligation' && RECUR_MONTHS[g.recurrence]) {
    nextId = uuid();
    const nextDue = addMonths(g.due_date, RECUR_MONTHS[g.recurrence]);
    stmts.push(
      bumpSequence(db, 'governance'),
      db.prepare(
        `INSERT INTO governance_records (id, record_number, kind, title, reference, record_date, due_date, recurrence, amount_halalas, party, description, created_by, created_by_name)
         VALUES (?, ${SEQ_VALUE('governance')}, 'obligation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(nextId, g.title, g.reference, todayRiyadh(), nextDue, g.recurrence, g.amount_halalas, g.party, g.description, u.id, u.full_name),
    );
  }
  stmts.push(auditStmt(c, { action: 'complete', entity: 'governance', entityId: id, summary: `إنجاز ${GOV_KINDS[g.kind as GovKind]} ${g.record_number}: ${g.title}${nextId ? ' (أُنشئ الاستحقاق التالي)' : ''}`, before: { status: g.status }, after: { status: 'done', note: body.note ?? null, next_id: nextId } }));
  try { await db.batch(stmts); } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ ok: true, next_id: nextId });
});

governance.post('/:id/archive', requirePerm('governance.update'), async (c) => {
  const id = c.req.param('id');
  const body = await parseBody(c, z.object({ version: z.number().int(), reason: reqText(500) }));
  const g = await c.env.DB.prepare('SELECT * FROM governance_records WHERE id = ?').bind(id).first<any>();
  if (!g) throw notFound('السجل');
  if (g.status === 'archived') throw badRequest('السجل مؤرشف مسبقاً');
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE governance_records SET status = 'archived', version = version + 1, updated_at = ? WHERE id = ? AND version = ?`).bind(nowIso(), id, body.version),
      guardChanged(c.env.DB),
      auditStmt(c, { action: 'archive', entity: 'governance', entityId: id, summary: `أرشفة ${g.record_number}: ${body.reason}`, before: { status: g.status }, after: { status: 'archived', reason: body.reason } }),
    ]);
  } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ ok: true });
});
