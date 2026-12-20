import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { downloadCsv, fmtDateTime, formatSAR, halalasToInput } from '../format';
import { CONTRACT_TYPES, ID_TYPES, PAYMENT_METHODS, TENANT_TYPES, contractStateOf, type PaymentMethod } from '../../../shared/domain';
import { Button, Card, Confirm, ContractStateBadge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Segmented, Stat, useToast } from '../components/ui';
import { Attachments } from '../components/Attachments';
import { todayRiyadh } from '../../../shared/dates';
import { Icon } from '../components/Icon';

const EMPTY = { tenant_type: 'individual', name: '', id_type: 'national_id', id_number: '', nationality: '', mobile: '', email: '', address: '', company_name: '', cr_number: '', vat_number: '', contact_person: '', contact_mobile: '', notes: '' };

export function TenantForm({ tenant, onClose, onSaved }: { tenant?: any; onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries(Object.keys(EMPTY).map((k) => [k, tenant?.[k] ?? (EMPTY as any)[k]])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const company = f.tenant_type === 'company';
  return (
    <Modal wide title={tenant ? `تعديل بيانات ${tenant.name}` : 'مستأجر جديد'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="tenant-form" loading={busy}>حفظ</Button></>}>
      <form id="tenant-form" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null); setFe({});
        try {
          const body = { ...f, id_type: f.id_number ? f.id_type : null };
          if (tenant) { await api.put(`/tenants/${tenant.id}`, { ...body, version: tenant.version }); toast('تم حفظ البيانات'); onSaved(tenant.id); }
          else { const r = await api.post('/tenants', body); toast('تمت إضافة المستأجر'); onSaved(r.id); }
        } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
        finally { setBusy(false); }
      }}>
        <ErrorBox error={err} />
        <div style={{ marginBottom: '1rem' }}>
          <Segmented value={f.tenant_type} onChange={(v) => setF({ ...f, tenant_type: v })} options={[{ value: 'individual', label: 'فرد' }, { value: 'company', label: 'منشأة / شركة' }]} />
        </div>
        <div className="form-grid">
          {company && (
            <>
              <Field label="اسم المنشأة / الشركة" span={2} error={fe.company_name}><input value={f.company_name} onChange={set('company_name')} required /></Field>
              <Field label="رقم السجل التجاري" error={fe.cr_number}><input className="ltr" value={f.cr_number} onChange={set('cr_number')} maxLength={10} /></Field>
              <Field label="الرقم الضريبي" error={fe.vat_number}><input className="ltr" value={f.vat_number} onChange={set('vat_number')} maxLength={15} /></Field>
            </>
          )}
          <Field label={company ? 'اسم المسؤول / المفوض' : 'الاسم الكامل'} span={company ? 2 : 2} error={fe.name}><input value={f.name} onChange={set('name')} required /></Field>
          <Field label="رقم الجوال" error={fe.mobile}><input className="ltr" inputMode="tel" value={f.mobile} onChange={set('mobile')} placeholder="05xxxxxxxx" /></Field>
          <Field label="نوع الهوية" error={fe.id_type}>
            <select value={f.id_type} onChange={set('id_type')}>{Object.entries(ID_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </Field>
          <Field label="رقم الهوية / الإقامة" error={fe.id_number}><input className="ltr" value={f.id_number} onChange={set('id_number')} /></Field>
          <Field label="الجنسية" error={fe.nationality}><input value={f.nationality} onChange={set('nationality')} /></Field>
          <Field label="البريد الإلكتروني" error={fe.email}><input type="email" className="ltr" value={f.email} onChange={set('email')} /></Field>
          {company && <Field label="جوال المسؤول (بديل)" error={fe.contact_mobile}><input className="ltr" value={f.contact_mobile} onChange={set('contact_mobile')} /></Field>}
          <Field label="العنوان" span={company ? 1 : 2} error={fe.address}><input value={f.address} onChange={set('address')} /></Field>
          <Field label="ملاحظات" span={3} error={fe.notes}><textarea value={f.notes} onChange={set('notes')} /></Field>
        </div>
      </form>
    </Modal>
  );
}

export function TenantsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [filter, setFilter] = useState<'all' | 'active' | 'overdue'>('all');
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useFetch<{ tenants: any[] }>(`/tenants${qs({ q, archived: archived ? 1 : undefined })}`);
  const list = useMemo(() => (data?.tenants ?? []).filter((t) => filter === 'all' || (filter === 'active' ? t.active_contracts > 0 : t.overdue_halalas > 0)), [data, filter]);
  return (
    <>
      <PageHeader title="المستأجرون" subtitle={`${list.length} مستأجر`} actions={<>
        {can('tenants.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('tenants.csv', ['الاسم', 'النوع', 'المنشأة', 'الجوال', 'الهوية', 'السجل التجاري', 'الوحدات', 'المستحق (ر.س)', 'المتأخر (ر.س)'],
          list.map((t) => [t.name, TENANT_TYPES[t.tenant_type as keyof typeof TENANT_TYPES], t.company_name, t.mobile, t.id_number, t.cr_number, t.units, halalasToInput(t.due_halalas), halalasToInput(t.overdue_halalas)]))}>تصدير Excel</Button>}
        {can('tenants.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>مستأجر جديد</Button>}
      </>} />
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث بالاسم أو الجوال أو الهوية أو السجل…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 260 }} />
          <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'الكل' }, { value: 'active', label: 'لديهم عقد سارٍ' }, { value: 'overdue', label: 'متأخرون' }]} />
          {can('tenants.delete') && <label className="check small"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />المؤرشفون</label>}
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="users" title="لا يوجد مستأجرون" /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>المستأجر</th><th>الجوال</th><th>الهوية / السجل</th><th>الوحدات</th><th>المستحق</th><th>المتأخر</th></tr></thead>
              <tbody>
                {list.map((t) => (
                  <tr key={t.id} className="clickable" onClick={() => nav('/tenants/' + t.id)}>
                    <td><b>{t.tenant_type === 'company' ? t.company_name : t.name}</b>{t.tenant_type === 'company' && <div className="small muted">{t.name}</div>}</td>
                    <td className="num">{t.mobile ?? '—'}</td>
                    <td className="num">{t.cr_number ?? t.id_number ?? '—'}</td>
                    <td className="num">{t.units ?? '—'}</td>
                    <td className="num">{t.due_halalas ? formatSAR(t.due_halalas) : '—'}</td>
                    <td className="num" style={{ color: t.overdue_halalas ? 'var(--red)' : undefined, fontWeight: t.overdue_halalas ? 700 : undefined }}>{t.overdue_halalas ? formatSAR(t.overdue_halalas) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {adding && <TenantForm onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); reload(); nav('/tenants/' + id); }} />}
    </>
  );
}

