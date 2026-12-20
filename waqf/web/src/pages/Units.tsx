import { useMemo, useState } from 'react';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { useProperty } from '../hooks-property';
import { qs } from '../api';
import { downloadCsv, halalasToInput } from '../format';
import { DISPLAY_STATUSES, type DisplayStatus, type UnitType } from '../../../shared/domain';
import { Button, Card, Empty, ErrorBox, Loading, PageHeader } from '../components/ui';
import { UnitTable } from '../components/UnitTable';
import { UnitForm } from '../components/UnitForm';
import type { UnitView } from '../components/UnitCard';

export function UnitsPage({ type }: { type: UnitType }) {
  const { can } = useApp();
  const { propertyId, loading: lp } = useProperty();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [floor, setFloor] = useState('');
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const units = useFetch<{ units: UnitView[] }>(propertyId ? `/units${qs({ property_id: propertyId, type, archived: archived ? 1 : undefined })}` : null);
  const ov = useFetch<{ floors: any[] }>(propertyId ? `/properties/${propertyId}/overview` : null);
  const label = type === 'shop' ? 'المحلات التجارية' : 'الشقق السكنية';

  const list = useMemo(() => {
    const s = q.trim();
    return (units.data?.units ?? []).filter((u) =>
      (!status || u.display_status === status) && (!floor || u.floor_id === floor) &&
      (!s || u.unit_number.includes(s) || (u.electricity_meter ?? '').includes(s) || (u.allowed_activity ?? '').includes(s)));
  }, [units.data, q, status, floor]);

  if (lp || (units.loading && !units.data)) return <Loading />;
  return (
    <>
      <PageHeader title={label} subtitle={`${list.length} ${type === 'shop' ? 'محل' : 'شقة'}`} actions={
        <>
          {can('units.export') && <Button icon="download" disabled={!list.length} onClick={() => downloadCsv(`${type === 'shop' ? 'shops' : 'apartments'}.csv`,
            ['رقم الوحدة', 'الدور', 'المساحة م²', type === 'shop' ? 'النشاط المسموح' : 'الغرف', type === 'shop' ? '' : 'دورات المياه', 'الإيجار المرجعي (ر.س)', 'عداد الكهرباء', 'عداد المياه', 'الحالة'].filter(Boolean),
            list.map((u: any) => [u.unit_number, u.floor_name, u.area_sqm, ...(type === 'shop' ? [u.allowed_activity] : [u.rooms, u.bathrooms]), halalasToInput(u.annual_rent_halalas), u.electricity_meter, u.water_meter, DISPLAY_STATUSES[u.display_status as DisplayStatus].label]))}>تصدير Excel</Button>}
          {can('units.print') && <Button icon="print" onClick={() => window.print()}>طباعة</Button>}
          {can('units.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>إضافة {type === 'shop' ? 'محل' : 'شقة'}</Button>}
        </>
      } />
      <Card pad={false}>
        <div className="card-body filters no-print" style={{ borderBottom: '1px solid var(--border)' }}>
          <input className="input" placeholder="بحث برقم الوحدة أو العداد…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 220 }} />
          <select className="input" value={floor} onChange={(e) => setFloor(e.target.value)}>
            <option value="">كل الأدوار</option>
            {(ov.data?.floors ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">كل الحالات</option>
            {Object.entries(DISPLAY_STATUSES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          {can('units.delete') && <label className="check small"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />عرض المؤرشفة</label>}
        </div>
        <ErrorBox error={units.error} />
        {list.length ? <UnitTable units={list} showType={false} /> : <Empty icon={type === 'shop' ? 'shop' : 'apartment'} title={`لا توجد ${type === 'shop' ? 'محلات' : 'شقق'}`}>{can('units.create') && !archived ? 'أضف الوحدات من الزر أعلاه.' : null}</Empty>}
      </Card>
      {adding && <UnitForm propertyId={propertyId} floors={ov.data?.floors ?? []} defaultType={type} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); units.reload(); ov.reload(); }} />}
    </>
  );
}
