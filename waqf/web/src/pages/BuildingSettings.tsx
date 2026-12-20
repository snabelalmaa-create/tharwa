import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { useProperty } from '../hooks-property';
import { Button, Card, Confirm, Empty, ErrorBox, Field, Loading, Modal, PageHeader, useToast } from '../components/ui';
import { Icon } from '../components/Icon';

const PROPERTY_FIELDS = ['code', 'name', 'property_type', 'city', 'district', 'address', 'deed_number', 'deed_date', 'plot_number', 'land_area_sqm', 'year_built', 'description'] as const;

function PropertyForm({ property, onSaved, readOnly }: { property?: any; onSaved: (id?: string) => void; readOnly?: boolean }) {
  const toast = useToast();
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  useEffect(() => setF(Object.fromEntries(PROPERTY_FIELDS.map((k) => [k, property?.[k] ?? (k === 'property_type' ? 'building' : '')]))), [property]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form onSubmit={async (e) => {
      e.preventDefault(); setErr(null); setFe({}); setBusy(true);
      const body = { ...f, land_area_sqm: f.land_area_sqm === '' ? null : Number(f.land_area_sqm), year_built: f.year_built === '' ? null : Number(f.year_built) };
      try {
        if (property) { await api.put(`/properties/${property.id}`, { ...body, version: property.version }); toast('تم حفظ بيانات المبنى'); onSaved(property.id); }
        else { const r = await api.post('/properties', body); toast('تمت إضافة المبنى'); onSaved(r.id); }
      } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
      finally { setBusy(false); }
    }}>
      <ErrorBox error={err} />
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="form-grid">
          <Field label="اسم المبنى" span={2} error={fe.name}><input value={f.name ?? ''} onChange={set('name')} required /></Field>
          <Field label="رمز المبنى" error={fe.code}><input className="ltr" value={f.code ?? ''} onChange={set('code')} required /></Field>
          <Field label="المدينة" error={fe.city}><input value={f.city ?? ''} onChange={set('city')} /></Field>
          <Field label="الحي" error={fe.district}><input value={f.district ?? ''} onChange={set('district')} /></Field>
          <Field label="سنة البناء" error={fe.year_built}><input type="number" value={f.year_built ?? ''} onChange={set('year_built')} /></Field>
          <Field label="العنوان" span={3} error={fe.address}><input value={f.address ?? ''} onChange={set('address')} /></Field>
          <Field label="رقم الصك" error={fe.deed_number}><input className="ltr" value={f.deed_number ?? ''} onChange={set('deed_number')} /></Field>
          <Field label="تاريخ الصك" error={fe.deed_date}><input type="date" value={f.deed_date ?? ''} onChange={set('deed_date')} /></Field>
          <Field label="رقم القطعة" error={fe.plot_number}><input className="ltr" value={f.plot_number ?? ''} onChange={set('plot_number')} /></Field>
          <Field label="مساحة الأرض (م²)" error={fe.land_area_sqm}><input type="number" step="0.01" value={f.land_area_sqm ?? ''} onChange={set('land_area_sqm')} /></Field>
          <Field label="وصف" span={3} error={fe.description}><textarea value={f.description ?? ''} onChange={set('description')} /></Field>
        </div>
        {!readOnly && <div className="row" style={{ marginTop: '1rem', justifyContent: 'flex-end' }}><Button type="submit" variant="primary" loading={busy}>{property ? 'حفظ البيانات' : 'إضافة المبنى'}</Button></div>}
      </fieldset>
    </form>
  );
}

function FloorModal({ propertyId, floor, onClose, onSaved }: { propertyId: string; floor?: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: floor?.name ?? '', level: floor?.level ?? '', notes: floor?.notes ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  return (
    <Modal title={floor ? 'تعديل الدور' : 'إضافة دور'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="floor-form" loading={busy}>حفظ</Button></>}>
      <form id="floor-form" onSubmit={async (e) => {
        e.preventDefault(); setErr(null); setFe({}); setBusy(true);
        const body = { name: f.name, level: f.level === '' ? undefined : Number(f.level), notes: f.notes };
        try {
          if (floor) await api.put(`/floors/${floor.id}`, { ...body, version: floor.version });
          else await api.post('/floors', { ...body, property_id: propertyId });
          toast(floor ? 'تم تعديل الدور' : 'تمت إضافة الدور');
          onSaved();
        } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
        finally { setBusy(false); }
      }}>
        <ErrorBox error={err} />
        <div className="form-grid cols-2">
          <Field label="اسم الدور" error={fe.name} hint="مثال: الدور الأرضي، الدور الأول، الميزانين"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus /></Field>
          <Field label="رقم الدور (للترتيب)" error={fe.level} hint="0 للأرضي، سالب للقبو"><input type="number" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} required /></Field>
          <Field label="ملاحظات" span={3} error={fe.notes}><textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        </div>
      </form>
    </Modal>
  );
}

