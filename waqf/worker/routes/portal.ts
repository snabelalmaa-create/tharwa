// بوابة المستأجر: حسابات وجلسات منفصلة عن مستخدمي الإدارة.
// كل استعلام هنا مقيّد بمعرّف المستأجر المأخوذ من الجلسة فقط – لا يُقبل أي tenant_id من الطلب.
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import type { Env } from '../types';
import { hashPassword, randomToken, sha256Hex, uuid, verifyPassword } from '../lib/crypto';
import { ApiError, badRequest, mapDbError, notFound, optText, parseBody, reqText } from '../lib/http';
import { bumpSequence, nowIso, SEQ_VALUE } from '../lib/db';
import { passwordSchema } from './auth';
import { todayRiyadh } from '../../shared/dates';
import { amountInWords } from '../../shared/tafqit';
import { MAINT_CATEGORIES } from '../../shared/domain';

export const TENANT_COOKIE = '__Host-waqf_tenant';
const IDLE_MS = 4 * 60 * 60 * 1000;
const ABSOLUTE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export interface PortalTenant { account_id: string; tenant_id: string; username: string; name: string; must_change_password: number; sid: string }
type PortalEnv = { Bindings: Env; Variables: { tenant: PortalTenant } };

export const portal = new Hono<PortalEnv>();

const ip = (c: any) => c.req.header('CF-Connecting-IP') ?? null;
/** أثر في سجل التدقيق باسم حساب البوابة (ليس مستخدماً إدارياً). */
const portalAudit = (db: D1Database, c: any, username: string, action: string, entity: string, entityId: string | null, summary: string, after?: unknown) =>
  db.prepare('INSERT INTO audit_log (user_id, username, action, entity, entity_id, summary, after_json, ip) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)')
    .bind(`portal:${username}`, action, entity, entityId, summary, after === undefined ? null : JSON.stringify(after), ip(c));

