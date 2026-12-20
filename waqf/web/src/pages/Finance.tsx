// المصروفات وسندات الصرف والموردون.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { downloadCsv, fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { PAYMENT_METHODS, MAINT_STATUSES, type PaymentMethod, type MaintStatus } from '../../../shared/domain';
import { todayRiyadh } from '../../../shared/dates';
import { Button, Card, Confirm, Empty, ErrorBox, Field, Loading, Modal, MoneyInput, PageHeader, Segmented, Stat, useToast } from '../components/ui';
import { Attachments } from '../components/Attachments';
import { BrandLogo } from '../components/Layout';
import { Icon } from '../components/Icon';
import { ReasonModal, useSubmit } from './Contracts';

const BANK = ['bank_transfer', 'deposit', 'card'];

export function expenseState(e: any): { label: string; cls: string } {
  if (e.voided_at) return { label: 'ملغي', cls: 'c-slate' };
  if (e.approval_status === 'pending') return { label: 'بانتظار الاعتماد', cls: 'c-purple' };
  if (e.approval_status === 'rejected') return { label: 'مرفوض', cls: 'c-slate' };
  if (e.paid_halalas >= e.amount_halalas) return { label: 'مدفوع', cls: 'c-green' };
  if (e.paid_halalas > 0) return { label: 'مدفوع جزئياً', cls: 'c-yellow' };
  return { label: 'غير مدفوع', cls: 'c-red' };
}

/** حقول الدفع (طريقة + صندوق/بنك + مرجع) مشتركة بين المصروف وسند الصرف والتأمين. */
export function PaymentFields({ f, setF, fe, accounts }: { f: any; setF: (f: any) => void; fe: Record<string, string>; accounts: any[] }) {
  const bank = BANK.includes(f.method);
  const list = accounts.filter((a) => a.is_active && (f.method === 'other' || a.kind === (bank ? 'bank' : 'cash')));
  return (
    <>
      <Field label="طريقة الدفع" error={fe.method}>
        <select value={f.method} onChange={(e) => {
          const m = e.target.value; const b = BANK.includes(m);
          const first = accounts.find((a) => a.is_active && (m === 'other' || a.kind === (b ? 'bank' : 'cash')));
          setF({ ...f, method: m, cash_account_id: first?.id ?? '' });
        }}>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </Field>
      <Field label={bank ? 'الحساب البنكي' : 'الصندوق / الحساب'} error={fe.cash_account_id}>
        <select value={f.cash_account_id} onChange={(e) => setF({ ...f, cash_account_id: e.target.value })} required>
          <option value="">— اختر —</option>
          {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      <Field label={bank ? 'رقم المرجع / الحوالة' : 'المرجع (اختياري)'} error={fe.reference}><input className="ltr" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} required={bank} /></Field>
    </>
  );
}

