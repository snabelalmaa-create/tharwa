import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { downloadCsv, fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { CHARGE_STATES, PAYMENT_METHODS, UNIT_TYPES, type ChargeState, type PaymentMethod, type UnitType } from '../../../shared/domain';
import { amountInWords } from '../../../shared/tafqit';
import { addDays, todayRiyadh } from '../../../shared/dates';
import { BrandLogo } from '../components/Layout';
import { Button, Card, ChargeStateBadge, Empty, ErrorBox, Field, Loading, MoneyInput, PageHeader, Segmented, Stat, useToast } from '../components/ui';
import { Attachments } from '../components/Attachments';
import { Icon } from '../components/Icon';
import { ReasonModal } from './Contracts';

const BANK_METHODS = ['bank_transfer', 'deposit', 'card'];
const monthStart = () => todayRiyadh().slice(0, 8) + '01';

// ---------------------------------------------------------------- مركز التحصيل
export function CollectionsPage() {
  const { can } = useApp();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as 'unpaid' | 'receipts') || 'unpaid';
  return (
    <>
      <PageHeader title="التحصيل وسندات القبض" actions={can('collections.create') && <Link className="btn btn-primary" to="/collections/new"><Icon name="plus" size={16} />سند قبض جديد</Link>} />
      <div className="tabs">
        <button className={tab === 'unpaid' ? 'active' : ''} onClick={() => setSp({ tab: 'unpaid' })}>الدفعات المستحقة والمتأخرة</button>
        <button className={tab === 'receipts' ? 'active' : ''} onClick={() => setSp({ tab: 'receipts' })}>سندات القبض</button>
      </div>
      {tab === 'unpaid' ? <UnpaidTab /> : <ReceiptsTab />}
    </>
  );
}

function UnpaidTab() {
  const { can } = useApp();
  const nav = useNavigate();
  const [state, setState] = useState<'unpaid' | 'overdue' | 'upcoming'>('unpaid');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const today = todayRiyadh();
  const range = state === 'upcoming' ? { from: addDays(today, 1), to: addDays(today, 60) } : {};
  const { data, error, loading } = useFetch<{ charges: any[] }>(`/charges${qs({ state, type, ...range })}`);
  const list = (data?.charges ?? []).filter((c) => !q || c.tenant_name.includes(q) || c.unit_number.includes(q) || c.contract_number.includes(q));
  const total = list.reduce((s, c) => s + c.outstanding_halalas, 0);
  return (
    <Card pad={false}>
      <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
        <Segmented value={state} onChange={setState} options={[{ value: 'unpaid', label: 'كل غير المدفوع حتى اليوم' }, { value: 'overdue', label: 'المتأخر فقط' }, { value: 'upcoming', label: 'القادم خلال 60 يوماً' }]} />
        <select className="input" style={{ width: 'auto' }} value={type} onChange={(e) => setType(e.target.value)}><option value="">الشقق والمحلات</option><option value="apartment">الشقق</option><option value="shop">المحلات</option></select>
        <input className="input" placeholder="بحث بالمستأجر أو الوحدة أو العقد…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="muted small" style={{ marginInlineStart: 'auto' }}>الإجمالي: <b className="num">{formatSAR(total)}</b> · {list.length} دفعة</span>
        {can('collections.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('installments.csv', ['المستأجر', 'الجوال', 'الوحدة', 'العقد', 'رقم الدفعة', 'تاريخ الاستحقاق', 'المبلغ', 'المدفوع', 'المتبقي', 'الحالة'],
          list.map((c) => [c.tenant_name, c.tenant_mobile, c.unit_number, c.contract_number, c.seq, c.due_date, halalasToInput(c.amount_halalas), halalasToInput(c.paid_halalas), halalasToInput(c.outstanding_halalas), CHARGE_STATES[c.state as ChargeState].label]))}>تصدير</Button>}
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !list.length ? <Empty icon="check" title="لا توجد دفعات في هذا التصنيف" /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>المستأجر</th><th>الوحدة</th><th>العقد</th><th>#</th><th>الاستحقاق</th><th>المبلغ</th><th>المتبقي</th><th>الحالة</th><th /></tr></thead>
          <tbody>{list.map((c) => (
            <tr key={c.id}>
              <td><Link to={`/tenants/${c.tenant_id}`}>{c.tenant_name}</Link>{c.tenant_mobile && <div className="small muted num">{c.tenant_mobile}</div>}</td>
              <td>{UNIT_TYPES[c.unit_type as UnitType]} <span className="num">{c.unit_number}</span></td>
              <td className="num"><Link to={`/contracts/${c.contract_id}`}>{c.contract_number}</Link></td>
              <td className="num">{c.seq}</td>
              <td className="num">{c.due_date}</td>
              <td className="num">{formatSAR(c.amount_halalas)}</td>
              <td className="num"><b>{formatSAR(c.outstanding_halalas)}</b></td>
              <td><ChargeStateBadge state={c.state} /></td>
              <td>{can('collections.create') && <Button variant="ghost" icon="receipt" onClick={() => nav(`/collections/new?contract=${c.contract_id}&charge=${c.id}`)}>تحصيل</Button>}</td>
            </tr>))}</tbody>
        </table></div>
      )}
    </Card>
  );
}

