// المحاسبة: دليل الحسابات، القيود اليومية، والتقارير المالية.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { downloadCsv, fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { todayRiyadh } from '../../../shared/dates';
import { Button, Card, Confirm, Empty, ErrorBox, Field, Loading, Modal, MoneyInput, PageHeader, Segmented, Stat, useToast } from '../components/ui';
import { Icon } from '../components/Icon';
import { ReasonModal, useSubmit } from './Contracts';

const TYPE_LABEL: Record<string, string> = { asset: 'أصول', liability: 'خصوم', equity: 'حقوق الوقف', revenue: 'إيرادات', expense: 'مصروفات' };
const SOURCE_LINKS: Record<string, (id: string) => string> = {
  receipt: (id) => '/receipts/' + id, receipt_void: (id) => '/receipts/' + id, expense: (id) => '/expenses/' + id, expense_void: (id) => '/expenses/' + id,
  payment: (id) => '/payments/' + id, payment_void: (id) => '/payments/' + id, deposit: (id) => '/deposits/' + id, deposit_void: (id) => '/deposits/' + id,
};
const money = (h: number) => (h ? formatSAR(h, false) : '—');

/** ترويسة الطباعة الموحدة للتقارير: اسم الوقف + التاريخ والوقت + المستخدم. */
export function PrintHeader({ title, period }: { title: string; period?: string }) {
  const { branding, me } = useApp();
  return (
    <div className="print-only print-header">
      <b>{branding?.waqf_name}</b>
      <h2>{title}</h2>
      {period && <div className="num">{period}</div>}
      <div className="small">طُبع بواسطة {me?.user.full_name} · <span className="num">{fmtDateTime(new Date().toISOString())}</span></div>
    </div>
  );
}

// ================================================================ دليل الحسابات
function AccountForm({ account, parents, onClose, onSaved }: { account?: any; parents: any[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ code: account?.code ?? '', name: account?.name ?? '', parent_id: account?.parent_id ?? '', is_group: !!account?.is_group, description: account?.description ?? '', is_active: account ? !!account.is_active : true });
  const s = useSubmit(() => {});
  const parent = parents.find((p) => p.id === f.parent_id);
  return (
    <Modal title={account ? `تعديل الحساب ${account.code}` : 'حساب جديد'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="acc-form" loading={s.busy}>حفظ</Button></>}>
      <form id="acc-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          if (account) await api.put(`/accounting/accounts/${account.id}`, { name: f.name, description: f.description, is_active: f.is_active });
          else await api.post('/accounting/accounts', { code: f.code, name: f.name, parent_id: f.parent_id, is_group: f.is_group, description: f.description });
          toast('تم الحفظ'); onSaved();
        });
      }}>
        <ErrorBox error={s.err} />
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {!account && (
            <>
              <Field label="الحساب الرئيسي" span={2} error={s.fe.parent_id}>
                <select value={f.parent_id} onChange={(e) => setF({ ...f, parent_id: e.target.value })} required>
                  <option value="">— اختر —</option>
                  {parents.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name} ({TYPE_LABEL[p.type]})</option>)}
                </select>
              </Field>
              <Field label="رقم الحساب" hint={parent ? `يبدأ بـ ${parent.code}` : undefined} error={s.fe.code}><input className="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></Field>
              <Field label="النوع"><label className="check"><input type="checkbox" checked={f.is_group} onChange={(e) => setF({ ...f, is_group: e.target.checked })} />حساب تجميعي (له حسابات فرعية)</label></Field>
            </>
          )}
          <Field label="اسم الحساب" span={2} error={s.fe.name}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required disabled={!!account?.cash_account_id} /></Field>
          <Field label="الوصف" span={2}><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          {account && !account.system_key && <Field label="الحالة" span={2}><label className="check"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />فعّال (يقبل الترحيل)</label></Field>}
        </div>
      </form>
    </Modal>
  );
}

