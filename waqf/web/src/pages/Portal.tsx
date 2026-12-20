// بوابة المستأجر: تطبيق مستقل بجلسة مستقلة (__Host-waqf_tenant) – يعرض بيانات المستأجر نفسه فقط من الخادم.
import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { fmtDateTime, formatSAR } from '../format';
import { MAINT_CATEGORIES, MAINT_PRIORITIES, MAINT_STATUSES, PAYMENT_METHODS, UNIT_TYPES, type PaymentMethod, type UnitType } from '../../../shared/domain';
import { BrandLogo, useTheme } from '../components/Layout';
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Stat, useToast } from '../components/ui';
import { Icon } from '../components/Icon';

interface PortalMe { tenant: { name: string; username: string; must_change_password: boolean }; waqf_name: string | null }

const CHARGE_STATE: Record<string, { label: string; cls: string }> = {
  overdue: { label: 'متأخر', cls: 'c-red' }, due: { label: 'مستحق', cls: 'c-yellow' }, partial: { label: 'مدفوع جزئياً', cls: 'c-blue' },
  upcoming: { label: 'قادم', cls: 'c-gray' }, paid: { label: 'مسدد', cls: 'c-green' },
};
const MAINT_CLS: Record<string, string> = { open: 'c-blue', in_progress: 'c-yellow', on_hold: 'c-gray', completed: 'c-green', cancelled: 'c-slate' };

function Shell({ children, subtitle }: { children: React.ReactNode; subtitle: string }) {
  const { branding } = useApp();
  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <BrandLogo size={64} />
          <h1>{branding?.waqf_name ?? 'وقف الراجحي'}</h1>
          <p className="muted small">{subtitle}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

function PortalLogin({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ username: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Shell subtitle="بوابة المستأجرين – تسجيل الدخول">
      <ErrorBox error={err} />
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await api.post('/portal/login', f); onDone(); } catch (e) { setErr(e); } finally { setBusy(false); }
      }}>
        <Field label="اسم المستخدم"><input className="ltr" autoComplete="username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} required autoFocus /></Field>
        <Field label="كلمة المرور"><input type="password" className="ltr" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></Field>
        <Button type="submit" variant="primary" loading={busy}>دخول</Button>
        <p className="small muted" style={{ textAlign: 'center' }}>بيانات الدخول تُسلَّم من إدارة الوقف. لنسيان كلمة المرور تواصل مع الإدارة.</p>
      </form>
    </Shell>
  );
}

function ChangePassword({ forced, onDone }: { forced?: boolean; onDone: () => void }) {
  const [f, setF] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const form = (
    <form onSubmit={async (e) => {
      e.preventDefault(); setErr(null); setFe({});
      if (f.newPassword !== f.confirm) return setFe({ confirm: 'كلمتا المرور غير متطابقتين' });
      setBusy(true);
      try { await api.post('/portal/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword }); onDone(); }
      catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); } finally { setBusy(false); }
    }}>
      <ErrorBox error={err} />
      <Field label={forced ? 'كلمة المرور المؤقتة' : 'كلمة المرور الحالية'} error={fe.currentPassword}><input type="password" className="ltr" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} required /></Field>
      <Field label="كلمة المرور الجديدة" hint="10 أحرف على الأقل وتحتوي حروفاً وأرقاماً" error={fe.newPassword}><input type="password" className="ltr" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} required /></Field>
      <Field label="تأكيد كلمة المرور" error={fe.confirm}><input type="password" className="ltr" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} required /></Field>
      <Button type="submit" variant="primary" loading={busy}>حفظ كلمة المرور</Button>
    </form>
  );
  return forced ? <Shell subtitle="يجب تغيير كلمة المرور المؤقتة قبل المتابعة">{form}</Shell> : <Card title="تغيير كلمة المرور">{form}</Card>;
}

