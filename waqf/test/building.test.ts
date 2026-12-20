import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { adminClient, PNG_1PX, userClient } from './helpers';

const DB = () => (env as any).DB as D1Database;

describe('المبنى والأدوار والوحدات', () => {
  it('المبنى الافتراضي موجود دون أدوار أو وحدات مفترضة', async () => {
    const c = await adminClient();
    const r = await c.get('/api/properties');
    expect(r.data.properties).toHaveLength(1);
    expect(r.data.properties[0].name).toBe('مبنى وقف الراجحي');
    expect(r.data.properties[0].floors_count).toBe(0);
    expect(r.data.properties[0].units_count).toBe(0);
  });

  it('إضافة أدوار ومنع التكرار، وإضافة شقق ومحلات مع نظرة المبنى', async () => {
    const c = await adminClient();
    const g = await c.post('/api/floors', { property_id: 'prop_main', name: 'الدور الأرضي', level: 0 });
    expect(g.status).toBe(201);
    const f1 = await c.post('/api/floors', { property_id: 'prop_main', name: 'الدور الأول', level: 1 });
    expect(f1.status).toBe(201);
    expect((await c.post('/api/floors', { property_id: 'prop_main', name: 'مكرر', level: 1 })).status).toBe(409);

    const shop = await c.post('/api/units', {
      property_id: 'prop_main', floor_id: g.data.id, unit_type: 'shop', unit_number: 'S1', area_sqm: 45.5,
      annual_rent_halalas: 3000000, allowed_activity: 'تجزئة', usage_terms: 'لا يسمح بالأنشطة الخطرة', rooms: 3,
    });
    expect(shop.status).toBe(201);
    const apt = await c.post('/api/units', {
      property_id: 'prop_main', floor_id: f1.data.id, unit_type: 'apartment', unit_number: '101', rooms: 3, bathrooms: 2,
      annual_rent_halalas: 2400000, electricity_meter: 'E-555', allowed_activity: 'يجب أن يُتجاهل',
    });
    expect(apt.status).toBe(201);
    const apt2 = await c.post('/api/units', { property_id: 'prop_main', floor_id: f1.data.id, unit_type: 'apartment', unit_number: '102', status: 'maintenance' });
    expect(apt2.status).toBe(201);
    // رقم وحدة مكرر
    const dup = await c.post('/api/units', { property_id: 'prop_main', floor_id: f1.data.id, unit_type: 'apartment', unit_number: '101' });
    expect(dup.status).toBe(409);
    // تحقق من المدخلات
    const invalid = await c.post('/api/units', { property_id: 'prop_main', floor_id: f1.data.id, unit_type: 'villa', unit_number: '', area_sqm: -5 });
    expect(invalid.status).toBe(400);
    expect(Object.keys(invalid.data.details)).toEqual(expect.arrayContaining(['unit_type', 'unit_number', 'area_sqm']));

    // الحقول غير الخاصة بالنوع تُفرَّغ
    const s = await c.get('/api/units/' + shop.data.id);
    expect(s.data.unit.rooms).toBeNull();
    expect(s.data.unit.allowed_activity).toBe('تجزئة');
    const a = await c.get('/api/units/' + apt.data.id);
    expect(a.data.unit.allowed_activity).toBeNull();
    expect(a.data.unit.display_status).toBe('vacant');

    const ov = await c.get('/api/properties/prop_main/overview');
    expect(ov.status).toBe(200);
    expect(ov.data.stats).toMatchObject({ floors: 2, units: 3, apartments: 2, shops: 1, rented: 0, vacant: 2, maintenance: 1 });
    expect(ov.data.floors.map((f: any) => f.level)).toEqual([1, 0]); // الأعلى أولاً
    expect(ov.data.floors[0].units.map((u: any) => u.unit_number)).toEqual(['101', '102']);
    expect(ov.data.stats.reference_annual_rent_halalas).toBe(5400000);

    // لا يمكن حذف دور به وحدات
    expect((await c.del('/api/floors/' + f1.data.id)).status).toBe(409);
  });

  it('التعديل يسجل الفرق في سجل التدقيق ويمنع التعديل المتزامن', async () => {
    const c = await adminClient();
    const floor = await c.post('/api/floors', { property_id: 'prop_main', name: 'الدور الثاني', level: 2 });
    const u = await c.post('/api/units', { property_id: 'prop_main', floor_id: floor.data.id, unit_type: 'apartment', unit_number: '201', annual_rent_halalas: 1000000 });
    const cur = (await c.get('/api/units/' + u.data.id)).data.unit;
    const payload = { ...cur, annual_rent_halalas: 1200000, notes: 'تم تحديث القيمة' };
    const ok = await c.put('/api/units/' + u.data.id, payload);
    expect(ok.status).toBe(200);
    // نفس الإصدار القديم => تعارض، ولا يتغير شيء ولا يُسجل أثر
    const auditBefore = await DB().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'unit' AND entity_id = ?").bind(u.data.id).first<any>();
    const stale = await c.put('/api/units/' + u.data.id, { ...payload, annual_rent_halalas: 1, notes: 'x' });
    expect(stale.status).toBe(409);
    const auditAfter = await DB().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'unit' AND entity_id = ?").bind(u.data.id).first<any>();
    expect(auditAfter.n).toBe(auditBefore.n);
    const detail = await c.get('/api/units/' + u.data.id);
    expect(detail.data.unit.annual_rent_halalas).toBe(1200000);
    const upd = detail.data.activity.find((x: any) => x.action === 'update');
    expect(JSON.parse(upd.before_json)).toEqual({ annual_rent_halalas: 1000000, notes: null });
    expect(JSON.parse(upd.after_json)).toEqual({ annual_rent_halalas: 1200000, notes: 'تم تحديث القيمة' });
    expect(upd.username).toBe('admin');
  });

  it('الأرشفة بدل الحذف والاستعادة', async () => {
    const c = await adminClient();
    const floor = await c.post('/api/floors', { property_id: 'prop_main', name: 'الدور الثالث', level: 3 });
    const u = await c.post('/api/units', { property_id: 'prop_main', floor_id: floor.data.id, unit_type: 'shop', unit_number: 'S9' });
    expect((await c.post(`/api/units/${u.data.id}/archive`)).status).toBe(200);
    const list = await c.get('/api/units?property_id=prop_main');
    expect(list.data.units.find((x: any) => x.id === u.data.id)).toBeUndefined();
    const archived = await c.get('/api/units?archived=1');
    expect(archived.data.units.find((x: any) => x.id === u.data.id)).toBeDefined();
    expect((await c.post(`/api/units/${u.data.id}/restore`)).status).toBe(200);
    const row = await DB().prepare('SELECT is_archived FROM units WHERE id = ?').bind(u.data.id).first<any>();
    expect(row.is_archived).toBe(0);
  });

  it('سجل التدقيق لا يقبل التعديل أو الحذف حتى على مستوى قاعدة البيانات', async () => {
    await adminClient();
    await expect(DB().prepare("UPDATE audit_log SET summary = 'x'").run()).rejects.toThrow(/append-only/);
    await expect(DB().prepare('DELETE FROM audit_log').run()).rejects.toThrow(/append-only/);
  });

  it('الوحدة لا تُربط بدور من مبنى آخر', async () => {
    const c = await adminClient();
    const p2 = await c.post('/api/properties', { code: 'B-02', name: 'مبنى تجريبي' });
    expect(p2.status).toBe(201);
    const fl = await c.post('/api/floors', { property_id: p2.data.id, name: 'أرضي', level: 0 });
    const r = await c.post('/api/units', { property_id: 'prop_main', floor_id: fl.data.id, unit_type: 'shop', unit_number: 'X1' });
    expect(r.status).toBe(400);
  });
});

