// طلبات الصيانة.
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { downloadCsv, fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { MAINT_CATEGORIES, MAINT_PRIORITIES, MAINT_STATUSES, type MaintStatus } from '../../../shared/domain';
import { todayRiyadh } from '../../../shared/dates';
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal, MoneyInput, PageHeader, Segmented, Stat, useToast } from '../components/ui';
import { Attachments } from '../components/Attachments';
import { Icon } from '../components/Icon';
import { useSubmit } from './Contracts';
import { ExpenseForm, expenseState } from './Finance';

const STATUS_CLS: Record<string, string> = { open: 'c-blue', in_progress: 'c-yellow', on_hold: 'c-gray', completed: 'c-green', cancelled: 'c-slate' };
const PRIORITY_CLS: Record<string, string> = { low: 'c-gray', normal: 'c-slate', high: 'c-yellow', urgent: 'c-red' };
export const MaintStatusBadge = ({ s }: { s: string }) => <span className={`badge ${STATUS_CLS[s]}`}>{MAINT_STATUSES[s as MaintStatus]}</span>;
const PriorityBadge = ({ p }: { p: string }) => <span className={`badge ${PRIORITY_CLS[p]}`}>{MAINT_PRIORITIES[p as keyof typeof MAINT_PRIORITIES]}</span>;