export function AccountsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<{ accounts: any[] }>('/accounting/accounts');
  const [modal, setModal] = useState<null | 'new' | { edit: any } | { del: any }>(null);
  const list = data?.accounts ?? [];
  const depth = useMemo(() => {
    const m = new Map<string, number>(); const by = new Map(list.map((a) => [a.id, a]));
    for (const a of list) { let d = 0, p = a.parent_id; while (p) { d++; p = by.get(p)?.parent_id; } m.set(a.id, d); }
    return m;
  }, [list]);
  const groups = list.filter((a) => a.is_group && a.system_key !== 'cash_group');
  return (
    <>
      <PageHeader title="دليل الحسابات" subtitle="الأرصدة الحالية لكل حساب بطبيعته" actions={<>
        {can('accounting.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('chart-of-accounts.csv', ['الرقم', 'الحساب', 'النوع', 'تجميعي', 'مدين', 'دائن', 'الرصيد'],
          list.map((a) => [a.code, a.name, TYPE_LABEL[a.type], a.is_group ? 'نعم' : '', halalasToInput(a.debit), halalasToInput(a.credit), halalasToInput(a.balance)]))}>تصدير Excel</Button>}
        {can('accounting.approve') && <Button variant="primary" icon="plus" onClick={() => setModal('new')}>حساب جديد</Button>}
      </>} />
      <div className="alert alert-info"><div>الحسابات المعلَّمة <span className="badge c-purple">آلي</span> يغذيها النظام من العقود والسندات والمصروفات والتأمينات، ولا يُقيَّد عليها يدوياً حتى تبقى مطابقة لدفاترها الفرعية. حسابات الصناديق والبنوك تُضاف من الإعدادات.</div></div>
      <Card pad={false}>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>الرقم</th><th>الحساب</th><th>النوع</th><th className="num">الرصيد</th><th></th></tr></thead>
            <tbody>{list.map((a) => (
              <tr key={a.id} className={a.is_group ? 'row-group' : 'clickable'} onClick={a.is_group ? undefined : () => nav(`/accounting/reports?tab=ledger&account=${a.id}`)} style={{ opacity: a.is_active ? 1 : 0.5 }}>
                <td className="num"><b>{a.code}</b></td>
                <td style={{ paddingInlineStart: `${0.8 + (depth.get(a.id) ?? 0) * 1.2}rem` }}>
                  {a.is_group ? <b>{a.name}</b> : a.name}
                  {a.manual_blocked ? <span className="badge c-purple" style={{ marginInlineStart: 6 }}>آلي</span> : null}
                  {a.cash_account_id ? <span className="badge c-blue" style={{ marginInlineStart: 6 }}>صندوق/بنك</span> : null}
                  {!a.is_active && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>موقوف</span>}
                </td>
                <td className="small muted">{TYPE_LABEL[a.type]}</td>
                <td className="num" style={{ fontWeight: a.is_group ? 700 : undefined, color: a.balance < 0 ? 'var(--red)' : undefined }}>{money(a.balance)}</td>
                <td onClick={(e) => e.stopPropagation()} className="row" style={{ justifyContent: 'flex-end' }}>
                  {can('accounting.approve') && a.parent_id && <Button variant="ghost" icon="edit" onClick={() => setModal({ edit: a })} aria-label="تعديل" />}
                  {can('accounting.approve') && !a.system_key && a.parent_id && !a.line_count && !a.cash_account_id && <Button variant="ghost" icon="trash" onClick={() => setModal({ del: a })} aria-label="حذف" />}
                </td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {modal === 'new' && <AccountForm parents={groups} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'edit' in modal && <AccountForm account={modal.edit} parents={groups} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'del' in modal && <Confirm danger title={`حذف الحساب ${modal.del.code}`} message="يُسمح بالحذف فقط لحساب بلا حركات ولا حسابات فرعية." confirmLabel="حذف"
        onClose={() => setModal(null)} onConfirm={async () => { await api.del(`/accounting/accounts/${modal.del.id}`); toast('تم الحذف'); reload(); }} />}
    </>
  );
}

// ================================================================ القيود اليومية
function ManualEntryModal({ accounts, onClose, onSaved, edit }: { accounts: any[]; onClose: () => void; onSaved: (id: string) => void; edit?: { entry: any; lines: any[] } }) {
  const toast = useToast();
  const today = todayRiyadh();
  const [f, setF] = useState({ entry_date: edit?.entry.entry_date ?? today, description: edit?.entry.description ?? '' });
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState(edit
    ? edit.lines.map((l: any) => ({ account_id: l.account_id, debit: l.debit_halalas ? halalasToInput(l.debit_halalas) : '', credit: l.credit_halalas ? halalasToInput(l.credit_halalas) : '', description: l.description ?? '' }))
    : [{ account_id: '', debit: '', credit: '', description: '' }, { account_id: '', debit: '', credit: '', description: '' }]);
  const s = useSubmit(() => {});
  const postable = accounts.filter((a) => !a.is_group && a.is_active && !a.manual_blocked);
  const totD = lines.reduce((t, l) => t + (parseSAR(l.debit || '0') ?? 0), 0);
  const totC = lines.reduce((t, l) => t + (parseSAR(l.credit || '0') ?? 0), 0);
  const upd = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <Modal wide title={edit ? `تعديل القيد ${edit.entry.entry_number}` : 'قيد يدوي'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="je-form" loading={s.busy} disabled={totD !== totC || !totD}>{edit ? 'حفظ التعديل' : 'ترحيل القيد'}</Button></>}>
      <form id="je-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          const body = { ...f, lines: lines.filter((l) => l.account_id).map((l) => ({ account_id: l.account_id, debit_halalas: parseSAR(l.debit || '0') ?? 0, credit_halalas: parseSAR(l.credit || '0') ?? 0, description: l.description })) };
          const r = edit ? await api.put(`/accounting/journal/${edit.entry.id}`, { ...body, reason }) : await api.post('/accounting/journal', body);
          toast(edit ? 'تم تعديل القيد' : 'تم ترحيل القيد'); onSaved(r.id);
        });
      }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.6rem' }}>{edit ? 'يحل القيد المصحح محل الأصلي في كل التقارير من تاريخه، ويبقى الأصلي محفوظاً في السجل للمراجعة.' : 'للأرصدة الافتتاحية والتسويات والتوزيعات على المستفيدين. يمكن تعديل القيد اليدوي أو حذفه لاحقاً مع حفظ أثره في السجل.'}</p>
        <div className="form-grid">
          <Field label="التاريخ"><input type="date" className="ltr" value={f.entry_date} max={today} onChange={(e) => setF({ ...f, entry_date: e.target.value })} required /></Field>
          <Field label="البيان" span={2} error={s.fe.description}><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required placeholder="مثال: رصيد افتتاحي للحساب البنكي" /></Field>
          {edit && <Field label="سبب التعديل (إلزامي)" span={3} error={s.fe.reason}><input value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="مثال: المبلغ الصحيح حسب كشف البنك" /></Field>}
        </div>
        <div className="table-wrap" style={{ marginTop: '.8rem' }}><table className="table compact">
          <thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th><th>بيان السطر</th><th></th></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td style={{ minWidth: 220 }}><select className="input" value={l.account_id} onChange={(e) => upd(i, { account_id: e.target.value })}>
                <option value="">— الحساب —</option>{postable.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </select></td>
              <td style={{ minWidth: 110 }}><MoneyInput value={l.debit} onChange={(v) => upd(i, { debit: v, credit: v ? '' : l.credit })} /></td>
              <td style={{ minWidth: 110 }}><MoneyInput value={l.credit} onChange={(v) => upd(i, { credit: v, debit: v ? '' : l.debit })} /></td>
              <td><input className="input" value={l.description} onChange={(e) => upd(i, { description: e.target.value })} /></td>
              <td>{lines.length > 2 && <Button type="button" variant="ghost" icon="x" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="حذف السطر" />}</td>
            </tr>))}
            <tr><td><Button type="button" variant="ghost" icon="plus" onClick={() => setLines([...lines, { account_id: '', debit: '', credit: '', description: '' }])}>سطر</Button></td>
              <td className="num"><b>{formatSAR(totD, false)}</b></td><td className="num"><b>{formatSAR(totC, false)}</b></td>
              <td colSpan={2} style={{ color: totD === totC ? 'var(--green)' : 'var(--red)' }}>{totD === totC ? (totD ? 'متوازن' : '') : `الفرق ${formatSAR(Math.abs(totD - totC))}`}</td></tr>
          </tbody>
        </table></div>
      </form>
    </Modal>
  );
}

