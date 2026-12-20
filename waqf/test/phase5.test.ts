import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { adminClient, Client, userClient } from './helpers';
import { app } from '../worker/index';
import { addDays, addMonths, todayRiyadh } from '../shared/dates';
import { AI_DAILY_LIMIT, extractNumbers, normalizeAi, verifyAnswer } from '../worker/routes/assistant';

const DB = () => (env as any).DB as D1Database;
const today = todayRiyadh();
let admin: Client;
let floorId: string;
let n = 0;

async function newContract(type: 'apartment' | 'shop' = 'apartment') {
  const unit = await admin.post('/api/units', { property_id: 'prop_main', floor_id: floorId, unit_type: type, unit_number: `P5-${++n}`, area_sqm: 90 });
  expect(unit.status).toBe(201);
  const t = await admin.post('/api/tenants', { tenant_type: 'individual', name: `مستأجر البوابة ${++n}`, mobile: '0511111111' });
  const start = addMonths(today, -1);
  const k = await admin.post('/api/contracts', {
    unit_id: unit.data.id, tenant_id: t.data.id, start_date: start, end_date: addDays(addMonths(start, 12), -1),
    annual_rent_halalas: 2_400_000, payment_frequency: 'quarterly', deposit_halalas: 0,
  });
  expect(k.status, JSON.stringify(k.data)).toBe(201);
  return { contract_id: k.data.id as string, unit_id: unit.data.id as string, tenant_id: t.data.id as string, unit_number: `P5-${n - 1}` };
}

/** يستدعي التطبيق مباشرة مع ربط Workers AI وهمي (لا يمكن تشغيل النموذج الحقيقي محلياً). */
async function askWithAi(client: Client, question: string, ai: { run: (m: string, i: any) => Promise<any> }) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request('https://waqf.test/api/assistant/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'waqf', Origin: 'https://waqf.test', Cookie: client.cookie },
    body: JSON.stringify({ question }),
  }), { ...(env as any), AI: ai }, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, data: (await res.json()) as any };
}

/** نموذج وهمي: يطلب أداة ثم يصوغ إجابة بدالة من نتيجة الأداة. */
function scriptedAi(tool: string, answer: (toolResult: any) => string, format: 'openai' | 'native' = 'openai') {
  const calls: any[] = [];
  return {
    calls,
    run: async (model: string, input: any) => {
      calls.push({ model, input: JSON.parse(JSON.stringify(input)) });
      const toolMsg = [...input.messages].reverse().find((m: any) => m.role === 'tool');
      if (!toolMsg) {
        return format === 'openai'
          ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: tool, arguments: '{}' } }] } }] }
          : { response: null, tool_calls: [{ name: tool, arguments: {} }] };
      }
      const text = answer(JSON.parse(toolMsg.content));
      return format === 'openai' ? { choices: [{ message: { role: 'assistant', content: text } }] } : { response: text };
    },
  };
}

beforeAll(async () => {
  admin = await adminClient();
  floorId = (await admin.post('/api/floors', { property_id: 'prop_main', name: 'دور المرحلة الخامسة', level: 5 })).data.id;
});

describe('المساعد الذكي – التحقق من الأرقام', () => {
  it('يستخرج الأرقام العربية والإنجليزية ويتجاهل فواصل الآلاف وأرقام القوائم', () => {
    expect(extractNumbers('المحصل ١٢٬٣٤٥٫٥٠ ر.س و 7 وحدات')).toEqual([12345.5, 7]);
    expect(extractNumbers('1. الأولى 24,000.00\n2. الثانية 3')).toEqual([24000, 3]);
    expect(verifyAnswer('الشاغر 3 وحدات', new Set([3])).ok).toBe(true);
    expect(verifyAnswer('الشاغر 4 وحدات', new Set([3]))).toEqual({ ok: false, unknown: [4] });
  });

  it('يوحّد صيغتي استجابة Workers AI', () => {
    expect(normalizeAi({ choices: [{ message: { content: null, tool_calls: [{ id: 'a', function: { name: 'arrears', arguments: '{"type":"shop"}' } }] } }] }).calls)
      .toEqual([{ id: 'a', name: 'arrears', args: { type: 'shop' } }]);
    expect(normalizeAi({ response: 'نص', tool_calls: [{ name: 'occupancy', arguments: { type: 'apartment' } }] }))
      .toEqual({ text: 'نص', calls: [{ id: 'call_0', name: 'occupancy', args: { type: 'apartment' } }] });
  });
});

