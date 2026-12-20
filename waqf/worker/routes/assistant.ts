// مساعد وقف الراجحي: يجيب من البيانات الفعلية فقط عبر أدوات قراءة مقيّدة بصلاحيات المستخدم.
// - لا يملك أي أداة كتابة أو تعديل.
// - مع Workers AI: النموذج يختار الأدوات ويصوغ الإجابة، ثم يُتحقق من أن كل رقم في نصه موجود في نتائج الأدوات أو في السؤال؛
//   وإلا تُرفض صياغته وتُعرض إجابة مبنية مباشرة من البيانات.
// - دون Workers AI (أو عند تجاوز الحد اليومي أو تعطل النموذج): مطابقة آلية للكلمات على نفس الأدوات.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../types';
import { can, requirePerm } from '../lib/auth';
import { parseBody } from '../lib/http';
import { runReport } from './reports';
import { computeAlerts } from './notifications';
import { decorateUnit, loadLeasing, UNIT_SELECT } from '../lib/units';
import { REPORTS, type ColType, type ReportColumn } from '../../shared/reports';
import { DISPLAY_STATUSES, type DisplayStatus } from '../../shared/domain';
import { addDays, isValidDate, todayRiyadh } from '../../shared/dates';
import { formatSAR } from '../../shared/money';

export const assistant = new Hono<AppEnv>();

export const AI_MODEL = '@cf/zai-org/glm-4.7-flash';
export const AI_DAILY_LIMIT = 30; // أسئلة بالنموذج لكل مستخدم يومياً (حماية حصة الخطة المجانية)
const MAX_ROUNDS = 3;
const UI_ROWS = 100;
const MODEL_ROWS = 30;

// ---------------------------------------------------------------- نتائج الأدوات
export interface ToolOut {
  tool: string;
  title: string;
  link?: string;
  summary: { label: string; value: number | string | null; type: ColType }[];
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  total_rows: number;
  totals?: Record<string, unknown> | null;
  notes?: string[];
  params: Record<string, string>;
}

interface ToolDef {
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  allowed: (c: AppContext) => boolean;
  run: (c: AppContext, args: Record<string, any>) => Promise<ToolOut>;
}

const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });
const PERIOD = { from: str('بداية الفترة YYYY-MM-DD (اختياري، الافتراضي بداية السنة)'), to: str('نهاية الفترة YYYY-MM-DD (اختياري، الافتراضي اليوم)') };
const TYPE = { type: str('نوع الوحدات (اختياري)', { enum: ['apartment', 'shop'] }) };

const reportAllowed = (key: string) => (c: AppContext) => can(c, 'reports.view') && can(c, REPORTS[key].perm);

/** يحوّل تقريراً من مركز التقارير إلى نتيجة أداة، بتمرير المعاملات المسموحة فقط. */
function reportTool(key: string, label: string, description: string, props: Record<string, unknown>): ToolDef {
  return {
    label, description,
    parameters: { type: 'object', properties: props, required: [] },
    allowed: reportAllowed(key),
    run: async (c, args) => {
      const q: Record<string, string> = {};
      for (const k of Object.keys(props)) if (args[k] != null && args[k] !== '') q[k] = String(args[k]).slice(0, 40);
      for (const k of ['from', 'to', 'date']) if (q[k] && !isValidDate(q[k])) delete q[k];
      const r = await runReport(c, key, q);
      return {
        tool: key, title: r.title, link: `/reports?r=${key}${Object.entries(r.params).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')}`, summary: r.summary ?? [], columns: r.columns,
        rows: r.rows.slice(0, UI_ROWS), total_rows: r.rows.length, totals: r.totals, notes: r.notes, params: r.params,
      };
    },
  };
}

