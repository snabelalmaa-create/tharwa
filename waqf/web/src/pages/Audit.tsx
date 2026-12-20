import { useState } from 'react';
import { downloadFile, qs } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { fmtDateTime } from '../format';
import { ACTION_LABELS, describeChange, ENTITY_LABELS } from '../labels';
import { Button, Card, Empty, ErrorBox, Loading, PageHeader, useToast } from '../components/ui';

export function AuditPage() {
  const [entity, setEntity] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const { can } = useApp();
  const toast = useToast();
  const { data, error, loading } = useFetch<{ entries: any[]; total: number; page_size: number }>(`/audit${qs({ entity, action, from, to, q, page })}`);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  return (
    <>
      <PageHeader title="سجل التدقيق" subtitle="سجل غير قابل للتعديل أو الحذف لكل العمليات في النظام: المستخدم، العملية، التاريخ والوقت، والبيانات المتأثرة"
        actions={can('audit.export') && <Button icon="download" loading={busy} onClick={async () => {
          setBusy(true);
          try { await downloadFile(`/audit${qs({ entity, action, from, to, q, format: 'csv' })}`, 'audit-log.csv'); toast('تم تصدير السجل (يُسجّل التصدير نفسه في السجل)'); }
          catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
        }}>تصدير Excel</Button>} />
      <Card pad={false}>
        <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث في الوصف أو اسم المستخدم…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={{ minWidth: 220 }} />
          <select className="input" value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }}>
            <option value="">كل الكيانات</option>
            {Object.entries(ENTITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="input" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
            <option value="">كل العمليات</option>
            {Object.entries(ACTION_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="row small">من <input type="date" className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></label>
          <label className="row small">إلى <input type="date" className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></label>
          {data && <span className="muted small">{data.total} عملية</span>}
        </div>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : !data?.entries.length ? <Empty title="لا توجد عمليات مطابقة" /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>العملية</th><th>الكيان</th><th>الوصف والتغييرات</th></tr></thead>
              <tbody>
                {data.entries.map((a) => (
                  <tr key={a.id}>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(a.at)}</td>
                    <td>{a.username ?? '—'}</td>
                    <td><span className={`badge ${a.action === 'login_failed' ? 'c-red' : 'c-primary'}`}>{ACTION_LABELS[a.action] ?? a.action}</span></td>
                    <td>{ENTITY_LABELS[a.entity] ?? a.entity}</td>
                    <td>
                      <div>{a.summary}</div>
                      {describeChange(a.before_json, a.after_json).map((c, i) => <div key={i} className="small muted">{c.field}: <s>{c.from}</s> ← <b>{c.to}</b></div>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="card-body row" style={{ justifyContent: 'center', borderTop: '1px solid var(--border)' }}>
            <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</Button>
            <span className="num">{page} / {pages}</span>
            <Button disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</Button>
          </div>
        )}
      </Card>
    </>
  );
}