describe('المساعد الذكي – بدون نموذج (المطابقة الآلية)', () => {
  it('يجيب من التقارير الفعلية بنفس أرقامها ويسجل السؤال', async () => {
    await newContract();
    const vacant = await admin.post('/api/units', { property_id: 'prop_main', floor_id: floorId, unit_type: 'apartment', unit_number: `P5-V${++n}`, area_sqm: 70 });
    expect(vacant.status).toBe(201);
    const st = await admin.get('/api/assistant/status');
    expect(st.data.ai_available).toBe(false);
    expect(st.data.tools.map((t: any) => t.key)).toContain('occupancy');

    const r = await admin.post('/api/assistant/ask', { question: 'كم عدد الوحدات الشاغرة؟' });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.mode).toBe('rules');
    expect(r.data.fallback).toBe('ai_unavailable');
    const src = r.data.sources[0];
    expect(src.tool).toBe('occupancy');
    // كل رقم في الإجابة موجود في ملخص التقرير الفعلي
    const report = (await admin.get('/api/reports/occupancy')).data;
    for (const s of report.summary) if (typeof s.value === 'number' && s.type === 'number') expect(r.data.answer).toContain(`${s.label}: ${s.value}`);
    expect(src.rows.some((x: any) => x.unit_number === vacant.data.unit_number || x.unit_id === vacant.data.id)).toBe(true);

    const log = await DB().prepare("SELECT * FROM assistant_log WHERE question = 'كم عدد الوحدات الشاغرة؟' ORDER BY id DESC").first<any>();
    expect(log.mode).toBe('rules');
    expect(JSON.parse(log.tools)).toEqual(['occupancy']);
  });

  it('البحث عن وحدة برقمها، ورسالة واضحة دون أرقام عند عدم الفهم', async () => {
    const k = await newContract('shop');
    const r = await admin.post('/api/assistant/ask', { question: `ما وضع المحل ${k.unit_number}؟` });
    expect(r.data.sources[0].tool).toBe('find_unit');
    expect(r.data.sources[0].rows[0].unit_id).toBe(k.unit_id);
    const none = await admin.post('/api/assistant/ask', { question: 'مرحبا' });
    expect(none.data.mode).toBe('none');
    expect(none.data.sources).toEqual([]);
  });

  it('الأدوات مقيدة بصلاحيات المستخدم، ومن لا يملك assistant.view يُمنع', async () => {
    const noColl = (await userClient(admin, 'p5_view', 'role_viewer', [{ permission: 'collections.view', effect: 'deny' }])).client;
    const st = await noColl.get('/api/assistant/status');
    const keys = st.data.tools.map((t: any) => t.key);
    expect(keys).not.toContain('arrears');
    expect(keys).not.toContain('periodic_collection');
    expect(keys).toContain('occupancy');
    const r = await noColl.post('/api/assistant/ask', { question: 'من المتأخرون عن السداد؟' });
    expect(r.data.sources.some((s: any) => s.tool === 'arrears')).toBe(false);

    const maint = (await userClient(admin, 'p5_maint', 'role_maint')).client;
    expect((await maint.post('/api/assistant/ask', { question: 'كم الشاغر؟' })).status).toBe(403);
    expect((await maint.get('/api/assistant/status')).status).toBe(403);
  });
});