export const TOOLS: Record<string, ToolDef> = {
  building_overview: reportTool('building', 'نظرة شاملة على المبنى', 'الإشغال حسب الدور والإيرادات والتحصيل والمصروفات وصافي الدخل لفترة.', PERIOD),
  occupancy: reportTool('occupancy', 'الإشغال والوحدات الشاغرة', 'الوحدات المؤجرة والشاغرة ومدة الشغور.', { ...TYPE, status: str('الحالة (اختياري)', { enum: ['rented', 'vacant'] }) }),
  arrears: reportTool('arrears', 'المتأخرات', 'المتأخرات بعد فترة السماح لكل مستأجر مع أعمار الديون.', TYPE),
  due_rents: reportTool('due', 'الإيجارات المستحقة', 'الدفعات غير المسددة التي تستحق خلال فترة.', { ...PERIOD, ...TYPE, status: str('الحالة (اختياري)', { enum: ['overdue', 'due', 'partial', 'upcoming'] }) }),
  daily_collection: reportTool('daily_collection', 'التحصيل اليومي', 'سندات القبض في يوم محدد.', { date: str('اليوم YYYY-MM-DD (الافتراضي اليوم)'), ...TYPE }),
  periodic_collection: reportTool('periodic_collection', 'التحصيل الشهري والسنوي', 'المحصل والمستحق ونسبة التحصيل لكل شهر أو سنة.', { ...PERIOD, group: str('التجميع', { enum: ['month', 'year'] }), ...TYPE }),
  net_income: reportTool('net_income', 'صافي الدخل', 'الإيرادات والمصروفات وصافي الدخل من دفتر الأستاذ لفترة.', PERIOD),
  type_comparison: reportTool('type_comparison', 'مقارنة الشقق والمحلات', 'الإشغال والإيراد والتحصيل والمتأخرات والمصروفات لكل نوع.', PERIOD),
  expenses_by_unit: reportTool('expenses_by_unit', 'المصروفات', 'المصروفات المعتمدة لكل وحدة والعامة للمبنى لفترة.', { ...PERIOD, ...TYPE }),
  expiring_contracts: reportTool('expiring', 'العقود القريبة من الانتهاء', 'العقود التي تنتهي خلال عدد أيام، والمنتهية غير المغلقة.', { days: { type: 'integer', description: 'عدد الأيام (1-365)' }, ...TYPE }),
  maintenance: reportTool('maintenance', 'الصيانة', 'طلبات الصيانة خلال فترة بحالتها وتكلفتها.', { ...PERIOD, status: str('الحالة (اختياري)', { enum: ['open', 'in_progress', 'on_hold', 'completed', 'cancelled'] }) }),
  cash_balances: reportTool('cash_balances', 'أرصدة البنوك والصندوق', 'الرصيد الافتتاحي والحركة والختامي لكل صندوق وبنك.', PERIOD),

  alerts: {
    label: 'التنبيهات الحالية',
    description: 'التنبيهات الحالية للمستخدم (مستحقات قريبة، متأخرات، عقود تنتهي، صيانة متأخرة، التزامات...).',
    parameters: { type: 'object', properties: {}, required: [] },
    allowed: () => true,
    run: async (c) => {
      const list = await computeAlerts(c);
      const n = (s: string) => list.filter((a) => a.severity === s).length;
      return {
        tool: 'alerts', title: 'التنبيهات الحالية', link: '/notifications', params: {},
        summary: [{ label: 'إجمالي التنبيهات', value: list.length, type: 'number' }, { label: 'حرجة', value: n('critical'), type: 'number' }, { label: 'تحذيرية', value: n('warning'), type: 'number' }],
        columns: [{ key: 'title', label: 'التنبيه', type: 'link', link: '{link}' }, { key: 'body', label: 'التفاصيل', type: 'text' }, { key: 'date', label: 'التاريخ', type: 'date' }],
        rows: list.slice(0, UI_ROWS).map((a) => ({ title: a.title, body: a.body, date: a.date, link: a.link })), total_rows: list.length,
      };
    },
  },

  find_unit: {
    label: 'بحث عن وحدة',
    description: 'بيانات وحدة (شقة أو محل) برقمها: الحالة والمستأجر والعقد والإيجار والمستحقات.',
    parameters: { type: 'object', properties: { query: str('رقم الوحدة أو جزء منه') }, required: ['query'] },
    allowed: (c) => can(c, 'units.view'),
    run: async (c, args) => {
      const q = String(args.query ?? '').trim().slice(0, 40);
      const ctx = await loadLeasing(c.env.DB);
      const { results } = q
        ? await c.env.DB.prepare(`SELECT ${UNIT_SELECT} FROM units u JOIN floors f ON f.id = u.floor_id WHERE u.is_archived = 0 AND u.unit_number LIKE ? ORDER BY f.level, u.unit_number LIMIT 20`).bind(`%${q}%`).all()
        : { results: [] };
      const rows = (results as any[]).map((u) => decorateUnit(u, ctx)).map((u: any) => ({
        unit_id: u.id, unit_number: u.unit_number, type: u.unit_type === 'shop' ? 'محل' : 'شقة', floor: u.floor_name,
        status: DISPLAY_STATUSES[u.display_status as DisplayStatus]?.label ?? u.display_status, tenant: u.tenant_name, contract_end: u.contract_end,
        contract_rent: u.contract_annual_rent_halalas, balance: u.balance_halalas, overdue: u.overdue_halalas,
      }));
      return {
        tool: 'find_unit', title: `البحث عن الوحدة: ${q}`, params: { query: q }, summary: [{ label: 'عدد النتائج', value: rows.length, type: 'number' }],
        columns: [{ key: 'unit_number', label: 'الوحدة', type: 'link', link: '/units/{unit_id}' }, { key: 'type', label: 'النوع', type: 'text' }, { key: 'floor', label: 'الدور', type: 'text' },
          { key: 'status', label: 'الحالة', type: 'text' }, { key: 'tenant', label: 'المستأجر', type: 'text' }, { key: 'contract_end', label: 'نهاية العقد', type: 'date' },
          { key: 'contract_rent', label: 'الإيجار السنوي', type: 'money' }, { key: 'balance', label: 'المستحق غير المسدد', type: 'money' }, { key: 'overdue', label: 'المتأخر', type: 'money' }],
        rows, total_rows: rows.length,
      };
    },
  },

  find_tenant: {
    label: 'بحث عن مستأجر',
    description: 'بيانات مستأجر بالاسم أو الجوال: عدد عقوده والمستحق والمسدد والمتأخر.',
    parameters: { type: 'object', properties: { query: str('اسم المستأجر أو جزء منه أو رقم الجوال') }, required: ['query'] },
    allowed: (c) => can(c, 'tenants.view'),
    run: async (c, args) => {
      const q = String(args.query ?? '').trim().slice(0, 60);
      const today = todayRiyadh();
      const { results } = q
        ? await c.env.DB.prepare(
          `SELECT t.id AS tenant_id, COALESCE(t.company_name, t.name) AS name, t.mobile,
             (SELECT COUNT(*) FROM contracts k WHERE k.tenant_id = t.id AND k.status = 'active') AS active_contracts,
             COALESCE(b.total_halalas, 0) AS total, COALESCE(b.paid_halalas, 0) AS paid, COALESCE(b.due_halalas, 0) AS due, COALESCE(b.overdue_halalas, 0) AS overdue
           FROM tenants t LEFT JOIN (
             SELECT k.tenant_id, SUM(ch.amount_halalas) AS total_halalas, SUM(ch.paid_halalas) AS paid_halalas,
               SUM(CASE WHEN ch.due_date <= ?1 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS due_halalas,
               SUM(CASE WHEN date(ch.due_date, '+' || k.grace_days || ' days') < ?1 THEN ch.amount_halalas - ch.paid_halalas ELSE 0 END) AS overdue_halalas
             FROM v_charges ch JOIN contracts k ON k.id = ch.contract_id WHERE ch.status = 'open' GROUP BY k.tenant_id
           ) b ON b.tenant_id = t.id
           WHERE t.is_archived = 0 AND (t.name LIKE ?2 OR t.company_name LIKE ?2 OR t.mobile LIKE ?2) ORDER BY name LIMIT 20`,
        ).bind(today, `%${q}%`).all()
        : { results: [] };
      return {
        tool: 'find_tenant', title: `البحث عن المستأجر: ${q}`, params: { query: q }, summary: [{ label: 'عدد النتائج', value: results.length, type: 'number' }],
        columns: [{ key: 'name', label: 'المستأجر', type: 'link', link: '/tenants/{tenant_id}' }, { key: 'mobile', label: 'الجوال', type: 'text' },
          { key: 'active_contracts', label: 'العقود السارية', type: 'number' }, { key: 'total', label: 'إجمالي الاستحقاقات', type: 'money' },
          { key: 'paid', label: 'المسدد', type: 'money' }, { key: 'due', label: 'المستحق حتى اليوم', type: 'money' }, { key: 'overdue', label: 'المتأخر', type: 'money' }],
        rows: results as any[], total_rows: results.length,
      };
    },
  },
};