export function PortalApp() {
  const [me, setMe] = useState<PortalMe | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try { setMe(await api.get<PortalMe>('/portal/me')); } catch { setMe(null); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (loading) return <Loading />;
  if (!me) return <PortalLogin onDone={load} />;
  if (me.tenant.must_change_password) return <ChangePassword forced onDone={load} />;
  return <PortalLayout me={me} onLogout={async () => { await api.post('/portal/logout').catch(() => {}); setMe(null); }} reload={load} />;
}

function PortalLayout({ me, onLogout, reload }: { me: PortalMe; onLogout: () => void; reload: () => void }) {
  const [theme, toggleTheme] = useTheme();
  return (
    <div className="portal">
      <header className="portal-head no-print">
        <div className="row"><BrandLogo size={36} /><div><b>{me.waqf_name ?? 'بوابة المستأجر'}</b><div className="small muted">بوابة المستأجر · {me.tenant.name}</div></div></div>
        <div className="row">
          <button className="icon-btn" onClick={toggleTheme} aria-label="تبديل الوضع"><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
          <Button variant="ghost" icon="logout" onClick={onLogout}>خروج</Button>
        </div>
      </header>
      <nav className="portal-nav no-print">
        <NavLink to="/portal" end>عقودي ودفعاتي</NavLink>
        <NavLink to="/portal/receipts">سندات القبض</NavLink>
        <NavLink to="/portal/maintenance">طلبات الصيانة</NavLink>
        <NavLink to="/portal/account">حسابي</NavLink>
      </nav>
      <main className="portal-main">
        <Routes>
          <Route path="/" element={<PortalHome />} />
          <Route path="/receipts" element={<PortalReceipts />} />
          <Route path="/receipts/:id" element={<PortalReceipt />} />
          <Route path="/maintenance" element={<PortalMaintenance />} />
          <Route path="/maintenance/:id" element={<PortalMaintenanceDetail />} />
          <Route path="/account" element={<ChangePassword onDone={reload} />} />
          <Route path="*" element={<Empty title="الصفحة غير موجودة"><Link to="/portal">العودة</Link></Empty>} />
        </Routes>
      </main>
    </div>
  );
}

function PortalHome() {
  const { data, error, loading } = useFetch<any>('/portal/overview');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const t = data.totals;
  return (
    <>
      <PageHeader title="عقودي ودفعاتي" subtitle={`حتى تاريخ ${data.today}`} />
      <div className="stats">
        <Stat label="المستحق حتى اليوم" value={<span className="num">{formatSAR(t.due_halalas, false)}</span>} hint="ر.س" icon="calendar" tone="blue" />
        <Stat label="المتأخر" value={<span className="num" style={{ color: t.overdue_halalas ? 'var(--red)' : undefined }}>{formatSAR(t.overdue_halalas, false)}</span>} hint="ر.س · بعد فترة السماح" icon="alert" tone="gray" />
        <Stat label="إجمالي المدفوع" value={<span className="num">{formatSAR(t.paid_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
        <Stat label="المتبقي على العقود" value={<span className="num">{formatSAR(t.remaining_halalas, false)}</span>} hint="ر.س · يشمل غير المستحق بعد" icon="wallet" />
      </div>
      {data.next_due && (() => {
        const late = data.next_due.state === 'overdue';
        return <div className={`alert ${late ? 'alert-error' : 'alert-info'}`}><div>{late ? 'أقدم دفعة متأخرة' : data.next_due.state === 'upcoming' ? 'الدفعة القادمة' : 'دفعة مستحقة'}: <b className="num">{formatSAR(data.next_due.remaining_halalas)}</b> بتاريخ <b className="num">{data.next_due.due_date}</b> – الوحدة <span className="num">{data.next_due.unit_number}</span></div></div>;
      })()}
      <Card title="العقود" pad={false}>
        {!data.contracts.length ? <Empty icon="file" title="لا توجد عقود" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم العقد</th><th>الوحدة</th><th>الدور</th><th>المدة</th><th className="num">الإيجار السنوي</th><th>رقم إيجار</th></tr></thead>
            <tbody>{data.contracts.map((k: any) => (
              <tr key={k.id}><td className="num"><b>{k.contract_number}</b></td><td>{UNIT_TYPES[k.unit_type as UnitType]} <span className="num">{k.unit_number}</span></td><td>{k.floor_name}</td>
                <td className="num">{k.start_date} → {k.end_date}</td><td className="num">{formatSAR(k.annual_rent_halalas)}</td><td className="num">{k.ejar_number ?? '—'}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <Card title="جدول الدفعات" pad={false} className="mt">
        {!data.charges.length ? <Empty icon="calendar" title="لا توجد دفعات" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>العقد</th><th>الدفعة</th><th>تاريخ الاستحقاق</th><th>الفترة</th><th className="num">القيمة</th><th className="num">المدفوع</th><th className="num">المتبقي</th><th>الحالة</th></tr></thead>
            <tbody>{data.charges.map((ch: any) => (
              <tr key={ch.id}><td className="num">{ch.contract_number}</td><td className="num">{ch.charge_type === 'rent' ? ch.seq : ch.description ?? ch.seq}</td><td className="num">{ch.due_date}</td>
                <td className="num small">{ch.period_start ? `${ch.period_start} → ${ch.period_end}` : '—'}</td>
                <td className="num">{formatSAR(ch.amount_halalas)}</td><td className="num">{formatSAR(ch.paid_halalas)}</td><td className="num"><b>{formatSAR(ch.remaining_halalas)}</b></td>
                <td><span className={`badge ${CHARGE_STATE[ch.state].cls}`}>{CHARGE_STATE[ch.state].label}</span></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <p className="small muted" style={{ marginTop: '.8rem' }}>السداد يتم لدى إدارة الوقف أو بالتحويل البنكي، ويُصدر لك سند قبض يظهر هنا. لا يتم الدفع الإلكتروني من البوابة.</p>
    </>
  );
}

function PortalReceipts() {
  const nav = useNavigate();
  const { data, error, loading } = useFetch<{ receipts: any[] }>('/portal/receipts');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  return (
    <>
      <PageHeader title="سندات القبض" />
      <Card pad={false}>
        {!data!.receipts.length ? <Empty icon="receipt" title="لا توجد سندات" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم السند</th><th>التاريخ</th><th>العقد</th><th>الوحدة</th><th>الطريقة</th><th className="num">المبلغ</th></tr></thead>
            <tbody>{data!.receipts.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => nav(`/portal/receipts/${r.id}`)} style={{ opacity: r.voided_at ? 0.55 : 1 }}>
                <td className="num"><b>{r.receipt_number}</b>{r.voided_at && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>ملغي</span>}</td>
                <td className="num">{r.paid_on}</td><td className="num">{r.contract_number}</td><td className="num">{r.unit_number}</td>
                <td>{PAYMENT_METHODS[r.method as PaymentMethod]}</td><td className="num">{r.voided_at ? <s>{formatSAR(r.amount_halalas)}</s> : formatSAR(r.amount_halalas)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

function PortalReceipt() {
  const { id } = useParams();
  const { data, error, loading } = useFetch<any>(`/portal/receipts/${id}`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const r = data.receipt;
  return (
    <div className="receipt-page">
      <PageHeader back={<Link to="/portal/receipts" className="back-link"><Icon name="back" size={14} />سندات القبض</Link>}
        title={<span className="row">سند قبض <span className="num">{r.receipt_number}</span>{r.voided_at && <span className="badge c-red">ملغي</span>}</span>}
        actions={<Button variant="primary" icon="print" onClick={() => window.print()}>طباعة / حفظ PDF</Button>} />
      {r.voided_at && <div className="alert alert-error no-print">ألغي هذا السند بتاريخ <span className="num">{fmtDateTime(r.voided_at)}</span>. السبب: {r.void_reason}</div>}
      <div className={`receipt-doc ${r.voided_at ? 'voided' : ''}`}>
        <header className="receipt-head">
          <div className="row" style={{ gap: '.8rem' }}><BrandLogo size={56} /><div><h2>{data.waqf_name}</h2><div className="muted small">{r.property_name}</div></div></div>
          <div className="receipt-title"><h1>سند قبض</h1><div>رقم السند: <b className="num">{r.receipt_number}</b></div><div>التاريخ: <b className="num">{r.paid_on}</b></div></div>
        </header>
        <div className="receipt-amount"><span>المبلغ</span><b className="num">{formatSAR(r.amount_halalas)}</b></div>
        <dl className="receipt-body">
          <div><dt>استلمنا من</dt><dd>{r.tenant_name}{r.tenant_id_number && <span className="muted"> · <span className="num">{r.tenant_id_number}</span></span>}</dd></div>
          <div><dt>مبلغاً وقدره</dt><dd><b>{r.amount_words}</b></dd></div>
          <div><dt>وذلك عن</dt><dd>إيجار {UNIT_TYPES[r.unit_type as UnitType]} رقم <span className="num">{r.unit_number}</span> بموجب العقد رقم <span className="num">{r.contract_number}</span>{r.ejar_number && <> (إيجار: <span className="num">{r.ejar_number}</span>)</>}</dd></div>
          <div><dt>طريقة الدفع</dt><dd>{PAYMENT_METHODS[r.method as PaymentMethod]}{r.reference && <> · مرجع <span className="num">{r.reference}</span></>}</dd></div>
        </dl>
        <div className="table-wrap"><table className="table compact receipt-alloc">
          <thead><tr><th>الدفعة</th><th>تاريخ الاستحقاق</th><th>الفترة</th><th>قيمة الدفعة</th><th>المسدد بهذا السند</th></tr></thead>
          <tbody>{data.allocations.map((a: any) => <tr key={a.seq}><td className="num">{a.seq}</td><td className="num">{a.due_date}</td><td className="num small">{a.period_start ? `${a.period_start} → ${a.period_end}` : '—'}</td><td className="num">{formatSAR(a.charge_amount)}</td><td className="num"><b>{formatSAR(a.amount_halalas)}</b></td></tr>)}</tbody>
        </table></div>
        <div className="row small" style={{ justifyContent: 'space-between' }}>
          <span>المتبقي على العقد حالياً: <b className="num">{formatSAR(data.contract_remaining_halalas)}</b></span>
          <span className="muted">أُصدر بواسطة {r.created_by_name} · <span className="num">{fmtDateTime(r.created_at)}</span></span>
        </div>
        <div className="receipt-print-meta">نسخة المستأجر من بوابة المستأجرين · <span className="num">{fmtDateTime(new Date().toISOString())}</span></div>
      </div>
    </div>
  );
}

function NewRequest({ units, onClose, onSaved }: { units: any[]; onClose: () => void; onSaved: (id: string) => void }) {
  const [f, setF] = useState({ unit_id: units.length === 1 ? units[0].id : '', title: '', description: '', category: 'other', priority: 'normal' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="طلب صيانة جديد" onClose={onClose} footer={<>
      <Button variant="primary" loading={busy} onClick={async () => {
        setBusy(true); setErr(null);
        try { const r = await api.post('/portal/maintenance', f); onSaved(r.id); } catch (e) { setErr(e); } finally { setBusy(false); }
      }}>إرسال الطلب</Button>
      <Button onClick={onClose}>إلغاء</Button>
    </>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <Field label="الوحدة" span={3}><select className="input" value={f.unit_id} onChange={(e) => setF({ ...f, unit_id: e.target.value })} required>
          <option value="">اختر…</option>{units.map((u) => <option key={u.id} value={u.id}>{UNIT_TYPES[u.unit_type as UnitType]} {u.unit_number}</option>)}</select></Field>
        <Field label="عنوان المشكلة" span={3}><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={150} placeholder="مثال: تسريب مياه في المطبخ" required /></Field>
        <Field label="التصنيف"><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(MAINT_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="الأولوية"><select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{(['normal', 'high', 'urgent'] as const).map((k) => <option key={k} value={k}>{MAINT_PRIORITIES[k]}</option>)}</select></Field>
        <Field label="التفاصيل" span={3}><textarea className="input" rows={4} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={2000} /></Field>
      </div>
    </Modal>
  );
}

function PortalMaintenance() {
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<{ requests: any[]; units: any[] }>('/portal/maintenance');
  const [creating, setCreating] = useState(false);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const d = data!;
  return (
    <>
      <PageHeader title="طلبات الصيانة" actions={d.units.length ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>طلب جديد</Button> : undefined} />
      {!d.units.length && <div className="alert alert-info">لا توجد لديك عقود سارية حالياً، لذا لا يمكن رفع طلبات صيانة جديدة.</div>}
      <Card pad={false}>
        {!d.requests.length ? <Empty icon="wrench" title="لا توجد طلبات" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم الطلب</th><th>العنوان</th><th>الوحدة</th><th>التاريخ</th><th>الحالة</th></tr></thead>
            <tbody>{d.requests.map((m) => (
              <tr key={m.id} className="clickable" onClick={() => nav(`/portal/maintenance/${m.id}`)}>
                <td className="num"><b>{m.request_number}</b></td><td>{m.title}</td><td className="num">{m.unit_number ?? '—'}</td><td className="num">{m.reported_on}</td>
                <td><span className={`badge ${MAINT_CLS[m.status]}`}>{MAINT_STATUSES[m.status as keyof typeof MAINT_STATUSES]}</span></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      {creating && <NewRequest units={d.units} onClose={() => setCreating(false)} onSaved={(id) => { setCreating(false); toast('تم إرسال الطلب إلى إدارة الوقف'); reload(); nav(`/portal/maintenance/${id}`); }} />}
    </>
  );
}

function PortalMaintenanceDetail() {
  const { id } = useParams();
  const { data, error, loading } = useFetch<any>(`/portal/maintenance/${id}`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const m = data.request;
  return (
    <>
      <PageHeader back={<Link to="/portal/maintenance" className="back-link"><Icon name="back" size={14} />طلبات الصيانة</Link>}
        title={<span className="row">طلب <span className="num">{m.request_number}</span><span className={`badge ${MAINT_CLS[m.status]}`}>{MAINT_STATUSES[m.status as keyof typeof MAINT_STATUSES]}</span></span>} subtitle={m.title} />
      <Card>
        <dl className="details">
          <div><dt>الوحدة</dt><dd className="num">{m.unit_number ?? '—'}</dd></div>
          <div><dt>التصنيف</dt><dd>{MAINT_CATEGORIES[m.category as keyof typeof MAINT_CATEGORIES]}</dd></div>
          <div><dt>الأولوية</dt><dd>{MAINT_PRIORITIES[m.priority as keyof typeof MAINT_PRIORITIES]}</dd></div>
          <div><dt>تاريخ الطلب</dt><dd className="num">{m.reported_on}</dd></div>
          <div><dt>الموعد المجدول</dt><dd className="num">{m.scheduled_date ?? '—'}</dd></div>
          <div><dt>تاريخ الإنجاز</dt><dd className="num">{m.completed_on ?? '—'}</dd></div>
        </dl>
        {m.description && <p style={{ whiteSpace: 'pre-wrap', marginTop: '.8rem' }}>{m.description}</p>}
        {m.resolution && <div className="alert alert-success" style={{ marginTop: '.8rem' }}>ما تم: {m.resolution}</div>}
      </Card>
      <Card title="مراحل الطلب" className="mt">
        <ul className="timeline">{data.updates.map((u: any, i: number) => (
          <li key={i}><span className="num small muted">{fmtDateTime(u.at)}</span> · {u.kind === 'created' ? 'تم استلام الطلب' : `تغيرت الحالة إلى: ${MAINT_STATUSES[u.status_to as keyof typeof MAINT_STATUSES] ?? u.status_to}`}</li>
        ))}</ul>
      </Card>
    </>
  );
}