function RequestForm({ req, presetUnit, onClose, onSaved }: { req?: any; presetUnit?: string; onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const { can } = useApp();
  const units = useFetch<{ units: any[] }>(can('units.view') ? '/units' : null);
  const vendors = useFetch<{ vendors: any[] }>(can('vendors.view') ? '/vendors' : null);
  const users = useFetch<{ users: any[] }>('/maintenance/assignees');
  const today = todayRiyadh();
  const [f, setF] = useState({
    unit_id: req?.unit_id ?? presetUnit ?? '', title: req?.title ?? '', description: req?.description ?? '', category: req?.category ?? 'other', priority: req?.priority ?? 'normal',
    reported_by: req?.reported_by ?? '', reported_on: req?.reported_on ?? today, assigned_user_id: req?.assigned_user_id ?? '', vendor_id: req?.vendor_id ?? '',
    scheduled_date: req?.scheduled_date ?? '', estimated: req?.estimated_cost_halalas != null ? halalasToInput(req.estimated_cost_halalas) : '', block_unit: false,
  });
  const s = useSubmit(() => {});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const unit = units.data?.units.find((u) => u.id === f.unit_id);
  return (
    <Modal wide title={req ? `تعديل الطلب ${req.request_number}` : 'طلب صيانة جديد'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="mr-form" loading={s.busy}>حفظ</Button></>}>
      <form id="mr-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          const est = f.estimated ? parseSAR(f.estimated) : null;
          if (f.estimated && est === null) throw new Error('التكلفة التقديرية غير صحيحة');
          const body = { ...f, unit_id: f.unit_id || null, assigned_user_id: f.assigned_user_id || null, vendor_id: f.vendor_id || null, scheduled_date: f.scheduled_date || null, estimated_cost_halalas: est };
          if (req) { await api.put(`/maintenance/${req.id}`, { ...body, version: req.version }); toast('تم الحفظ'); onSaved(req.id); }
          else { const r = await api.post('/maintenance', body); toast('تم تسجيل الطلب'); onSaved(r.id); }
        });
      }}>
        <ErrorBox error={s.err} />
        <div className="form-grid">
          <Field label="العنوان" span={2} error={s.fe.title}><input value={f.title} onChange={set('title')} required placeholder="مثال: تسريب مياه في دورة المياه" /></Field>
          <Field label="الوحدة" error={s.fe.unit_id}>
            <select value={f.unit_id} onChange={set('unit_id')} disabled={!!req?.unit_blocked}>
              <option value="">— المرافق العامة / المبنى —</option>
              {units.data?.units.map((u) => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
            </select>
          </Field>
          <Field label="التصنيف"><select value={f.category} onChange={set('category')}>{Object.entries(MAINT_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="الأولوية"><select value={f.priority} onChange={set('priority')}>{Object.entries(MAINT_PRIORITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="تاريخ البلاغ" error={s.fe.reported_on}><input type="date" className="ltr" value={f.reported_on} max={today} onChange={set('reported_on')} required /></Field>
          <Field label="المُبلِّغ" error={s.fe.reported_by}><input value={f.reported_by} onChange={set('reported_by')} placeholder="المستأجر، الحارس…" /></Field>
          <Field label="المسؤول الداخلي"><select value={f.assigned_user_id} onChange={set('assigned_user_id')}><option value="">— غير مسند —</option>{users.data?.users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select></Field>
          <Field label="المورد / الفني"><select value={f.vendor_id} onChange={set('vendor_id')}><option value="">— بدون —</option>{vendors.data?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
          <Field label="الموعد المجدول"><input type="date" className="ltr" value={f.scheduled_date} onChange={set('scheduled_date')} /></Field>
          <Field label="التكلفة التقديرية"><MoneyInput value={f.estimated} onChange={(v) => setF({ ...f, estimated: v })} /></Field>
          <Field label="التفاصيل" span={3}><textarea value={f.description} onChange={set('description')} /></Field>
          {!req && f.unit_id && (unit?.display_status ?? unit?.status) === 'vacant' && (
            <Field label="حالة الوحدة" span={3}><label className="check"><input type="checkbox" checked={f.block_unit} onChange={(e) => setF({ ...f, block_unit: e.target.checked })} />تحويل الوحدة الشاغرة إلى «تحت الصيانة» حتى إنجاز الطلب (تعود متاحة تلقائياً)</label></Field>
          )}
        </div>
      </form>
    </Modal>
  );
}

function StatusModal({ req, to, onClose, onDone }: { req: any; to: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ note: '', resolution: '', completed_on: todayRiyadh() });
  const [rating, setRating] = useState(0);
  const s = useSubmit(() => {});
  const completing = to === 'completed';
  return (
    <Modal title={`تغيير الحالة إلى «${MAINT_STATUSES[to as MaintStatus]}»`} onClose={onClose} footer={<><Button onClick={onClose}>رجوع</Button><Button variant={to === 'cancelled' ? 'danger' : 'primary'} type="submit" form="st-form" loading={s.busy}>تأكيد</Button></>}>
      <form id="st-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => { await api.post(`/maintenance/${req.id}/status`, { version: req.version, status: to, ...f, vendor_rating: completing && req.vendor_id && rating ? rating : null }); toast('تم تحديث الحالة'); onDone(); });
      }}>
        <ErrorBox error={s.err} />
        {completing ? (
          <>
            <Field label="ما تم إنجازه (إلزامي)"><textarea value={f.resolution} onChange={(e) => setF({ ...f, resolution: e.target.value })} required autoFocus /></Field>
            <Field label="تاريخ الإنجاز"><input type="date" className="ltr" value={f.completed_on} min={req.reported_on} max={todayRiyadh()} onChange={(e) => setF({ ...f, completed_on: e.target.value })} /></Field>
            {req.vendor_id && (
              <Field label={`تقييم أداء المورد${req.vendor_name ? ` (${req.vendor_name})` : ''} – اختياري`} hint="يظهر في تقرير أداء الموردين">
                <div className="row" style={{ gap: '.25rem' }} role="radiogroup">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} من 5`} onClick={() => setRating(rating === n ? 0 : n)}
                      style={{ background: 'none', border: 0, cursor: 'pointer', fontSize: '1.5rem', lineHeight: 1, color: n <= rating ? 'var(--yellow)' : 'var(--border-strong)' }}>★</button>
                  ))}
                  <span className="small muted num">{rating ? `${rating} / 5` : 'بدون تقييم'}</span>
                </div>
              </Field>
            )}
            {req.unit_blocked ? <p className="small muted">ستعود الوحدة «متاحة» تلقائياً.</p> : null}
          </>
        ) : (
          <Field label={to === 'cancelled' ? 'سبب الإلغاء (إلزامي)' : 'ملاحظة (اختياري)'}><textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} required={to === 'cancelled'} autoFocus /></Field>
        )}
      </form>
    </Modal>
  );
}

export function MaintenancePage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [f, setF] = useState({ q: '', status: 'active', priority: '', category: '', mine: '' });
  const [adding, setAdding] = useState(!!sp.get('new'));
  const { data, error, loading, reload } = useFetch<{ requests: any[]; counts: Record<string, number> }>(`/maintenance${qs(f)}`);
  const list = data?.requests ?? [];
  const c = data?.counts ?? {};
  return (
    <>
      <PageHeader title="طلبات الصيانة" actions={<>
        {can('maintenance.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv('maintenance.csv', ['الرقم', 'التاريخ', 'العنوان', 'الوحدة', 'التصنيف', 'الأولوية', 'الحالة', 'المورد', 'المسؤول', 'التكلفة التقديرية', 'التكلفة الفعلية'],
          list.map((m) => [m.request_number, m.reported_on, m.title, m.unit_number, MAINT_CATEGORIES[m.category as keyof typeof MAINT_CATEGORIES], MAINT_PRIORITIES[m.priority as keyof typeof MAINT_PRIORITIES], MAINT_STATUSES[m.status as MaintStatus], m.vendor_name, m.assigned_name, halalasToInput(m.estimated_cost_halalas), halalasToInput(m.actual_cost_halalas)]))}>تصدير Excel</Button>}
        {can('maintenance.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>طلب جديد</Button>}
      </>} />
      <div className="stats stats-4">
        <Stat label="جديد" value={<span className="num">{c.open ?? 0}</span>} icon="info" tone="blue" />
        <Stat label="قيد التنفيذ" value={<span className="num">{c.in_progress ?? 0}</span>} icon="wrench" />
        <Stat label="معلّق" value={<span className="num">{c.on_hold ?? 0}</span>} icon="alert" tone="gray" />
        <Stat label="مكتمل" value={<span className="num">{c.completed ?? 0}</span>} icon="check" tone="green" />
      </div>
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث بالرقم أو العنوان أو الوحدة…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          <Segmented value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[{ value: 'active', label: 'المفتوحة' }, { value: 'completed', label: 'المكتملة' }, { value: 'cancelled', label: 'الملغاة' }, { value: '', label: 'الكل' }]} />
          <select className="input" style={{ width: 'auto' }} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="">كل الأولويات</option>{Object.entries(MAINT_PRIORITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select className="input" style={{ width: 'auto' }} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">كل التصنيفات</option>{Object.entries(MAINT_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <label className="check small"><input type="checkbox" checked={!!f.mine} onChange={(e) => setF({ ...f, mine: e.target.checked ? '1' : '' })} />المسندة إليّ</label>
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="wrench" title="لا توجد طلبات" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>الرقم</th><th>العنوان</th><th>الوحدة</th><th>التصنيف</th><th>الأولوية</th><th>البلاغ</th><th>المسؤول / المورد</th><th>الحالة</th></tr></thead>
            <tbody>{list.map((m) => (
              <tr key={m.id} className="clickable" onClick={() => nav('/maintenance/' + m.id)}>
                <td className="num"><b>{m.request_number}</b></td><td>{m.title}{m.source === 'portal' && <span className="badge c-purple" style={{ marginInlineStart: 6 }}>من بوابة المستأجر</span>}</td><td className="num">{m.unit_number ?? <span className="muted">عام</span>}</td>
                <td>{MAINT_CATEGORIES[m.category as keyof typeof MAINT_CATEGORIES]}</td><td><PriorityBadge p={m.priority} /></td>
                <td className="num">{m.reported_on}</td><td className="small">{[m.assigned_name, m.vendor_name].filter(Boolean).join(' · ') || '—'}</td><td><MaintStatusBadge s={m.status} /></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {adding && <RequestForm presetUnit={sp.get('unit') ?? undefined} onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); reload(); nav('/maintenance/' + id); }} />}
    </>
  );
}

export function MaintenanceDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/maintenance/${id}`);
  const [modal, setModal] = useState<null | 'edit' | 'expense' | { status: string }>(null);
  const [comment, setComment] = useState('');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const m = data.request;
  const closed = ['completed', 'cancelled'].includes(m.status);
  const canClose = can('maintenance.approve');
  return (
    <>
      <PageHeader back={<Link to="/maintenance" className="back-link"><Icon name="back" size={14} />طلبات الصيانة</Link>}
        title={<span className="row">طلب <span className="num">{m.request_number}</span><MaintStatusBadge s={m.status} /><PriorityBadge p={m.priority} />{m.source === 'portal' && <span className="badge c-purple">من بوابة المستأجر</span>}</span>} subtitle={m.title}
        actions={<>
          {can('maintenance.update') && data.transitions.filter((t: string) => canClose || !['completed', 'cancelled'].includes(t)).map((t: string) => (
            <Button key={t} variant={t === 'completed' ? 'primary' : t === 'cancelled' ? 'ghost' : 'default'} onClick={() => setModal({ status: t })}>{{ in_progress: 'بدء التنفيذ', on_hold: 'تعليق', completed: 'إنجاز', cancelled: 'إلغاء', open: 'إعادة فتح' }[t]}</Button>
          ))}
          {can('expenses.create') && m.status !== 'cancelled' && <Button icon="wallet" onClick={() => setModal('expense')}>تسجيل تكلفة</Button>}
          {can('maintenance.update') && !closed && <Button icon="edit" onClick={() => setModal('edit')}>تعديل</Button>}
        </>} />
      <div className="stats stats-4">
        <Stat label="التكلفة التقديرية" value={<span className="num">{m.estimated_cost_halalas != null ? formatSAR(m.estimated_cost_halalas, false) : '—'}</span>} hint="ر.س" icon="info" />
        <Stat label="التكلفة الفعلية" value={<span className="num">{formatSAR(m.actual_cost_halalas, false)}</span>} hint="ر.س · من المصروفات المرتبطة" icon="wallet" tone="blue" />
        <Stat label="تاريخ البلاغ" value={<span className="num">{m.reported_on}</span>} icon="calendar" tone="gray" />
        <Stat label="الإنجاز" value={<span className="num">{m.completed_on ?? '—'}</span>} icon="check" tone="green" />
      </div>
      <Card title="تفاصيل الطلب">
        <dl className="details">
          <div><dt>الوحدة</dt><dd>{m.unit_id ? <Link to={'/units/' + m.unit_id} className="num">{m.unit_number}</Link> : 'المرافق العامة'}{m.floor_name && <span className="muted"> · {m.floor_name}</span>}</dd></div>
          <div><dt>التصنيف</dt><dd>{MAINT_CATEGORIES[m.category as keyof typeof MAINT_CATEGORIES]}</dd></div>
          <div><dt>المُبلِّغ</dt><dd>{m.reported_by ?? m.tenant_name ?? '—'}</dd></div>
          <div><dt>المسؤول الداخلي</dt><dd>{m.assigned_name ?? '—'}</dd></div>
          <div><dt>المورد / الفني</dt><dd>{m.vendor_id ? (can('vendors.view') ? <Link to={'/vendors/' + m.vendor_id}>{m.vendor_name}</Link> : m.vendor_name) : '—'}{m.vendor_rating ? <span className="small muted"> · التقييم <span className="num">{m.vendor_rating}/5</span></span> : null}</dd></div>
          <div><dt>الموعد المجدول</dt><dd className="num">{m.scheduled_date ?? '—'}</dd></div>
        </dl>
        {m.description && <p style={{ marginTop: '.8rem', whiteSpace: 'pre-wrap' }}>{m.description}</p>}
        {m.resolution && <div className="alert alert-info" style={{ marginTop: '.8rem' }}><div><b>ما تم إنجازه:</b> {m.resolution}</div></div>}
        {m.unit_blocked ? <p className="small muted" style={{ marginTop: '.6rem' }}>هذا الطلب حوّل الوحدة إلى «تحت الصيانة»{closed ? ' وأُعيدت متاحة عند إغلاقه.' : ' حتى إنجازه.'}</p> : null}
      </Card>
      {can('expenses.view') && (
        <Card title="التكاليف (المصروفات المرتبطة)" pad={false} className="mt">
          {!data.expenses.length ? <Empty icon="wallet" title="لا توجد تكاليف مسجلة" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>المصروف</th><th>التاريخ</th><th>الوصف</th><th>المورد</th><th>المبلغ</th><th>الحالة</th></tr></thead>
              <tbody>{data.expenses.map((e: any) => { const st = expenseState(e); return (
                <tr key={e.id} className="clickable" onClick={() => nav('/expenses/' + e.id)} style={{ opacity: e.voided_at ? 0.55 : 1 }}>
                  <td className="num"><b>{e.expense_number}</b></td><td className="num">{e.expense_date}</td><td>{e.description}</td><td>{e.vendor_name ?? '—'}</td>
                  <td className="num">{formatSAR(e.amount_halalas)}</td><td><span className={`badge ${st.cls}`}>{st.label}</span></td>
                </tr>); })}</tbody>
            </table></div>
          )}
        </Card>
      )}
      <Card title="سجل المتابعة" className="mt">
        {(can('maintenance.update') || can('maintenance.create')) && (
          <form className="row" style={{ marginBottom: '1rem' }} onSubmit={async (e) => {
            e.preventDefault();
            try { await api.post(`/maintenance/${m.id}/comments`, { body: comment }); setComment(''); reload(); } catch (er: any) { toast(er.message, 'error'); }
          }}>
            <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder="أضف ملاحظة متابعة…" value={comment} onChange={(e) => setComment(e.target.value)} required />
            <Button type="submit" variant="primary">إضافة</Button>
          </form>
        )}
        <ol className="timeline">
          {[...data.updates].reverse().map((u: any) => (
            <li key={u.id}>
              <div className="row small muted"><span className="num">{fmtDateTime(u.at)}</span> · {u.username}</div>
              <div>
                {u.kind === 'created' && <>أُنشئ الطلب</>}
                {u.kind === 'status' && <>الحالة: {MAINT_STATUSES[u.status_from as MaintStatus]} ← <b>{MAINT_STATUSES[u.status_to as MaintStatus]}</b></>}
                {u.kind === 'update' && <>عُدّلت بيانات الطلب</>}
                {u.kind !== 'created' && u.body && <div style={{ whiteSpace: 'pre-wrap' }}>{u.body}</div>}
              </div>
            </li>
          ))}
        </ol>
      </Card>
      {can('files.view') && <div className="mt"><Attachments entity="maintenance" entityId={m.id} files={data.files} canUpload={can('files.create') && can('maintenance.update')} onChange={reload} title="صور قبل وبعد والمستندات" /></div>}
      {modal === 'edit' && <RequestForm req={m} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'expense' && <ExpenseForm preset={{ maintenance_id: m.id, vendor_id: m.vendor_id ?? undefined, description: `صيانة: ${m.title}` }} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && <StatusModal req={m} to={modal.status} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    </>
  );
}