// ---------------------------------------------------------------- نموذج مصروف جديد
export function ExpenseForm({ preset, onClose, onSaved }: { preset?: { maintenance_id?: string; unit_id?: string; vendor_id?: string; description?: string }; onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const accs = useFetch<{ accounts: any[] }>('/expenses/accounts');
  const vendors = useFetch<{ vendors: any[] }>('/vendors');
  const cash = useFetch<{ accounts: any[] }>('/cash-accounts');
  const units = useFetch<{ units: any[] }>('/units');
  const today = todayRiyadh();
  const [f, setF] = useState({
    expense_date: today, account_id: '', vendor_id: preset?.vendor_id ?? '', unit_id: preset?.unit_id ?? '', description: preset?.description ?? '',
    invoice_number: '', amount: '', vat: '', notes: '', paid: true, paid_on: today, method: 'cash', cash_account_id: 'cash_main', reference: '',
  });
  const s = useSubmit(() => {});
  const { can } = useApp();
  const alerts = useFetch<{ expense_approval_threshold_halalas: number }>('/settings/alerts');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const amount = parseSAR(f.amount);
  const threshold = alerts.data?.expense_approval_threshold_halalas ?? 0;
  const needsApproval = threshold > 0 && amount !== null && amount > threshold && !can('expenses.approve');
  useEffect(() => { if (needsApproval && f.paid) setF((x) => ({ ...x, paid: false })); }, [needsApproval, f.paid]);
  const vat = parseSAR(f.vat || '0');
  const defaultAcc = accs.data?.accounts.find((a) => preset?.maintenance_id ? a.system_key === 'exp_maintenance' : false)?.id;
  useEffect(() => { if (defaultAcc) setF((x) => ({ ...x, account_id: x.account_id || defaultAcc })); }, [defaultAcc]);
  return (
    <Modal wide title="تسجيل مصروف" onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="exp-form" loading={s.busy}>حفظ المصروف</Button></>}>
      <form id="exp-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          if (amount === null || amount <= 0) throw new Error('أدخل مبلغاً صحيحاً');
          if (vat === null) throw new Error('قيمة الضريبة غير صحيحة');
          const r = await api.post('/expenses', {
            expense_date: f.expense_date, account_id: f.account_id, vendor_id: f.vendor_id || null, unit_id: f.unit_id || null, maintenance_id: preset?.maintenance_id ?? null,
            description: f.description, invoice_number: f.invoice_number, amount_halalas: amount, vat_halalas: vat, notes: f.notes,
            payment: f.paid ? { paid_on: f.paid_on, method: f.method, cash_account_id: f.cash_account_id, reference: f.reference } : null,
          });
          toast(r.approval_status === 'pending' ? 'تم تسجيل المصروف وإحالته للاعتماد؛ لا يُرحّل ولا يُدفع قبل اعتماده' : 'تم تسجيل المصروف وترحيله محاسبياً');
          onSaved(r.id);
        });
      }}>
        <ErrorBox error={s.err} />
        <div className="form-grid">
          <Field label="التاريخ" error={s.fe.expense_date}><input type="date" className="ltr" value={f.expense_date} max={today} onChange={set('expense_date')} required /></Field>
          <Field label="بند المصروف" span={2} error={s.fe.account_id}>
            <select value={f.account_id} onChange={set('account_id')} required>
              <option value="">— اختر البند —</option>
              {accs.data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </Field>
          <Field label="الوصف" span={2} error={s.fe.description}><input value={f.description} onChange={set('description')} required placeholder="مثال: فاتورة كهرباء الخدمات – نوفمبر" /></Field>
          <Field label="رقم الفاتورة" error={s.fe.invoice_number}><input className="ltr" value={f.invoice_number} onChange={set('invoice_number')} /></Field>
          <Field label="المبلغ الإجمالي (شامل الضريبة)" error={s.fe.amount_halalas}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
          <Field label="منها ضريبة القيمة المضافة" hint="للعلم فقط؛ الوقف لا يسترد الضريبة" error={s.fe.vat_halalas}><MoneyInput value={f.vat} onChange={(v) => setF({ ...f, vat: v })} /></Field>
          <Field label="المورد" error={s.fe.vendor_id} hint={!f.paid ? 'إلزامي للمصروف الآجل' : undefined}>
            <select value={f.vendor_id} onChange={set('vendor_id')} required={!f.paid}>
              <option value="">— بدون —</option>
              {vendors.data?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </Field>
          {!preset?.maintenance_id && (
            <Field label="الوحدة (اختياري)" error={s.fe.unit_id}>
              <select value={f.unit_id} onChange={set('unit_id')}>
                <option value="">— المبنى عموماً —</option>
                {units.data?.units.map((u) => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
              </select>
            </Field>
          )}
          <Field label="ملاحظات" span={preset?.maintenance_id ? 2 : 1}><input value={f.notes} onChange={set('notes')} /></Field>
        </div>
        {needsApproval && <div className="alert alert-info" style={{ marginTop: '1rem' }}><div>المبلغ يتجاوز حد الاعتماد ({formatSAR(threshold)})؛ سيُسجل آجلاً بانتظار اعتماد صاحب الصلاحية، ثم يُصرف بعد الاعتماد.</div></div>}
        <div style={{ margin: '1rem 0 .6rem', display: needsApproval ? 'none' : undefined }}>
          <Segmented value={f.paid ? 'paid' : 'credit'} onChange={(v) => setF({ ...f, paid: v === 'paid' })} options={[{ value: 'paid', label: 'مدفوع الآن (سند صرف)' }, { value: 'credit', label: 'آجل (ذمة للمورد)' }]} />
        </div>
        {f.paid && (
          <div className="form-grid">
            <Field label="تاريخ الدفع"><input type="date" className="ltr" value={f.paid_on} min={f.expense_date} max={today} onChange={set('paid_on')} required /></Field>
            <PaymentFields f={f} setF={setF} fe={s.fe} accounts={cash.data?.accounts ?? []} />
          </div>
        )}
      </form>
    </Modal>
  );
}

function PayModal({ e, onClose, onDone }: { e: any; onClose: () => void; onDone: (pid: string) => void }) {
  const toast = useToast();
  const cash = useFetch<{ accounts: any[] }>('/cash-accounts');
  const today = todayRiyadh();
  const [f, setF] = useState({ paid_on: today, amount: halalasToInput(e.remaining_halalas), method: 'cash', cash_account_id: 'cash_main', reference: '', notes: '' });
  const s = useSubmit(() => {});
  return (
    <Modal title={`سند صرف للمصروف ${e.expense_number}`} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="pay-form" loading={s.busy}>حفظ السند</Button></>}>
      <form id="pay-form" onSubmit={(ev) => {
        ev.preventDefault();
        s.run(async () => {
          const amt = parseSAR(f.amount);
          if (!amt) throw new Error('أدخل مبلغاً صحيحاً');
          const r = await api.post(`/expenses/${e.id}/payments`, { paid_on: f.paid_on, amount_halalas: amt, method: f.method, cash_account_id: f.cash_account_id, reference: f.reference, notes: f.notes });
          toast('تم حفظ سند الصرف'); onDone(r.id);
        });
      }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.6rem' }}>المتبقي: <b className="num">{formatSAR(e.remaining_halalas)}</b></p>
        <div className="form-grid">
          <Field label="المبلغ" error={s.fe.amount_halalas}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
          <Field label="تاريخ الدفع"><input type="date" className="ltr" value={f.paid_on} min={e.expense_date} max={today} onChange={(x) => setF({ ...f, paid_on: x.target.value })} required /></Field>
          <PaymentFields f={f} setF={setF} fe={s.fe} accounts={cash.data?.accounts ?? []} />
          <Field label="ملاحظات" span={2}><input value={f.notes} onChange={(x) => setF({ ...f, notes: x.target.value })} /></Field>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- قائمة المصروفات
export function ExpensesPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const yearStart = `${todayRiyadh().slice(0, 4)}-01-01`;
  const [f, setF] = useState({ q: '', from: yearStart, to: '', status: sp.get('status') ?? '', account_id: '', vendor_id: '' });
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useFetch<{ expenses: any[]; totals: any }>(`/expenses${qs(f)}`);
  const accs = useFetch<{ accounts: any[] }>('/expenses/accounts');
  const vendors = useFetch<{ vendors: any[] }>('/vendors');
  const list = data?.expenses ?? [];
  const byAccount = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of list) if (!e.voided_at) m.set(e.account_name, (m.get(e.account_name) ?? 0) + e.amount_halalas);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [list]);
  const t = data?.totals;
  return (
    <>
      <PageHeader title="المصروفات" subtitle="فواتير التشغيل والصيانة وسندات الصرف" actions={<>
        {can('expenses.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('expenses.csv', ['رقم المصروف', 'التاريخ', 'البند', 'الوصف', 'المورد', 'الوحدة', 'رقم الفاتورة', 'المبلغ', 'الضريبة', 'المدفوع', 'المتبقي', 'الحالة'],
          list.map((e) => [e.expense_number, e.expense_date, e.account_name, e.description, e.vendor_name, e.unit_number, e.invoice_number, halalasToInput(e.amount_halalas), halalasToInput(e.vat_halalas), halalasToInput(e.paid_halalas), halalasToInput(e.voided_at ? 0 : e.remaining_halalas), expenseState(e).label]))}>تصدير Excel</Button>}
        {can('expenses.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>مصروف جديد</Button>}
      </>} />
      {t && (
        <div className="stats stats-4">
          <Stat label="إجمالي المصروفات" value={<span className="num">{formatSAR(t.amount_halalas, false)}</span>} hint="ر.س · حسب التصفية" icon="wallet" />
          <Stat label="المدفوع" value={<span className="num">{formatSAR(t.paid_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
          <Stat label="المستحق للموردين" value={<span className="num" style={{ color: t.amount_halalas - t.paid_halalas ? 'var(--red)' : undefined }}>{formatSAR(t.amount_halalas - t.paid_halalas, false)}</span>} hint="ر.س · غير مدفوع" icon="alert" tone="gray" />
          <Stat label="ضريبة القيمة المضافة" value={<span className="num">{formatSAR(t.vat_halalas, false)}</span>} hint="ر.س · ضمن المبالغ" icon="receipt" tone="blue" />
        </div>
      )}
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث بالرقم أو الوصف أو الفاتورة أو المورد…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} style={{ minWidth: 240 }} />
          <label className="row small">من <input type="date" className="input ltr" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className="row small">إلى <input type="date" className="input ltr" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <select className="input" style={{ width: 'auto' }} value={f.account_id} onChange={(e) => setF({ ...f, account_id: e.target.value })}>
            <option value="">كل البنود</option>{accs.data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select className="input" style={{ width: 'auto' }} value={f.vendor_id} onChange={(e) => setF({ ...f, vendor_id: e.target.value })}>
            <option value="">كل الموردين</option>{vendors.data?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <Segmented value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[{ value: '', label: 'السارية' }, { value: 'pending', label: 'بانتظار الاعتماد' }, { value: 'unpaid', label: 'غير المدفوعة' }, { value: 'paid', label: 'المدفوعة' }, { value: 'rejected', label: 'المرفوضة' }, { value: 'voided', label: 'الملغاة' }]} />
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="wallet" title="لا توجد مصروفات">{can('expenses.create') && 'سجّل أول مصروف من زر «مصروف جديد».'}</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>الرقم</th><th>التاريخ</th><th>البند</th><th>الوصف</th><th>المورد</th><th>المبلغ</th><th>المتبقي</th><th>الحالة</th></tr></thead>
            <tbody>{list.map((e) => { const st = expenseState(e); return (
              <tr key={e.id} className="clickable" onClick={() => nav('/expenses/' + e.id)} style={{ opacity: e.voided_at ? 0.55 : 1 }}>
                <td className="num"><b>{e.expense_number}</b></td><td className="num">{e.expense_date}</td><td>{e.account_name}</td>
                <td>{e.description}{e.unit_number && <div className="small muted">الوحدة <span className="num">{e.unit_number}</span></div>}{e.request_number && <div className="small muted">صيانة <span className="num">{e.request_number}</span></div>}</td>
                <td>{e.vendor_name ?? '—'}</td>
                <td className="num">{e.voided_at ? <s>{formatSAR(e.amount_halalas)}</s> : formatSAR(e.amount_halalas)}</td>
                <td className="num">{e.voided_at || !e.remaining_halalas ? '—' : formatSAR(e.remaining_halalas)}</td>
                <td><span className={`badge ${st.cls}`}>{st.label}</span></td>
              </tr>); })}</tbody>
          </table></div>
        )}
      </Card>
      {byAccount.length > 1 && (
        <Card title="التوزيع حسب البند" className="mt">
          <div className="table-wrap"><table className="table compact">
            <tbody>{byAccount.map(([name, amt]) => <tr key={name}><td>{name}</td><td className="num">{formatSAR(amt)}</td><td className="num muted">{t?.amount_halalas ? ((amt / t.amount_halalas) * 100).toFixed(1) + '%' : ''}</td></tr>)}</tbody>
          </table></div>
        </Card>
      )}
      {adding && <ExpenseForm onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); reload(); nav('/expenses/' + id); }} />}
    </>
  );
}