function ReceiptsTab() {
  const { can } = useApp();
  const nav = useNavigate();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayRiyadh());
  const [method, setMethod] = useState('');
  const [q, setQ] = useState('');
  const [voided, setVoided] = useState(false);
  const { data, error, loading } = useFetch<{ receipts: any[] }>(`/receipts${qs({ from, to, method, q, voided: voided ? 1 : undefined })}`);
  const list = data?.receipts ?? [];
  const valid = list.filter((r) => !r.voided_at);
  const total = valid.reduce((s, r) => s + r.amount_halalas, 0);
  const byMethod = useMemo(() => Object.entries(valid.reduce<Record<string, number>>((m, r) => ({ ...m, [r.method]: (m[r.method] ?? 0) + r.amount_halalas }), {})), [valid]);
  return (
    <>
      <div className="stats">
        <Stat label="إجمالي المحصل في الفترة" value={<span className="num">{formatSAR(total, false)}</span>} hint={`ر.س · ${valid.length} سند`} icon="wallet" tone="green" />
        {byMethod.map(([m, v]) => <Stat key={m} label={PAYMENT_METHODS[m as PaymentMethod]} value={<span className="num">{formatSAR(v, false)}</span>} hint="ر.س" icon="receipt" />)}
      </div>
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <label className="row small">من <input type="date" className="input ltr" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="row small">إلى <input type="date" className="input ltr" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <select className="input" style={{ width: 'auto' }} value={method} onChange={(e) => setMethod(e.target.value)}><option value="">كل الطرق</option>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <input className="input" placeholder="رقم السند أو المرجع أو المستأجر…" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="check small"><input type="checkbox" checked={voided} onChange={(e) => setVoided(e.target.checked)} />إظهار الملغاة</label>
          {can('collections.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv(`receipts_${from}_${to}.csv`, ['رقم السند', 'التاريخ', 'المستأجر', 'الوحدة', 'العقد', 'المبلغ', 'الطريقة', 'المرجع', 'الصندوق/الحساب', 'بواسطة', 'الحالة'],
            list.map((r) => [r.receipt_number, r.paid_on, r.tenant_name, r.unit_number, r.contract_number, halalasToInput(r.amount_halalas), PAYMENT_METHODS[r.method as PaymentMethod], r.reference, r.account_name, r.created_by_name, r.voided_at ? 'ملغي' : 'ساري']))}>تصدير</Button>}
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="receipt" title="لا توجد سندات في هذه الفترة" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم السند</th><th>التاريخ</th><th>المستأجر</th><th>الوحدة</th><th>العقد</th><th>المبلغ</th><th>الطريقة</th><th>الحساب</th><th>بواسطة</th></tr></thead>
            <tbody>{list.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => nav('/receipts/' + r.id)} style={{ opacity: r.voided_at ? 0.55 : 1 }}>
                <td className="num"><b>{r.receipt_number}</b>{r.voided_at && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>ملغي</span>}</td>
                <td className="num">{r.paid_on}</td><td>{r.tenant_name}</td><td className="num">{r.unit_number}</td><td className="num">{r.contract_number}</td>
                <td className="num">{r.voided_at ? <s>{formatSAR(r.amount_halalas)}</s> : <b>{formatSAR(r.amount_halalas)}</b>}</td>
                <td>{PAYMENT_METHODS[r.method as PaymentMethod]}{r.reference && <div className="small muted num">{r.reference}</div>}</td>
                <td className="small">{r.account_name}</td><td className="small">{r.created_by_name}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------- سند قبض جديد
