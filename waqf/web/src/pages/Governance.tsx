// الحوكمة الوقفية: وثيقة الوقف، النظارة، القرارات، المحاضر، الموافقات، الالتزامات، المستندات، التقارير الدورية، وسجل الاعتمادات.
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { ACTION_LABELS, ENTITY_LABELS } from '../labels';
import { GOV_KINDS, GOV_RECURRENCE, GOV_STATUSES, type GovKind } from '../../../shared/domain';
import { daysBetween, todayRiyadh } from '../../../shared/dates';
import { Button, Card, Confirm, Empty, ErrorBox, Field, Loading, Modal, MoneyInput, PageHeader, Segmented, useToast } from '../components/ui';
import { Attachments } from '../components/Attachments';
import { Icon } from '../components/Icon';
import { ReasonModal, useSubmit } from './Contracts';

const STATUS_CLS: Record<string, string> = { active: 'c-green', done: 'c-primary', archived: 'c-slate' };

function dueBadge(r: any, today: string) {
  if (r.kind !== 'obligation' || r.status !== 'active' || !r.due_date) return null;
  const d = daysBetween(today, r.due_date);
  if (d < 0) return <span className="badge c-red">متأخر {-d} يوم</span>;
  if (d <= 30) return <span className="badge c-yellow">بعد {d} يوم</span>;
  return null;
}