portal.post('/login', async (c) => {
  const body = await parseBody(c, z.object({ username: z.string().trim().min(1, 'اسم المستخدم مطلوب').max(60), password: z.string().min(1, 'كلمة المرور مطلوبة').max(128) }));
  const db = c.env.DB;
  const acc = await db.prepare(
    `SELECT a.*, t.is_archived FROM tenant_accounts a JOIN tenants t ON t.id = a.tenant_id WHERE a.username = ?`,
  ).bind(body.username).first<any>();
  const generic = new ApiError(401, 'اسم المستخدم أو كلمة المرور غير صحيحة', 'bad_credentials');
  if (!acc) { await hashPassword(body.password); throw generic; }
  if (acc.locked_until && Date.parse(acc.locked_until) > Date.now()) throw new ApiError(423, 'تم إيقاف الدخول مؤقتاً بسبب محاولات خاطئة متكررة، حاول لاحقاً', 'locked');
  if (!(await verifyPassword(body.password, acc.password_hash))) {
    const attempts = (acc.failed_attempts ?? 0) + 1;
    const lock = attempts >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    await db.batch([
      db.prepare('UPDATE tenant_accounts SET failed_attempts = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : attempts, lock, acc.id),
      portalAudit(db, c, acc.username, 'login_failed', 'tenant_account', acc.id, lock ? 'محاولة دخول فاشلة لبوابة المستأجر – قفل مؤقت' : 'محاولة دخول فاشلة لبوابة المستأجر'),
    ]);
    throw generic;
  }
  if (!acc.is_active || acc.is_archived) throw new ApiError(403, 'حساب البوابة موقوف، تواصل مع إدارة الوقف', 'inactive');
  const token = randomToken(32);
  const sid = await sha256Hex(token);
  const now = Date.now();
  setCookie(c, TENANT_COOKIE, token, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/', maxAge: ABSOLUTE_MS / 1000 });
  await db.batch([
    db.prepare(`INSERT INTO tenant_sessions (id, account_id, created_at, expires_at, absolute_expires_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(sid, acc.id, new Date(now).toISOString(), new Date(now + IDLE_MS).toISOString(), new Date(now + ABSOLUTE_MS).toISOString(), new Date(now).toISOString(), ip(c), (c.req.header('User-Agent') ?? '').slice(0, 300)),
    db.prepare('UPDATE tenant_accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').bind(nowIso(), acc.id),
    portalAudit(db, c, acc.username, 'login', 'tenant_account', acc.id, 'تسجيل دخول لبوابة المستأجر'),
  ]);
  return c.json({ ok: true });
});

portal.post('/logout', async (c) => {
  const token = getCookie(c, TENANT_COOKIE);
  if (token) await c.env.DB.prepare('UPDATE tenant_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(nowIso(), await sha256Hex(token)).run();
  deleteCookie(c, TENANT_COOKIE, { path: '/', secure: true });
  return c.json({ ok: true });
});

const requireTenant = createMiddleware<PortalEnv>(async (c, next) => {
  const token = getCookie(c, TENANT_COOKIE);
  if (!token) throw new ApiError(401, 'يجب تسجيل الدخول', 'unauthenticated');
  const sid = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    `SELECT s.expires_at, s.absolute_expires_at, s.last_seen_at, s.revoked_at, a.id AS account_id, a.tenant_id, a.username, a.is_active, a.must_change_password,
            t.is_archived, COALESCE(t.company_name, t.name) AS name
       FROM tenant_sessions s JOIN tenant_accounts a ON a.id = s.account_id JOIN tenants t ON t.id = a.tenant_id WHERE s.id = ?`,
  ).bind(sid).first<any>();
  const now = Date.now();
  if (!row || row.revoked_at || !row.is_active || row.is_archived || Date.parse(row.expires_at) < now || Date.parse(row.absolute_expires_at) < now) {
    deleteCookie(c, TENANT_COOKIE, { path: '/', secure: true });
    throw new ApiError(401, 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً', 'unauthenticated');
  }
  if (now - Date.parse(row.last_seen_at) > 5 * 60_000) {
    const exp = Math.min(now + IDLE_MS, Date.parse(row.absolute_expires_at));
    c.executionCtx.waitUntil(c.env.DB.prepare('UPDATE tenant_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').bind(nowIso(), new Date(exp).toISOString(), sid).run());
  }
  c.set('tenant', { account_id: row.account_id, tenant_id: row.tenant_id, username: row.username, name: row.name, must_change_password: row.must_change_password, sid });
  await next();
});

portal.get('/me', requireTenant, async (c) => {
  const t = c.get('tenant');
  const waqf = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'waqf_name'").first<{ value: string }>();
  return c.json({ tenant: { name: t.name, username: t.username, must_change_password: !!t.must_change_password }, waqf_name: waqf?.value ?? null });
});

portal.post('/change-password', requireTenant, async (c) => {
  const body = await parseBody(c, z.object({ currentPassword: z.string().min(1, 'كلمة المرور الحالية مطلوبة'), newPassword: passwordSchema }));
  const t = c.get('tenant');
  const db = c.env.DB;
  const row = await db.prepare('SELECT password_hash FROM tenant_accounts WHERE id = ?').bind(t.account_id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(body.currentPassword, row.password_hash))) throw badRequest('كلمة المرور الحالية غير صحيحة');
  if (body.currentPassword === body.newPassword) throw badRequest('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
  await db.batch([
    db.prepare('UPDATE tenant_accounts SET password_hash = ?, must_change_password = 0, updated_at = ?, version = version + 1 WHERE id = ?').bind(await hashPassword(body.newPassword), nowIso(), t.account_id),
    db.prepare('UPDATE tenant_sessions SET revoked_at = ? WHERE account_id = ? AND id <> ? AND revoked_at IS NULL').bind(nowIso(), t.account_id, t.sid),
    portalAudit(db, c, t.username, 'change_password', 'tenant_account', t.account_id, 'تغيير كلمة مرور بوابة المستأجر'),
  ]);
  return c.json({ ok: true });
});

// كل ما يلي يتطلب جلسة مستأجر وتغيير كلمة المرور المؤقتة
const data = new Hono<PortalEnv>();
data.use('*', requireTenant);
data.use('*', async (c, next) => {
  if (c.get('tenant').must_change_password) throw new ApiError(403, 'يجب تغيير كلمة المرور المؤقتة أولاً', 'password_change_required');
  await next();
});

data.get('/overview', async (c) => {
  const tid = c.get('tenant').tenant_id;
  const today = todayRiyadh();
  const db = c.env.DB;
  const [contracts, charges, totals] = await db.batch([
    db.prepare(
      `SELECT k.id, k.contract_number, k.ejar_number, k.start_date, k.end_date, k.status, k.annual_rent_halalas, k.payment_frequency, k.grace_days, u.id AS unit_id, u.unit_number, u.unit_type, f.name AS floor_name
       FROM contracts k JOIN units u ON u.id = k.unit_id JOIN floors f ON f.id = u.floor_id WHERE k.tenant_id = ? ORDER BY k.start_date DESC`,
    ).bind(tid),
    db.prepare(
      `SELECT ch.id, ch.seq, ch.charge_type, ch.description, ch.due_date, ch.period_start, ch.period_end, ch.amount_halalas, ch.paid_halalas, k.contract_number, k.grace_days, u.unit_number
       FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id JOIN units u ON u.id = k.unit_id
       WHERE k.tenant_id = ? AND ch.status = 'open' ORDER BY ch.due_date, k.contract_number`,
    ).bind(tid),
    db.prepare(
      `SELECT COALESCE(SUM(ch.amount_halalas), 0) AS total, COALESCE(SUM(ch.paid_halalas), 0) AS paid,
         COALESCE(SUM(CASE WHEN ch.due_date <= ?2 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END), 0) AS due,
         COALESCE(SUM(CASE WHEN date(ch.due_date, '+' || k.grace_days || ' days') < ?2 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END), 0) AS overdue
       FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id WHERE k.tenant_id = ?1 AND ch.status = 'open'`,
    ).bind(tid, today),
  ]);
  const t = totals.results[0] as any;
  const list = (charges.results as any[]).map((ch) => {
    const rest = ch.amount_halalas - ch.paid_halalas;
    const graceEnd = new Date(Date.parse(ch.due_date) + ch.grace_days * 86400_000).toISOString().slice(0, 10);
    const state = rest <= 0 ? 'paid' : graceEnd < today ? 'overdue' : ch.due_date <= today ? 'due' : ch.paid_halalas > 0 ? 'partial' : 'upcoming';
    return { ...ch, remaining_halalas: Math.max(0, rest), state };
  });
  return c.json({
    today, contracts: contracts.results, charges: list,
    totals: { total_halalas: t.total, paid_halalas: t.paid, remaining_halalas: t.total - t.paid, due_halalas: t.due, overdue_halalas: t.overdue },
    next_due: list.find((x) => x.remaining_halalas > 0) ?? null,
  });
});

data.get('/receipts', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.receipt_number, r.paid_on, r.amount_halalas, r.method, r.voided_at, k.contract_number, u.unit_number
     FROM receipts r JOIN contracts k ON k.id = r.contract_id JOIN units u ON u.id = r.unit_id WHERE r.tenant_id = ? ORDER BY r.paid_on DESC, r.receipt_number DESC LIMIT 500`,
  ).bind(c.get('tenant').tenant_id).all();
  return c.json({ receipts: results });
});

data.get('/receipts/:id', async (c) => {
  const db = c.env.DB;
  const tid = c.get('tenant').tenant_id;
  const r = await db.prepare(
    `SELECT r.id, r.receipt_number, r.paid_on, r.amount_halalas, r.method, r.reference, r.notes, r.created_by_name, r.created_at, r.voided_at, r.void_reason,
       COALESCE(t.company_name, t.name) AS tenant_name, COALESCE(t.cr_number, t.id_number) AS tenant_id_number, k.contract_number, k.ejar_number, u.unit_number, u.unit_type, p.name AS property_name
     FROM receipts r JOIN tenants t ON t.id = r.tenant_id JOIN contracts k ON k.id = r.contract_id JOIN units u ON u.id = r.unit_id JOIN properties p ON p.id = k.property_id
     WHERE r.id = ? AND r.tenant_id = ?`,
  ).bind(c.req.param('id'), tid).first<any>();
  if (!r) throw notFound('السند');
  const [al, st, rem] = await db.batch([
    db.prepare('SELECT a.amount_halalas, ch.seq, ch.due_date, ch.period_start, ch.period_end, ch.amount_halalas AS charge_amount FROM receipt_allocations a JOIN charges ch ON ch.id = a.charge_id WHERE a.receipt_id = ? ORDER BY ch.due_date').bind(r.id),
    db.prepare("SELECT value FROM settings WHERE key = 'waqf_name'"),
    db.prepare("SELECT COALESCE(SUM(ch.amount_halalas - ch.paid_halalas), 0) AS remaining FROM v_charges ch JOIN receipts r ON r.contract_id = ch.contract_id WHERE r.id = ? AND ch.status = 'open'").bind(r.id),
  ]);
  return c.json({
    receipt: { ...r, amount_words: amountInWords(r.amount_halalas) }, allocations: al.results, waqf_name: (st.results[0] as any)?.value ?? null,
    contract_remaining_halalas: (rem.results[0] as any)?.remaining ?? 0,
  });
});

/** وحدات العقود السارية للمستأجر – الوحيدة التي يمكنه رفع طلبات صيانة لها. */
const activeUnitsSql = `SELECT DISTINCT u.id, u.unit_number, u.unit_type, u.property_id FROM contracts k JOIN units u ON u.id = k.unit_id
  WHERE k.tenant_id = ?1 AND k.status = 'active' AND k.start_date <= ?2 AND k.end_date >= ?2`;

data.get('/maintenance', async (c) => {
  const tid = c.get('tenant').tenant_id;
  const db = c.env.DB;
  const [reqs, units] = await db.batch([
    db.prepare(
      `SELECT m.id, m.request_number, m.title, m.category, m.priority, m.status, m.reported_on, m.scheduled_date, m.completed_on, m.source, u.unit_number
       FROM maintenance_requests m LEFT JOIN units u ON u.id = m.unit_id WHERE m.tenant_id = ? ORDER BY m.reported_on DESC, m.request_number DESC LIMIT 200`,
    ).bind(tid),
    db.prepare(activeUnitsSql).bind(tid, todayRiyadh()),
  ]);
  return c.json({ requests: reqs.results, units: units.results });
});

data.get('/maintenance/:id', async (c) => {
  const db = c.env.DB;
  const m = await db.prepare(
    `SELECT m.id, m.request_number, m.title, m.description, m.category, m.priority, m.status, m.reported_on, m.scheduled_date, m.completed_on, m.resolution, m.source, u.unit_number
     FROM maintenance_requests m LEFT JOIN units u ON u.id = m.unit_id WHERE m.id = ? AND m.tenant_id = ?`,
  ).bind(c.req.param('id'), c.get('tenant').tenant_id).first<any>();
  if (!m) throw notFound('طلب الصيانة');
  // للمستأجر: إنشاء الطلب وتغيّر الحالة فقط (دون الملاحظات الداخلية والتكاليف)
  const { results } = await db.prepare("SELECT kind, status_from, status_to, at FROM maintenance_updates WHERE request_id = ? AND kind IN ('created','status') ORDER BY at").bind(m.id).all();
  return c.json({ request: m, updates: results });
});

data.post('/maintenance', async (c) => {
  const body = await parseBody(c, z.object({
    unit_id: z.string().min(1, 'اختر الوحدة'),
    title: reqText(150),
    description: optText(2000),
    category: z.enum(Object.keys(MAINT_CATEGORIES) as [string, ...string[]]).default('other'),
    priority: z.enum(['normal', 'high', 'urgent']).default('normal'),
  }));
  const t = c.get('tenant');
  const db = c.env.DB;
  const today = todayRiyadh();
  const unit = await db.prepare(`${activeUnitsSql} AND u.id = ?3`).bind(t.tenant_id, today, body.unit_id).first<any>();
  if (!unit) throw badRequest('يمكن رفع طلب الصيانة لوحدات عقودك السارية فقط');
  // حد بسيط لمنع الإغراق: 10 طلبات يومياً لكل مستأجر
  const n = await db.prepare("SELECT COUNT(*) AS n FROM maintenance_requests WHERE tenant_id = ? AND source = 'portal' AND reported_on = ?").bind(t.tenant_id, today).first<{ n: number }>();
  if ((n?.n ?? 0) >= 10) throw badRequest('تجاوزت الحد اليومي لطلبات الصيانة، تواصل مع الإدارة');
  const id = uuid();
  try {
    await db.batch([
      bumpSequence(db, 'maintenance'),
      db.prepare(
        `INSERT INTO maintenance_requests (id, request_number, property_id, unit_id, title, description, category, priority, reported_by, tenant_id, reported_on, source)
         VALUES (?, ${SEQ_VALUE('maintenance')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'portal')`,
      ).bind(id, unit.property_id, unit.id, body.title, body.description ?? null, body.category, body.priority, t.name, t.tenant_id, today),
      db.prepare("INSERT INTO maintenance_updates (id, request_id, kind, status_to, body, user_id, username) VALUES (?, ?, 'created', 'open', ?, NULL, ?)").bind(uuid(), id, body.title, `بوابة المستأجر: ${t.name}`),
      portalAudit(db, c, t.username, 'create', 'maintenance', id, `طلب صيانة من بوابة المستأجر: ${body.title}`, body),
    ]);
  } catch (e) { throw mapDbError(e) ?? e; }
  return c.json({ id }, 201);
});

portal.route('/', data);