export function JournalPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [f, setF] = useState({ q: '', from: `${todayRiyadh().slice(0, 4)}-01-01`, to: '', source_type: '', show_cancelled: '' });
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useFetch<{ entries: any[] }>(`/accounting/journal${qs(f)}`);
  const accs = useFetch<{ accounts: any[] }>(adding ? '/accounting/accounts' : null);
  const list = data?.entries ?? [];
  return (
    <>
      <PageHeader title="القيود اليومية" subtitle="تُنشأ آلياً من العمليات، ويمكن إضافة قيود يدوية للتسويات" actions={<>
        {can('accounting.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('journal.csv', ['رقم القيد', 'التاريخ', 'المصدر', 'البيان', 'المبلغ', 'أنشأه'], list.map((e) => [e.entry_number, e.entry_date, e.source_label, e.description, halalasToInput(e.total_halalas), e.created_by_name]))}>تصدير Excel</Button>}
        {can('accounting.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>قيد يدوي</Button>}
      </>} />
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث برقم القيد أو البيان…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          <label className="row small">من <input type="date" className="input ltr" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className="row small">إلى <input type="date" className="input ltr" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <select className="input" style={{ width: 'auto' }} value={f.source_type} onChange={(e) => setF({ ...f, source_type: e.target.value })}>
            <option value="">كل المصادر</option>
            {Object.entries({ accrual: 'استحقاق إيجار', receipt: 'سند قبض', receipt_void: 'إلغاء سند قبض', charge_cancel: 'إلغاء استحقاق', expense: 'مصروف', payment: 'سند صرف', deposit: 'تأمين', manual: 'قيد يدوي', reversal: 'قيد عكسي' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="row small"><input type="checkbox" checked={f.show_cancelled === '1'} onChange={(e) => setF({ ...f, show_cancelled: e.target.checked ? '1' : '' })} /> عرض القيود المحذوفة والمعدّلة</label>
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="log" title="لا توجد قيود في هذه الفترة" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>رقم القيد</th><th>التاريخ</th><th>المصدر</th><th>البيان</th><th>المبلغ</th></tr></thead>
            <tbody>{list.map((e) => (
              <tr key={e.id} className="clickable" onClick={() => nav('/accounting/journal/' + e.id)}>
                <td className="num"><b>{e.entry_number}</b>{e.reversed_by_number && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>{e.source_type === 'manual' ? 'محذوف/معدّل' : 'معكوس'}</span>}</td>
                <td className="num">{e.entry_date}</td><td><span className={`badge ${e.source_type === 'manual' || e.source_type === 'reversal' ? 'c-yellow' : 'c-gray'}`}>{e.source_label}</span></td>
                <td>{e.description}</td><td className="num">{formatSAR(e.total_halalas)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {adding && accs.data && <ManualEntryModal accounts={accs.data.accounts} onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); reload(); nav('/accounting/journal/' + id); }} />}
    </>
  );
}

export function JournalEntryPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/accounting/journal/${id}`);
  const [mode, setMode] = useState<null | 'edit' | 'delete'>(null);
  const accs = useFetch<{ accounts: any[] }>(mode === 'edit' ? '/accounting/accounts' : null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const e = data.entry;
  const link = e.source_id && SOURCE_LINKS[e.source_type]?.(e.source_id);
  const totD = data.lines.reduce((s: number, l: any) => s + l.debit_halalas, 0);
  return (
    <>
      <PageHeader back={<Link to="/accounting/journal" className="back-link"><Icon name="back" size={14} />القيود اليومية</Link>}
        title={<span className="row">قيد <span className="num">{e.entry_number}</span><span className="badge c-gray">{e.source_label}</span></span>} subtitle={e.description}
        actions={<>
          <Button icon="print" onClick={() => window.print()}>طباعة</Button>
          {can('accounting.approve') && e.source_type === 'manual' && !e.reversed_by_id && <>
            <Button icon="edit" onClick={() => setMode('edit')}>تعديل</Button>
            <Button variant="ghost" icon="trash" onClick={() => setMode('delete')}>حذف</Button>
          </>}
        </>} />
      <PrintHeader title={`قيد يومية ${e.entry_number}`} period={e.entry_date} />
      {e.reversed_by_id && <div className="alert alert-info"><div>{e.source_type === 'manual' ? 'هذا القيد محذوف أو معدّل، وأثره ملغى بالقيد' : 'عُكس هذا القيد بالقيد'} <Link to={'/accounting/journal/' + e.reversed_by_id} className="num">{e.reversed_by_number}</Link>. يبقى هنا للمراجعة فقط.</div></div>}
      {e.reverses_entry_id && <div className="alert alert-info"><div>هذا قيد عكسي للقيد <Link to={'/accounting/journal/' + e.reverses_entry_id} className="num">{e.reverses_number}</Link>.</div></div>}
      <Card>
        <dl className="details">
          <div><dt>التاريخ</dt><dd className="num">{e.entry_date}</dd></div>
          <div><dt>المصدر</dt><dd>{link ? <Link to={link}>{e.source_label} – عرض العملية</Link> : e.source_label}</dd></div>
          <div><dt>أنشأه</dt><dd>{e.created_by_name} · <span className="num">{fmtDateTime(e.created_at)}</span></dd></div>
        </dl>
      </Card>
      <Card pad={false} className="mt">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>الحساب</th><th>البيان / الارتباط</th><th className="num">مدين</th><th className="num">دائن</th></tr></thead>
          <tbody>
            {data.lines.map((l: any) => (
              <tr key={l.id} className="clickable" onClick={() => nav(`/accounting/reports?tab=ledger&account=${l.account_id}`)}>
                <td><span className="num">{l.account_code}</span> · {l.account_name}</td>
                <td className="small">{[l.description, l.unit_number && `وحدة ${l.unit_number}`, l.contract_number && `عقد ${l.contract_number}`, l.tenant_name, l.vendor_name].filter(Boolean).join(' · ') || '—'}</td>
                <td className="num">{money(l.debit_halalas)}</td><td className="num">{money(l.credit_halalas)}</td>
              </tr>))}
            <tr className="row-total"><td colSpan={2}><b>الإجمالي</b></td><td className="num"><b>{formatSAR(totD, false)}</b></td><td className="num"><b>{formatSAR(totD, false)}</b></td></tr>
          </tbody>
        </table></div>
      </Card>
      {mode === 'edit' && accs.data && <ManualEntryModal accounts={accs.data.accounts} edit={{ entry: e, lines: data.lines }} onClose={() => setMode(null)} onSaved={(nid) => { setMode(null); nav('/accounting/journal/' + nid); }} />}
      {mode === 'delete' && <ReasonModal danger title={`حذف القيد ${e.entry_number}`} confirmLabel="حذف القيد" note="يُلغى أثر القيد من كل التقارير من تاريخه، ويُخفى من قائمة القيود، ويبقى محفوظاً في السجل للمراجعة."
        onClose={() => setMode(null)} onSubmit={async (reason) => { await api.del(`/accounting/journal/${e.id}?reason=${encodeURIComponent(reason)}`); toast('تم حذف القيد'); setMode(null); nav('/accounting/journal'); }} />}
    </>
  );
}

// ================================================================ التقارير المالية
type Tab = 'income' | 'balance' | 'trial' | 'ledger';

export function FinancialReportsPage() {
  const [sp, setSp] = useSearchParams();
  const today = todayRiyadh();
  const tab = (sp.get('tab') as Tab) || 'income';
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const setTab = (t: Tab) => { const n = new URLSearchParams(sp); n.set('tab', t); setSp(n, { replace: true }); };
  return (
    <>
      <PageHeader title="التقارير المالية" subtitle="مبنية على القيود المرحّلة فعلياً (أساس الاستحقاق)" actions={<Button icon="print" onClick={() => window.print()}>طباعة / PDF</Button>} />
      <div className="filters no-print" style={{ marginBottom: '1rem' }}>
        <Segmented value={tab} onChange={setTab} options={[{ value: 'income', label: 'قائمة الدخل' }, { value: 'balance', label: 'المركز المالي' }, { value: 'trial', label: 'ميزان المراجعة' }, { value: 'ledger', label: 'دفتر الأستاذ' }]} />
        {tab !== 'balance' && <label className="row small">من <input type="date" className="input ltr" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        <label className="row small">{tab === 'balance' ? 'كما في' : 'إلى'} <input type="date" className="input ltr" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {tab === 'income' && <IncomeStatement from={from} to={to} />}
      {tab === 'balance' && <BalanceSheet asOf={to} />}
      {tab === 'trial' && <TrialBalance from={from} to={to} />}
      {tab === 'ledger' && <Ledger from={from} to={to} accountId={sp.get('account') ?? ''} onAccount={(id) => { const n = new URLSearchParams(sp); n.set('account', id); setSp(n, { replace: true }); }} />}
    </>
  );
}

function IncomeStatement({ from, to }: { from: string; to: string }) {
  const { can } = useApp();
  const { data, error, loading } = useFetch<any>(`/accounting/reports/income-statement${qs({ from, to })}`);
  if (error) return <ErrorBox error={error} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;
  return (
    <>
      <PrintHeader title="قائمة الدخل" period={`${data.from} → ${data.to}`} />
      <div className="stats stats-4">
        <Stat label="الإيرادات" value={<span className="num">{formatSAR(data.total_revenue, false)}</span>} hint="ر.س" icon="wallet" tone="green" />
        <Stat label="المصروفات" value={<span className="num">{formatSAR(data.total_expenses, false)}</span>} hint="ر.س" icon="receipt" tone="gray" />
        <Stat label="صافي الفائض" value={<span className="num" style={{ color: data.net < 0 ? 'var(--red)' : undefined }}>{formatSAR(data.net, false)}</span>} hint="ر.س" icon="check" tone="blue" />
        <Stat label="نسبة المصروفات" value={<span className="num">{data.total_revenue ? ((data.total_expenses / data.total_revenue) * 100).toFixed(1) + '%' : '—'}</span>} hint="من الإيرادات" icon="info" />
      </div>
      <Card pad={false} actions={can('accounting.export') && <Button variant="ghost" icon="download" onClick={() => downloadCsv(`income-${data.from}-${data.to}.csv`, ['البند', 'الحساب', 'المبلغ'],
        [...data.revenue.map((r: any) => ['إيرادات', `${r.code} ${r.name}`, halalasToInput(r.amount)]), ['', 'إجمالي الإيرادات', halalasToInput(data.total_revenue)],
          ...data.expenses.map((r: any) => ['مصروفات', `${r.code} ${r.name}`, halalasToInput(r.amount)]), ['', 'إجمالي المصروفات', halalasToInput(data.total_expenses)], ['', 'صافي الفائض', halalasToInput(data.net)]])}>Excel</Button>}
        title={<span>قائمة الدخل <span className="num small muted">{data.from} → {data.to}</span></span>}>
        <div className="table-wrap"><table className="table">
          <tbody>
            <tr className="row-group"><td colSpan={2}><b>الإيرادات</b></td></tr>
            {data.revenue.length ? data.revenue.map((r: any) => <tr key={r.id}><td style={{ paddingInlineStart: '2rem' }}><span className="num">{r.code}</span> · {r.name}</td><td className="num">{formatSAR(r.amount)}</td></tr>) : <tr><td colSpan={2} className="muted">لا توجد إيرادات</td></tr>}
            <tr className="row-total"><td>إجمالي الإيرادات</td><td className="num"><b>{formatSAR(data.total_revenue)}</b></td></tr>
            <tr className="row-group"><td colSpan={2}><b>المصروفات</b></td></tr>
            {data.expenses.length ? data.expenses.map((r: any) => <tr key={r.id}><td style={{ paddingInlineStart: '2rem' }}><span className="num">{r.code}</span> · {r.name} <span className="small muted">({r.group_name})</span></td><td className="num">{formatSAR(r.amount)}</td></tr>) : <tr><td colSpan={2} className="muted">لا توجد مصروفات</td></tr>}
            <tr className="row-total"><td>إجمالي المصروفات</td><td className="num"><b>{formatSAR(data.total_expenses)}</b></td></tr>
            <tr className="row-total" style={{ fontSize: '1.05rem' }}><td><b>صافي الفائض {data.net < 0 ? '(عجز)' : ''}</b></td><td className="num" style={{ color: data.net < 0 ? 'var(--red)' : 'var(--green)' }}><b>{formatSAR(data.net)}</b></td></tr>
          </tbody>
        </table></div>
      </Card>
    </>
  );
}

function BalanceSheet({ asOf }: { asOf: string }) {
  const { data, error, loading } = useFetch<any>(`/accounting/reports/balance-sheet${qs({ as_of: asOf })}`);
  if (error) return <ErrorBox error={error} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const Section = ({ title, rows, total, extra }: { title: string; rows: any[]; total: number; extra?: React.ReactNode }) => (
    <>
      <tr className="row-group"><td colSpan={2}><b>{title}</b></td></tr>
      {rows.map((r) => <tr key={r.id}><td style={{ paddingInlineStart: '2rem' }}><span className="num">{r.code}</span> · {r.name}</td><td className="num" style={{ color: r.amount < 0 ? 'var(--red)' : undefined }}>{formatSAR(r.amount)}</td></tr>)}
      {extra}
      <tr className="row-total"><td>إجمالي {title}</td><td className="num"><b>{formatSAR(total)}</b></td></tr>
    </>
  );
  return (
    <>
      <PrintHeader title="قائمة المركز المالي" period={`كما في ${data.as_of}`} />
      {!data.balanced && <div className="alert alert-error"><div>تنبيه: المركز المالي غير متوازن — راجع مدير النظام.</div></div>}
      <Card pad={false} title={<span>المركز المالي <span className="num small muted">كما في {data.as_of}</span></span>}>
        <div className="table-wrap"><table className="table">
          <tbody>
            <Section title="الأصول" rows={data.assets} total={data.total_assets} />
            <Section title="الخصوم" rows={data.liabilities} total={data.total_liabilities} />
            <Section title="حقوق الوقف" rows={data.equity} total={data.total_equity}
              extra={<tr><td style={{ paddingInlineStart: '2rem' }}>فائض (عجز) الفترة غير المقفل</td><td className="num">{formatSAR(data.surplus)}</td></tr>} />
            <tr className="row-total"><td><b>إجمالي الخصوم وحقوق الوقف</b></td><td className="num"><b>{formatSAR(data.total_liabilities + data.total_equity)}</b></td></tr>
          </tbody>
        </table></div>
      </Card>
    </>
  );
}

function TrialBalance({ from, to }: { from: string; to: string }) {
  const { can } = useApp();
  const nav = useNavigate();
  const { data, error, loading } = useFetch<any>(`/accounting/reports/trial-balance${qs({ from, to })}`);
  if (error) return <ErrorBox error={error} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const t = data.totals;
  return (
    <>
      <PrintHeader title="ميزان المراجعة" period={`${data.from} → ${data.to}`} />
      <Card pad={false} title={<span className="row">ميزان المراجعة <span className={`badge ${data.balanced ? 'c-green' : 'c-red'}`}>{data.balanced ? 'متوازن' : 'غير متوازن'}</span></span>}
        actions={can('accounting.export') && <Button variant="ghost" icon="download" onClick={() => downloadCsv(`trial-balance-${data.to}.csv`, ['الرقم', 'الحساب', 'افتتاحي مدين', 'افتتاحي دائن', 'حركة مدين', 'حركة دائن', 'ختامي مدين', 'ختامي دائن'],
          data.rows.map((r: any) => [r.code, r.name, halalasToInput(r.opening_debit), halalasToInput(r.opening_credit), halalasToInput(r.debit), halalasToInput(r.credit), halalasToInput(r.closing_debit), halalasToInput(r.closing_credit)]))}>Excel</Button>}>
        {!data.rows.length ? <Empty title="لا توجد حركات" /> : (
          <div className="table-wrap"><table className="table compact">
            <thead>
              <tr><th rowSpan={2}>الحساب</th><th colSpan={2} className="center">الرصيد الافتتاحي</th><th colSpan={2} className="center">حركة الفترة</th><th colSpan={2} className="center">الرصيد الختامي</th></tr>
              <tr><th className="num">مدين</th><th className="num">دائن</th><th className="num">مدين</th><th className="num">دائن</th><th className="num">مدين</th><th className="num">دائن</th></tr>
            </thead>
            <tbody>
              {data.rows.map((r: any) => (
                <tr key={r.id} className="clickable" onClick={() => nav(`/accounting/reports?tab=ledger&account=${r.id}`)}>
                  <td><span className="num">{r.code}</span> · {r.name}</td>
                  <td className="num">{money(r.opening_debit)}</td><td className="num">{money(r.opening_credit)}</td>
                  <td className="num">{money(r.debit)}</td><td className="num">{money(r.credit)}</td>
                  <td className="num">{money(r.closing_debit)}</td><td className="num">{money(r.closing_credit)}</td>
                </tr>))}
              <tr className="row-total"><td>الإجمالي</td>
                {[t.opening_debit, t.opening_credit, t.debit, t.credit, t.closing_debit, t.closing_credit].map((v: number, i: number) => <td key={i} className="num"><b>{formatSAR(v, false)}</b></td>)}</tr>
            </tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

function Ledger({ from, to, accountId, onAccount }: { from: string; to: string; accountId: string; onAccount: (id: string) => void }) {
  const { can } = useApp();
  const nav = useNavigate();
  const accs = useFetch<{ accounts: any[] }>('/accounting/accounts');
  const { data, error, loading } = useFetch<any>(accountId ? `/accounting/reports/ledger/${accountId}${qs({ from, to })}` : null);
  return (
    <>
      <div className="filters no-print" style={{ marginBottom: '1rem' }}>
        <select className="input" style={{ minWidth: 280 }} value={accountId} onChange={(e) => onAccount(e.target.value)}>
          <option value="">— اختر الحساب —</option>
          {accs.data?.accounts.filter((a) => !a.is_group).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
        </select>
      </div>
      {!accountId ? <Empty icon="log" title="اختر حساباً لعرض دفتر الأستاذ" /> : error ? <ErrorBox error={error} /> : loading && !data ? <Loading /> : data && (
        <>
          <PrintHeader title={`دفتر الأستاذ: ${data.account.code} ${data.account.name}`} period={`${data.from} → ${data.to}`} />
          <Card pad={false} title={<span><span className="num">{data.account.code}</span> · {data.account.name} <span className="small muted">({data.account.type_label} · طبيعته {data.account.normal === 'debit' ? 'مدينة' : 'دائنة'})</span></span>}
            actions={can('accounting.export') && <Button variant="ghost" icon="download" onClick={() => downloadCsv(`ledger-${data.account.code}.csv`, ['التاريخ', 'القيد', 'البيان', 'مدين', 'دائن', 'الرصيد'],
              [['', '', 'رصيد أول المدة', '', '', halalasToInput(data.opening)], ...data.rows.map((r: any) => [r.entry_date, r.entry_number, r.description, halalasToInput(r.debit_halalas), halalasToInput(r.credit_halalas), halalasToInput(r.balance)])])}>Excel</Button>}>
            <div className="table-wrap"><table className="table compact">
              <thead><tr><th>التاريخ</th><th>القيد</th><th>البيان</th><th className="num">مدين</th><th className="num">دائن</th><th className="num">الرصيد</th></tr></thead>
              <tbody>
                <tr className="row-group"><td colSpan={5}>رصيد أول المدة</td><td className="num"><b>{formatSAR(data.opening, false)}</b></td></tr>
                {data.rows.map((r: any) => (
                  <tr key={r.id} className="clickable" onClick={() => nav('/accounting/journal/' + r.entry_id)}>
                    <td className="num">{r.entry_date}</td><td className="num">{r.entry_number}</td>
                    <td>{r.description}{(r.tenant_name || r.vendor_name || r.line_description) && <div className="small muted">{[r.line_description, r.tenant_name, r.vendor_name].filter(Boolean).join(' · ')}</div>}</td>
                    <td className="num">{money(r.debit_halalas)}</td><td className="num">{money(r.credit_halalas)}</td>
                    <td className="num" style={{ color: r.balance < 0 ? 'var(--red)' : undefined }}>{formatSAR(r.balance, false)}</td>
                  </tr>))}
                <tr className="row-total"><td colSpan={5}>رصيد آخر المدة</td><td className="num"><b>{formatSAR(data.closing, false)}</b></td></tr>
              </tbody>
            </table></div>
          </Card>
        </>
      )}
    </>
  );
}