// ---------------------------------------------------------------- تفاصيل مصروف
export function ExpenseDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/expenses/${id}`);
  const [modal, setModal] = useState<null | 'pay' | 'void' | 'approve' | 'reject' | { voidPayment: any }>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const e = data.expense;
  const st = expenseState(e);
  return (
    <>
      <PageHeader back={<Link to="/expenses" className="back-link"><Icon name="back" size={14} />المصروفات</Link>}
        title={<span className="row">مصروف <span className="num">{e.expense_number}</span><span className={`badge ${st.cls}`}>{st.label}</span></span>}
        subtitle={e.description}
        actions={<>
          {can('expenses.approve') && !e.voided_at && e.approval_status === 'pending' && <>
            <Button variant="primary" icon="check" onClick={() => setModal('approve')}>اعتماد</Button>
            <Button variant="danger" icon="x" onClick={() => setModal('reject')}>رفض</Button>
          </>}
          {can('expenses.create') && !e.voided_at && e.approval_status === 'approved' && e.remaining_halalas > 0 && <Button variant="primary" icon="wallet" onClick={() => setModal('pay')}>سند صرف</Button>}
          {can('expenses.approve') && !e.voided_at && e.approval_status !== 'rejected' && <Button variant="ghost" icon="x" onClick={() => setModal('void')}>إلغاء المصروف</Button>}
        </>} />
      {e.approval_status === 'pending' && !e.voided_at && <div className="alert alert-info"><div>هذا المصروف بانتظار اعتماد صاحب الصلاحية؛ لا يُرحّل محاسبياً ولا يمكن صرفه قبل الاعتماد. سجّله {e.created_by_name}.</div></div>}
      {e.approval_status === 'rejected' && <div className="alert alert-error"><div>رُفض بواسطة {e.approved_by_name} بتاريخ <span className="num">{fmtDateTime(e.approved_at)}</span>. السبب: {e.approval_note}. لم يُرحّل ولا يُصرف.</div></div>}
      {e.approval_status === 'approved' && e.approved_by_name && e.approved_by !== e.created_by && <div className="alert alert-success no-print"><div>اعتمده {e.approved_by_name} بتاريخ <span className="num">{fmtDateTime(e.approved_at)}</span>{e.approval_note ? ` – ${e.approval_note}` : ''}.</div></div>}
      {e.voided_at && <div className="alert alert-error"><div>أُلغي بتاريخ <span className="num">{fmtDateTime(e.voided_at)}</span> بواسطة {e.voided_by_name}. السبب: {e.void_reason}. أُلغيت معه سندات الصرف وعُكست قيوده.</div></div>}
      <div className="stats stats-4">
        <Stat label="المبلغ" value={<span className="num">{formatSAR(e.amount_halalas, false)}</span>} hint={`ر.س · منها ضريبة ${formatSAR(e.vat_halalas, false)}`} icon="receipt" />
        <Stat label="المدفوع" value={<span className="num">{formatSAR(e.paid_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
        <Stat label="المتبقي" value={<span className="num">{formatSAR(e.voided_at ? 0 : e.remaining_halalas, false)}</span>} hint="ر.س" icon="alert" tone="gray" />
        <Stat label="التاريخ" value={<span className="num">{e.expense_date}</span>} icon="calendar" tone="blue" />
      </div>
      <Card title="بيانات المصروف">
        <dl className="details">
          <div><dt>البند</dt><dd><span className="num">{e.account_code}</span> · {e.account_name}</dd></div>
          <div><dt>المورد</dt><dd>{e.vendor_id ? <Link to={'/vendors/' + e.vendor_id}>{e.vendor_name}</Link> : '—'}</dd></div>
          <div><dt>رقم الفاتورة</dt><dd className="num">{e.invoice_number ?? '—'}</dd></div>
          <div><dt>الوحدة</dt><dd>{e.unit_id ? <Link to={'/units/' + e.unit_id} className="num">{e.unit_number}</Link> : 'المبنى عموماً'}</dd></div>
          {e.maintenance_id && <div><dt>طلب الصيانة</dt><dd><Link to={'/maintenance/' + e.maintenance_id} className="num">{e.request_number}</Link></dd></div>}
          <div><dt>سجّله</dt><dd>{e.created_by_name} · <span className="num">{fmtDateTime(e.created_at)}</span></dd></div>
        </dl>
        {e.notes && <p className="muted" style={{ marginTop: '.6rem' }}>{e.notes}</p>}
      </Card>
      <Card title="سندات الصرف" pad={false} className="mt">
        {!data.payments.length ? <Empty icon="wallet" title="لا توجد سندات صرف" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم السند</th><th>التاريخ</th><th>الطريقة</th><th>من حساب</th><th>المبلغ</th><th></th></tr></thead>
            <tbody>{data.payments.map((p: any) => (
              <tr key={p.id} style={{ opacity: p.voided_at ? 0.55 : 1 }}>
                <td className="num"><Link to={'/payments/' + p.id}><b>{p.payment_number}</b></Link>{p.voided_at && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>ملغي</span>}</td>
                <td className="num">{p.paid_on}</td><td>{PAYMENT_METHODS[p.method as PaymentMethod]}{p.reference && <span className="small muted num"> · {p.reference}</span>}</td><td>{p.cash_account_name}</td>
                <td className="num">{p.voided_at ? <s>{formatSAR(p.amount_halalas)}</s> : formatSAR(p.amount_halalas)}</td>
                <td className="row" style={{ justifyContent: 'flex-end' }}>
                  <Button variant="ghost" icon="print" onClick={() => nav('/payments/' + p.id)}>عرض</Button>
                  {can('expenses.approve') && !p.voided_at && <Button variant="ghost" icon="x" onClick={() => setModal({ voidPayment: p })}>إلغاء</Button>}
                </td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {can('files.view') && <div className="mt"><Attachments entity="expense" entityId={e.id} files={data.files} canUpload={can('files.create') && can('expenses.create')} onChange={reload} title="الفاتورة والمرفقات" /></div>}
      {modal === 'pay' && <PayModal e={e} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'approve' && <Confirm title={`اعتماد المصروف ${e.expense_number}`} confirmLabel="اعتماد" message={<>سيُعتمد المصروف بمبلغ <b className="num">{formatSAR(e.amount_halalas)}</b> ويُرحّل محاسبياً ويصبح قابلاً للصرف. القرار نهائي ويُسجل باسمك.</>}
        onClose={() => setModal(null)} onConfirm={async () => { await api.post(`/expenses/${e.id}/decision`, { decision: 'approved' }); toast('تم اعتماد المصروف'); setModal(null); reload(); }} />}
      {modal === 'reject' && <ReasonModal danger title={`رفض المصروف ${e.expense_number}`} confirmLabel="رفض" note="المرفوض لا يُرحّل ولا يُصرف، ويبقى رقمه محجوزاً في السجل. القرار نهائي."
        onClose={() => setModal(null)} onSubmit={async (note) => { await api.post(`/expenses/${e.id}/decision`, { decision: 'rejected', note }); toast('تم رفض المصروف'); setModal(null); reload(); }} />}
      {modal === 'void' && <ReasonModal danger title={`إلغاء المصروف ${e.expense_number}`} confirmLabel="إلغاء المصروف" note="لا يُحذف المصروف؛ يُلغى مع كل سندات صرفه ويُعكس قيده المحاسبي، ويبقى الرقم محجوزاً."
        onClose={() => setModal(null)} onSubmit={async (reason) => { await api.post(`/expenses/${e.id}/void`, { reason }); toast('تم إلغاء المصروف'); setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && <ReasonModal danger title={`إلغاء سند الصرف ${modal.voidPayment.payment_number}`} confirmLabel="إلغاء السند" note="يعود المبلغ مستحقاً للمورد ويُعكس القيد."
        onClose={() => setModal(null)} onSubmit={async (reason) => { await api.post(`/expenses/payments/${modal.voidPayment.id}/void`, { reason }); toast('تم إلغاء السند'); setModal(null); reload(); }} />}
    </>
  );
}

// ---------------------------------------------------------------- سند الصرف (طباعة)
export function PaymentVoucherPage() {
  const { id } = useParams();
  const { can, branding, me } = useApp();
  const { data, error, loading } = useFetch<any>(`/expenses/payments/${id}`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const p = data.payment;
  return (
    <div className="receipt-page">
      <PageHeader back={<Link to={'/expenses/' + p.expense_id} className="back-link"><Icon name="back" size={14} />المصروف {p.expense_number}</Link>}
        title={<span className="row">سند صرف <span className="num">{p.payment_number}</span>{p.voided_at && <span className="badge c-red">ملغي</span>}</span>}
        actions={can('expenses.print') && <Button variant="primary" icon="print" onClick={() => window.print()}>طباعة / حفظ PDF</Button>} />
      {p.voided_at && <div className="alert alert-error no-print"><div>أُلغي هذا السند بتاريخ <span className="num">{fmtDateTime(p.voided_at)}</span> بواسطة {p.voided_by_name}. السبب: {p.void_reason}.</div></div>}
      <div className={`receipt-doc ${p.voided_at ? 'voided' : ''}`}>
        <header className="receipt-head">
          <div className="row" style={{ gap: '.8rem' }}><BrandLogo size={56} /><div><h2>{branding?.waqf_name}</h2></div></div>
          <div className="receipt-title"><h1>سند صرف</h1><div>رقم السند: <b className="num">{p.payment_number}</b></div><div>التاريخ: <b className="num">{p.paid_on}</b></div></div>
        </header>
        <div className="receipt-amount"><span>المبلغ</span><b className="num">{formatSAR(p.amount_halalas)}</b></div>
        <dl className="receipt-body">
          <div><dt>صُرف إلى</dt><dd>{p.vendor_name ?? '—'}{p.vendor_vat && <span className="muted"> · الرقم الضريبي <span className="num">{p.vendor_vat}</span></span>}</dd></div>
          <div><dt>مبلغاً وقدره</dt><dd><b>{p.amount_words}</b></dd></div>
          <div><dt>وذلك عن</dt><dd>{p.expense_description} ({p.account_name}){p.invoice_number && <> · فاتورة <span className="num">{p.invoice_number}</span></>}{p.unit_number && <> · الوحدة <span className="num">{p.unit_number}</span></>} · المصروف <span className="num">{p.expense_number}</span></dd></div>
          <div><dt>طريقة الدفع</dt><dd>{PAYMENT_METHODS[p.method as PaymentMethod]}{p.reference && <> · مرجع <span className="num">{p.reference}</span></>} · {p.cash_account_name}</dd></div>
          {p.notes && <div><dt>ملاحظات</dt><dd>{p.notes}</dd></div>}
        </dl>
        <div className="row small" style={{ justifyContent: 'flex-end' }}><span className="muted">أُصدر بواسطة {p.created_by_name} · <span className="num">{fmtDateTime(p.created_at)}</span></span></div>
        <footer className="receipt-sign">
          <div><span>المستلم</span><i /></div>
          <div><span>المحاسب</span><i /></div>
          <div><span>الاعتماد</span><i /></div>
        </footer>
        <div className="receipt-print-meta">طُبع بواسطة {me?.user.full_name} · <span className="num">{fmtDateTime(new Date().toISOString())}</span> · {branding?.system_name}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- الموردون
const V_EMPTY = { name: '', vendor_type: 'company', service: '', cr_number: '', vat_number: '', mobile: '', email: '', contact_person: '', bank_name: '', iban: '', notes: '' };

function VendorForm({ vendor, onClose, onSaved }: { vendor?: any; onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries(Object.keys(V_EMPTY).map((k) => [k, vendor?.[k] ?? (V_EMPTY as any)[k]])));
  const s = useSubmit(() => {});
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal wide title={vendor ? `تعديل ${vendor.name}` : 'مورد / مقدم خدمة جديد'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="vendor-form" loading={s.busy}>حفظ</Button></>}>
      <form id="vendor-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          if (vendor) { await api.put(`/vendors/${vendor.id}`, { ...f, version: vendor.version, is_archived: !!vendor.is_archived }); toast('تم الحفظ'); onSaved(vendor.id); }
          else { const r = await api.post('/vendors', f); toast('تمت إضافة المورد'); onSaved(r.id); }
        });
      }}>
        <ErrorBox error={s.err} />
        <div className="form-grid">
          <Field label="الاسم" span={2} error={s.fe.name}><input value={f.name} onChange={set('name')} required /></Field>
          <Field label="النوع"><select value={f.vendor_type} onChange={set('vendor_type')}><option value="company">منشأة</option><option value="individual">فرد</option></select></Field>
          <Field label="نوع الخدمة" error={s.fe.service}><input value={f.service} onChange={set('service')} placeholder="سباكة، كهرباء، نظافة…" /></Field>
          <Field label="السجل التجاري" error={s.fe.cr_number}><input className="ltr" value={f.cr_number} onChange={set('cr_number')} maxLength={10} /></Field>
          <Field label="الرقم الضريبي" error={s.fe.vat_number}><input className="ltr" value={f.vat_number} onChange={set('vat_number')} maxLength={15} /></Field>
          <Field label="الجوال" error={s.fe.mobile}><input className="ltr" value={f.mobile} onChange={set('mobile')} /></Field>
          <Field label="البريد" error={s.fe.email}><input className="ltr" type="email" value={f.email} onChange={set('email')} /></Field>
          <Field label="الشخص المسؤول" error={s.fe.contact_person}><input value={f.contact_person} onChange={set('contact_person')} /></Field>
          <Field label="البنك" error={s.fe.bank_name}><input value={f.bank_name} onChange={set('bank_name')} /></Field>
          <Field label="الآيبان" span={2} error={s.fe.iban}><input className="ltr" value={f.iban} onChange={set('iban')} placeholder="SA…" /></Field>
          <Field label="ملاحظات" span={3}><textarea value={f.notes} onChange={set('notes')} /></Field>
        </div>
      </form>
    </Modal>
  );
}

export function VendorsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useFetch<{ vendors: any[] }>(`/vendors${qs({ q, archived: archived ? 1 : undefined })}`);
  const list = data?.vendors ?? [];
  return (
    <>
      <PageHeader title="الموردون ومقدمو الخدمات" subtitle={`${list.length} مورد`} actions={<>
        {can('vendors.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('vendors.csv', ['الاسم', 'الخدمة', 'الجوال', 'السجل', 'الرقم الضريبي', 'إجمالي الفواتير', 'المدفوع', 'الرصيد المستحق'],
          list.map((v) => [v.name, v.service, v.mobile, v.cr_number, v.vat_number, halalasToInput(v.billed_halalas), halalasToInput(v.paid_halalas), halalasToInput(v.balance_halalas)]))}>تصدير Excel</Button>}
        {can('vendors.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>مورد جديد</Button>}
      </>} />
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث بالاسم أو الخدمة أو الجوال…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
          <label className="check small"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />المؤرشفون</label>
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="users" title="لا يوجد موردون" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>المورد</th><th>الخدمة</th><th>الجوال</th><th>عدد الفواتير</th><th>إجمالي الفواتير</th><th>المستحق له</th></tr></thead>
            <tbody>{list.map((v) => (
              <tr key={v.id} className="clickable" onClick={() => nav('/vendors/' + v.id)}>
                <td><b>{v.name}</b></td><td>{v.service ?? '—'}</td><td className="num">{v.mobile ?? '—'}</td><td className="num">{v.expense_count}</td>
                <td className="num">{formatSAR(v.billed_halalas)}</td>
                <td className="num" style={{ color: v.balance_halalas ? 'var(--red)' : undefined, fontWeight: v.balance_halalas ? 700 : undefined }}>{v.balance_halalas ? formatSAR(v.balance_halalas) : '—'}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {adding && <VendorForm onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); reload(); nav('/vendors/' + id); }} />}
    </>
  );
}

export function VendorDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/vendors/${id}`);
  const [modal, setModal] = useState<null | 'edit' | 'delete' | 'expense'>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const v = data.vendor;
  return (
    <>
      <PageHeader back={<Link to="/vendors" className="back-link"><Icon name="back" size={14} />الموردون</Link>}
        title={<span className="row">{v.name}{v.is_archived ? <span className="badge c-slate">مؤرشف</span> : null}</span>} subtitle={v.service}
        actions={<>
          {can('expenses.create') && <Button variant="primary" icon="plus" onClick={() => setModal('expense')}>فاتورة / مصروف</Button>}
          {can('vendors.update') && <Button icon="edit" onClick={() => setModal('edit')}>تعديل</Button>}
          {can('vendors.update') && <Button icon={v.is_archived ? 'restore' : 'archive'} onClick={async () => {
            try { await api.put(`/vendors/${v.id}`, { ...v, is_archived: !v.is_archived }); toast(v.is_archived ? 'تمت الاستعادة' : 'تمت الأرشفة'); reload(); } catch (e: any) { toast(e.message, 'error'); }
          }}>{v.is_archived ? 'استعادة' : 'أرشفة'}</Button>}
          {can('vendors.delete') && !data.expenses.length && !data.maintenance.length && <Button variant="ghost" icon="trash" onClick={() => setModal('delete')}>حذف</Button>}
        </>} />
      <div className="stats">
        <Stat label="إجمالي الفواتير" value={<span className="num">{formatSAR(v.billed_halalas, false)}</span>} hint="ر.س" icon="receipt" />
        <Stat label="المدفوع" value={<span className="num">{formatSAR(v.paid_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
        <Stat label="المستحق للمورد" value={<span className="num" style={{ color: v.balance_halalas ? 'var(--red)' : undefined }}>{formatSAR(v.balance_halalas, false)}</span>} hint="ر.س" icon="alert" tone="gray" />
      </div>
      <Card title="البيانات">
        <dl className="details">
          <div><dt>السجل التجاري</dt><dd className="num">{v.cr_number ?? '—'}</dd></div>
          <div><dt>الرقم الضريبي</dt><dd className="num">{v.vat_number ?? '—'}</dd></div>
          <div><dt>الجوال</dt><dd className="num">{v.mobile ? <a href={`tel:${v.mobile}`}>{v.mobile}</a> : '—'}</dd></div>
          <div><dt>البريد</dt><dd className="num">{v.email ?? '—'}</dd></div>
          <div><dt>المسؤول</dt><dd>{v.contact_person ?? '—'}</dd></div>
          <div><dt>البنك / الآيبان</dt><dd>{v.bank_name ?? '—'} <span className="num">{v.iban ?? ''}</span></dd></div>
        </dl>
        {v.notes && <p className="muted" style={{ marginTop: '.6rem' }}>{v.notes}</p>}
      </Card>
      <Card title="كشف حساب المورد (الفواتير)" pad={false} className="mt">
        {!data.expenses.length ? <Empty icon="receipt" title="لا توجد فواتير" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>الرقم</th><th>التاريخ</th><th>الوصف</th><th>المبلغ</th><th>المدفوع</th><th>الحالة</th></tr></thead>
            <tbody>{data.expenses.map((e: any) => { const st = expenseState(e); return (
              <tr key={e.id} className="clickable" onClick={() => nav('/expenses/' + e.id)} style={{ opacity: e.voided_at ? 0.55 : 1 }}>
                <td className="num"><b>{e.expense_number}</b></td><td className="num">{e.expense_date}</td><td>{e.description}</td>
                <td className="num">{formatSAR(e.amount_halalas)}</td><td className="num">{formatSAR(e.paid_halalas)}</td><td><span className={`badge ${st.cls}`}>{st.label}</span></td>
              </tr>); })}</tbody>
          </table></div>
        )}
      </Card>
      {data.maintenance.length > 0 && (
        <Card title="طلبات الصيانة المسندة" pad={false} className="mt">
          <div className="table-wrap"><table className="table compact"><tbody>{data.maintenance.map((m: any) => (
            <tr key={m.id} className="clickable" onClick={() => nav('/maintenance/' + m.id)}><td className="num">{m.request_number}</td><td>{m.title}</td><td className="num">{m.reported_on}</td><td>{MAINT_STATUSES[m.status as MaintStatus]}</td></tr>
          ))}</tbody></table></div>
        </Card>
      )}
      {can('files.view') && <div className="mt"><Attachments entity="vendor" entityId={v.id} files={data.files} canUpload={can('files.create') && can('vendors.update')} onChange={reload} title="العقود والمستندات" /></div>}
      {modal === 'edit' && <VendorForm vendor={v} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'expense' && <ExpenseForm preset={{ vendor_id: v.id }} onClose={() => setModal(null)} onSaved={(eid) => { setModal(null); nav('/expenses/' + eid); }} />}
      {modal === 'delete' && <Confirm danger title="حذف المورد" message="الحذف نهائي ومتاح فقط لعدم وجود فواتير أو طلبات صيانة." confirmLabel="حذف" onClose={() => setModal(null)} onConfirm={async () => { await api.del(`/vendors/${v.id}`); toast('تم الحذف'); nav('/vendors'); }} />}
    </>
  );
}