const allowedTools = (c: AppContext) => Object.entries(TOOLS).filter(([, t]) => t.allowed(c)).map(([k]) => k);

// ---------------------------------------------------------------- عرض القيم
function display(v: unknown, type: ColType): string | null {
  if (v == null || v === '') return null;
  if (type === 'money') return formatSAR(Number(v));
  if (type === 'pct') return `${v}%`;
  return String(v);
}

/** نسخة مختصرة يراها النموذج: القيم المالية بالريال منسقة، ودون المعرفات الداخلية. */
function forModel(o: ToolOut) {
  const types = new Map(o.columns.map((x) => [x.key, x.type]));
  return {
    title: o.title, params: o.params,
    summary: o.summary.map((s) => ({ label: s.label, value: display(s.value, s.type) })),
    rows: o.rows.slice(0, MODEL_ROWS).map((r) => Object.fromEntries(o.columns.map((x) => [x.label, display(r[x.key], types.get(x.key) ?? 'text')]))),
    total_rows: o.total_rows,
    ...(o.total_rows > MODEL_ROWS ? { note: `تظهر أول ${MODEL_ROWS} صفاً فقط من ${o.total_rows}` } : {}),
    totals: o.totals ? Object.fromEntries(o.columns.filter((x) => o.totals![x.key] != null).map((x) => [x.label, display(o.totals![x.key], x.type)])) : undefined,
    notes: o.notes,
  };
}

