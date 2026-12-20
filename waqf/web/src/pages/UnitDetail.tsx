import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { fmtDateTime, fmtNum, formatSAR } from '../format';
import { UNIT_STATUSES, UNIT_TYPES, type UnitStatus, type UnitType } from '../../../shared/domain';
import { ACTION_LABELS, describeChange } from '../labels';
import { Button, Card, Confirm, Empty, ErrorBox, FlagBadge, Loading, PageHeader, StatusBadge, useToast } from '../components/ui';
import { UnitForm } from '../components/UnitForm';
import { Icon } from '../components/Icon';
import { ContractStateBadge } from '../components/ui';
import { FREQUENCIES, type Frequency } from '../../../shared/schedule';

/** المستأجر والعقد الحالي والعقود السابقة للوحدة (من قاعدة البيانات). */
function UnitLeasing({ unit: u }: { unit: any }) {
  const { can } = useApp();
  const nav = useNavigate();
  const list = useFetch<{ contracts: any[] }>(can('contracts.view') ? `/contracts?unit_id=${u.id}` : null);
  const cur = useFetch<any>(u.contract_id && can('contracts.view') ? `/contracts/${u.contract_id}` : null);
  const k = cur.data?.contract;
  const t = cur.data?.totals;
  const next = cur.data?.charges.find((c: any) => c.status === 'open' && c.outstanding_halalas > 0);
  return (
    <>
      <Card title="المستأجر والعقد الحالي" className="span-all" actions={<>
        {k && can('collections.create') && t.remaining_halalas > 0 && <Link className="btn btn-primary" to={`/collections/new?contract=${k.id}`}><Icon name="receipt" size={16} />تسجيل دفعة</Link>}
        {can('contracts.create') && !u.is_archived && u.status !== 'unavailable' && !u.next_contract_start && <Link className="btn" to={`/contracts/new?unit=${u.id}`}><Icon name="plus" size={16} />{u.contract_id ? 'عقد لاحق' : 'إنشاء عقد'}</Link>}
      </>}>
        {!u.contract_id ? (
          <Empty icon="file" title="لا يوجد عقد ساري لهذه الوحدة">{u.next_contract_start ? <>يوجد عقد مجدول يبدأ في <span className="num">{u.next_contract_start}</span>.</> : 'الوحدة شاغرة ويمكن إنشاء عقد لها.'}</Empty>
        ) : !k ? <Loading /> : (
          <>
            <dl className="details">
              <div><dt>المستأجر</dt><dd><Link to={`/tenants/${k.tenant_id}`}>{k.tenant_company ?? k.tenant_name}</Link></dd></div>
              <div><dt>الجوال</dt><dd className="num">{k.tenant_mobile ?? '—'}</dd></div>
              <div><dt>العقد</dt><dd><Link to={`/contracts/${k.id}`} className="num">{k.contract_number}</Link> <ContractStateBadge state={k.state} /></dd></div>
              <div><dt>المدة</dt><dd><span className="num">{k.start_date} → {k.end_date}</span>{u.days_to_expiry !== null && u.days_to_expiry >= 0 && <span className="muted"> (<span className="num">{u.days_to_expiry}</span> يوم متبقٍ)</span>}</dd></div>
              <div><dt>الإيجار السنوي</dt><dd className="num">{formatSAR(k.annual_rent_halalas)}</dd></div>
              <div><dt>طريقة السداد</dt><dd>{FREQUENCIES[k.payment_frequency as Frequency].label}</dd></div>
              <div><dt>المدفوع</dt><dd className="num">{formatSAR(t.paid_halalas)}</dd></div>
              <div><dt>المتبقي</dt><dd className="num">{formatSAR(t.remaining_halalas)}</dd></div>
              <div><dt>المستحق غير المدفوع</dt><dd className="num" style={{ color: t.overdue_halalas ? 'var(--red)' : undefined }}>{formatSAR(t.due_halalas)}{t.overdue_halalas ? ` (متأخر ${formatSAR(t.overdue_halalas)})` : ''}</dd></div>
              <div><dt>الدفعة القادمة</dt><dd className="num">{next ? `${next.due_date} · ${formatSAR(next.outstanding_halalas)}` : '—'}</dd></div>
            </dl>
            {u.next_contract_start && <p className="small muted" style={{ marginTop: '.6rem' }}>يوجد عقد مجدد يبدأ في <span className="num">{u.next_contract_start}</span>.</p>}
          </>
        )}
      </Card>
      {list.data && list.data.contracts.length > 0 && (
        <Card title={`سجل العقود على الوحدة (${list.data.contracts.length})`} className="span-all" pad={false}>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>العقد</th><th>المستأجر</th><th>المدة</th><th>الإيجار السنوي</th><th>المدفوع / القيمة</th><th>الحالة</th></tr></thead>
            <tbody>{list.data.contracts.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => nav('/contracts/' + c.id)}>
                <td className="num"><b>{c.contract_number}</b></td><td>{c.tenant_name}</td><td className="num small">{c.start_date} → {c.end_date}</td>
                <td className="num">{formatSAR(c.annual_rent_halalas)}</td><td className="num">{formatSAR(c.paid_halalas, false)} / {formatSAR(c.total_halalas, false)}</td><td><ContractStateBadge state={c.state} /></td>
              </tr>))}</tbody>
          </table></div>
        </Card>
      )}
    </>
  );
}