describe('الصلاحيات', () => {
  it('مستخدم العرض فقط لا يستطيع الإضافة أو التعديل', async () => {
    const admin = await adminClient();
    const { client: viewer } = await userClient(admin, 'viewer1', 'role_viewer');
    expect((await viewer.get('/api/units')).status).toBe(200);
    expect((await viewer.post('/api/floors', { property_id: 'prop_main', name: 'ممنوع', level: 50 })).status).toBe(403);
    expect((await viewer.get('/api/users')).status).toBe(403);
    expect((await viewer.get('/api/audit')).status).toBe(403);
    expect((await viewer.get('/api/backup/export')).status).toBe(403);
  });

  it('المنح والمنع الفردي يتقدمان على صلاحيات الدور', async () => {
    const admin = await adminClient();
    const { client: pm } = await userClient(admin, 'pm1', 'role_property', [{ permission: 'units.delete', effect: 'deny' }]);
    const { client: v } = await userClient(admin, 'viewer2', 'role_viewer', [{ permission: 'building.update', effect: 'grant' }]);
    const me = await pm.get('/api/auth/me');
    expect(me.data.permissions).toContain('units.create');
    expect(me.data.permissions).not.toContain('units.delete');
    expect((await v.post('/api/floors', { property_id: 'prop_main', name: 'دور بمنح فردي', level: 60 })).status).toBe(201);
  });

  it('لا يمكن تعطيل آخر مدير نظام ولا يمكن تعديل دور المدير', async () => {
    const admin = await adminClient();
    const me = (await admin.get('/api/auth/me')).data.user;
    const u = (await admin.get('/api/users/' + me.id)).data.user;
    const r = await admin.put('/api/users/' + me.id, { full_name: u.full_name, role_id: 'role_admin', is_active: false, overrides: [], version: u.version });
    expect(r.status).toBe(400);
    expect((await admin.put('/api/roles/role_admin', { name: 'x', permissions: [] })).status).toBe(400);
  });

  it('تعطيل مستخدم ينهي جلساته فوراً', async () => {
    const admin = await adminClient();
    const { client, id } = await userClient(admin, 'tobedisabled', 'role_viewer');
    const u = (await admin.get('/api/users/' + id)).data.user;
    expect((await admin.put('/api/users/' + id, { full_name: u.full_name, role_id: u.role_id, is_active: false, overrides: [], version: u.version })).status).toBe(200);
    expect((await client.get('/api/units')).status).toBe(401);
  });

  it('تعديل صلاحيات دور ينعكس على مستخدميه', async () => {
    const admin = await adminClient();
    const { client } = await userClient(admin, 'collector1', 'role_collector');
    expect((await client.get('/api/audit')).status).toBe(403);
    const roles = (await admin.get('/api/roles')).data.roles;
    const col = roles.find((r: any) => r.id === 'role_collector');
    expect((await admin.put('/api/roles/role_collector', { name: col.name, permissions: [...col.permissions, 'audit.view'] })).status).toBe(200);
    expect((await client.get('/api/audit')).status).toBe(200);
    expect((await admin.put('/api/roles/role_collector', { name: col.name, permissions: ['bogus.perm'] })).status).toBe(400);
  });
});