export function TenantDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/tenants/${id}`);
  const [tab, setTab] = useState<'contracts' | 'receipts' | 'notes' | 'files'>('contracts');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<null | 'archive' | 'restore' | 'delete'>(null);
  const [note, setNote] = useState({ kind: 'note', body: '' });
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const t = data.tenant;
  const today = todayRiyadh();
  const tt = data.totals;
  return (
    <>
      <PageHeader
        back={<Link to="/tenants" className="back-link"><Icon name="back" size={14} />المستأجرون</Link>}
        title={<span className="row">{t.tenant_type === 'company' ? t.company_name : t.name}{t.is_archived ? <span className="badge c-slate">مؤرشف</span> : null}</span>}
        subtitle={`${TENANT_TYPES[t.tenant_type as keyof typeof TENANT_TYPES]}${t.mobile ? ' · ' + t.mobile : ''}`}
        actions={<>
          {can('contracts.create') && !t.is_archived && <Link className="btn btn-primary" to={`/contracts/new?tenant=${t.id}`}><Icon name="plus" size={16} />عقد جديد</Link>}
          {can('tenants.update') && <Button icon="edit" onClick={() => setEditing(true)}>تعديل</Button>}
          {can('tenants.delete') && (t.is_archived ? <Button icon="restore" onClick={() => setConfirm('restore')}>استعادة</Button> : <Button icon="archive" onClick={() => setConfirm('archive')}>أرشفة</Button>)}
          {can('tenants.delete') && !data.contracts.length && !data.receipts.length && <Button variant="ghost" icon="trash" onClick={() => setConfirm('delete')}>حذف</Button>}
        </>}
      />
      <div className="stats">
        <Stat label="إجمالي قيمة العقود" value={<span className="num">{formatSAR(tt.total_halalas, false)}</span>} hint="ر.س · الاستحقاقات القائمة" icon="file" />
        <Stat label="إجمالي المدفوع" value={<span className="num">{formatSAR(tt.paid_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
        <Stat label="المتبقي" value={<span className="num">{formatSAR(tt.remaining_halalas, false)}</span>} hint="ر.س · يشمل غير المستحق بعد" icon="wallet" />
        <Stat label="المستحق غير المدفوع" value={<span className="num">{formatSAR(tt.due_halalas, false)}</span>} hint="ر.س · حتى اليوم" icon="calendar" tone="blue" />
        <Stat label="المتأخرات" value={<span className="num" style={{ color: tt.overdue_halalas ? 'var(--red)' : undefined }}>{formatSAR(tt.overdue_halalas, false)}</span>} hint="ر.س · بعد فترة السماح" icon="alert" tone="gray" />
      </div>
      <Card title="بيانات المستأجر">
        <dl className="details">
          <div><dt>الاسم</dt><dd>{t.name}</dd></div>
          {t.tenant_type === 'company' && <><div><dt>المنشأة</dt><dd>{t.company_name}</dd></div><div><dt>السجل التجاري</dt><dd className="num">{t.cr_number ?? '—'}</dd></div><div><dt>الرقم الضريبي</dt><dd className="num">{t.vat_number ?? '—'}</dd></div></>}
          <div><dt>{t.id_type ? ID_TYPES[t.id_type as keyof typeof ID_TYPES] : 'الهوية'}</dt><dd className="num">{t.id_number ?? '—'}</dd></div>
          <div><dt>الجنسية</dt><dd>{t.nationality ?? '—'}</dd></div>
          <div><dt>الجوال</dt><dd className="num">{t.mobile ? <a href={`tel:${t.mobile}`}>{t.mobile}</a> : '—'}</dd></div>
          <div><dt>البريد</dt><dd className="num">{t.email ?? '—'}</dd></div>
          <div><dt>العنوان</dt><dd>{t.address ?? '—'}</dd></div>
        </dl>
        {t.notes && <p style={{ marginTop: '.8rem', whiteSpace: 'pre-wrap' }} className="muted">{t.notes}</p>}
      </Card>
      <TenantPortalCard tenantId={t.id} archived={!!t.is_archived} mobile={t.mobile} />
      <div className="tabs" style={{ marginTop: '1rem' }}>
        <button className={tab === 'contracts' ? 'active' : ''} onClick={() => setTab('contracts')}>العقود والوحدات ({data.contracts.length})</button>
        {can('collections.view') && <button className={tab === 'receipts' ? 'active' : ''} onClick={() => setTab('receipts')}>سجل التحصيل ({data.receipts.length})</button>}
        <button className={tab === 'notes' ? 'active' : ''} onClick={() => setTab('notes')}>الملاحظات والمخالفات ({data.notes.length})</button>
        <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>المرفقات ({data.files.length})</button>
      </div>
      {tab === 'contracts' && (
        <Card pad={false}>
          {!data.contracts.length ? <Empty icon="file" title="لا توجد عقود" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>رقم العقد</th><th>الوحدة</th><th>النوع</th><th>المدة</th><th>الإيجار السنوي</th><th>المدفوع / القيمة</th><th>الحالة</th></tr></thead>
              <tbody>{data.contracts.map((k: any) => (
                <tr key={k.id} className="clickable" onClick={() => nav('/contracts/' + k.id)}>
                  <td className="num"><b>{k.contract_number}</b></td><td className="num">{k.unit_number}</td><td>{CONTRACT_TYPES[k.contract_type as keyof typeof CONTRACT_TYPES]}</td>
                  <td className="num">{k.start_date} → {k.end_date}</td><td className="num">{formatSAR(k.annual_rent_halalas)}</td>
                  <td className="num">{formatSAR(k.paid_halalas, false)} / {formatSAR(k.total_halalas, false)}</td>
                  <td><ContractStateBadge state={contractStateOf(k, today)} /></td>
                </tr>))}</tbody>
            </table></div>
          )}
        </Card>
      )}
      {tab === 'receipts' && (
        <Card pad={false}>
          {!data.receipts.length ? <Empty icon="receipt" title="لا توجد سندات" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>رقم السند</th><th>التاريخ</th><th>العقد</th><th>الوحدة</th><th>الطريقة</th><th>المبلغ</th></tr></thead>
              <tbody>{data.receipts.map((r: any) => (
                <tr key={r.id} className="clickable" onClick={() => nav('/receipts/' + r.id)} style={{ opacity: r.voided_at ? 0.55 : 1 }}>
                  <td className="num"><b>{r.receipt_number}</b>{r.voided_at && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>ملغي</span>}</td>
                  <td className="num">{r.paid_on}</td><td className="num">{r.contract_number}</td><td className="num">{r.unit_number}</td>
                  <td>{PAYMENT_METHODS[r.method as PaymentMethod]}</td><td className="num">{r.voided_at ? <s>{formatSAR(r.amount_halalas)}</s> : formatSAR(r.amount_halalas)}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </Card>
      )}
      {tab === 'notes' && (
        <Card>
          {can('tenants.update') && (
            <form className="row" style={{ alignItems: 'flex-end', marginBottom: '1rem' }} onSubmit={async (e) => {
              e.preventDefault();
              try { await api.post(`/tenants/${t.id}/notes`, note); setNote({ kind: 'note', body: '' }); toast('تم الحفظ'); reload(); } catch (er: any) { toast(er.message, 'error'); }
            }}>
              <select className="input" style={{ width: 'auto' }} value={note.kind} onChange={(e) => setNote({ ...note, kind: e.target.value })}><option value="note">ملاحظة</option><option value="violation">مخالفة</option></select>
              <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder="اكتب الملاحظة أو وصف المخالفة…" value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} required />
              <Button type="submit" variant="primary">إضافة</Button>
            </form>
          )}
          {!data.notes.length ? <Empty title="لا توجد ملاحظات" /> : data.notes.map((n: any) => (
            <div key={n.id} style={{ padding: '.6rem 0', borderBottom: '1px solid var(--border)' }}>
              <div className="row small muted"><span className={`badge ${n.kind === 'violation' ? 'c-red' : 'c-gray'}`}>{n.kind === 'violation' ? 'مخالفة' : 'ملاحظة'}</span><span className="num">{fmtDateTime(n.created_at)}</span> · {n.created_by_name}</div>
              <p style={{ whiteSpace: 'pre-wrap', marginTop: '.3rem' }}>{n.body}</p>
            </div>
          ))}
        </Card>
      )}
      {tab === 'files' && <Attachments entity="tenant" entityId={t.id} files={data.files} canUpload={can('files.create') && can('tenants.update')} onChange={reload} />}

      {editing && <TenantForm tenant={t} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      {confirm === 'archive' && <Confirm title="أرشفة المستأجر" message="سيختفي من القوائم مع الاحتفاظ بكامل سجله." confirmLabel="أرشفة" onClose={() => setConfirm(null)} onConfirm={async () => { await api.post(`/tenants/${t.id}/archive`); toast('تمت الأرشفة'); reload(); }} />}
      {confirm === 'restore' && <Confirm title="استعادة المستأجر" message="سيعود للظهور في القوائم." onClose={() => setConfirm(null)} onConfirm={async () => { await api.post(`/tenants/${t.id}/restore`); reload(); }} />}
      {confirm === 'delete' && <Confirm danger title="حذف المستأجر" message="الحذف نهائي ومتاح فقط لعدم وجود أي عقود أو عمليات مالية." confirmLabel="حذف" onClose={() => setConfirm(null)} onConfirm={async () => { await api.del(`/tenants/${t.id}`); toast('تم الحذف'); nav('/tenants'); }} />}
    </>
  );
}

/** حساب بوابة المستأجر: إنشاء بكلمة مرور مؤقتة تظهر مرة واحدة، وإعادة تعيين، وإيقاف/تفعيل. */
function TenantPortalCard({ tenantId, archived, mobile }: { tenantId: string; archived: boolean; mobile?: string | null }) {
  const { can } = useApp();
  const toast = useToast();
  const { data, reload } = useFetch<{ account: null | { username: string; is_active: boolean; must_change_password: boolean; last_login_at: string | null; created_at: string; locked: boolean } }>(`/tenants/${tenantId}/portal`);
  const [creating, setCreating] = useState(false);
  const [username, setUsername] = useState(mobile ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [secret, setSecret] = useState<null | { username: string; temp_password: string }>(null);
  const [confirm, setConfirm] = useState<null | 'reset' | 'disable'>(null);
  const editable = can('tenants.update');
  if (!data) return null;
  const a = data.account;
  const portalUrl = `${location.origin}/portal`;
  return (
    <Card title={<span className="row"><Icon name="key" size={16} />بوابة المستأجر</span>} className="portal-card"
      actions={editable && (a ? <>
        <Button icon="restore" onClick={() => setConfirm('reset')}>كلمة مرور مؤقتة جديدة</Button>
        {a.is_active ? <Button variant="ghost" onClick={() => setConfirm('disable')}>إيقاف الحساب</Button>
          : <Button onClick={async () => { try { await api.post(`/tenants/${tenantId}/portal/status`, { active: true }); toast('تم تفعيل الحساب'); reload(); } catch (e: any) { toast(e.message, 'error'); } }}>تفعيل الحساب</Button>}
      </> : !archived && <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>إنشاء حساب دخول</Button>)}>
      {!a ? <p className="muted small">لا يوجد حساب للبوابة. بعد إنشائه يستطيع المستأجر عرض عقوده ودفعاته وسنداته ورفع طلبات الصيانة من <span className="num ltr">{portalUrl}</span>.</p> : (
        <dl className="details">
          <div><dt>اسم المستخدم</dt><dd className="num ltr">{a.username}</dd></div>
          <div><dt>الحالة</dt><dd>{!a.is_active ? <span className="badge c-slate">موقوف</span> : a.locked ? <span className="badge c-red">مقفل مؤقتاً</span> : a.must_change_password ? <span className="badge c-yellow">بانتظار تغيير كلمة المرور المؤقتة</span> : <span className="badge c-green">مفعل</span>}</dd></div>
          <div><dt>آخر دخول</dt><dd className="num">{a.last_login_at ? fmtDateTime(a.last_login_at) : '—'}</dd></div>
          <div><dt>رابط البوابة</dt><dd className="num ltr">{portalUrl}</dd></div>
        </dl>
      )}
      {creating && (
        <Modal title="إنشاء حساب بوابة المستأجر" onClose={() => setCreating(false)} footer={<>
          <Button variant="primary" loading={busy} onClick={async () => {
            setBusy(true); setErr(null);
            try { const r = await api.post(`/tenants/${tenantId}/portal`, { username: username.trim() }); setSecret(r); setCreating(false); reload(); }
            catch (e) { setErr(e); } finally { setBusy(false); }
          }}>إنشاء</Button>
          <Button onClick={() => setCreating(false)}>إلغاء</Button>
        </>}>
          <ErrorBox error={err} />
          <Field label="اسم المستخدم" hint="حروف إنجليزية وأرقام، ويمكن استخدام رقم الجوال"><input className="input ltr" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus /></Field>
          <p className="small muted">ستُنشأ كلمة مرور مؤقتة تظهر مرة واحدة فقط، ويُلزم المستأجر بتغييرها عند أول دخول.</p>
        </Modal>
      )}
      {secret && (
        <Modal title="بيانات الدخول المؤقتة" onClose={() => setSecret(null)} footer={<Button variant="primary" onClick={() => setSecret(null)}>تم التسليم</Button>}>
          <div className="alert alert-info">سلّم هذه البيانات للمستأجر الآن. لن تظهر كلمة المرور مرة أخرى ولا تُحفظ في النظام إلا مشفرة.</div>
          <dl className="details">
            <div><dt>الرابط</dt><dd className="num ltr">{portalUrl}</dd></div>
            <div><dt>اسم المستخدم</dt><dd className="num ltr">{secret.username}</dd></div>
            <div><dt>كلمة المرور المؤقتة</dt><dd className="num ltr secret-text">{secret.temp_password}</dd></div>
          </dl>
          <Button icon="file" onClick={() => navigator.clipboard?.writeText(`${portalUrl}\n${secret.username}\n${secret.temp_password}`).then(() => toast('تم النسخ'), () => toast('تعذر النسخ', 'error'))}>نسخ</Button>
        </Modal>
      )}
      {confirm === 'reset' && <Confirm title="كلمة مرور مؤقتة جديدة" message="ستُلغى كلمة المرور الحالية وتُنهى جلسات المستأجر المفتوحة." onClose={() => setConfirm(null)}
        onConfirm={async () => { const r = await api.post(`/tenants/${tenantId}/portal/reset`); setSecret(r); reload(); }} />}
      {confirm === 'disable' && <Confirm danger title="إيقاف حساب البوابة" message="لن يتمكن المستأجر من الدخول، وتُنهى جلساته المفتوحة. يمكن إعادة التفعيل لاحقاً." confirmLabel="إيقاف" onClose={() => setConfirm(null)}
        onConfirm={async () => { await api.post(`/tenants/${tenantId}/portal/status`, { active: false }); toast('تم إيقاف الحساب'); reload(); }} />}
    </Card>
  );
}