export function NewReceiptPage() {
  const nav = useNavigate();
  const toast = useToast();
  const [sp] = useSearchParams();
  const contracts = useFetch<{ contracts: any[] }>('/contracts');
  const accounts = useFetch<{ accounts: any[] }>('/cash-accounts');
  const [contractId, setContractId] = useState(sp.get('contract') ?? '');
  const detail = useFetch<any>(contractId ? `/contracts/${contractId}` : null);
  const [f, setF] = useState({ paid_on: todayRiyadh(), amount: '', method: 'cash' as PaymentMethod, cash_account_id: '', reference: '', notes: '' });
  const [manual, setManual] = useState(false);
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const open = (detail.data?.charges ?? []).filter((c: any) => c.status === 'open' && c.outstanding_halalas > 0);
  const outstanding = open.reduce((s: number, c: any) => s + c.outstanding_halalas, 0);
  const amount = parseSAR(f.amount) ?? 0;
  const bank = BANK_METHODS.includes(f.method);
  const accs = (accounts.data?.accounts ?? []).filter((a) => a.is_active && (f.method === 'other' || (bank ? a.kind === 'bank' : a.kind === 'cash')));
  useEffect(() => { if (!accs.find((a) => a.id === f.cash_account_id)) setF((x) => ({ ...x, cash_account_id: accs[0]?.id ?? '' })); }, [accs.map((a) => a.id).join(), f.method]); // eslint-disable-line react-hooks/exhaustive-deps
  // عند القدوم من دفعة محددة: اقترح مبلغها
  useEffect(() => {
    const ch = sp.get('charge');
    if (ch && open.length && !f.amount) { const c = open.find((x: any) => x.id === ch); if (c) setF((x) => ({ ...x, amount: halalasToInput(c.outstanding_halalas) })); }
  }, [open.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // معاينة التوزيع التلقائي (الأقدم أولاً) — نفس منطق الخادم
  const fifo = useMemo(() => { let left = amount; return Object.fromEntries(open.map((c: any) => { const take = Math.max(0, Math.min(left, c.outstanding_halalas)); left -= take; return [c.id, take]; })); }, [amount, open]);
  const allocSum = Object.values(alloc).reduce((s, v) => s + (parseSAR(v) ?? 0), 0);
  const active = (contracts.data?.contracts ?? []).filter((k) => k.total_halalas > k.paid_halalas);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null); setFe({});
    try {
      const allocations = manual ? Object.entries(alloc).map(([charge_id, v]) => ({ charge_id, amount_halalas: parseSAR(v) ?? 0 })).filter((a) => a.amount_halalas > 0) : undefined;
      const r = await api.post('/receipts', { contract_id: contractId, paid_on: f.paid_on, amount_halalas: amount, method: f.method, cash_account_id: f.cash_account_id, reference: f.reference, notes: f.notes, allocations });
      toast(`تم إصدار السند ${r.receipt_number}`);
      nav('/receipts/' + r.id, { replace: true });
    } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader back={<Link to="/collections" className="back-link"><Icon name="back" size={14} />التحصيل</Link>} title="سند قبض جديد" subtitle="يُرقّم السند تلقائياً برقم فريد عند الحفظ" />
      <form onSubmit={submit}>
        <ErrorBox error={err} />
        <div className="grid grid-2">
          <Card title="العقد والمبلغ">
            <div className="form-grid cols-1">
              <Field label="العقد" error={fe.contract_id}>
                <select value={contractId} onChange={(e) => { setContractId(e.target.value); setAlloc({}); }} required>
                  <option value="">— اختر العقد (المستأجر / الوحدة) —</option>
                  {active.map((k) => <option key={k.id} value={k.id}>{k.contract_number} · {k.tenant_name} · {UNIT_TYPES[k.unit_type as UnitType]} {k.unit_number} · متبقٍ {formatSAR(k.total_halalas - k.paid_halalas)}</option>)}
                </select>
              </Field>
              {detail.data && <div className="small muted">المتبقي على العقد: <b className="num">{formatSAR(outstanding)}</b> · المستحق حتى اليوم: <b className="num">{formatSAR(detail.data.totals.due_halalas)}</b></div>}
              <Field label="المبلغ المستلم (ر.س)" error={fe.amount_halalas} hint={amount ? amountInWords(amount) : undefined}>
                <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required />
              </Field>
              {detail.data && outstanding > 0 && <div className="row small" style={{ gap: '.3rem' }}>
                {detail.data.totals.due_halalas > 0 && <button type="button" className="chip" onClick={() => setF({ ...f, amount: halalasToInput(detail.data.totals.due_halalas) })}>كامل المستحق</button>}
                {open[0] && <button type="button" className="chip" onClick={() => setF({ ...f, amount: halalasToInput(open[0].outstanding_halalas) })}>الدفعة التالية</button>}
                <button type="button" className="chip" onClick={() => setF({ ...f, amount: halalasToInput(outstanding) })}>كامل المتبقي</button>
              </div>}
              <Field label="تاريخ الدفع" error={fe.paid_on}><input type="date" className="ltr" max={todayRiyadh()} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} required /></Field>
            </div>
          </Card>
          <Card title="طريقة الدفع">
            <div className="form-grid cols-1">
              <Field label="الطريقة" error={fe.method}><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as PaymentMethod })}>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <Field label={bank ? 'الحساب البنكي' : 'الصندوق / الحساب'} error={fe.cash_account_id}>
                <select value={f.cash_account_id} onChange={(e) => setF({ ...f, cash_account_id: e.target.value })} required>
                  {!accs.length && <option value="">لا توجد حسابات مناسبة — أضفها من الإعدادات</option>}
                  {accs.map((a) => <option key={a.id} value={a.id}>{a.name}{a.bank_name ? ` – ${a.bank_name}` : ''}</option>)}
                </select>
              </Field>
              <Field label={bank ? 'رقم المرجع / العملية (إلزامي)' : 'رقم المرجع'} error={fe.reference}><input className="ltr" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} required={bank} /></Field>
              <Field label="ملاحظات" error={fe.notes}><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
            </div>
          </Card>
          {detail.data && (
            <Card title="توزيع المبلغ على الدفعات" className="span-all" actions={<label className="check small"><input type="checkbox" checked={manual} onChange={(e) => { setManual(e.target.checked); setAlloc(e.target.checked ? Object.fromEntries(Object.entries(fifo).filter(([, v]) => v > 0).map(([k, v]) => [k, halalasToInput(v)])) : {}); }} />توزيع يدوي</label>}>
              {!open.length ? <Empty icon="check" title="لا توجد دفعات متبقية على هذا العقد" /> : (
                <>
                  <p className="small muted" style={{ marginBottom: '.6rem' }}>{manual ? 'حدد المبلغ المخصص لكل دفعة؛ يجب أن يساوي المجموع مبلغ السند.' : 'يُوزع المبلغ تلقائياً على الأقدم استحقاقاً أولاً، ويشمل ذلك السداد المسبق للدفعات القادمة.'}</p>
                  <div className="table-wrap"><table className="table compact">
                    <thead><tr><th>#</th><th>الاستحقاق</th><th>المبلغ</th><th>المتبقي</th><th>الحالة</th><th>المخصص من هذا السند</th></tr></thead>
                    <tbody>{open.map((c: any) => (
                      <tr key={c.id}>
                        <td className="num">{c.seq}</td><td className="num">{c.due_date}</td><td className="num">{formatSAR(c.amount_halalas)}</td><td className="num">{formatSAR(c.outstanding_halalas)}</td><td><ChargeStateBadge state={c.state} /></td>
                        <td className="num">{manual
                          ? <MoneyInput className="input" style={{ width: 130 }} value={alloc[c.id] ?? ''} onChange={(v) => setAlloc({ ...alloc, [c.id]: v })} />
                          : fifo[c.id] ? <b>{formatSAR(fifo[c.id])}</b> : '—'}</td>
                      </tr>))}</tbody>
                    {manual && <tfoot><tr><td colSpan={5}>مجموع التوزيع</td><td className="num" style={{ color: allocSum !== amount ? 'var(--red)' : undefined }}><b>{formatSAR(allocSum)}</b>{allocSum !== amount && <span className="small"> (يجب أن يساوي {formatSAR(amount)})</span>}</td></tr></tfoot>}
                  </table></div>
                </>
              )}
            </Card>
          )}
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
          <Link to="/collections" className="btn">إلغاء</Link>
          <Button type="submit" variant="primary" icon="check" loading={busy} disabled={!amount || amount > outstanding || (manual && allocSum !== amount)}>حفظ وإصدار السند</Button>
        </div>
      </form>
    </>
  );
}

