// مركز التقارير: 18 تقريراً من البيانات الفعلية، بمرشحات وطباعة/PDF وتصدير Excel (يتطلب صلاحية ويُسجل).
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { downloadFile, qs } from '../api';
import { useFetch } from '../hooks';
import { fmtNum, formatSAR } from '../format';
import { todayRiyadh } from '../../../shared/dates';
import { REPORT_GROUPS, type ColType, type ReportColumn, type ReportDef, type ReportResult } from '../../../shared/reports';
import { Button, Card, Empty, ErrorBox, Loading, PageHeader, Segmented, useToast } from '../components/ui';
import { Icon } from '../components/Icon';
import { PrintHeader } from './Accounting';

type Catalog = { reports: (ReportDef & { key: string })[]; can_export: boolean; can_print: boolean };

export function fmtCell(v: unknown, type: ColType): string {
  if (v === null || v === undefined || v === '') return '—';
  if (type === 'money') return formatSAR(Number(v));
  if (type === 'pct') return `${fmtNum(Number(v), 1)}%`;
  if (type === 'number') return typeof v === 'number' ? fmtNum(v, Number.isInteger(v) ? 0 : 1) : String(v);
  return String(v);
}

export function Cell({ row, c }: { row: Record<string, unknown>; c: ReportColumn }) {
  const text = fmtCell(row[c.key], c.type);
  if (c.type === 'link' && c.link) {
    const href = c.link.replace(/\{(\w+)\}/g, (_, k) => String(row[k] ?? ''));
    if (!/\/$/.test(href) && !href.includes('//')) return <Link to={href} onClick={(e) => e.stopPropagation()}>{text}</Link>;
  }
  return <>{text}</>;
}

export const isNum = (t: ColType) => t === 'money' || t === 'number' || t === 'pct' || t === 'date';

