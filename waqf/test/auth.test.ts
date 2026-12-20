import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { ADMIN, adminClient, Client, userClient } from './helpers';

describe('التهيئة وتسجيل الدخول', () => {
  it('يرفض التهيئة برمز خاطئ ثم ينجح بالرمز الصحيح ولا يسمح بتكرارها', async () => {
    const c = new Client();
    expect((await c.get('/api/auth/status')).data.needsSetup).toBe(true);
    const bad = await c.post('/api/auth/setup', { setupToken: 'wrong', ...ADMIN });
    expect(bad.status).toBe(403);
    const weak = await c.post('/api/auth/setup', { setupToken: 'test-setup-token', ...ADMIN, password: '123' });
    expect(weak.status).toBe(400);
    const ok = await c.post('/api/auth/setup', { setupToken: 'test-setup-token', ...ADMIN });
    expect(ok.status).toBe(201);
    const again = await c.post('/api/auth/setup', { setupToken: 'test-setup-token', ...ADMIN, username: 'admin2' });
    expect(again.status).toBe(409);
  });

  it('يتطلب جلسة لكل المسارات المحمية ويحمي من CSRF', async () => {
    await adminClient();
    const anon = new Client();
    expect((await anon.get('/api/units')).status).toBe(401);
    expect((await anon.get('/api/auth/me')).status).toBe(401);
    // بدون الترويسة المخصصة
    const r = await SELF_fetch('/api/auth/login', { username: 'admin', password: ADMIN.password }, {});
    expect(r.status).toBe(403);
    // من أصل مختلف
    const r2 = await SELF_fetch('/api/auth/login', { username: 'admin', password: ADMIN.password }, { 'X-Requested-With': 'waqf', Origin: 'https://evil.example' });
    expect(r2.status).toBe(403);
  });

  it('يسجل الدخول ويعيد الصلاحيات ويخزن تجزئة الرمز فقط', async () => {
    const c = await adminClient();
    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.data.user.username).toBe('admin');
    expect(me.data.permissions).toContain('units.create');
    const token = c.cookie.split('=')[1];
    const row = await (env as any).DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE id = ?').bind(token).first();
    expect(row.n).toBe(0); // الرمز الخام غير مخزن
    const pw = await (env as any).DB.prepare("SELECT password_hash FROM users WHERE username = 'admin'").first();
    expect(pw.password_hash.startsWith('pbkdf2$100000$')).toBe(true);
  });

  it('يرفض كلمة المرور الخاطئة ويقفل الحساب بعد 5 محاولات', async () => {
    const admin = await adminClient();
    await userClient(admin, 'locktest', 'role_viewer');
    const c = new Client();
    for (let i = 0; i < 5; i++) expect((await c.post('/api/auth/login', { username: 'locktest', password: 'wrong-password1' })).status).toBe(401);
    const locked = await c.post('/api/auth/login', { username: 'locktest', password: 'ChangedPass456' });
    expect(locked.status).toBe(423);
  });

  it('تسجيل الخروج يلغي الجلسة على الخادم', async () => {
    const c = await adminClient();
    const cookie = c.cookie;
    await c.post('/api/auth/logout');
    const replay = new Client();
    replay.cookie = cookie;
    expect((await replay.get('/api/auth/me')).status).toBe(401);
  });

  it('يجبر المستخدم الجديد على تغيير كلمة المرور قبل استخدام النظام', async () => {
    const admin = await adminClient();
    await admin.post('/api/users', { username: 'fresh', full_name: 'جديد', role_id: 'role_viewer', password: 'InitialPass123' });
    const c = await new Client().login('fresh', 'InitialPass123');
    const blocked = await c.get('/api/units');
    expect(blocked.status).toBe(403);
    expect(blocked.data.code).toBe('password_change_required');
    await c.post('/api/auth/change-password', { currentPassword: 'InitialPass123', newPassword: 'NewPassword789' });
    expect((await c.get('/api/units')).status).toBe(200);
  });
});

import { SELF } from 'cloudflare:test';
async function SELF_fetch(path: string, body: unknown, headers: Record<string, string>) {
  return SELF.fetch('https://waqf.test' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