// ---------------------------------------------------------------- عرض / طباعة السند
export function ReceiptPage() {
  const { id } = useParams();
  const { can, branding, me } = useApp();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/receipts/${id}`);
  const [voiding, setVoiding] = useState(false);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const r = data.receipt;
  async function share() {
    const text = `${data.waqf_name}\nسند قبض رقم ${r.receipt_number}\nالمستأجر: ${r.tenant_name}\nالوحدة: ${r.unit_number} – العقد ${r.contract_number}\nالمبلغ: ${formatSAR(r.amount_halalas)}\n(${r.amount_words})\nالتاريخ: ${r.paid_on}`;
    if (navigator.share) { try { await navigator.share({ title: `سند قبض ${r.receipt_number}`, text }); } catch { /* أُلغي */ } }
    else { await navigator.clipboard.writeText(text); toast('تم نسخ نص السند'); }
  }
  return (
    <div className="receipt-page">
      <PageHeader back={<Link to="/collections?tab=receipts" className="back-link"><Icon name="back" size={14} />سندات القبض</Link>} title={<span className="row">سند قبض <span className="num">{r.receipt_number}</span>{r.voided_at && <span className="badge c-red">ملغي</span>}</span>}
        actions={<>
          {can('collections.print') && <Button variant="primary" icon="print" onClick={() => window.print()}>طباعة / حفظ PDF</Button>}
          <Button icon="share" onClick={share}>مشاركة</Button>
          {can('collections.approve') && !r.voided_at && <Button variant="ghost" icon="x" onClick={() => setVoiding(true)}>إلغاء السند</Button>}
        </>} />
      {r.voided_at && <div className="alert alert-error no-print"><div>ألغي هذا السند بتاريخ <span className="num">{fmtDateTime(r.voided_at)}</span> بواسطة {r.voided_by_name}. السبب: {r.void_reason}. الرقم محجوز ولا يُعاد استخدامه، والمبلغ أُعيد إلى رصيد الدفعات.</div></div>}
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
          <div><dt>طريقة الدفع</dt><dd>{PAYMENT_METHODS[r.method as PaymentMethod]}{r.reference && <> · مرجع <span className="num">{r.reference}</span></>} · {r.account_name}</dd></div>
          {r.notes && <div><dt>ملاحظات</dt><dd>{r.notes}</dd></div>}
        </dl>
        <div className="table-wrap"><table className="table compact receipt-alloc">
          <thead><tr><th>الدفعة</th><th>تاريخ الاستحقاق</th><th>الفترة</th><th>قيمة الدفعة</th><th>المسدد بهذا السند</th></tr></thead>
          <tbody>{data.allocations.map((a: any) => <tr key={a.seq}><td className="num">{a.seq}</td><td className="num">{a.due_date}</td><td className="num small">{a.period_start ? `${a.period_start} → ${a.period_end}` : '—'}</td><td className="num">{formatSAR(a.charge_amount)}</td><td className="num"><b>{formatSAR(a.amount_halalas)}</b></td></tr>)}</tbody>
        </table></div>
        <div className="row small" style={{ justifyContent: 'space-between' }}>
          <span>المتبقي على العقد حالياً: <b className="num">{formatSAR(data.contract_remaining_halalas)}</b></span>
          <span className="muted">أُصدر بواسطة {r.created_by_name} · <span className="num">{fmtDateTime(r.created_at)}</span></span>
        </div>
        <footer className="receipt-sign">
          <div><span>المستلم</span><i /></div>
          <div><span>الختم</span><i /></div>
        </footer>
        <div className="receipt-print-meta">طُبع بواسطة {me?.user.full_name} · <span className="num">{fmtDateTime(new Date().toISOString())}</span> · {branding?.system_name}</div>
      </div>
      {can('files.view') && <div className="no-print" style={{ marginTop: '1rem' }}><Attachments entity="receipt" entityId={r.id} files={data.files} canUpload={can('files.create') && can('collections.create')} onChange={reload} title="مرفقات السند (صورة الحوالة، الإيصال البنكي…)" /></div>}
      {voiding && <ReasonModal title={`إلغاء السند ${r.receipt_number}`} danger confirmLabel="إلغاء السند" note="لا يُحذف السند؛ يبقى الرقم محجوزاً ويُعاد المبلغ إلى الدفعات المرتبطة."
        onClose={() => setVoiding(false)} onSubmit={async (reason) => { await api.post(`/receipts/${r.id}/void`, { reason }); toast('تم إلغاء السند'); setVoiding(false); reload(); }} />}
    </div>
  );
}
