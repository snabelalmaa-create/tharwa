import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { useProperty } from '../hooks-property';
import { fmtDateTime, formatSAR } from '../format';
import { DISPLAY_STATUSES, UNIT_FLAGS, type DisplayStatus } from '../../../shared/domain';
import { Button, Card, Empty, ErrorBox, Loading, PageHeader, Segmented, Stat } from '../components/ui';
import { UnitCard, type UnitView } from '../components/UnitCard';
import { UnitTable } from '../components/UnitTable';
import { UnitForm } from '../components/UnitForm';
import { Icon } from '../components/Icon';

type Overview = {
  property: any;
  floors: { id: string; name: string; level: number; units: UnitView[] }[];
  stats: Record<string, number>;
};

const STATUS_VARS: Record<string, string> = { green: 'var(--green)', gray: 'var(--gray)', blue: 'var(--blue)', purple: 'var(--purple)', slate: 'var(--slate)', red: 'var(--red)', yellow: 'var(--yellow)' };

export function BuildingViewPage() {
  const { can, me } = useApp();
  const nav = useNavigate();
  const { properties, propertyId, setPropertyId, loading: lp, error: ep } = useProperty();
  const { data, error, loading, reload } = useFetch<Overview>(propertyId ? `/properties/${propertyId}/overview` : null);
  const [floorFilter, setFloorFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'apartment' | 'shop'>('all');
  const [statusFilter, setStatusFilter] = useState<DisplayStatus | ''>('');
  const [view, setView] = useState<'cards' | 'table'>(() => (localStorage.getItem('waqf-bv-view') as any) ?? 'cards');
  const [adding, setAdding] = useState(false);

  const filtered = useMemo(() => {
    if (!data) return [];
    return data.floors
      .filter((f) => !floorFilter || f.id === floorFilter)
      .map((f) => ({
        ...f,
        units: f.units.filter((u) => (typeFilter === 'all' || u.unit_type === typeFilter) && (!statusFilter || u.display_status === statusFilter)),
      }));
  }, [data, floorFilter, typeFilter, statusFilter]);
  const allFiltered = filtered.flatMap((f) => f.units);
  const anyFilter = floorFilter || typeFilter !== 'all' || statusFilter;

  if (lp || (loading && !data)) return <Loading />;
  if (ep || error) return <ErrorBox error={ep || error} />;
  if (!data) return null;
  const s = data.stats;

  return (
    <>
      <PageHeader
        title="نظرة المبنى"
        subtitle={data.property.name + (data.property.city ? ` · ${data.property.city}` : '')}
        actions={
          <>
            {properties.length > 1 && (
              <select className="input" value={propertyId} onChange={(e) => setPropertyId(e.target.value)} style={{ width: 'auto' }}>
                {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            {can('building.print') && <Button icon="print" onClick={() => window.print()}>طباعة</Button>}
            {can('units.create') && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>إضافة وحدة</Button>}
          </>
        }
      />
      <div className="print-only" style={{ marginBottom: '1rem' }}>
        <b>{data.property.name}</b> — تاريخ الإصدار: <span className="num">{fmtDateTime(new Date().toISOString())}</span> — بواسطة: {me?.user.full_name}
      </div>

      <div className="stats">
        <Stat label="عدد الأدوار" value={s.floors} icon="layers" />
        <Stat label="إجمالي الشقق" value={s.apartments} icon="apartment" />
        <Stat label="إجمالي المحلات" value={s.shops} icon="shop" tone="accent" />
        <Stat label="الوحدات المؤجرة" value={s.rented} icon="check" tone="green" />
        <Stat label="الوحدات الشاغرة" value={s.vacant} icon="info" tone="gray" hint={s.reserved ? `${s.reserved} محجوزة` : undefined} />
        <Stat label="نسبة الإشغال" value={<span className="num">{s.occupancy_pct}%</span>} icon="building" hint={s.maintenance ? `${s.maintenance} تحت الصيانة` : undefined} tone="blue" />
        <Stat label="الدخل السنوي المتعاقد عليه" value={<span className="num" style={{ fontSize: '1.1rem' }}>{formatSAR(s.contracted_annual_rent_halalas, false)}</span>} hint={`ر.س · المرجعي ${formatSAR(s.reference_annual_rent_halalas, false)}`} icon="database" />
        <Stat label="عقود قريبة الانتهاء" value={s.expiring} icon="calendar" tone="accent" hint={`خلال ${s.warn_days} يوماً`} />
        <Stat label="المتأخرات" value={<span className="num" style={{ fontSize: '1.1rem', color: s.arrears_halalas ? 'var(--red)' : undefined }}>{formatSAR(s.arrears_halalas, false)}</span>} hint={`ر.س · ${s.overdue_units} وحدة متأخرة`} icon="alert" tone="gray" />
      </div>

      {!data.floors.length ? (
        <Card>
          <Empty icon="layers" title="لم تتم إضافة أدوار بعد">
            ابدأ بإضافة أدوار المبنى ثم أضف الشقق والمحلات في كل دور.
            {can('building.update') && <div style={{ marginTop: '.8rem' }}><Link to="/building/manage" className="btn btn-primary">إدارة المبنى والأدوار</Link></div>}
          </Empty>
        </Card>
      ) : (
        <div className="bv-layout">
          <Card title="المخطط المرئي" className="facade-card" pad={false}>
            <div className="facade">
              <div className="facade-roof" />
              <div className="facade-body">
                {data.floors.map((f) => (
                  <div key={f.id} className={`facade-floor ${floorFilter === f.id ? 'active' : ''}`} title={`${f.name} – ${f.units.length} وحدة`}
                    onClick={() => setFloorFilter(floorFilter === f.id ? '' : f.id)}>
                    <span className="facade-label">{f.name}</span>
                    <span className="facade-windows">
                      {f.units.length ? f.units.map((u) => (
                        <span key={u.id} className={`win ${u.unit_type === 'shop' ? 'shop' : ''} s-${u.display_status} ${u.flags.map((x) => 'f-' + x).join(' ')}`}
                          title={`${u.unit_number} – ${DISPLAY_STATUSES[u.display_status].label}`}
                          onClick={(e) => { e.stopPropagation(); nav('/units/' + u.id); }} />
                      )) : <span className="muted small">لا توجد وحدات</span>}
                    </span>
                  </div>
                ))}
              </div>
              <div className="facade-ground" />
            </div>
            <div className="card-body">
              <div className="legend">
                {(['rented', 'vacant', 'reserved', 'maintenance', 'unavailable'] as DisplayStatus[]).map((k) => (
                  <span key={k}><i style={{ background: STATUS_VARS[DISPLAY_STATUSES[k].color] }} />{DISPLAY_STATUSES[k].label}</span>
                ))}
                {Object.entries(UNIT_FLAGS).map(([k, v]) => <span key={k}><i style={{ background: STATUS_VARS[v.color] }} />{v.label}</span>)}
              </div>
              <p className="muted small" style={{ marginTop: '.6rem' }}>اضغط على دور لتصفية وحداته، أو على نافذة لفتح الوحدة.</p>
            </div>
          </Card>

          <div>
            <Card pad={false} className="no-print">
              <div className="card-body filters">
                <select className="input" value={floorFilter} onChange={(e) => setFloorFilter(e.target.value)} aria-label="الدور">
                  <option value="">كل الأدوار</option>
                  {data.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <Segmented value={typeFilter} onChange={setTypeFilter} options={[{ value: 'all', label: 'الكل' }, { value: 'apartment', label: 'الشقق' }, { value: 'shop', label: 'المحلات' }]} />
                <div className="chips">
                  {(Object.keys(DISPLAY_STATUSES) as DisplayStatus[]).map((k) => (
                    <button key={k} className={`chip ${statusFilter === k ? 'active' : ''}`} onClick={() => setStatusFilter(statusFilter === k ? '' : k)}>
                      <i style={{ background: STATUS_VARS[DISPLAY_STATUSES[k].color] }} />{DISPLAY_STATUSES[k].label}
                    </button>
                  ))}
                </div>
                <span style={{ flex: 1 }} />
                {anyFilter && <Button variant="ghost" icon="x" onClick={() => { setFloorFilter(''); setTypeFilter('all'); setStatusFilter(''); }}>مسح التصفية</Button>}
                <Segmented value={view} onChange={(v) => { setView(v); localStorage.setItem('waqf-bv-view', v); }} options={[
                  { value: 'cards', label: <><Icon name="grid" size={15} />بطاقات</> },
                  { value: 'table', label: <><Icon name="table" size={15} />جدول</> },
                ]} />
              </div>
            </Card>
            <div style={{ height: '1rem' }} />
            {!allFiltered.length ? (
              <Card><Empty icon="search" title={anyFilter ? 'لا توجد وحدات مطابقة للتصفية' : 'لا توجد وحدات بعد'}>{!anyFilter && can('units.create') && 'استخدم زر «إضافة وحدة» لإضافة الشقق والمحلات.'}</Empty></Card>
            ) : view === 'table' ? (
              <Card pad={false}><UnitTable units={allFiltered} /></Card>
            ) : (
              filtered.filter((f) => f.units.length).map((f) => (
                <section key={f.id} className="floor-section" id={'floor-' + f.id}>
                  <div className="floor-head">
                    <h3>{f.name}</h3>
                    <span className="badge c-primary">{f.units.length} وحدة</span>
                    <span className="line" />
                  </div>
                  <div className="unit-grid">
                    {f.units.map((u) => <UnitCard key={u.id} u={u} onOpen={() => nav('/units/' + u.id)} />)}
                  </div>
                </section>
              ))
            )}
          </div>
        </div>
      )}
      {adding && (
        <UnitForm propertyId={propertyId} floors={data.floors} defaultFloor={floorFilter || undefined} defaultType={typeFilter === 'shop' ? 'shop' : undefined}
          onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />
      )}
    </>
  );
}