// ---------------------------------------------------------------- التحقق من الأرقام
const AR_DIGITS: Record<string, string> = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9', '٫': '.', '٬': ',' };

export function extractNumbers(text: string): number[] {
  const t = text
    .replace(/[٠-٩۰-۹٫٬]/g, (d) => AR_DIGITS[d])
    .replace(/^\s*(?:\d{1,2}[.)]|[-*•])\s+/gm, ' ') // أرقام القوائم (1. 2.) ليست بيانات
    .replace(/(\d),(?=\d{3}\b)/g, '$1'); // فواصل الآلاف
  return (t.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => Number.isFinite(n));
}

/** الأرقام المسموح بها: كل رقم ظاهر في البيانات المعروضة على النموذج أو في السؤال أو تاريخ اليوم. */
export function allowedNumbers(sources: ToolOut[], question: string, today: string): Set<number> {
  const set = new Set<number>();
  const add = (s: string) => extractNumbers(s).forEach((n) => set.add(n));
  for (const o of sources) add(JSON.stringify(forModel(o)));
  add(question);
  add(today);
  return set;
}

export function verifyAnswer(text: string, allowed: Set<number>): { ok: boolean; unknown: number[] } {
  const unknown = extractNumbers(text).filter((n) => !allowed.has(n));
  return { ok: unknown.length === 0, unknown };
}

// ---------------------------------------------------------------- المطابقة الآلية
interface Intent { tool: string; args: Record<string, any> }

