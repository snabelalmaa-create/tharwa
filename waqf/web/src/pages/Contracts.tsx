import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { useProperty } from '../hooks-property';
import { downloadCsv, fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { CONTRACT_STATES, CONTRACT_TYPES, EJAR_STATUSES, PAYMENT_METHODS, UNIT_TYPES, type ContractState, type PaymentMethod, type UnitType } from '../../../shared/domain';
import { FREQUENCIES, type Frequency } from '../../../shared/schedule';
import { addDays, addMonths, todayRiyadh } from '../../../shared/dates';
import { Button, Card, ChargeStateBadge, Confirm, ContractStateBadge, Empty, ErrorBox, Field, Loading, Modal, MoneyInput, PageHeader, Segmented, Stat, useToast } from '../components/ui';
import { Attachments } from '../components/Attachments';
import { Icon } from '../components/Icon';
import { TenantForm } from './Tenants';
import { DepositsPanel } from './Deposits';

const EVENT_LABELS: Record<string, string> = {
  create: 'إنشاء', update: 'تعديل بيانات', renew: 'تجديد', extend: 'تمديد', rent_change: 'تعديل القيمة', close: 'إنهاء / فسخ',
  move_out: 'إخلاء', handover: 'إخلاء وتسليم', cancel_charge: 'إلغاء دفعة',
};

// ---------------------------------------------------------------- القائمة
export function ContractsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [state, setState] = useState<'' | ContractState>('');
  const [type, setType] = useState('');
  const { data, error, loading } = useFetch<{ contracts: any[] }>(`/contracts${qs({ q, type })}`);
  const all = data?.contracts ?? [];
  const list = state ? all.filter((k) => k.state === state) : all;
  const counts = useMemo(() => Object.fromEntries(Object.keys(CONTRACT_STATES).map((s) => [s, all.filter((k) => k.state === s).length])), [all]);
  return (
    <>
      <PageHeader title="العقود" subtitle={`${list.length} عقد`} actions={<>
        {can('contracts.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('contracts.csv',
          ['رقم العقد', 'رقم إيجار', 'النوع', 'الوحدة', 'المستأجر', 'البداية', 'النهاية', 'الإيجار السنوي', 'طريقة السداد', 'قيمة الاستحقاقات', 'المدفوع', 'المتأخر', 'الحالة'],
          list.map((k) => [k.contract_number, k.ejar_number, CONTRACT_TYPES[k.contract_type as keyof typeof CONTRACT_TYPES], k.unit_number, k.tenant_name, k.start_date, k.end_date,
            halalasToInput(k.annual_rent_halalas), FREQUENCIES[k.payment_frequency as Frequency].label, halalasToInput(k.total_halalas), halalasToInput(k.paid_halalas), halalasToInput(k.overdue_halalas), CONTRACT_STATES[k.state as ContractState].label]))}>تصدير Excel</Button>}
        {can('contracts.create') && <Link className="btn btn-primary" to="/contracts/new"><Icon name="plus" size={16} />عقد جديد</Link>}
      </>} />
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث برقم العقد أو رقم إيجار أو المستأجر أو الوحدة…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 280 }} />
          <select className="input" style={{ width: 'auto' }} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">كل الأنواع</option><option value="residential">سكني</option><option value="commercial">تجاري</option>
          </select>
          <Segmented value={state} onChange={setState} options={[{ value: '', label: `الكل (${all.length})` },
            ...(Object.entries(CONTRACT_STATES) as [ContractState, any][]).filter(([s]) => counts[s]).map(([s, v]) => ({ value: s, label: `${v.label} (${counts[s]})` }))]} />
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="file" title="لا توجد عقود">{can('contracts.create') && 'أنشئ أول عقد من زر «عقد جديد».'}</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم العقد</th><th>الوحدة</th><th>المستأجر</th><th>المدة</th><th>الإيجار السنوي</th><th>السداد</th><th>المدفوع / القيمة</th><th>المتأخر</th><th>الحالة</th></tr></thead>
            <tbody>{list.map((k) => (
              <tr key={k.id} className="clickable" onClick={() => nav('/contracts/' + k.id)}>
                <td className="num"><b>{k.contract_number}</b>{k.ejar_number && <div className="small muted">إيجار: {k.ejar_number}</div>}</td>
                <td>{UNIT_TYPES[k.unit_type as UnitType]} <span className="num">{k.unit_number}</span></td>
                <td>{k.tenant_name}</td>
                <td className="num small">{k.start_date}<br />{k.end_date}</td>
                <td className="num">{formatSAR(k.annual_rent_halalas)}</td>
                <td>{FREQUENCIES[k.payment_frequency as Frequency].label}</td>
                <td className="num">{formatSAR(k.paid_halalas, false)} / {formatSAR(k.total_halalas, false)}</td>
                <td className="num" style={{ color: k.overdue_halalas ? 'var(--red)' : undefined, fontWeight: k.overdue_halalas ? 700 : undefined }}>{k.overdue_halalas ? formatSAR(k.overdue_halalas) : '—'}</td>
                <td><ContractStateBadge state={k.state} /></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------- نموذج الشروط المالية + معاينة الجدول
type Terms = { start_date: string; end_date: string; annual_rent: string; payment_frequency: Frequency; custom: { due_date: string; amount: string }[]; deposit: string; grace_days: string };

function termsPayload(t: Terms) {
  return {
    start_date: t.start_date, end_date: t.end_date, annual_rent_halalas: parseSAR(t.annual_rent) ?? 0, payment_frequency: t.payment_frequency,
    custom_schedule: t.payment_frequency === 'custom' ? t.custom.filter((c) => c.due_date || c.amount).map((c) => ({ due_date: c.due_date, amount_halalas: parseSAR(c.amount) ?? 0 })) : undefined,
    deposit_halalas: parseSAR(t.deposit) ?? 0, grace_days: Number(t.grace_days) || 0,
  };
}

function SchedulePreview({ terms }: { terms: Terms }) {
  const [res, setRes] = useState<{ schedule: any[]; total_halalas: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(termsPayload(terms));
  useEffect(() => {
    const p = termsPayload(terms);
    if (!p.start_date || !p.end_date || !p.annual_rent_halalas) { setRes(null); setErr(null); return; }
    const t = setTimeout(() => {
      api.post('/contracts/preview-schedule', p).then((r) => { setRes(r); setErr(null); }).catch((e) => { setRes(null); setErr(e.message); });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (err) return <div className="alert alert-error">{err}</div>;
  if (!res) return <p className="muted small">أدخل تاريخ البداية والنهاية والإيجار السنوي لعرض جدول الاستحقاقات.</p>;
  return (
    <div className="table-wrap"><table className="table compact">
      <thead><tr><th>#</th><th>تاريخ الاستحقاق</th><th>الفترة</th><th>المبلغ</th></tr></thead>
      <tbody>{res.schedule.map((s, i) => (
        <tr key={i}><td className="num">{i + 1}</td><td className="num">{s.due_date}</td><td className="num small muted">{s.period_start ? `${s.period_start} → ${s.period_end}` : '—'}</td><td className="num">{formatSAR(s.amount_halalas)}</td></tr>
      ))}</tbody>
      <tfoot><tr><td colSpan={3}><b>إجمالي قيمة العقد ({res.schedule.length} دفعة)</b></td><td className="num"><b>{formatSAR(res.total_halalas)}</b></td></tr></tfoot>
    </table></div>
  );
}

function TermsFields({ t, set, fe, lockStart }: { t: Terms; set: (t: Terms) => void; fe: Record<string, string>; lockStart?: boolean }) {
  const quickEnd = (months: number) => t.start_date && set({ ...t, end_date: addDays(addMonths(t.start_date, months), -1) });
  return (
    <div className="form-grid">
      <Field label="تاريخ البداية" error={fe.start_date}><input type="date" className="ltr" value={t.start_date} disabled={lockStart} onChange={(e) => set({ ...t, start_date: e.target.value })} required /></Field>
      <Field label="تاريخ النهاية" error={fe.end_date} hint="">
        <input type="date" className="ltr" value={t.end_date} onChange={(e) => set({ ...t, end_date: e.target.value })} required />
        <span className="row small" style={{ gap: '.3rem', marginTop: '.3rem' }}>{[6, 12, 24, 36].map((m) => <button type="button" key={m} className="chip" onClick={() => quickEnd(m)}>{m === 6 ? '6 أشهر' : `${m / 12} ${m === 12 ? 'سنة' : 'سنوات'}`}</button>)}</span>
      </Field>
      <Field label="الإيجار السنوي (ر.س)" error={fe.annual_rent_halalas}><MoneyInput value={t.annual_rent} onChange={(v) => set({ ...t, annual_rent: v })} required /></Field>
      <Field label="طريقة السداد" error={fe.payment_frequency}>
        <select value={t.payment_frequency} onChange={(e) => set({ ...t, payment_frequency: e.target.value as Frequency, custom: t.custom.length ? t.custom : [{ due_date: t.start_date, amount: '' }] })}>
          {Object.entries(FREQUENCIES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </Field>
      <Field label="مبلغ التأمين (ر.س)" error={fe.deposit_halalas} hint="يُسجل منفصلاً عن الإيراد"><MoneyInput value={t.deposit} onChange={(v) => set({ ...t, deposit: v })} /></Field>
      <Field label="فترة السماح (أيام)" error={fe.grace_days} hint="بعدها تُعد الدفعة متأخرة"><input type="number" min={0} max={365} className="ltr" value={t.grace_days} onChange={(e) => set({ ...t, grace_days: e.target.value })} /></Field>
      {t.payment_frequency === 'custom' && (
        <div className="span-3">
          <div className="field-label" style={{ marginBottom: '.4rem' }}>الدفعات المخصصة {fe.custom_schedule && <span className="field-error">{fe.custom_schedule}</span>}</div>
          {t.custom.map((c, i) => (
            <div key={i} className="row" style={{ marginBottom: '.4rem' }}>
              <span className="num muted" style={{ width: 24 }}>{i + 1}</span>
              <input type="date" className="input ltr" style={{ width: 170 }} value={c.due_date} onChange={(e) => set({ ...t, custom: t.custom.map((x, j) => (j === i ? { ...x, due_date: e.target.value } : x)) })} />
              <MoneyInput className="input" style={{ width: 160 }} value={c.amount} onChange={(v) => set({ ...t, custom: t.custom.map((x, j) => (j === i ? { ...x, amount: v } : x)) })} />
              <button type="button" className="icon-btn" title="حذف" onClick={() => set({ ...t, custom: t.custom.filter((_, j) => j !== i) })}><Icon name="trash" size={15} /></button>
            </div>
          ))}
          <Button type="button" icon="plus" onClick={() => set({ ...t, custom: [...t.custom, { due_date: '', amount: '' }] })}>إضافة دفعة</Button>
        </div>
      )}
    </div>
  );
}

const emptyTerms = (start = todayRiyadh()): Terms => ({ start_date: start, end_date: addDays(addMonths(start, 12), -1), annual_rent: '', payment_frequency: 'annual', custom: [], deposit: '', grace_days: '0' });

// ---------------------------------------------------------------- عقد جديد
export function NewContractPage() {
  const nav = useNavigate();
  const toast = useToast();
  const [sp] = useSearchParams();
  const { propertyId } = useProperty();
  const units = useFetch<{ units: any[] }>(propertyId ? `/units?property_id=${propertyId}` : null);
  const tenants = useFetch<{ tenants: any[] }>('/tenants');
  const [unitId, setUnitId] = useState(sp.get('unit') ?? '');
  const [tenantId, setTenantId] = useState(sp.get('tenant') ?? '');
  const [terms, setTerms] = useState<Terms>(emptyTerms());
  const [extra, setExtra] = useState({ business_activity: '', ejar_number: '', ejar_status: 'not_registered', ejar_documented_at: '', payment_method_note: '', terms: '', notes: '' });
  const [newTenant, setNewTenant] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const unitList = (units.data?.units ?? []).filter((u) => u.status !== 'unavailable');
  const unit = unitList.find((u) => u.id === unitId);
  // اقتراح: الإيجار المرجعي للوحدة، وبداية العقد بعد انتهاء العقد الحالي إن وُجد
  useEffect(() => {
    if (!unit) return;
    setTerms((t) => {
      const start = unit.contract_end && unit.contract_end >= t.start_date ? addDays(unit.contract_end, 1) : t.start_date;
      return { ...t, start_date: start, end_date: start !== t.start_date ? addDays(addMonths(start, 12), -1) : t.end_date, annual_rent: t.annual_rent || (unit.annual_rent_halalas ? halalasToInput(unit.annual_rent_halalas) : '') };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitId, !!unit]);
  const isShop = unit?.unit_type === 'shop';
  const setX = (k: keyof typeof extra) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setExtra({ ...extra, [k]: e.target.value });

  return (
    <>
      <PageHeader back={<Link to="/contracts" className="back-link"><Icon name="back" size={14} />العقود</Link>} title="عقد إيجار جديد" subtitle="يُنشأ جدول الاستحقاقات تلقائياً عند الحفظ" />
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null); setFe({});
        try {
          const r = await api.post('/contracts', { unit_id: unitId, tenant_id: tenantId, ...termsPayload(terms), ...extra, business_activity: isShop ? extra.business_activity : null });
          toast(`تم إنشاء العقد ${r.contract_number}`);
          nav('/contracts/' + r.id, { replace: true });
        } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); window.scrollTo({ top: 0, behavior: 'smooth' }); }
        finally { setBusy(false); }
      }}>
        <ErrorBox error={err} />
        <div className="grid grid-2">
          <Card title="الوحدة والمستأجر">
            <div className="form-grid cols-1">
              <Field label="الوحدة" error={fe.unit_id}>
                <select value={unitId} onChange={(e) => setUnitId(e.target.value)} required>
                  <option value="">— اختر الوحدة —</option>
                  {(['shop', 'apartment'] as const).map((t) => (
                    <optgroup key={t} label={t === 'shop' ? 'المحلات' : 'الشقق'}>
                      {unitList.filter((u) => u.unit_type === t).map((u) => (
                        <option key={u.id} value={u.id}>{u.unit_number} — {u.floor_name}{u.tenant_name ? ` (مؤجرة حتى ${u.contract_end})` : ' (شاغرة)'}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </Field>
              {unit && <div className="small muted">نوع العقد: <b>{isShop ? 'تجاري' : 'سكني'}</b>{unit.tenant_name && <> · العقد الحالي ينتهي <b className="num">{unit.contract_end}</b> — يجب أن يبدأ العقد الجديد بعده</>}</div>}
              <Field label="المستأجر" error={fe.tenant_id}>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <select value={tenantId} onChange={(e) => setTenantId(e.target.value)} required style={{ flex: 1 }}>
                    <option value="">— اختر المستأجر —</option>
                    {(tenants.data?.tenants ?? []).map((t) => <option key={t.id} value={t.id}>{t.tenant_type === 'company' ? `${t.company_name} (${t.name})` : t.name}{t.mobile ? ` · ${t.mobile}` : ''}</option>)}
                  </select>
                  <Button type="button" icon="plus" onClick={() => setNewTenant(true)}>جديد</Button>
                </div>
              </Field>
              {isShop && <Field label="النشاط التجاري" error={fe.business_activity}><input value={extra.business_activity} onChange={setX('business_activity')} placeholder={unit?.allowed_activity ?? ''} /></Field>}
            </div>
          </Card>
          <Card title="التوثيق في منصة إيجار" actions={<span className="small muted">إدخال يدوي</span>}>
            <div className="form-grid cols-1">
              <Field label="رقم عقد إيجار" error={fe.ejar_number}><input className="ltr" value={extra.ejar_number} onChange={setX('ejar_number')} /></Field>
              <Field label="حالة التوثيق" error={fe.ejar_status}><select value={extra.ejar_status} onChange={setX('ejar_status')}>{Object.entries(EJAR_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              {extra.ejar_status === 'documented' && <Field label="تاريخ التوثيق" error={fe.ejar_documented_at}><input type="date" className="ltr" value={extra.ejar_documented_at} onChange={setX('ejar_documented_at')} /></Field>}
              <p className="small muted">لا يوجد ربط آلي مع منصة إيجار؛ تُسجّل البيانات يدوياً من العقد الموثق.</p>
            </div>
          </Card>
          <Card title="المدة والقيمة وطريقة السداد" className="span-all"><TermsFields t={terms} set={setTerms} fe={fe} /></Card>
          <Card title="معاينة جدول الاستحقاقات" className="span-all"><SchedulePreview terms={terms} /></Card>
          <Card title="الشروط والملاحظات" className="span-all">
            <div className="form-grid">
              <Field label="ملاحظة طريقة الدفع" error={fe.payment_method_note}><input value={extra.payment_method_note} onChange={setX('payment_method_note')} placeholder="مثال: تحويل إلى حساب الوقف" /></Field>
              <Field label="الشروط الخاصة" span={2} error={fe.terms}><textarea value={extra.terms} onChange={setX('terms')} /></Field>
              <Field label="ملاحظات" span={3} error={fe.notes}><textarea value={extra.notes} onChange={setX('notes')} /></Field>
            </div>
          </Card>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
          <Link to="/contracts" className="btn">إلغاء</Link>
          <Button type="submit" variant="primary" icon="check" loading={busy}>حفظ العقد وإنشاء الاستحقاقات</Button>
        </div>
      </form>
      {newTenant && <TenantForm onClose={() => setNewTenant(false)} onSaved={(id) => { setNewTenant(false); tenants.reload(); setTenantId(id); }} />}
    </>
  );
}

// ---------------------------------------------------------------- تفاصيل العقد
type Op = null | 'edit' | 'renew' | 'extend' | 'rent' | 'close' | 'moveout' | { cancel: any };

export function ContractDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/contracts/${id}`);
  const [tab, setTab] = useState<'schedule' | 'receipts' | 'events' | 'files' | 'terms' | 'deposit'>('schedule');
  const [op, setOp] = useState<Op>(null);
  const [ob, setOb] = useState<null | 'new' | { edit: any } | { del: any }>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const k = data.contract;
  const t = data.totals;
  const active = k.status === 'active';
  const done = () => { setOp(null); reload(); };
  return (
    <>
      <PageHeader
        back={<Link to="/contracts" className="back-link"><Icon name="back" size={14} />العقود</Link>}
        title={<span className="row">عقد <span className="num">{k.contract_number}</span><ContractStateBadge state={k.state} /></span>}
        subtitle={<>{CONTRACT_TYPES[k.contract_type as keyof typeof CONTRACT_TYPES]} · <Link to={`/units/${k.unit_id}`}>{UNIT_TYPES[k.unit_type as UnitType]} {k.unit_number}</Link> · <Link to={`/tenants/${k.tenant_id}`}>{k.tenant_company ?? k.tenant_name}</Link></>}
        actions={<>
          {can('collections.create') && active && t.remaining_halalas > 0 && <Link className="btn btn-primary" to={`/collections/new?contract=${k.id}`}><Icon name="receipt" size={16} />تسجيل دفعة</Link>}
          {can('contracts.create') && k.status !== 'terminated' && !data.renewals.some((r: any) => r.status === 'active') && <Button icon="renew" onClick={() => setOp('renew')}>تجديد</Button>}
          {can('contracts.update') && active && <Button icon="calendar" onClick={() => setOp('extend')}>تمديد</Button>}
          {can('contracts.update') && active && <Button icon="edit" onClick={() => setOp('rent')}>تعديل القيمة</Button>}
          {can('contracts.update') && active && <Button icon="x" onClick={() => setOp('close')}>إنهاء / فسخ</Button>}
          {can('contracts.update') && !active && <Button icon="key" onClick={() => setOp('moveout')}>{k.move_out_date ? 'تحديث الإخلاء والتسليم' : 'تسجيل الإخلاء والتسليم'}</Button>}
          {can('collections.approve') && !data.charges.some((c: any) => c.is_opening && c.status === 'open') && <Button icon="wallet" onClick={() => setOb('new')}>رصيد سابق</Button>}
          {can('contracts.print') && <Button icon="print" onClick={() => window.print()}>طباعة</Button>}
        </>}
      />
      {(data.previous || data.renewals.length > 0) && (
        <div className="alert alert-info no-print"><div>
          {data.previous && <>هذا العقد تجديد للعقد <Link to={`/contracts/${data.previous.id}`} className="num">{data.previous.contract_number}</Link> ({data.previous.start_date} ← {data.previous.end_date}). </>}
          {data.renewals.map((r: any) => <span key={r.id}>تم تجديده بالعقد <Link to={`/contracts/${r.id}`} className="num">{r.contract_number}</Link> ابتداءً من <span className="num">{r.start_date}</span>. </span>)}
        </div></div>
      )}
      <div className="stats">
        <Stat label="قيمة العقد" value={<span className="num">{formatSAR(t.contract_value_halalas, false)}</span>} hint="ر.س · مجموع الاستحقاقات القائمة" icon="file" />
        <Stat label="المدفوع" value={<span className="num">{formatSAR(t.paid_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
        <Stat label="المتبقي" value={<span className="num">{formatSAR(t.remaining_halalas, false)}</span>} hint="ر.س" icon="wallet" />
        <Stat label="المستحق حتى اليوم" value={<span className="num">{formatSAR(t.due_halalas, false)}</span>} hint="ر.س غير مدفوع" icon="calendar" tone="blue" />
        <Stat label="المتأخر" value={<span className="num" style={{ color: t.overdue_halalas ? 'var(--red)' : undefined }}>{formatSAR(t.overdue_halalas, false)}</span>} hint={`ر.س · بعد ${k.grace_days} يوم سماح`} icon="alert" tone="gray" />
      </div>
      <div className="grid grid-2">
        <Card title="بيانات العقد" actions={can('contracts.update') && <Button variant="ghost" icon="edit" onClick={() => setOp('edit')}>تعديل البيانات</Button>}>
          <dl className="details">
            <div><dt>المدة</dt><dd className="num">{k.start_date} → {k.end_date}</dd></div>
            <div><dt>الإيجار السنوي</dt><dd className="num">{formatSAR(k.annual_rent_halalas)}</dd></div>
            <div><dt>طريقة السداد</dt><dd>{FREQUENCIES[k.payment_frequency as Frequency].label}</dd></div>
            <div><dt>التأمين</dt><dd className="num">{formatSAR(k.deposit_halalas)}</dd></div>
            <div><dt>فترة السماح</dt><dd><span className="num">{k.grace_days}</span> يوم</dd></div>
            {k.contract_type === 'commercial' && <div><dt>النشاط التجاري</dt><dd>{k.business_activity ?? '—'}</dd></div>}
            <div><dt>رقم عقد إيجار</dt><dd className="num">{k.ejar_number ?? '—'}</dd></div>
            <div><dt>حالة التوثيق</dt><dd>{EJAR_STATUSES[k.ejar_status as keyof typeof EJAR_STATUSES]}{k.ejar_documented_at && <span className="muted"> · <span className="num">{k.ejar_documented_at}</span></span>}</dd></div>
          </dl>
        </Card>
        <Card title="المستأجر والوحدة">
          <dl className="details">
            <div><dt>المستأجر</dt><dd><Link to={`/tenants/${k.tenant_id}`}>{k.tenant_name}</Link></dd></div>
            {k.tenant_company && <div><dt>المنشأة</dt><dd>{k.tenant_company}</dd></div>}
            {k.tenant_cr && <div><dt>السجل التجاري</dt><dd className="num">{k.tenant_cr}</dd></div>}
            <div><dt>الهوية</dt><dd className="num">{k.tenant_id_number ?? '—'}</dd></div>
            <div><dt>الجوال</dt><dd className="num">{k.tenant_mobile ?? '—'}</dd></div>
            <div><dt>الوحدة</dt><dd><Link to={`/units/${k.unit_id}`}>{UNIT_TYPES[k.unit_type as UnitType]} {k.unit_number}</Link> · {k.floor_name}</dd></div>
            {k.closed_at && <div><dt>{k.status === 'terminated' ? 'تاريخ الفسخ' : 'تاريخ الإنهاء'}</dt><dd className="num">{k.closed_at}</dd></div>}
            {k.close_reason && <div><dt>السبب</dt><dd>{k.close_reason}</dd></div>}
            {k.move_out_date && <div><dt>الإخلاء</dt><dd className="num">{k.move_out_date}</dd></div>}
            {k.handover_date && <div><dt>تسليم الوحدة</dt><dd className="num">{k.handover_date}</dd></div>}
          </dl>
          {k.handover_notes && <p className="small" style={{ marginTop: '.6rem', whiteSpace: 'pre-wrap' }}><b>ملاحظات التسليم: </b>{k.handover_notes}</p>}
        </Card>
      </div>
      <div className="tabs no-print" style={{ marginTop: '1rem' }}>
        <button className={tab === 'schedule' ? 'active' : ''} onClick={() => setTab('schedule')}>جدول الاستحقاقات ({data.charges.filter((c: any) => c.status === 'open').length})</button>
        {can('collections.view') && <button className={tab === 'receipts' ? 'active' : ''} onClick={() => setTab('receipts')}>سندات القبض ({data.receipts.length})</button>}
        {k.deposit_halalas > 0 && <button className={tab === 'deposit' ? 'active' : ''} onClick={() => setTab('deposit')}>التأمين</button>}
        <button className={tab === 'terms' ? 'active' : ''} onClick={() => setTab('terms')}>الشروط والملاحظات</button>
        <button className={tab === 'events' ? 'active' : ''} onClick={() => setTab('events')}>سجل التغييرات ({data.events.length})</button>
        {can('files.view') && <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>المرفقات ({data.files.length})</button>}
      </div>
      {tab === 'schedule' && (
        <Card pad={false}>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>#</th><th>تاريخ الاستحقاق</th><th>الفترة</th><th>المبلغ</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th><th className="no-print" /></tr></thead>
            <tbody>{data.charges.map((c: any) => (
              <tr key={c.id} style={{ opacity: c.status === 'cancelled' ? 0.5 : 1 }}>
                <td className="num">{c.is_opening ? <span className="badge c-purple">رصيد سابق</span> : c.seq}</td>
                <td className="num">{c.due_date}</td>
                <td className="num small muted">{c.period_start ? `${c.period_start} → ${c.period_end}` : '—'}{c.description && <div>{c.description}</div>}{c.cancel_reason && <div>{c.cancel_reason}</div>}</td>
                <td className="num">{c.status === 'cancelled' ? <s>{formatSAR(c.amount_halalas)}</s> : formatSAR(c.amount_halalas)}</td>
                <td className="num">{c.paid_halalas ? formatSAR(c.paid_halalas) : '—'}</td>
                <td className="num">{c.outstanding_halalas ? formatSAR(c.outstanding_halalas) : '—'}</td>
                <td><ChargeStateBadge state={c.state} /></td>
                <td className="no-print">{can('collections.approve') && c.status === 'open' && c.paid_halalas === 0 && (c.is_opening
                  ? <span className="row" style={{ gap: 2 }}><button className="icon-btn" title="تعديل الرصيد السابق" onClick={() => setOb({ edit: c })}><Icon name="edit" size={15} /></button><button className="icon-btn" title="حذف الرصيد السابق" onClick={() => setOb({ del: c })}><Icon name="trash" size={15} /></button></span>
                  : <button className="icon-btn" title="إلغاء الدفعة" onClick={() => setOp({ cancel: c })}><Icon name="x" size={15} /></button>)}</td>
              </tr>))}</tbody>
          </table></div>
        </Card>
      )}
      {tab === 'receipts' && (
        <Card pad={false}>
          {!data.receipts.length ? <Empty icon="receipt" title="لا توجد سندات قبض لهذا العقد" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>رقم السند</th><th>التاريخ</th><th>المبلغ</th><th>الطريقة</th><th>الدفعات</th><th>بواسطة</th></tr></thead>
              <tbody>{data.receipts.map((r: any) => (
                <tr key={r.id} className="clickable" onClick={() => nav('/receipts/' + r.id)} style={{ opacity: r.voided_at ? 0.55 : 1 }}>
                  <td className="num"><b>{r.receipt_number}</b>{r.voided_at && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>ملغي</span>}</td>
                  <td className="num">{r.paid_on}</td><td className="num">{r.voided_at ? <s>{formatSAR(r.amount_halalas)}</s> : formatSAR(r.amount_halalas)}</td>
                  <td>{PAYMENT_METHODS[r.method as PaymentMethod]}{r.reference && <span className="small muted num"> · {r.reference}</span>}</td>
                  <td className="num small">{r.charge_seqs ?? '—'}</td><td className="small">{r.created_by_name}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </Card>
      )}
      {tab === 'deposit' && <DepositsPanel contractId={k.id} />}
      {tab === 'terms' && (
        <Card>
          <h4>ملاحظة طريقة الدفع</h4><p className="muted">{k.payment_method_note || '—'}</p>
          <h4 style={{ marginTop: '.8rem' }}>الشروط الخاصة</h4><p style={{ whiteSpace: 'pre-wrap' }}>{k.terms || <span className="muted">—</span>}</p>
          <h4 style={{ marginTop: '.8rem' }}>ملاحظات</h4><p style={{ whiteSpace: 'pre-wrap' }}>{k.notes || <span className="muted">—</span>}</p>
        </Card>
      )}
      {tab === 'events' && (
        <Card pad={false}>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>العملية</th><th>التفاصيل</th></tr></thead>
            <tbody>{data.events.map((e: any) => (
              <tr key={e.id}><td className="num">{fmtDateTime(e.at)}</td><td>{e.username}</td><td><span className="badge c-primary">{EVENT_LABELS[e.event] ?? e.event}</span></td>
                <td>{e.summary}<EventDiff before={e.snapshot_before} after={e.snapshot_after} /></td></tr>))}</tbody>
          </table></div>
        </Card>
      )}
      {tab === 'files' && <Attachments entity="contract" entityId={k.id} files={data.files} canUpload={can('files.create') && can('contracts.update')} onChange={reload} title="مرفقات العقد (نسخة العقد الموثق، المحاضر…)" />}

      {op === 'edit' && <EditContractModal k={k} onClose={() => setOp(null)} onDone={done} />}
      {op === 'renew' && <RenewModal k={k} onClose={() => setOp(null)} onDone={(nid) => { setOp(null); nav('/contracts/' + nid); }} />}
      {op === 'extend' && <ExtendModal k={k} onClose={() => setOp(null)} onDone={done} />}
      {op === 'rent' && <RentChangeModal k={k} charges={data.charges} onClose={() => setOp(null)} onDone={done} />}
      {op === 'close' && <CloseModal k={k} canApprove={can('contracts.approve')} onClose={() => setOp(null)} onDone={done} />}
      {op === 'moveout' && <MoveOutModal k={k} onClose={() => setOp(null)} onDone={done} />}
      {op && typeof op === 'object' && <ReasonModal title={`إلغاء الدفعة رقم ${op.cancel.seq} (${formatSAR(op.cancel.amount_halalas)})`} danger confirmLabel="إلغاء الدفعة"
        note="لا تُحذف الدفعة؛ تبقى في السجل بحالة «ملغي» ولا تُحتسب ضمن المستحقات." onClose={() => setOp(null)}
        onSubmit={async (reason) => { await api.post(`/charges/${op.cancel.id}/cancel`, { reason }); toast('تم إلغاء الدفعة'); done(); }} />}
      {(ob === 'new' || (ob && 'edit' in ob)) && <OpeningBalanceModal contractId={k.id} charge={ob === 'new' ? null : ob.edit} onClose={() => setOb(null)} onDone={() => { setOb(null); setTab('schedule'); reload(); }} />}
      {ob && typeof ob === 'object' && 'del' in ob && <ReasonModal danger title={`حذف الرصيد السابق (${formatSAR(ob.del.amount_halalas)})`} confirmLabel="حذف"
        note="يُلغى أثره من حساب المستأجر والقيود، ويبقى محفوظاً في سجل التغييرات للمراجعة." onClose={() => setOb(null)}
        onSubmit={async (reason) => { await api.del(`/contracts/${k.id}/opening-balance/${ob.del.id}?reason=${encodeURIComponent(reason)}`); toast('تم حذف الرصيد السابق'); setOb(null); reload(); }} />}
    </>
  );
}

function EventDiff({ before, after }: { before: string | null; after: string | null }) {
  const [open, setOpen] = useState(false);
  if (!before && !after) return null;
  return (
    <div className="small">
      <button className="link-btn" onClick={() => setOpen(!open)}>{open ? 'إخفاء النسخة السابقة/اللاحقة' : 'عرض النسخة السابقة/اللاحقة'}</button>
      {open && <div className="grid grid-2" style={{ gap: '.5rem', marginTop: '.3rem' }}>
        <pre className="snapshot">{before ? JSON.stringify(JSON.parse(before), null, 1) : '—'}</pre>
        <pre className="snapshot">{after ? JSON.stringify(JSON.parse(after), null, 1) : '—'}</pre>
      </div>}
    </div>
  );
}

export function useSubmit(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null); setFe({});
    try { await fn(); onDone(); } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); } finally { setBusy(false); }
  };
  return { busy, err, fe, run };
}

export function ReasonModal({ title, note, danger, confirmLabel = 'تأكيد', onClose, onSubmit }: { title: string; note?: string; danger?: boolean; confirmLabel?: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => {});
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>رجوع</Button><Button variant={danger ? 'danger' : 'primary'} type="submit" form="reason-form" loading={s.busy}>{confirmLabel}</Button></>}>
      <form id="reason-form" onSubmit={(e) => { e.preventDefault(); s.run(() => onSubmit(reason)); }}>
        <ErrorBox error={s.err} />
        {note && <p className="muted small" style={{ marginBottom: '.6rem' }}>{note}</p>}
        <Field label="السبب (إلزامي، يُحفظ في السجل)" error={s.fe.reason}><textarea value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
      </form>
    </Modal>
  );
}

function EditContractModal({ k, onClose, onDone }: { k: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ grace_days: String(k.grace_days), business_activity: k.business_activity ?? '', payment_method_note: k.payment_method_note ?? '', terms: k.terms ?? '', ejar_number: k.ejar_number ?? '', ejar_status: k.ejar_status, ejar_documented_at: k.ejar_documented_at ?? '', notes: k.notes ?? '' });
  const s = useSubmit(onDone);
  const set = (key: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [key]: e.target.value });
  return (
    <Modal wide title={`تعديل بيانات العقد ${k.contract_number}`} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="edit-k" loading={s.busy}>حفظ</Button></>}>
      <form id="edit-k" onSubmit={(e) => { e.preventDefault(); s.run(async () => { await api.put(`/contracts/${k.id}`, { ...f, grace_days: Number(f.grace_days) || 0, version: k.version }); toast('تم الحفظ'); }); }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.8rem' }}>المدة والقيمة وجدول الاستحقاقات لا تُعدل من هنا؛ استخدم «تمديد» أو «تعديل القيمة» أو «إنهاء» لضمان سلامة الحسابات وحفظ النسخ السابقة.</p>
        <div className="form-grid">
          <Field label="رقم عقد إيجار" error={s.fe.ejar_number}><input className="ltr" value={f.ejar_number} onChange={set('ejar_number')} /></Field>
          <Field label="حالة التوثيق"><select value={f.ejar_status} onChange={set('ejar_status')}>{Object.entries(EJAR_STATUSES).map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select></Field>
          <Field label="تاريخ التوثيق" error={s.fe.ejar_documented_at}><input type="date" className="ltr" value={f.ejar_documented_at} onChange={set('ejar_documented_at')} /></Field>
          <Field label="فترة السماح (أيام)" error={s.fe.grace_days}><input type="number" min={0} className="ltr" value={f.grace_days} onChange={set('grace_days')} /></Field>
          {k.contract_type === 'commercial' && <Field label="النشاط التجاري"><input value={f.business_activity} onChange={set('business_activity')} /></Field>}
          <Field label="ملاحظة طريقة الدفع"><input value={f.payment_method_note} onChange={set('payment_method_note')} /></Field>
          <Field label="الشروط الخاصة" span={3}><textarea value={f.terms} onChange={set('terms')} /></Field>
          <Field label="ملاحظات" span={3}><textarea value={f.notes} onChange={set('notes')} /></Field>
        </div>
      </form>
    </Modal>
  );
}

function RenewModal({ k, onClose, onDone }: { k: any; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const start = addDays(k.end_date, 1);
  const [t, setT] = useState<Terms>({ ...emptyTerms(start), annual_rent: halalasToInput(k.annual_rent_halalas), payment_frequency: k.payment_frequency === 'custom' ? 'annual' : k.payment_frequency, deposit: halalasToInput(k.deposit_halalas), grace_days: String(k.grace_days) });
  const s = useSubmit(() => {});
  return (
    <Modal wide title={`تجديد العقد ${k.contract_number}`} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="renew" loading={s.busy}>إنشاء العقد المجدد</Button></>}>
      <form id="renew" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          const r = await api.post(`/contracts/${k.id}/renew`, { ...termsPayload(t), business_activity: k.business_activity, ejar_status: 'not_registered' });
          toast(`تم إنشاء العقد ${r.contract_number}`); onDone(r.id);
        });
      }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.8rem' }}>يُنشأ عقد جديد مرتبط بالعقد الحالي ويُحتفظ بالعقد السابق وسجله كما هو. يبدأ التجديد افتراضياً في اليوم التالي لنهاية العقد الحالي.</p>
        <TermsFields t={t} set={setT} fe={s.fe} />
        <h4 style={{ margin: '1rem 0 .5rem' }}>جدول الاستحقاقات للعقد المجدد</h4>
        <SchedulePreview terms={t} />
      </form>
    </Modal>
  );
}

function ExtendModal({ k, onClose, onDone }: { k: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [end, setEnd] = useState(addDays(addMonths(addDays(k.end_date, 1), 6), -1));
  const [freq, setFreq] = useState<Frequency>(k.payment_frequency === 'custom' ? 'monthly' : k.payment_frequency);
  const s = useSubmit(onDone);
  const preview: Terms = { ...emptyTerms(addDays(k.end_date, 1)), end_date: end, annual_rent: halalasToInput(k.annual_rent_halalas), payment_frequency: freq };
  return (
    <Modal wide title={`تمديد العقد ${k.contract_number}`} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="extend" loading={s.busy}>تمديد</Button></>}>
      <form id="extend" onSubmit={(e) => { e.preventDefault(); s.run(async () => { const r = await api.post(`/contracts/${k.id}/extend`, { new_end_date: end, payment_frequency: freq, version: k.version }); toast(`تم التمديد وإضافة ${r.added} دفعة`); }); }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.8rem' }}>تُضاف دفعات لفترة التمديد فقط بنفس القيمة السنوية الحالية ({formatSAR(k.annual_rent_halalas)})، دون المساس بالدفعات القائمة.</p>
        <div className="form-grid">
          <Field label="النهاية الحالية"><input className="ltr" value={k.end_date} disabled /></Field>
          <Field label="تاريخ النهاية الجديد" error={s.fe.new_end_date}><input type="date" className="ltr" value={end} min={addDays(k.end_date, 1)} onChange={(e) => setEnd(e.target.value)} required /></Field>
          <Field label="طريقة سداد فترة التمديد"><select value={freq} onChange={(e) => setFreq(e.target.value as Frequency)}>{Object.entries(FREQUENCIES).filter(([a]) => a !== 'custom').map(([a, b]) => <option key={a} value={a}>{b.label}</option>)}</select></Field>
        </div>
        <h4 style={{ margin: '1rem 0 .5rem' }}>الدفعات التي ستُضاف</h4>
        <SchedulePreview terms={preview} />
      </form>
    </Modal>
  );
}

function RentChangeModal({ k, charges, onClose, onDone }: { k: any; charges: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const eligible = charges.filter((c) => c.status === 'open' && c.charge_type === 'rent');
  // أول دفعة يمكن البدء منها: لا يوجد بعدها (ومنها) أي مدفوع
  const options = eligible.filter((c) => eligible.filter((x) => x.seq >= c.seq).every((x) => x.paid_halalas === 0));
  const [fromSeq, setFromSeq] = useState(options[0]?.seq ?? 0);
  const [rent, setRent] = useState('');
  const [reason, setReason] = useState('');
  const s = useSubmit(onDone);
  const newRent = parseSAR(rent) ?? 0;
  const affected = eligible.filter((c) => c.seq >= fromSeq);
  return (
    <Modal wide title={`تعديل القيمة الإيجارية – ${k.contract_number}`} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="rent" loading={s.busy} disabled={!options.length}>اعتماد التعديل</Button></>}>
      <form id="rent" onSubmit={(e) => { e.preventDefault(); s.run(async () => { const r = await api.post(`/contracts/${k.id}/rent-change`, { from_seq: fromSeq, new_annual_rent_halalas: newRent, reason, version: k.version }); toast(`تم تعديل ${r.replaced} دفعة`); }); }}>
        <ErrorBox error={s.err} />
        {!options.length ? <div className="alert alert-info">لا توجد دفعات غير مدفوعة يمكن تعديلها.</div> : (
          <>
            <p className="small muted" style={{ marginBottom: '.8rem' }}>تُلغى الدفعات غير المدفوعة ابتداءً من الدفعة المختارة وتُنشأ بدائل بالقيمة الجديدة بشكل نسبي. تبقى الدفعات السابقة والنسخة القديمة محفوظة في السجل.</p>
            <div className="form-grid">
              <Field label="القيمة السنوية الحالية"><input className="ltr" value={formatSAR(k.annual_rent_halalas)} disabled /></Field>
              <Field label="القيمة السنوية الجديدة (ر.س)" error={s.fe.new_annual_rent_halalas}><MoneyInput value={rent} onChange={setRent} required /></Field>
              <Field label="يسري ابتداءً من الدفعة" error={s.fe.from_seq}>
                <select value={fromSeq} onChange={(e) => setFromSeq(Number(e.target.value))}>{options.map((c) => <option key={c.seq} value={c.seq}>#{c.seq} — {c.due_date} — {formatSAR(c.amount_halalas)}</option>)}</select>
              </Field>
              <Field label="سبب التعديل" span={3} error={s.fe.reason}><input value={reason} onChange={(e) => setReason(e.target.value)} required /></Field>
            </div>
            {newRent > 0 && (
              <table className="table compact" style={{ marginTop: '.8rem' }}>
                <thead><tr><th>#</th><th>الاستحقاق</th><th>القيمة الحالية</th><th>القيمة الجديدة</th></tr></thead>
                <tbody>{affected.map((c) => <tr key={c.seq}><td className="num">{c.seq}</td><td className="num">{c.due_date}</td><td className="num"><s>{formatSAR(c.amount_halalas)}</s></td><td className="num"><b>{formatSAR(Math.round((c.amount_halalas * newRent) / k.annual_rent_halalas))}</b></td></tr>)}</tbody>
              </table>
            )}
          </>
        )}
      </form>
    </Modal>
  );
}

function CloseModal({ k, canApprove, onClose, onDone }: { k: any; canApprove: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const today = todayRiyadh();
  const [date, setDate] = useState(today < k.end_date ? today : k.end_date);
  const [reason, setReason] = useState('');
  const s = useSubmit(onDone);
  const early = date < k.end_date;
  return (
    <Modal title={`إنهاء / فسخ العقد ${k.contract_number}`} onClose={onClose} footer={<><Button onClick={onClose}>رجوع</Button><Button variant="danger" type="submit" form="close" loading={s.busy} disabled={early && !canApprove}>{early ? 'فسخ العقد' : 'إنهاء العقد'}</Button></>}>
      <form id="close" onSubmit={(e) => { e.preventDefault(); s.run(async () => { const r = await api.post(`/contracts/${k.id}/close`, { close_date: date, reason, version: k.version }); toast(r.status === 'terminated' ? `تم فسخ العقد وإلغاء ${r.cancelled} دفعة مستقبلية` : 'تم إنهاء العقد'); }); }}>
        <ErrorBox error={s.err} />
        <div className="form-grid cols-1">
          <Field label="تاريخ الإنهاء" error={s.fe.close_date}><input type="date" className="ltr" value={date} min={k.start_date} onChange={(e) => setDate(e.target.value)} required /></Field>
          <div className={`alert ${early ? 'alert-error' : 'alert-info'}`}>
            <div>{early ? <>فسخ مبكر قبل نهاية المدة ({k.end_date}): تُلغى الدفعات غير المدفوعة المستحقة بعد تاريخ الفسخ، وتبقى المستحقات السابقة قائمة للتحصيل.{!canApprove && <b> يتطلب صلاحية الاعتماد.</b>}</>
              : <>إنهاء العقد في نهاية مدته. تبقى أي مستحقات غير مدفوعة قائمة للتحصيل.</>}</div>
          </div>
          <Field label="السبب" error={s.fe.reason}><textarea value={reason} onChange={(e) => setReason(e.target.value)} required /></Field>
        </div>
      </form>
    </Modal>
  );
}

function MoveOutModal({ k, onClose, onDone }: { k: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ move_out_date: k.move_out_date ?? k.closed_at ?? todayRiyadh(), handover_date: k.handover_date ?? '', handover_notes: k.handover_notes ?? '' });
  const s = useSubmit(onDone);
  return (
    <Modal title="تسجيل الإخلاء وتسليم الوحدة" onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="mo" loading={s.busy}>حفظ</Button></>}>
      <form id="mo" onSubmit={(e) => { e.preventDefault(); s.run(async () => { await api.post(`/contracts/${k.id}/move-out`, { ...f, version: k.version }); toast('تم الحفظ'); }); }}>
        <ErrorBox error={s.err} />
        <div className="form-grid cols-1">
          <Field label="تاريخ الإخلاء" error={s.fe.move_out_date}><input type="date" className="ltr" value={f.move_out_date} onChange={(e) => setF({ ...f, move_out_date: e.target.value })} required /></Field>
          <Field label="تاريخ تسليم الوحدة" error={s.fe.handover_date}><input type="date" className="ltr" value={f.handover_date} onChange={(e) => setF({ ...f, handover_date: e.target.value })} /></Field>
          <Field label="ملاحظات حالة الوحدة عند التسليم" error={s.fe.handover_notes}><textarea value={f.handover_notes} onChange={(e) => setF({ ...f, handover_notes: e.target.value })} placeholder="العدادات، المفاتيح، الملاحظات…" /></Field>
        </div>
      </form>
    </Modal>
  );
}

/** الرصيد السابق على المستأجر عند بدء استخدام النظام: ذمة عليه مقابل الأرصدة الافتتاحية، لا إيراد جديد. */
function OpeningBalanceModal({ contractId, charge, onClose, onDone }: { contractId: string; charge: any | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const today = todayRiyadh();
  const [f, setF] = useState({ amount: charge ? halalasToInput(charge.amount_halalas) : '', as_of: charge?.due_date ?? today, description: charge?.description ?? 'رصيد سابق مستحق قبل بدء استخدام النظام', reason: '' });
  const s = useSubmit(onDone);
  return (
    <Modal title={charge ? 'تعديل الرصيد السابق' : 'تسجيل رصيد سابق على المستأجر'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="ob-form" loading={s.busy}>حفظ</Button></>}>
      <form id="ob-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          const amount_halalas = parseSAR(f.amount);
          if (!amount_halalas) throw new ApiError(400, 'أدخل مبلغاً صحيحاً', 'bad_request', { amount_halalas: 'مبلغ غير صحيح' });
          const body = { amount_halalas, as_of: f.as_of, description: f.description };
          if (charge) await api.put(`/contracts/${contractId}/opening-balance/${charge.id}`, { ...body, reason: f.reason });
          else await api.post(`/contracts/${contractId}/opening-balance`, body);
          toast(charge ? 'تم تعديل الرصيد السابق' : 'تم تسجيل الرصيد السابق');
        });
      }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.8rem' }}>المبلغ المتبقي على المستأجر من فترة ما قبل النظام. يُسجّل ذمة عليه مقابل حساب «الأرصدة الافتتاحية» وليس إيراداً جديداً، ويُسدَّد أولاً من سندات القبض القادمة. يمكن تعديله أو حذفه ما لم يُسدد منه شيء.</p>
        <div className="form-grid">
          <Field label="المبلغ (ر.س)" error={s.fe.amount_halalas}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
          <Field label="تاريخ الرصيد" hint="تاريخ استحقاقه أو تاريخ كشف الحساب" error={s.fe.as_of}><input type="date" className="ltr" value={f.as_of} max={today} onChange={(e) => setF({ ...f, as_of: e.target.value })} required /></Field>
          <Field label="البيان" span={3} error={s.fe.description}><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required maxLength={300} /></Field>
          {charge && <Field label="سبب التعديل (إلزامي)" span={3} error={s.fe.reason}><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required /></Field>}
        </div>
      </form>
    </Modal>
  );
}
