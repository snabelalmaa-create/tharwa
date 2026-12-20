import { SELF } from 'cloudflare:test';

export const ADMIN = { username: 'admin', fullName: 'مدير النظام', password: 'StrongPass123' };

export class Client {
  cookie = '';
  constructor(public origin = 'https://waqf.test') {}

  async req(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { 'X-Requested-With': 'waqf', Origin: this.origin, ...extraHeaders };
    if (this.cookie) headers.Cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await SELF.fetch(this.origin + path, { method, headers, body: payload });
    const set = res.headers.get('Set-Cookie');
    if (set) {
      const m = /(__Host-waqf_(?:session|tenant))=([^;]*)/.exec(set);
      if (m) this.cookie = m[2] ? `${m[1]}=${m[2]}` : '';
    }
    const ct = res.headers.get('Content-Type') ?? '';
    const data: any = ct.includes('application/json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, data, headers: res.headers };
  }
  get(p: string) { return this.req('GET', p); }
  post(p: string, b?: unknown) { return this.req('POST', p, b ?? {}); }
  put(p: string, b: unknown) { return this.req('PUT', p, b); }
  del(p: string) { return this.req('DELETE', p); }

  async login(username: string, password: string) {
    const r = await this.post('/api/auth/login', { username, password });
    if (r.status !== 200) throw new Error('login failed: ' + JSON.stringify(r.data));
    return this;
  }
}

export async function adminClient(): Promise<Client> {
  const c = new Client();
  const st = await c.get('/api/auth/status');
  if (st.data.needsSetup) {
    const r = await c.post('/api/auth/setup', { setupToken: 'test-setup-token', ...ADMIN });
    if (r.status !== 201) throw new Error('setup failed: ' + JSON.stringify(r.data));
  }
  return c.login(ADMIN.username, ADMIN.password);
}

/** ينشئ مستخدماً بدور معين ويسجل دخوله ويغير كلمة المرور الأولية. */
export async function userClient(admin: Client, username: string, role_id: string, overrides: { permission: string; effect: 'grant' | 'deny' }[] = []) {
  const r = await admin.post('/api/users', { username, full_name: 'مستخدم ' + username, role_id, password: 'InitialPass123', overrides });
  if (r.status !== 201) throw new Error('create user failed: ' + JSON.stringify(r.data));
  const c = new Client();
  await c.login(username, 'InitialPass123');
  const ch = await c.post('/api/auth/change-password', { currentPassword: 'InitialPass123', newPassword: 'ChangedPass456' });
  if (ch.status !== 200) throw new Error('change pw failed: ' + JSON.stringify(ch.data));
  return { client: c, id: r.data.id as string };
}

export const PNG_1PX = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (ch) => ch.charCodeAt(0),
);