export function ReportsPage() {
  const [sp, setSp] = useSearchParams();
  const toast = useToast();
  const today = todayRiyadh();
  const cat = useFetch<Catalog>('/reports');
  const units = useFetch<{ units: any[] }>('/units');
  const key = sp.get('r') ?? '';
  const def = cat.data?.reports.find((r) => r.key === key);
  const f = {
    from: sp.get('from') ?? `${today.slice(0, 4)}-01-01`, to: sp.get('to') ?? today, date: sp.get('date') ?? today,
    type: sp.get('type') ?? '', unit_id: sp.get('unit_id') ?? '', status: sp.get('status') ?? '', days: sp.get('days') ?? '', group: sp.get('group') ?? 'month',
  };
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };
  const params = useMemo(() => {
    if (!def) return null;
    const p: Record<string, string> = {};
    if (def.filters.includes('period') && (key !== 'contracts' || sp.get('from') || sp.get('to'))) { p.from = f.from; p.to = f.to; }
    if (def.filters.includes('date')) p.date = f.date;
    if (def.filters.includes('type')) p.type = f.type;
    if (def.filters.includes('unit')) p.unit_id = f.unit_id;
    if (def.filters.includes('status')) p.status = f.status;
    if (def.filters.includes('days')) p.days = f.days;
    if (def.filters.includes('group')) p.group = f.group;
    return p;
  }, [def, sp]); // eslint-disable-line react-hooks/exhaustive-deps
  const rep = useFetch<ReportResult>(def && params ? `/reports/${key}${qs(params)}` : null);
  const [busy, setBusy] = useState(false);

  if (cat.loading && !cat.data) return <Loading />;
  if (cat.error) return <ErrorBox error={cat.error} />;
  const groups = Object.entries(REPORT_GROUPS).map(([g, label]) => ({ g, label, items: cat.data!.reports.filter((r) => r.group === g) })).filter((x) => x.items.length);

  if (!def) {
    return (
      <>
        <PageHeader title="مركز التقارير" subtitle={`${cat.data!.reports.length} تقريراً متاحاً لصلاحياتك · جميعها من البيانات الفعلية`} />
        {groups.map((x) => (
          <Card key={x.g} title={x.label} className="mb">
            <div className="report-grid">
              {x.items.map((r) => (
                <button key={r.key} className="report-tile" onClick={() => setSp({ r: r.key })}>
                  <Icon name="chart" />
                  <div><b>{r.title}</b><span className="small muted">{r.description}</span></div>
                </button>
              ))}
            </div>
          </Card>
        ))}
        {!groups.length && <Empty title="لا توجد تقارير متاحة لصلاحياتك" />}
      </>
    );
  }

  const r = rep.data && rep.data.key === key ? rep.data : null;
  const periodText = params?.from ? `الفترة: ${params.from} إلى ${params.to}` : params?.date ? `التاريخ: ${params.date}` : undefined;
  return (
    <div className="report-page">
      <PageHeader
        back={<button className="back-link link-btn no-print" onClick={() => setSp({})}><Icon name="back" size={14} />مركز التقارير</button>}
        title={def.title} subtitle={def.description}
        actions={<>
          {cat.data!.can_print && <Button icon="print" onClick={() => window.print()} disabled={!r}>طباعة / PDF</Button>}
          {cat.data!.can_export && <Button icon="download" loading={busy} disabled={!r} onClick={async () => {
            setBusy(true);
            try { await downloadFile(`/reports/${key}${qs({ ...params, format: 'csv' })}`, `report-${key}.csv`); toast('تم التصدير'); }
            catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
          }}>تصدير Excel</Button>}
        </>} />
      <PrintHeader title={def.title} period={periodText} />
      <div className="filters no-print" style={{ marginBottom: '1rem' }}>
        {def.filters.includes('period') && <>
          <label className="row small">من <input type="date" className="input ltr" value={key === 'contracts' && !sp.get('from') ? '' : f.from} max={f.to} onChange={(e) => set('from', e.target.value)} /></label>
          <label className="row small">إلى <input type="date" className="input ltr" value={key === 'contracts' && !sp.get('to') ? '' : f.to} onChange={(e) => set('to', e.target.value)} /></label>
        </>}
        {def.filters.includes('date') && <label className="row small">اليوم <input type="date" className="input ltr" value={f.date} max={today} onChange={(e) => set('date', e.target.value)} /></label>}
        {def.filters.includes('type') && <Segmented value={f.type} onChange={(v) => set('type', v)} options={[{ value: '', label: 'الكل' }, { value: 'apartment', label: 'الشقق' }, { value: 'shop', label: 'المحلات' }]} />}
        {def.filters.includes('unit') && (
          <select className="input" value={f.unit_id} onChange={(e) => set('unit_id', e.target.value)}>
            <option value="">كل الوحدات</option>
            {units.data?.units.map((u) => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
          </select>
        )}
        {def.filters.includes('status') && def.statuses && (
          <select className="input" value={f.status} onChange={(e) => set('status', e.target.value)}>
            <option value="">كل الحالات</option>
            {Object.entries(def.statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        )}
        {def.filters.includes('days') && <label className="row small">خلال <input type="number" className="input ltr" style={{ width: 90 }} min={1} max={365} placeholder="الافتراضي" value={f.days} onChange={(e) => set('days', e.target.value)} /> يوماً</label>}
        {def.filters.includes('group') && (
          <Segmented value={f.group} onChange={(v) => set('group', v)} options={[{ value: 'month', label: 'شهري' }, { value: 'year', label: 'سنوي' }, ...(key === 'cash_flow' ? [{ value: 'source', label: 'حسب المصدر' }] : [])]} />
        )}
        {key === 'contracts' && (sp.get('from') || sp.get('to')) && <Button variant="ghost" onClick={() => { const n = new URLSearchParams(sp); n.delete('from'); n.delete('to'); setSp(n); }}>كل العقود</Button>}
      </div>
      <ErrorBox error={rep.error} />
      {rep.loading && !r ? <Loading /> : r && (
        <>
          {!!r.summary?.length && (
            <div className="report-summary">
              {r.summary.map((s, i) => <div key={i} className="report-kpi"><span className="small muted">{s.label}</span><b className="num">{fmtCell(s.value, s.type)}</b></div>)}
            </div>
          )}
          <Card pad={false}>
            {!r.rows.length ? <Empty title="لا توجد بيانات مطابقة للمرشحات" /> : (
              <div className="table-wrap">
                <table className="table report-table">
                  <thead><tr>{r.columns.map((c) => <th key={c.key} className={isNum(c.type) ? 'num' : ''}>{c.label}</th>)}</tr></thead>
                  <tbody>
                    {r.rows.map((row, i) => <tr key={i}>{r.columns.map((c) => <td key={c.key} className={isNum(c.type) ? 'num' : ''}><Cell row={row} c={c} /></td>)}</tr>)}
                  </tbody>
                  {r.totals && (
                    <tfoot><tr className="row-total">{r.columns.map((c, i) => <td key={c.key} className={isNum(c.type) ? 'num' : ''}>{r.totals![c.key] != null ? fmtCell(r.totals![c.key], i === 0 ? 'text' : c.type) : ''}</td>)}</tr></tfoot>
                  )}
                </table>
              </div>
            )}
          </Card>
          {!!r.notes?.length && <ul className="report-notes small muted">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          <div className="small muted mt">{r.rows.length} سطر · المبالغ بالريال السعودي</div>
        </>
      )}
    </div>
  );
}
