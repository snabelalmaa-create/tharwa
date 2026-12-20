import { useState } from 'react';
import { api, ApiError } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { Button, Card, Confirm, ErrorBox, Field, Loading, Modal, PageHeader, useToast } from '../components/ui';
import { RolePermissionMatrix } from '../components/PermissionMatrix';

function RoleModal({ role, onClose, onSaved }: { role?: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ code: role?.code ?? '', name: role?.name ?? '', description: role?.description ?? '', permissions: role?.permissions ?? [] as string[] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  return (
    <Modal wide title={role ? `صلاحيات: ${role.name}` : 'دور جديد'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="role-form" loading={busy}>حفظ</Button></>}>
      <form id="role-form" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null); setFe({});
        try {
          if (role) await api.put(`/roles/${role.id}`, { name: f.name, description: f.description, permissions: f.permissions });
          else await api.post('/roles', f);
          toast('تم حفظ الدور'); onSaved();
        } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
        finally { setBusy(false); }
      }}>
        <ErrorBox error={err} />
        <div className="form-grid" style={{ marginBottom: '1rem' }}>
          <Field label="اسم الدور" error={fe.name}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          {!role && <Field label="الرمز (إنجليزي)" error={fe.code}><input className="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></Field>}
          <Field label="الوصف" span={role ? 2 : 1} error={fe.description}><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        </div>
        <RolePermissionMatrix value={f.permissions} onChange={(p) => setF({ ...f, permissions: p })} />
      </form>
    </Modal>
  );
}

export function RolesPage() {
  const { can } = useApp();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<{ roles: any[] }>('/roles');
  const [modal, setModal] = useState<null | { role?: any }>(null);
  const [del, setDel] = useState<any>(null);
  if (loading && !data) return <Loading />;
  return (
    <>
      <PageHeader title="الأدوار والصلاحيات" subtitle="حدد ما يستطيع كل دور عرضه وتنفيذه. يمكن أيضاً تخصيص صلاحيات مستخدم بعينه من صفحة المستخدمين." actions={can('users.create') && <Button variant="primary" icon="plus" onClick={() => setModal({})}>دور جديد</Button>} />
      <ErrorBox error={error} />
      <div className="grid grid-3">
        {(data?.roles ?? []).map((r) => (
          <Card key={r.id} title={r.name} actions={<span className="badge c-gray">{r.users_count} مستخدم</span>}>
            <p className="muted small" style={{ minHeight: '2.4em' }}>{r.description}</p>
            <p className="small"><b className="num">{r.permissions.includes('*') ? 'جميع الصلاحيات' : `${r.permissions.length} صلاحية`}</b></p>
            <div className="row" style={{ marginTop: '.6rem' }}>
              {r.code !== 'admin' && can('users.update') && <Button icon="edit" onClick={() => setModal({ role: r })}>تعديل الصلاحيات</Button>}
              {!r.is_system && can('users.delete') && <Button variant="ghost" icon="trash" onClick={() => setDel(r)}>حذف</Button>}
            </div>
          </Card>
        ))}
      </div>
      {modal && <RoleModal role={modal.role} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {del && <Confirm title="حذف الدور" danger confirmLabel="حذف" message={`حذف الدور «${del.name}»؟`} onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/roles/${del.id}`); toast('تم حذف الدور'); reload(); }} />}
    </>
  );
}