describe('المساعد الذكي – مع النموذج (محاكاة Workers AI)', () => {
  it('يقبل إجابة النموذج حين تكون كل أرقامها من نتائج الأداة', async () => {
    const ai = scriptedAi('occupancy', (t) => `حسب تقرير الإشغال: ${t.summary.map((s: any) => `${s.label} ${s.value}`).join('، ')}.`);
    const r = await askWithAi(admin, 'كم نسبة الإشغال؟', ai);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.mode).toBe('ai');
    expect(r.data.model_text_rejected).toBe(false);
    expect(r.data.answer).toContain('حسب تقرير الإشغال');
    expect(r.data.sources[0].tool).toBe('occupancy');
    expect(ai.calls[0].model).toBe('@cf/zai-org/glm-4.7-flash');
    // الأدوات المرسلة للنموذج هي أدوات القراءة المسموحة فقط
    const names = ai.calls[0].input.tools.map((t: any) => t.function.name);
    expect(names).toContain('arrears');
    expect(names.every((x: string) => !/create|update|delete|post|pay/.test(x))).toBe(true);
  });

  it('يرفض إجابة النموذج إذا اختلق رقماً ويعرض الإجابة من البيانات', async () => {
    const ai = scriptedAi('occupancy', () => 'لديكم 987654 وحدة شاغرة وإيرادات 4321.99 ر.س.', 'native');
    const r = await askWithAi(admin, 'كم الوحدات الشاغرة؟', ai);
    expect(r.data.mode).toBe('ai');
    expect(r.data.model_text_rejected).toBe(true);
    expect(r.data.fallback).toBe('unverified_numbers');
    expect(r.data.answer).not.toContain('987654');
    expect(r.data.answer).toContain('**الوحدات المؤجرة والشاغرة**');
    const log = await DB().prepare("SELECT verified, fallback FROM assistant_log WHERE question = 'كم الوحدات الشاغرة؟' ORDER BY id DESC").first<any>();
    expect(log).toEqual({ verified: 0, fallback: 'unverified_numbers' });
  });

  it('النموذج الذي يجيب بأرقام دون أداة يُرفض، وتعطل النموذج يعود للمطابقة الآلية', async () => {
    const lazy = { run: async () => ({ response: 'المتأخرات 55000 ريال تقريباً' }) };
    const r1 = await askWithAi(admin, 'كم المتأخرات؟', lazy);
    expect(r1.data.model_text_rejected).toBe(true);
    expect(r1.data.answer).not.toContain('55000');
    expect(r1.data.sources[0].tool).toBe('arrears'); // من المطابقة الآلية

    const broken = { run: async () => { throw new Error('quota exceeded'); } };
    const r2 = await askWithAi(admin, 'كم المتأخرات؟', broken);
    expect(r2.status).toBe(200);
    expect(r2.data.mode).toBe('rules');
    expect(r2.data.fallback).toBe('ai_error');
    expect(r2.data.sources[0].tool).toBe('arrears');
  });

  it('النموذج لا يستطيع استدعاء أداة خارج صلاحيات المستخدم', async () => {
    const noColl = new Client();
    await noColl.login('p5_view', 'ChangedPass456');
    const ai = scriptedAi('arrears', () => 'لا توجد بيانات.');
    const r = await askWithAi(noColl, 'كم المتأخرات؟', ai);
    expect(ai.calls[0].input.tools.map((t: any) => t.function.name)).not.toContain('arrears');
    expect(r.data.sources).toEqual([]); // الاستدعاء المرفوض لم يُنفذ
  });

  it('الحد اليومي لاستخدام النموذج يحول للمطابقة الآلية', async () => {
    const u = await userClient(admin, 'p5_limit', 'role_supervisor');
    const stmts = Array.from({ length: AI_DAILY_LIMIT }, () => DB().prepare("INSERT INTO assistant_log (user_id, day, question, mode) VALUES (?, ?, 'x', 'ai')").bind(u.id, today));
    await DB().batch(stmts);
    let called = false;
    const r = await askWithAi(u.client, 'كم الشاغر؟', { run: async () => { called = true; return { response: 'x' }; } });
    expect(called).toBe(false);
    expect(r.data.fallback).toBe('daily_limit');
    expect(r.data.mode).toBe('rules');
  });
});