function RecordForm({ rec, kind, onClose, onSaved }: { rec?: any; kind?: GovKind; onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const today = todayRiyadh();
  const [f, setF] = useState({
    kind: (rec?.kind ?? kind ?? 'decision') as GovKind, title: rec?.title ?? '', reference: rec?.reference ?? '', record_date: rec?.record_date ?? today,
    due_date: rec?.due_date ?? '', recurrence: rec?.recurrence ?? 'none', amount: rec?.amount_halalas != null ? halalasToInput(rec.amount_halalas) : '', party: rec?.party ?? '', description: rec?.description ?? '',
  });
  const s = useSubmit(() => {});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const ob = f.kind === 'obligation';
  return (
    <Modal wide title={rec ? `تعديل ${GOV_KINDS[rec.kind as GovKind]} ${rec.record_number}` : 'سجل حوكمة جديد'} onClose={onClose}
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="gov-form" loading={s.busy}>حفظ</Button></>}>
      <form id="gov-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          const amount = f.amount ? parseSAR(f.amount) : null;
          if (f.amount && amount === null) throw new Error('المبلغ غير صحيح');
          const body = { kind: f.kind, title: f.title, reference: f.reference, record_date: f.record_date, due_date: f.due_date || null, recurrence: ob ? f.recurrence : 'none', amount_halalas: amount, party: f.party, description: f.description };
          if (rec) { await api.put(`/governance/${rec.id}`, { ...body, version: rec.version }); toast('تم الحفظ'); onSaved(rec.id); }
          else { const r = await api.post('/governance', body); toast('تم إنشاء السجل'); onSaved(r.id); }
        });
      }}>
        <ErrorBox error={s.err} />
        <div className="form-grid">
          <Field label="النوع" error={s.fe.kind}>
            <select value={f.kind} onChange={set('kind')} disabled={!!rec}>{Object.entries(GOV_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </Field>
          <Field label="العنوان" span={2} error={s.fe.title}><input value={f.title} onChange={set('title')} required placeholder={ob ? 'مثال: صرف غلة المستحقين' : 'مثال: قرار تعديل إيجارات المحلات'} /></Field>
          <Field label="رقم مرجعي (صك/قرار/خطاب)" error={s.fe.reference}><input value={f.reference} onChange={set('reference')} /></Field>
          <Field label="تاريخ السجل" error={s.fe.record_date}><input type="date" className="ltr" value={f.record_date} max={today} onChange={set('record_date')} required /></Field>
          <Field label={ob ? 'تاريخ الاستحقاق' : 'تاريخ المتابعة (اختياري)'} error={s.fe.due_date}><input type="date" className="ltr" value={f.due_date} onChange={set('due_date')} required={ob} /></Field>
          {ob && <Field label="التكرار" hint="عند الإنجاز يُنشأ الاستحقاق التالي تلقائياً" error={s.fe.recurrence}>
            <select value={f.recurrence} onChange={set('recurrence')}>{Object.entries(GOV_RECURRENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </Field>}
          <Field label="المبلغ (اختياري)" error={s.fe.amount_halalas}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
          <Field label={f.kind === 'nazara' ? 'الناظر / الجهة' : 'الطرف أو الجهة'} error={s.fe.party}><input value={f.party} onChange={set('party')} /></Field>
          <Field label="التفاصيل" span={3} error={s.fe.description}><textarea rows={5} value={f.description} onChange={set('description')} placeholder={f.kind === 'minutes' ? 'الحضور، جدول الأعمال، القرارات والتوصيات…' : ''} /></Field>
        </div>
        <p className="small muted">السجلات الحوكمية لا تُحذف؛ تُؤرشف بسبب، وكل تعديل يُحفظ في سجل التدقيق. أرفق المستندات الرسمية من صفحة السجل بعد الحفظ.</p>
      </form>
    </Modal>
  );
}

function ApprovalsLog() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data, error, loading } = useFetch<{ entries: any[] }>(`/governance/approvals${qs({ from, to })}`);
  return (
    <Card pad={false}>
      <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
        <label className="row small">من <input type="date" className="input ltr" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row small">إلى <input type="date" className="input ltr" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="small muted">الاعتمادات والإلغاءات والقرارات التنفيذية من سجل التدقيق غير القابل للتعديل</span>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !data?.entries.length ? <Empty title="لا توجد اعتمادات في الفترة" /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>الإجراء</th><th>الكيان</th><th>الوصف</th></tr></thead>
            <tbody>{data.entries.map((a) => (
              <tr key={a.id}>
                <td className="num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(a.at)}</td>
                <td>{a.username}</td>
                <td><span className={`badge ${a.action === 'reject' || a.action === 'void' ? 'c-red' : a.action === 'approve' || a.action === 'complete' ? 'c-green' : 'c-primary'}`}>{ACTION_LABELS[a.action] ?? a.action}</span></td>
                <td>{ENTITY_LABELS[a.entity] ?? a.entity}</td>
                <td>{a.summary}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function GovernancePage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'records';
  const kind = sp.get('kind') ?? '';
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [form, setForm] = useState(false);
  const today = todayRiyadh();
  const { data, error, loading } = useFetch<{ records: any[]; counts: Record<string, number> }>(tab === 'records' ? `/governance${qs({ kind, status, q })}` : null);
  return (
    <>
      <PageHeader title="الحوكمة الوقفية" subtitle="وثيقة الوقف والنظارة والقرارات والمحاضر والموافقات والالتزامات والمستندات الرسمية"
        actions={can('governance.create') && tab === 'records' && <Button variant="primary" icon="plus" onClick={() => setForm(true)}>سجل جديد</Button>} />
      <div className="no-print" style={{ marginBottom: '1rem' }}>
        <Segmented value={tab} onChange={(v) => setSp(v === 'records' ? {} : { tab: v })} options={[{ value: 'records', label: 'السجلات' }, { value: 'approvals', label: 'سجل الاعتمادات' }]} />
      </div>
      {tab === 'approvals' ? <ApprovalsLog /> : (
        <>
          <div className="gov-kinds">
            <button className={!kind ? 'active' : ''} onClick={() => setSp({})}>الكل</button>
            {Object.entries(GOV_KINDS).map(([k, v]) => (
              <button key={k} className={kind === k ? 'active' : ''} onClick={() => setSp({ kind: k })}>{v}{data?.counts[k] ? <span className="num">{data.counts[k]}</span> : null}</button>
            ))}
          </div>
          <Card pad={false}>
            <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
              <input className="input" placeholder="بحث بالعنوان أو المرجع أو الطرف…" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">النشطة والمنجزة</option>
                {Object.entries(GOV_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                <option value="all">الكل (مع المؤرشف)</option>
              </select>
            </div>
            <ErrorBox error={error} />
            {loading && !data ? <Loading /> : !data?.records.length ? <Empty icon="scale" title="لا توجد سجلات">{can('governance.create') && 'ابدأ بتسجيل وثيقة الوقف وبيانات النظارة.'}</Empty> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>الرقم</th><th>النوع</th><th>العنوان</th><th>المرجع</th><th>التاريخ</th><th>الاستحقاق</th><th>المبلغ</th><th>الحالة</th></tr></thead>
                  <tbody>{data.records.map((r) => (
                    <tr key={r.id} className="clickable" onClick={() => nav('/governance/' + r.id)}>
                      <td className="num">{r.record_number}</td>
                      <td>{GOV_KINDS[r.kind as GovKind]}</td>
                      <td><b>{r.title}</b>{r.files_count > 0 && <span className="small muted"> · {r.files_count} مرفق</span>}</td>
                      <td>{r.reference ?? '—'}</td>
                      <td className="num">{r.record_date}</td>
                      <td className="num">{r.due_date ?? '—'} {dueBadge(r, today)}</td>
                      <td className="num">{r.amount_halalas != null ? formatSAR(r.amount_halalas) : '—'}</td>
                      <td><span className={`badge ${STATUS_CLS[r.status]}`}>{GOV_STATUSES[r.status as 'active']}</span></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
      {form && <RecordForm kind={(kind || undefined) as GovKind | undefined} onClose={() => setForm(false)} onSaved={(id) => nav('/governance/' + id)} />}
    </>
  );
}

export function GovernanceDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const today = todayRiyadh();
  const { data, error, loading, reload } = useFetch<any>(`/governance/${id}`);
  const [modal, setModal] = useState<null | 'edit' | 'complete' | 'archive'>(null);
  const [note, setNote] = useState('');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const r = data.record;
  const ob = r.kind === 'obligation';
  return (
    <>
      <PageHeader back={<Link to="/governance" className="back-link"><Icon name="back" size={14} />الحوكمة الوقفية</Link>}
        title={<span className="row">{GOV_KINDS[r.kind as GovKind]} <span className="num">{r.record_number}</span><span className={`badge ${STATUS_CLS[r.status]}`}>{GOV_STATUSES[r.status as 'active']}</span>{dueBadge(r, today)}</span>}
        subtitle={r.title}
        actions={<>
          {can('governance.approve') && r.status === 'active' && <Button variant="primary" icon="check" onClick={() => setModal('complete')}>{ob ? 'تسجيل الإنجاز' : 'اعتماد وإقفال'}</Button>}
          {can('governance.update') && r.status === 'active' && <Button icon="edit" onClick={() => setModal('edit')}>تعديل</Button>}
          {can('governance.update') && r.status !== 'archived' && <Button variant="ghost" icon="archive" onClick={() => setModal('archive')}>أرشفة</Button>}
          <Button variant="ghost" icon="print" onClick={() => window.print()}>طباعة</Button>
        </>} />
      <Card title="البيانات">
        <dl className="details">
          <div><dt>المرجع</dt><dd>{r.reference ?? '—'}</dd></div>
          <div><dt>تاريخ السجل</dt><dd className="num">{r.record_date}</dd></div>
          {r.due_date && <div><dt>{ob ? 'الاستحقاق' : 'المتابعة'}</dt><dd className="num">{r.due_date}</dd></div>}
          {ob && <div><dt>التكرار</dt><dd>{GOV_RECURRENCE[r.recurrence as 'none']}</dd></div>}
          {r.amount_halalas != null && <div><dt>المبلغ</dt><dd className="num">{formatSAR(r.amount_halalas)}</dd></div>}
          {r.party && <div><dt>الطرف / الجهة</dt><dd>{r.party}</dd></div>}
          <div><dt>أنشأه</dt><dd>{r.created_by_name} · <span className="num">{fmtDateTime(r.created_at)}</span></dd></div>
          {r.completed_at && <div><dt>{ob ? 'أنجزه' : 'اعتمده'}</dt><dd>{r.completed_by_name} · <span className="num">{fmtDateTime(r.completed_at)}</span>{r.completion_note ? ` – ${r.completion_note}` : ''}</dd></div>}
        </dl>
        {r.description && <div className="pre-wrap mt">{r.description}</div>}
      </Card>
      {can('files.view') && <div className="mt"><Attachments entity="governance" entityId={r.id} files={data.files} canUpload={can('files.create') && can('governance.update') && r.status !== 'archived'} onChange={reload} title="المستندات والمرفقات" /></div>}
      <Card title="سجل التغييرات" className="mt">
        <ol className="timeline">
          {data.history.map((h: any) => (
            <li key={h.id}><b>{ACTION_LABELS[h.action] ?? h.action}</b> · {h.username} · <span className="num small muted">{fmtDateTime(h.at)}</span><div className="small">{h.summary}</div></li>
          ))}
        </ol>
      </Card>
      {modal === 'edit' && <RecordForm rec={r} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'complete' && <Confirm title={ob ? `إنجاز الالتزام ${r.record_number}` : `اعتماد وإقفال ${r.record_number}`} confirmLabel={ob ? 'تسجيل الإنجاز' : 'اعتماد'}
        message={<>
          <p>{ob && r.recurrence !== 'none' ? `سيُسجل الإنجاز ويُنشأ تلقائياً الاستحقاق التالي (${GOV_RECURRENCE[r.recurrence as 'none']}).` : 'سيُقفل السجل ولا يُعدل بعد ذلك.'} يُحفظ الإجراء باسمك في سجل الاعتمادات.</p>
          <Field label="ملاحظة (اختياري)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </>}
        onClose={() => setModal(null)} onConfirm={async () => {
          const res = await api.post(`/governance/${r.id}/complete`, { version: r.version, note });
          toast(res.next_id ? 'تم الإنجاز وإنشاء الاستحقاق التالي' : 'تم'); setModal(null);
          if (res.next_id) nav('/governance/' + res.next_id); else reload();
        }} />}
      {modal === 'archive' && <ReasonModal danger title={`أرشفة ${r.record_number}`} confirmLabel="أرشفة" note="لا يُحذف السجل؛ يُنقل إلى الأرشيف ويبقى قابلاً للاطلاع مع مرفقاته وتاريخه."
        onClose={() => setModal(null)} onSubmit={async (reason) => { await api.post(`/governance/${r.id}/archive`, { version: r.version, reason }); toast('تمت الأرشفة'); setModal(null); reload(); }} />}
    </>
  );
}