export function UnitDetailPage() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<{ unit: any; files: any[]; activity: any[] }>(`/units/${id}`);
  const ov = useFetch<{ floors: any[] }>(data ? `/properties/${data.unit.property_id}/overview` : null);
  const [tab, setTab] = useState<'info' | 'files' | 'log'>('info');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<null | 'archive' | 'restore' | { file: any }>(null);
  const [uploading, setUploading] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const u = data.unit;
  const type = UNIT_TYPES[u.unit_type as UnitType];
  const photos = data.files.filter((f) => f.mime_type.startsWith('image/'));
  const docs = data.files.filter((f) => !f.mime_type.startsWith('image/'));

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('entity', 'unit');
        fd.append('entity_id', u.id);
        fd.append('category', file.type.startsWith('image/') ? 'photo' : 'document');
        await api.upload('/files', fd);
      }
      toast('تم رفع الملفات');
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  return (
    <>
      <PageHeader
        back={<Link to="/building" className="back-link"><Icon name="back" size={14} />نظرة المبنى</Link>}
        title={<span className="row" style={{ gap: '.6rem' }}>{type} <span className="num">{u.unit_number}</span> <StatusBadge status={u.display_status} />{u.flags.map((f: any) => <FlagBadge key={f} flag={f} />)}{u.is_archived ? <span className="badge c-slate">مؤرشفة</span> : null}</span>}
        subtitle={`${u.property_name} · ${u.floor_name}`}
        actions={
          <>
            {can('units.update') && !u.is_archived && <Button icon="edit" onClick={() => setEditing(true)}>تعديل</Button>}
            {can('units.delete') && (u.is_archived
              ? <Button icon="restore" onClick={() => setConfirm('restore')}>استعادة</Button>
              : <Button icon="archive" onClick={() => setConfirm('archive')}>أرشفة</Button>)}
          </>
        }
      />

      <div className="tabs">
        <button className={tab === 'info' ? 'active' : ''} onClick={() => setTab('info')}>بيانات الوحدة</button>
        {can('files.view') && <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>الصور والمرفقات ({data.files.length})</button>}
        <button className={tab === 'log' ? 'active' : ''} onClick={() => setTab('log')}>سجل العمليات</button>
      </div>

      {tab === 'info' && (
        <div className="grid grid-2">
          <Card title="البيانات الأساسية">
            <dl className="details">
              <div><dt>رقم الوحدة</dt><dd className="num">{u.unit_number}</dd></div>
              <div><dt>النوع</dt><dd>{type}</dd></div>
              <div><dt>الدور</dt><dd>{u.floor_name}</dd></div>
              <div><dt>المساحة</dt><dd>{u.area_sqm ? <><span className="num">{fmtNum(u.area_sqm, 2)}</span> م²</> : '—'}</dd></div>
              <div><dt>الحالة التشغيلية</dt><dd>{UNIT_STATUSES[u.status as UnitStatus]}</dd></div>
              <div><dt>الإيجار السنوي المرجعي</dt><dd className="num">{formatSAR(u.annual_rent_halalas)}</dd></div>
              {u.unit_type === 'apartment' ? (
                <>
                  <div><dt>عدد الغرف</dt><dd>{u.rooms ?? '—'}</dd></div>
                  <div><dt>دورات المياه</dt><dd>{u.bathrooms ?? '—'}</dd></div>
                </>
              ) : (
                <div><dt>النشاط التجاري المسموح</dt><dd>{u.allowed_activity ?? '—'}</dd></div>
              )}
            </dl>
          </Card>
          <Card title="العدادات والملاحظات">
            <dl className="details">
              <div><dt>رقم عداد الكهرباء</dt><dd className="num">{u.electricity_meter ?? '—'}</dd></div>
              <div><dt>رقم عداد المياه</dt><dd className="num">{u.water_meter ?? '—'}</dd></div>
              <div><dt>آخر تحديث</dt><dd className="num">{fmtDateTime(u.updated_at)}</dd></div>
            </dl>
            {u.unit_type === 'shop' && <><h4 style={{ margin: '1rem 0 .3rem' }}>شروط الاستخدام</h4><p style={{ whiteSpace: 'pre-wrap' }}>{u.usage_terms || <span className="muted">—</span>}</p></>}
            <h4 style={{ margin: '1rem 0 .3rem' }}>ملاحظات</h4>
            <p style={{ whiteSpace: 'pre-wrap' }}>{u.notes || <span className="muted">لا توجد ملاحظات</span>}</p>
          </Card>
          <UnitLeasing unit={u} />
        </div>
      )}

      {tab === 'files' && (
        <Card title="الصور والمرفقات" actions={can('files.create') && can('units.update') && !u.is_archived && (
          <>
            <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple hidden onChange={(e) => upload(e.target.files)} />
            <Button variant="primary" icon="upload" loading={uploading} onClick={() => fileInput.current?.click()}>رفع صور أو ملفات</Button>
          </>
        )}>
          <p className="muted small" style={{ marginBottom: '.8rem' }}>المسموح: JPG, PNG, WEBP, PDF — بحد أقصى 5 ميجابايت للملف (تُضغط الصور تلقائياً قبل الرفع). الملفات محفوظة بشكل آمن ولا تُعرض إلا للمستخدمين المصرح لهم.</p>
          {!data.files.length ? <Empty icon="image" title="لا توجد صور أو مرفقات" /> : (
            <>
              {!!photos.length && (
                <div className="gallery">
                  {photos.map((f) => (
                    <div key={f.id} className="thumb">
                      <img src={`/api/files/${f.id}`} alt={f.filename} loading="lazy" onClick={() => setLightbox(`/api/files/${f.id}`)} />
                      <div className="meta"><span title={f.filename}>{f.filename}</span>
                        {can('files.delete') && <button className="icon-btn" title="حذف" onClick={() => setConfirm({ file: f })}><Icon name="trash" size={15} /></button>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!!docs.length && (
                <table className="table" style={{ marginTop: '1rem' }}>
                  <tbody>
                    {docs.map((f) => (
                      <tr key={f.id}>
                        <td><Icon name="file" size={16} /> <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">{f.filename}</a></td>
                        <td className="num muted">{fmtNum(f.size_bytes / 1024, 0)} KB</td>
                        <td className="num muted">{fmtDateTime(f.uploaded_at)}</td>
                        <td>{can('files.delete') && <button className="icon-btn" onClick={() => setConfirm({ file: f })}><Icon name="trash" size={15} /></button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </Card>
      )}

      {tab === 'log' && (
        <Card title="سجل العمليات على الوحدة" pad={false}>
          {!data.activity.length ? <Empty title="لا توجد عمليات" /> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>العملية</th><th>التفاصيل</th></tr></thead>
                <tbody>
                  {data.activity.map((a) => {
                    const ch = describeChange(a.before_json, a.after_json);
                    return (
                      <tr key={a.id}>
                        <td className="num">{fmtDateTime(a.at)}</td>
                        <td>{a.username ?? '—'}</td>
                        <td><span className="badge c-primary">{ACTION_LABELS[a.action] ?? a.action}</span></td>
                        <td>
                          <div>{a.summary}</div>
                          {ch.map((c, i) => <div key={i} className="small muted">{c.field}: <s>{c.from}</s> ← <b>{c.to}</b></div>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {editing && ov.data && <UnitForm propertyId={u.property_id} floors={ov.data.floors} unit={u} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      {confirm === 'archive' && <Confirm title="أرشفة الوحدة" danger confirmLabel="أرشفة" message="ستُخفى الوحدة من المبنى والقوائم مع الاحتفاظ بكامل بياناتها وسجلها، ويمكن استعادتها لاحقاً." onClose={() => setConfirm(null)}
        onConfirm={async () => { await api.post(`/units/${u.id}/archive`); toast('تمت أرشفة الوحدة'); nav('/building'); }} />}
      {confirm === 'restore' && <Confirm title="استعادة الوحدة" message="ستعود الوحدة للظهور في المبنى والقوائم." onClose={() => setConfirm(null)}
        onConfirm={async () => { await api.post(`/units/${u.id}/restore`); toast('تمت استعادة الوحدة'); reload(); }} />}
      {confirm && typeof confirm === 'object' && <Confirm title="حذف الملف" danger confirmLabel="حذف" message={`سيتم إخفاء الملف «${confirm.file.filename}» مع الاحتفاظ بنسخة في سجل التدقيق.`} onClose={() => setConfirm(null)}
        onConfirm={async () => { await api.del(`/files/${confirm.file.id}`); toast('تم حذف الملف'); reload(); }} />}
      {lightbox && <div className="lightbox" onClick={() => setLightbox(null)}><img src={lightbox} alt="" /></div>}
    </>
  );
}
