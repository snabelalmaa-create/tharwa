import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { fmtDateTime } from '../format';
import { Button, Card, ErrorBox, Field, Loading, Modal, PageHeader, useToast } from '../components/ui';
import { UserOverrideMatrix, type Override } from '../components/PermissionMatrix';
import { Icon } from '../components/Icon';

function UserModal({ userId, roles, onClose, onSaved }: { userId?: string; roles: any[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const detail = useFetch<{ user: any; overrides: Override[] }>(userId ? `/users/${userId}` : null);
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  useEffect(() => {
    if (f || (userId && !detail.data)) return;
    const u = detail.data?.user;
    setF({ username: u?.username ?? '', full_name: u?.full_name ?? '', email: u?.email ?? '', phone: u?.phone ?? '', role_id: u?.role_id ?? roles.find((r) => r.code === 'viewer')?.id ?? roles[0]?.id, is_active: u ? !!u.is_active : true, password: '', overrides: detail.data?.overrides ?? [], version: u?.version });
  }, [f, userId, detail.data, roles]);
  if (!f) return <Modal title="جارٍ التحميل" onClose={onClose}>{detail.error ? <ErrorBox error={detail.error} /> : <Loading />}</Modal>;
  const role = roles.find((r) => r.id === f.role_id);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal wide title={userId ? `تعديل المستخدم ${f.username}` : 'مستخدم جديد'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="user-form" loading={busy}>حفظ</Button></>}>
      <form id="user-form" onSubmit={async (e) => {
        e.preventDefault(); setErr(null); setFe({}); setBusy(true);
        try {
          if (userId) await api.put(`/users/${userId}`, { full_name: f.full_name, email: f.email, phone: f.phone, role_id: f.role_id, is_active: f.is_active, overrides: f.overrides, version: f.version });
          else await api.post('/users', { username: f.username, full_name: f.full_name, email: f.email, phone: f.phone, role_id: f.role_id, password: f.password, overrides: f.overrides });
          toast('تم حفظ المستخدم');
          onSaved();
        } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
        finally { setBusy(false); }
      }}>
        <ErrorBox error={err} />
        <div className="form-grid">
          <Field label="اسم المستخدم" error={fe.username}><input className="ltr" value={f.username} onChange={set('username')} disabled={!!userId} required /></Field>
          <Field label="الاسم الكامل" error={fe.full_name}><input value={f.full_name} onChange={set('full_name')} required /></Field>
          <Field label="الدور" error={fe.role_id}>
            <select value={f.role_id} onChange={set('role_id')}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
          </Field>
          <Field label="البريد الإلكتروني" error={fe.email}><input type="email" className="ltr" value={f.email} onChange={set('email')} /></Field>
          <Field label="رقم الجوال" error={fe.phone}><input className="ltr" value={f.phone} onChange={set('phone')} /></Field>
          {!userId ? (
            <Field label="كلمة المرور المؤقتة" error={fe.password} hint="سيُطلب من المستخدم تغييرها عند أول دخول"><input type="text" className="ltr" autoComplete="new-password" value={f.password} onChange={set('password')} required /></Field>
          ) : (
            <Field label="الحالة"><label className="check"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />حساب فعّال</label></Field>
          )}
          <div className="form-section">تخصيص الصلاحيات لهذا المستخدم (اختياري)</div>
        </div>
        <p className="muted small" style={{ margin: '.4rem 0 .6rem' }}>«✓» متاحة من الدور، «–» غير متاحة. استخدم «منح» لإضافة صلاحية أو «منع» لسحبها من هذا المستخدم فقط.</p>
        <UserOverrideMatrix rolePerms={role?.permissions ?? []} value={f.overrides} onChange={(o) => setF({ ...f, overrides: o })} />
      </form>
    </Modal>
  );
}

function ResetPasswordModal({ user, onClose }: { user: any; onClose: () => void }) {
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`إعادة تعيين كلمة مرور ${user.username}`} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="pw-form" loading={busy}>حفظ</Button></>}>
      <form id="pw-form" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await api.post(`/users/${user.id}/reset-password`, { password: pw }); toast('تم تعيين كلمة مرور مؤقتة'); onClose(); }
        catch (e) { setErr(e); } finally { setBusy(false); }
      }}>
        <ErrorBox error={err} />
        <Field label="كلمة المرور المؤقتة" hint="ستُنهى جلسات المستخدم الحالية وسيُطلب منه تغييرها عند الدخول"><input className="ltr" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus /></Field>
      </form>
    </Modal>
  );
}

export function UsersPage() {
  const { can } = useApp();
  const users = useFetch<{ users: any[] }>('/users');
  const roles = useFetch<{ roles: any[] }>('/roles');
  const [modal, setModal] = useState<null | { id?: string }>(null);
  const [reset, setReset] = useState<any>(null);
  if (users.loading && !users.data) return <Loading />;
  return (
    <>
      <PageHeader title="المستخدمون" subtitle="إدارة حسابات الدخول وأدوارهم" actions={can('users.create') && <Button variant="primary" icon="plus" onClick={() => setModal({})}>مستخدم جديد</Button>} />
      <ErrorBox error={users.error} />
      <Card pad={false}>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>الدور</th><th>الحالة</th><th>آخر دخول</th><th /></tr></thead>
            <tbody>
              {(users.data?.users ?? []).map((u) => (
                <tr key={u.id}>
                  <td><b>{u.full_name}</b>{u.must_change_password ? <div className="small muted">بانتظار تغيير كلمة المرور</div> : null}</td>
                  <td className="num">{u.username}</td>
                  <td><span className="badge c-primary">{u.role_name}</span></td>
                  <td>{u.is_active ? <span className="badge c-green">فعّال</span> : <span className="badge c-slate">موقوف</span>}</td>
                  <td className="num">{fmtDateTime(u.last_login_at)}</td>
                  <td style={{ textAlign: 'end', whiteSpace: 'nowrap' }}>
                    {can('users.update') && <button className="icon-btn" title="تعديل" onClick={() => setModal({ id: u.id })}><Icon name="edit" size={16} /></button>}
                    {can('users.update') && <button className="icon-btn" title="إعادة تعيين كلمة المرور" onClick={() => setReset(u)}><Icon name="key" size={16} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {modal && roles.data && <UserModal userId={modal.id} roles={roles.data.roles} onClose={() => setModal(null)} onSaved={() => { setModal(null); users.reload(); }} />}
      {reset && <ResetPasswordModal user={reset} onClose={() => setReset(null)} />}
    </>
  );
}