export function detectIntents(question: string, today: string): Intent[] {
  const q = question.replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  const has = (...w: string[]) => w.some((x) => q.includes(x));
  const type = has('محل') && !has('شق') ? 'shop' : has('شق') && !has('محل') ? 'apartment' : undefined;
  const date = question.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1];
  const period: Record<string, string> = {};
  if (has('هذا الشهر', 'الشهر الحالي')) { period.from = `${today.slice(0, 7)}-01`; period.to = today; }
  const year = question.match(/\b(20\d{2})\b(?!-)/)?.[1];
  if (year && !date) { period.from = `${year}-01-01`; period.to = `${year}-12-31` < today ? `${year}-12-31` : today; }
  const out: Intent[] = [];
  const push = (tool: string, args: Record<string, any> = {}) => { if (!out.some((i) => i.tool === tool)) out.push({ tool, args }); };

  const unitNo = question.match(/(?:وحدة|الوحدة|شقة|الشقة|شقه|محل|المحل)\s*(?:رقم\s*)?([A-Za-z0-9\u0600-\u06FF-]*\d[A-Za-z0-9-]*)/)?.[1];
  if (unitNo) push('find_unit', { query: unitNo.replace(/[٠-٩]/g, (d) => AR_DIGITS[d]) });
  const tenantName = question.match(/(?:المستاجر|المستأجر|مستأجر|مستاجر)\s+([^\s؟?،,]{2,}(?:\s+[^\s؟?،,]{2,})?)/)?.[1];
  if (tenantName && !/^(ال|الذين|اللي|المتاخر|المتأخر)/.test(tenantName)) push('find_tenant', { query: tenantName });

  if (has('متاخر', 'متأخر', 'تاخير', 'تأخير', 'ديون', 'مديون')) push('arrears', { type });
  if (has('شاغر', 'فاضي', 'فاضيه', 'اشغال', 'مؤجر', 'موجر', 'المؤجره')) push('occupancy', { type });
  if (has('تحصيل اليوم', 'حصلنا اليوم', 'قبض اليوم', 'سندات اليوم', 'تحصيل يوم', 'تحصيل امس', 'امس')) {
    push('daily_collection', { date: date ?? (has('امس') ? addDays(today, -1) : today), type });
  } else if (has('تحصيل', 'محصل', 'حصلنا', 'نسبه التحصيل')) push('periodic_collection', { ...period, group: has('سنوي', 'سنه', 'سنوات') && !period.from ? 'year' : 'month', type });
  if (has('مستحق', 'دفعات', 'استحقاق') && !has('متاخر')) push('due_rents', { ...period, type });
  if (has('صافي', 'دخل', 'ربح', 'ارباح', 'ايرادات', 'ايراد')) push('net_income', period);
  if (has('مصروف', 'مصاريف', 'صرفنا')) push('expenses_by_unit', { ...period, type });
  if (has('ينتهي', 'تنتهي', 'انتهاء', 'منتهي', 'تجديد')) push('expiring_contracts', { days: Number(question.match(/(\d{1,3})\s*(?:يوم|ايام|أيام)/)?.[1]) || 60, type });
  if (has('صيانه', 'عطل', 'اعطال', 'بلاغ')) push('maintenance', period);
  if (has('رصيد', 'ارصده', 'صندوق', 'بنك', 'سيوله', 'نقد')) push('cash_balances', period);
  if (has('مقارنه', 'قارن') && has('شق') && has('محل')) push('type_comparison', period);
  if (has('تنبيه', 'تنبيهات', 'اشعار', 'تذكير', 'وش عندي', 'ايش عندي', 'ملخص اليوم')) push('alerts');
  if (has('المبنى', 'العماره', 'نظره عامه', 'ملخص', 'شامل') && out.length === 0) push('building_overview', period);
  return out.slice(0, 3);
}

/** إجابة مبنية مباشرة من نتائج الأدوات – كل رقم فيها منقول حرفياً من البيانات. */
export function composeAnswer(sources: ToolOut[]): string {
  return sources.map((o) => {
    const lines = [`**${o.title}**`];
    const sum = o.summary.filter((s) => s.value != null);
    for (const s of sum) lines.push(`• ${s.label}: ${display(s.value, s.type)}`);
    if (!sum.length || o.tool.startsWith('find_')) {
      if (o.total_rows === 0) lines.push('• لا توجد سجلات مطابقة.');
      else if (o.tool.startsWith('find_')) {
        for (const r of o.rows.slice(0, 5)) lines.push('• ' + o.columns.map((x) => { const v = display(r[x.key], x.type); return v ? `${x.label}: ${v}` : null; }).filter(Boolean).join(' – '));
      } else lines.push(`• عدد السجلات: ${o.total_rows}`);
    }
    return lines.join('\n');
  }).join('\n\n');
}

// ---------------------------------------------------------------- Workers AI
interface Call { id: string; name: string; args: Record<string, any> }