describe('المرفقات والهوية', () => {
  it('رفع صورة وحدة والتحقق من نوعها الفعلي وحذفها منطقياً', async () => {
    const c = await adminClient();
    const fl = await c.post('/api/floors', { property_id: 'prop_main', name: 'دور المرفقات', level: 9 });
    const u = await c.post('/api/units', { property_id: 'prop_main', floor_id: fl.data.id, unit_type: 'apartment', unit_number: '901' });
    const fd = new FormData();
    fd.append('file', new File([PNG_1PX], 'photo.png', { type: 'image/png' }));
    fd.append('entity', 'unit'); fd.append('entity_id', u.data.id); fd.append('category', 'photo');
    const up = await c.req('POST', '/api/files', fd);
    expect(up.status).toBe(201);
    const get = await c.get('/api/files/' + up.data.id);
    expect(get.status).toBe(200);
    expect(get.headers.get('Content-Type')).toBe('image/png');
    expect(new Uint8Array(get.data).length).toBe(PNG_1PX.length);

    // ملف HTML متنكر كصورة يُرفض
    const evil = new FormData();
    evil.append('file', new File(['<script>alert(1)</script>'], 'x.png', { type: 'image/png' }));
    evil.append('entity', 'unit'); evil.append('entity_id', u.data.id);
    expect((await c.req('POST', '/api/files', evil)).status).toBe(400);

    expect((await c.del('/api/files/' + up.data.id)).status).toBe(200);
    expect((await c.get('/api/files/' + up.data.id)).status).toBe(404);
    const row = await DB().prepare('SELECT deleted_at FROM files WHERE id = ?').bind(up.data.id).first<any>();
    expect(row.deleted_at).not.toBeNull(); // السجل محفوظ
  });

  it('تغيير اسم النظام والألوان والشعار', async () => {
    const c = await adminClient();
    const r = await c.put('/api/settings', { system_name: 'نظام الوقف', waqf_name: 'وقف الراجحي', primary_color: '#123456', accent_color: '#abcdef' });
    expect(r.status).toBe(200);
    expect((await c.put('/api/settings', { system_name: 'x', waqf_name: 'y', primary_color: 'red', accent_color: '#abcdef' })).status).toBe(400);
    const fd = new FormData();
    fd.append('file', new File([PNG_1PX], 'logo.png'));
    expect((await c.req('POST', '/api/settings/logo', fd)).status).toBe(201);
    const pub = await new (await import('./helpers')).Client().get('/api/public/settings');
    expect(pub.data).toMatchObject({ system_name: 'نظام الوقف', primary_color: '#123456', has_logo: true });
    expect((await new (await import('./helpers')).Client().get('/api/public/logo')).status).toBe(200);
  });

  it('لوحة التحكم والتصدير الاحتياطي لا يتضمن كلمات المرور', async () => {
    const c = await adminClient();
    const d = await c.get('/api/dashboard/summary?property_id=prop_main');
    expect(d.status).toBe(200);
    expect(d.data.all.total).toBeGreaterThan(0);
    const b = await c.get('/api/backup/export');
    expect(b.status).toBe(200);
    expect(b.headers.get('Content-Disposition')).toContain('attachment');
    const txt = JSON.stringify(b.data);
    expect(txt).not.toContain('pbkdf2$');
    const json = JSON.parse(txt);
    expect(json.data.units.length).toBe(d.data.all.total + json.data.units.filter((u: any) => u.is_archived).length);
  });
});

describe('الإضافة المتعددة', () => {
  it('تضيف الوحدات ذرياً وتلغي الكل عند وجود تكرار', async () => {
    const c = await adminClient();
    const fl = await c.post('/api/floors', { property_id: 'prop_main', name: 'الدور الخامس', level: 5 });
    const ok = await c.post('/api/units/bulk', { property_id: 'prop_main', floor_id: fl.data.id, unit_type: 'apartment', unit_numbers: ['501', '502', '503'], rooms: 2 });
    expect(ok.status).toBe(201);
    expect(ok.data.ids).toHaveLength(3);
    // 503 موجود => لا يُضاف 504 أيضاً
    const bad = await c.post('/api/units/bulk', { property_id: 'prop_main', floor_id: fl.data.id, unit_type: 'apartment', unit_numbers: ['504', '503'] });
    expect(bad.status).toBe(409);
    const n = await DB().prepare("SELECT COUNT(*) AS n FROM units WHERE unit_number = '504'").first<any>();
    expect(n.n).toBe(0);
    expect((await c.post('/api/units/bulk', { property_id: 'prop_main', floor_id: fl.data.id, unit_type: 'apartment', unit_numbers: ['7', '7'] })).status).toBe(409);
  });
});