describe('بوابة المستأجر', () => {
  let A: Awaited<ReturnType<typeof newContract>>;
  let B: Awaited<ReturnType<typeof newContract>>;
  let ta: Client;
  let tb: Client;
  let receiptA: string;
  let receiptB: string;

  it('إنشاء الحساب من الإدارة بكلمة مرور مؤقتة تُعرض مرة واحدة ولا تُسجّل', async () => {
    A = await newContract();
    B = await newContract('shop');
    const viewer = (await userClient(admin, 'p5_viewer2', 'role_viewer')).client;
    expect((await viewer.post(`/api/tenants/${A.tenant_id}/portal`, { username: 'tenant.a' })).status).toBe(403);

    const r = await admin.post(`/api/tenants/${A.tenant_id}/portal`, { username: 'tenant.a' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.temp_password).toMatch(/^[A-Za-z][A-Za-z0-9]{10}\d$/);
    expect((await admin.post(`/api/tenants/${A.tenant_id}/portal`, { username: 'tenant.a2' })).status).toBe(409);
    expect((await admin.post(`/api/tenants/${B.tenant_id}/portal`, { username: 'TENANT.A' })).status).toBe(409);
    expect((await admin.post(`/api/tenants/${B.tenant_id}/portal`, { username: 'admin' })).status).toBe(409);
    const rb = await admin.post(`/api/tenants/${B.tenant_id}/portal`, { username: 'tenant.b' });
    expect(rb.status).toBe(201);

    const audit = await DB().prepare("SELECT after_json FROM audit_log WHERE entity = 'tenant_account' AND entity_id = ? AND action = 'create'").bind(A.tenant_id).first<any>();
    expect(audit.after_json).not.toContain(r.data.temp_password);
    const stored = await DB().prepare('SELECT password_hash FROM tenant_accounts WHERE username = ?').bind('tenant.a').first<any>();
    expect(stored.password_hash).not.toContain(r.data.temp_password);
    expect((await admin.get(`/api/tenants/${A.tenant_id}/portal`)).data.account).toMatchObject({ username: 'tenant.a', is_active: true, must_change_password: true });

    ta = new Client();
    expect((await ta.post('/api/portal/login', { username: 'tenant.a', password: r.data.temp_password })).status).toBe(200);
    expect(ta.cookie).toMatch(/^__Host-waqf_tenant=/);
    // قبل تغيير كلمة المرور المؤقتة: لا بيانات
    expect((await ta.get('/api/portal/overview')).data.code).toBe('password_change_required');
    expect((await ta.post('/api/portal/change-password', { currentPassword: r.data.temp_password, newPassword: 'short' })).status).toBe(400);
    expect((await ta.post('/api/portal/change-password', { currentPassword: r.data.temp_password, newPassword: 'TenantPass2026' })).status).toBe(200);
    expect((await ta.get('/api/portal/me')).data.tenant.must_change_password).toBe(false);

    tb = new Client();
    await tb.post('/api/portal/login', { username: 'tenant.b', password: rb.data.temp_password });
    expect((await tb.post('/api/portal/change-password', { currentPassword: rb.data.temp_password, newPassword: 'TenantPassB2026' })).status).toBe(200);
  });

  it('المستأجر يرى بياناته فقط: العقود والدفعات والسندات', async () => {
    receiptA = (await admin.post('/api/receipts', { contract_id: A.contract_id, paid_on: today, amount_halalas: 300_000, method: 'cash', cash_account_id: 'cash_main' })).data.id;
    receiptB = (await admin.post('/api/receipts', { contract_id: B.contract_id, paid_on: today, amount_halalas: 100_000, method: 'cash', cash_account_id: 'cash_main' })).data.id;
    expect(receiptA && receiptB).toBeTruthy();

    const o = (await ta.get('/api/portal/overview')).data;
    expect(o.contracts.map((k: any) => k.id)).toEqual([A.contract_id]);
    expect(o.charges.every((ch: any) => ch.contract_number === o.contracts[0].contract_number)).toBe(true);
    expect(o.totals.total_halalas).toBe(2_400_000);
    expect(o.totals.paid_halalas).toBe(300_000);
    expect(o.totals.remaining_halalas).toBe(2_100_000);
    const staff = (await admin.get(`/api/tenants/${A.tenant_id}`)).data.totals;
    expect(o.totals.due_halalas).toBe(staff.due_halalas);

    const rec = (await ta.get('/api/portal/receipts')).data.receipts;
    expect(rec.map((x: any) => x.id)).toEqual([receiptA]);
    const one = await ta.get(`/api/portal/receipts/${receiptA}`);
    expect(one.data.receipt.amount_halalas).toBe(300_000);
    expect(one.data.receipt.amount_words).toBeTruthy();
    expect((await ta.get(`/api/portal/receipts/${receiptB}`)).status).toBe(404);
    expect((await tb.get(`/api/portal/receipts/${receiptA}`)).status).toBe(404);
  });

  it('طلبات الصيانة لوحدات العقود السارية فقط، وتظهر للإدارة بمصدرها', async () => {
    const units = (await ta.get('/api/portal/maintenance')).data.units;
    expect(units.map((u: any) => u.id)).toEqual([A.unit_id]);
    expect((await ta.post('/api/portal/maintenance', { unit_id: B.unit_id, title: 'تسريب' })).status).toBe(400);
    expect((await ta.post('/api/portal/maintenance', { unit_id: A.unit_id, title: 'تسريب', tenant_id: B.tenant_id, priority: 'low' })).status).toBe(400); // أولوية غير مسموحة
    const m = await ta.post('/api/portal/maintenance', { unit_id: A.unit_id, title: 'تسريب في المطبخ', description: 'تحت المغسلة', category: 'plumbing', tenant_id: B.tenant_id });
    expect(m.status, JSON.stringify(m.data)).toBe(201);
    const row = await DB().prepare('SELECT tenant_id, source, status, request_number FROM maintenance_requests WHERE id = ?').bind(m.data.id).first<any>();
    expect(row).toMatchObject({ tenant_id: A.tenant_id, source: 'portal', status: 'open' }); // tenant_id من الجلسة لا من الطلب
    expect(row.request_number).toMatch(/^MR-/);
    const staffView = (await admin.get(`/api/maintenance/${m.data.id}`)).data;
    expect(staffView.request.title).toBe('تسريب في المطبخ');
    const audit = await DB().prepare("SELECT username FROM audit_log WHERE entity = 'maintenance' AND entity_id = ?").bind(m.data.id).first<any>();
    expect(audit.username).toBe('portal:tenant.a');

    expect((await ta.get(`/api/portal/maintenance/${m.data.id}`)).data.request.title).toBe('تسريب في المطبخ');
    expect((await tb.get(`/api/portal/maintenance/${m.data.id}`)).status).toBe(404);
    expect((await tb.get('/api/portal/maintenance')).data.requests).toEqual([]);
  });

  it('فصل الجلسات: جلسة المستأجر لا تفتح الإدارة والعكس', async () => {
    expect((await ta.get('/api/tenants')).status).toBe(401);
    expect((await ta.get('/api/assistant/status')).status).toBe(401);
    expect((await admin.get('/api/portal/overview')).status).toBe(401);
    // CSRF ينطبق على البوابة
    const raw = new Client();
    const res = await raw.req('POST', '/api/portal/login', { username: 'tenant.a', password: 'TenantPass2026' }, { 'X-Requested-With': '' });
    expect(res.status).toBe(403);
  });

  it('الإيقاف وإعادة التعيين ينهيان الجلسات، والقفل بعد المحاولات الخاطئة', async () => {
    expect((await admin.post(`/api/tenants/${A.tenant_id}/portal/status`, { active: false })).status).toBe(200);
    expect((await ta.get('/api/portal/overview')).status).toBe(401);
    expect((await new Client().post('/api/portal/login', { username: 'tenant.a', password: 'TenantPass2026' })).status).toBe(403);
    expect((await admin.post(`/api/tenants/${A.tenant_id}/portal/status`, { active: true })).status).toBe(200);

    const reset = await admin.post(`/api/tenants/${A.tenant_id}/portal/reset`);
    expect(reset.status).toBe(200);
    expect((await new Client().post('/api/portal/login', { username: 'tenant.a', password: 'TenantPass2026' })).status).toBe(401);
    const c = new Client();
    expect((await c.post('/api/portal/login', { username: 'tenant.a', password: reset.data.temp_password })).status).toBe(200);
    expect((await c.get('/api/portal/me')).data.tenant.must_change_password).toBe(true);

    for (let i = 0; i < 5; i++) await new Client().post('/api/portal/login', { username: 'tenant.b', password: 'wrong-password-1' });
    expect((await new Client().post('/api/portal/login', { username: 'tenant.b', password: 'TenantPassB2026' })).status).toBe(423);
    expect((await admin.get(`/api/tenants/${B.tenant_id}/portal`)).data.account.locked).toBe(true);
  });

  it('النسخة الاحتياطية تتضمن حسابات البوابة دون كلمات المرور', async () => {
    const r = await admin.get('/api/backup/export');
    const json = r.data instanceof ArrayBuffer ? JSON.parse(new TextDecoder().decode(r.data)) : r.data;
    expect(json.version).toBe(4);
    expect(json.data.tenant_accounts.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(json.data.tenant_accounts)).not.toContain('password_hash');
    expect(json.data.assistant_log.length).toBeGreaterThan(0);
  });
});

describe('حالة التكاملات', () => {
  it('تعرض الحالة الفعلية دون ادعاء تكامل غير منفذ', async () => {
    const list = (await admin.get('/api/integrations')).data.integrations;
    const by = Object.fromEntries(list.map((i: any) => [i.key, i.status]));
    expect(by).toMatchObject({ workers_ai: 'not_connected', ejar: 'manual', bank: 'manual', email: 'not_connected', whatsapp: 'not_connected', zatca: 'not_connected', tenant_portal: 'connected' });
  });
});