function parseArgs(a: unknown): Record<string, any> {
  if (a && typeof a === 'object') return a as Record<string, any>;
  if (typeof a === 'string') { try { const v = JSON.parse(a); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
  return {};
}

/** يوحّد صيغ استجابة Workers AI (صيغة OpenAI أو الصيغة الأصلية). */
export function normalizeAi(r: any): { text: string | null; calls: Call[] } {
  const msg = r?.choices?.[0]?.message;
  if (msg) {
    return {
      text: typeof msg.content === 'string' ? msg.content : null,
      calls: (msg.tool_calls ?? []).map((tc: any, i: number) => ({ id: tc.id ?? `call_${i}`, name: tc.function?.name ?? tc.name, args: parseArgs(tc.function?.arguments ?? tc.arguments) })),
    };
  }
  return {
    text: typeof r?.response === 'string' ? r.response : typeof r === 'string' ? r : null,
    calls: (r?.tool_calls ?? []).map((tc: any, i: number) => ({ id: tc.id ?? `call_${i}`, name: tc.name ?? tc.function?.name, args: parseArgs(tc.arguments ?? tc.function?.arguments) })),
  };
}

const stripThinking = (t: string) => t.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

async function askModel(c: AppContext, question: string, tools: string[], today: string, waqf: string) {
  const ai = c.env.AI as unknown as { run: (model: string, input: unknown) => Promise<any> };
  const sources: ToolOut[] = [];
  const messages: any[] = [
    {
      role: 'system',
      content: `أنت "مساعد ${waqf}" لإدارة عقارات الوقف. تاريخ اليوم ${today} (ميلادي). العملة الريال السعودي.
قواعد ملزمة:
1) لا تجب عن أي سؤال يتعلق بالبيانات إلا بعد استدعاء الأداة المناسبة، ولا تستخدم إلا الأرقام كما وردت في نتائج الأدوات حرفياً.
2) لا تخمّن ولا تقرّب ولا تحسب أرقاماً جديدة (لا مجاميع ولا نسب ولا فروق من عندك). إن لم تجد الرقم في النتائج فقل إنه غير متوفر.
3) لا تختلق أسماء أو وحدات أو عقوداً. الأرقام بالأرقام الإنجليزية والتواريخ ميلادية.
4) أنت للقراءة فقط: لا تستطيع إنشاء أو تعديل أي سجل؛ وجّه المستخدم للصفحة المناسبة في النظام.
5) أجب بالعربية باختصار ووضوح.`,
    },
    { role: 'user', content: question },
  ];
  const toolSpecs = tools.map((name) => ({ type: 'function', function: { name, description: TOOLS[name].description, parameters: TOOLS[name].parameters } }));
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = normalizeAi(await ai.run(AI_MODEL, { messages, tools: toolSpecs, max_tokens: 900, temperature: 0.1 }));
    const calls = res.calls.filter((k) => k.name && tools.includes(k.name)).slice(0, 4);
    if (!calls.length) return { text: res.text ? stripThinking(res.text) : null, sources };
    messages.push({ role: 'assistant', content: res.text ?? '', tool_calls: calls.map((k) => ({ id: k.id, type: 'function', function: { name: k.name, arguments: JSON.stringify(k.args) } })) });
    for (const k of calls) {
      let content: string;
      try {
        const out = await TOOLS[k.name].run(c, k.args);
        sources.push(out);
        content = JSON.stringify(forModel(out));
      } catch (e) {
        content = JSON.stringify({ error: e instanceof Error ? e.message : 'تعذر تنفيذ الأداة' });
      }
      messages.push({ role: 'tool', tool_call_id: k.id, name: k.name, content });
    }
  }
  return { text: null, sources };
}

// ---------------------------------------------------------------- المسارات
const SUGGESTIONS = [
  'كم عدد الوحدات الشاغرة؟', 'من المستأجرون المتأخرون عن السداد؟', 'كم حصلنا اليوم؟', 'ما نسبة التحصيل هذا الشهر؟',
  'ما صافي دخل المبنى هذه السنة؟', 'ما العقود التي تنتهي خلال 60 يوم؟', 'ما طلبات الصيانة المفتوحة؟', 'ما أرصدة البنوك والصندوق؟', 'ما التنبيهات الحالية؟',
];

assistant.get('/status', requirePerm('assistant.view'), async (c) => {
  const used = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM assistant_log WHERE user_id = ? AND day = ? AND mode = 'ai'").bind(c.get('user').id, todayRiyadh()).first<{ n: number }>();
  const tools = allowedTools(c);
  return c.json({
    ai_available: !!c.env.AI, model: c.env.AI ? AI_MODEL : null, daily_limit: AI_DAILY_LIMIT, used_today: used?.n ?? 0,
    tools: tools.map((k) => ({ key: k, label: TOOLS[k].label })),
    suggestions: SUGGESTIONS,
  });
});

assistant.post('/ask', requirePerm('assistant.view'), async (c) => {
  const { question } = await parseBody(c, z.object({ question: z.string({ error: 'اكتب سؤالك' }).trim().min(2, 'اكتب سؤالك').max(500, 'السؤال طويل جداً (500 حرف كحد أقصى)') }));
  const db = c.env.DB;
  const user = c.get('user');
  const today = todayRiyadh();
  const tools = allowedTools(c);
  const waqf = (await db.prepare("SELECT value FROM settings WHERE key = 'waqf_name'").first<{ value: string }>())?.value ?? 'الوقف';

  let mode: 'ai' | 'rules' | 'none' = 'rules';
  let fallback: string | null = null;
  let answer: string | null = null;
  let sources: ToolOut[] = [];
  let verified = true;

  if (c.env.AI) {
    const used = await db.prepare("SELECT COUNT(*) AS n FROM assistant_log WHERE user_id = ? AND day = ? AND mode = 'ai'").bind(user.id, today).first<{ n: number }>();
    if ((used?.n ?? 0) >= AI_DAILY_LIMIT) fallback = 'daily_limit';
    else {
      try {
        const r = await askModel(c, question, tools, today, waqf);
        mode = 'ai';
        sources = r.sources;
        if (r.text) {
          const check = verifyAnswer(r.text, allowedNumbers(sources, question, today));
          if (check.ok) answer = r.text;
          else { fallback = 'unverified_numbers'; verified = false; }
        } else fallback = 'empty_model_answer';
      } catch (e) {
        console.error('assistant ai error', e);
        fallback = 'ai_error';
      }
    }
  } else fallback = 'ai_unavailable';

  if (answer == null) {
    // إجابة آلية من البيانات: أدوات النموذج إن استدعاها، وإلا مطابقة الكلمات
    if (!sources.length) {
      const intents = detectIntents(question, today).filter((i) => tools.includes(i.tool));
      for (const i of intents) {
        try { sources.push(await TOOLS[i.tool].run(c, i.args)); } catch { /* أداة غير متاحة للمستخدم أو معامل غير صالح */ }
      }
    }
    if (sources.length) {
      answer = composeAnswer(sources);
      if (mode !== 'ai') mode = 'rules';
    } else {
      if (mode !== 'ai') mode = 'none';
      answer = 'لم أتمكن من تحديد البيانات المطلوبة من السؤال. جرّب صياغة أوضح، مثل: "كم عدد الوحدات الشاغرة؟" أو "من المتأخرون عن السداد؟" أو "ما صافي الدخل هذه السنة؟". تُعرض الإجابات من بيانات النظام الفعلية فقط وضمن صلاحياتك.';
    }
  }

  await db.prepare('INSERT INTO assistant_log (user_id, day, question, mode, tools, verified, fallback) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(user.id, today, question, mode, JSON.stringify(sources.map((s) => s.tool)), verified ? 1 : 0, fallback).run();

  return c.json({ answer, mode, fallback, verified_numbers: true, model_text_rejected: !verified, sources, generated_at: new Date().toISOString() });
});

/** سجل أسئلة المستخدم الأخيرة (أسئلته هو فقط). */
assistant.get('/history', requirePerm('assistant.view'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, question, mode, created_at FROM assistant_log WHERE user_id = ? ORDER BY id DESC LIMIT 20').bind(c.get('user').id).all();
  return c.json({ history: results });
});