export function BuildingSettingsPage() {
  const { can } = useApp();
  const toast = useToast();
  const { properties, propertyId, setPropertyId, loading } = useProperty();
  const prop = useFetch<{ property: any }>(propertyId ? `/properties/${propertyId}` : null);
  const ov = useFetch<{ floors: any[] }>(propertyId ? `/properties/${propertyId}/overview` : null);
  const [floorModal, setFloorModal] = useState<null | { floor?: any }>(null);
  const [delFloor, setDelFloor] = useState<any>(null);
  const [addingProp, setAddingProp] = useState(false);

  if (loading || (prop.loading && !prop.data)) return <Loading />;
  const floors = ov.data?.floors ?? [];
  const canEdit = can('building.update');

  return (
    <>
      <PageHeader title="المبنى والأدوار" subtitle="بيانات العقار وإدارة الأدوار" actions={
        <>
          {properties.length > 1 && (
            <select className="input" style={{ width: 'auto' }} value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          {can('building.create') && <Button icon="plus" onClick={() => setAddingProp(true)}>إضافة مبنى آخر</Button>}
        </>
      } />
      <Card title="الأدوار" actions={canEdit && <Button variant="primary" icon="plus" onClick={() => setFloorModal({})}>إضافة دور</Button>} pad={false}>
        <ErrorBox error={ov.error} />
        {!floors.length ? <Empty icon="layers" title="لا توجد أدوار">أضف أدوار المبنى بالترتيب الذي تريده (لا يفترض النظام أي عدد).</Empty> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الدور</th><th>رقم الترتيب</th><th>الشقق</th><th>المحلات</th><th>ملاحظات</th><th /></tr></thead>
              <tbody>
                {floors.map((f) => (
                  <tr key={f.id}>
                    <td><b>{f.name}</b></td>
                    <td className="num">{f.level}</td>
                    <td className="num">{f.units.filter((u: any) => u.unit_type === 'apartment').length}</td>
                    <td className="num">{f.units.filter((u: any) => u.unit_type === 'shop').length}</td>
                    <td className="muted">{f.notes ?? ''}</td>
                    <td style={{ textAlign: 'end', whiteSpace: 'nowrap' }}>
                      {canEdit && <button className="icon-btn" title="تعديل" onClick={() => setFloorModal({ floor: f })}><Icon name="edit" size={16} /></button>}
                      {can('building.delete') && <button className="icon-btn" title="حذف" onClick={() => setDelFloor(f)}><Icon name="trash" size={16} /></button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="بيانات المبنى">
        {prop.data && <PropertyForm property={prop.data.property} readOnly={!canEdit} onSaved={() => prop.reload()} />}
      </Card>

      {floorModal && <FloorModal propertyId={propertyId} floor={floorModal.floor} onClose={() => setFloorModal(null)} onSaved={() => { setFloorModal(null); ov.reload(); }} />}
      {delFloor && <Confirm title="حذف الدور" danger confirmLabel="حذف" message={`حذف «${delFloor.name}»؟ لا يمكن حذف دور يحتوي على وحدات.`} onClose={() => setDelFloor(null)}
        onConfirm={async () => { await api.del(`/floors/${delFloor.id}`); toast('تم حذف الدور'); ov.reload(); }} />}
      {addingProp && (
        <Modal wide title="إضافة مبنى جديد" onClose={() => setAddingProp(false)}>
          <PropertyForm onSaved={(id) => { setAddingProp(false); if (id) { setPropertyId(id); location.reload(); } }} />
        </Modal>
      )}
    </>
  );
}
