import { useMemo, useState } from 'react';
import { api, ApiError } from '../api';
import { halalasToInput, sarToHalalas } from '../format';
import { UNIT_STATUSES, UNIT_TYPES, type UnitType } from '../../../shared/domain';
import { Button, ErrorBox, Field, Modal, Segmented, useToast } from './ui';

export interface Floor { id: string; name: string; level: number }

/** يحوّل نصاً مثل "101-105, 110" إلى قائمة أرقام وحدات. */
export function expandNumbers(input: string): string[] {
  const out: string[] = [];
  for (const part of input.split(/[,،\n]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^([A-Za-z]*)(\d+)\s*-\s*\1?(\d+)$/.exec(part);
    if (m) {
      const [, prefix, a, b] = m;
      const from = Number(a), to = Number(b);
      if (to >= from && to - from < 100) for (let i = from; i <= to; i++) out.push(prefix + String(i).padStart(a.length, '0'));
      else out.push(part);
    } else out.push(part);
  }
  return out;
}

export function UnitForm({ propertyId, floors, unit, defaultType, defaultFloor, onClose, onSaved }: {
  propertyId: string; floors: Floor[]; unit?: any; defaultType?: UnitType; defaultFloor?: string; onClose: () => void; onSaved: (id?: string) => void;
}) {
  const toast = useToast();
  const editing = !!unit;
  const [mode, setMode] = useState<'single' | 'bulk'>('single');
  const [f, setF] = useState(() => ({
    unit_type: (unit?.unit_type ?? defaultType ?? 'apartment') as UnitType,
    floor_id: unit?.floor_id ?? defaultFloor ?? floors[0]?.id ?? '',
    unit_number: unit?.unit_number ?? '',
    unit_numbers: '',
    area_sqm: unit?.area_sqm ?? '',
    status: unit?.status ?? 'available',
    annual_rent: halalasToInput(unit?.annual_rent_halalas),
    electricity_meter: unit?.electricity_meter ?? '',
    water_meter: unit?.water_meter ?? '',
    rooms: unit?.rooms ?? '',
    bathrooms: unit?.bathrooms ?? '',
    allowed_activity: unit?.allowed_activity ?? '',
    usage_terms: unit?.usage_terms ?? '',
    notes: unit?.notes ?? '',
  }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const bulkList = useMemo(() => expandNumbers(f.unit_numbers), [f.unit_numbers]);
  const isShop = f.unit_type === 'shop';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setFe({});
    let rent: number | null = null;
    if (String(f.annual_rent).trim()) {
      try { rent = sarToHalalas(f.annual_rent); } catch { return setFe({ annual_rent_halalas: 'صيغة المبلغ غير صحيحة' }); }
    }
    const num = (v: unknown) => (v === '' || v === null ? null : Number(v));
    const payload: any = {
      property_id: propertyId, floor_id: f.floor_id, unit_type: f.unit_type, area_sqm: num(f.area_sqm), status: f.status,
      annual_rent_halalas: rent, electricity_meter: f.electricity_meter, water_meter: f.water_meter, notes: f.notes,
      ...(isShop ? { allowed_activity: f.allowed_activity, usage_terms: f.usage_terms } : { rooms: num(f.rooms), bathrooms: num(f.bathrooms) }),
    };
    setBusy(true);
    try {
      if (editing) {
        await api.put(`/units/${unit.id}`, { ...payload, unit_number: f.unit_number, version: unit.version });
        toast('تم حفظ التعديلات');
        onSaved(unit.id);
      } else if (mode === 'bulk') {
        if (!bulkList.length) { setFe({ unit_numbers: 'أدخل أرقام الوحدات' }); setBusy(false); return; }
        const r = await api.post('/units/bulk', { ...payload, unit_numbers: bulkList });
        toast(`تمت إضافة ${r.ids.length} وحدة`);
        onSaved();
      } else {
        const r = await api.post('/units', { ...payload, unit_number: f.unit_number });
        toast('تمت إضافة الوحدة');
        onSaved(r.id);
      }
    } catch (e) {
      setErr(e);
      if (e instanceof ApiError && e.details) setFe(e.details);
    } finally { setBusy(false); }
  }

  return (
    <Modal wide title={editing ? `تعديل ${UNIT_TYPES[unit.unit_type as UnitType]} ${unit.unit_number}` : 'إضافة وحدة'} onClose={onClose} footer={
      <><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="unit-form" loading={busy}>{editing ? 'حفظ' : mode === 'bulk' ? `إضافة ${bulkList.length || ''} وحدة` : 'إضافة'}</Button></>
    }>
      {!floors.length ? (
        <div className="alert alert-warn">لا توجد أدوار بعد. أضف دوراً من صفحة «المبنى والأدوار» أولاً.</div>
      ) : (
        <form id="unit-form" onSubmit={submit}>
          <ErrorBox error={err} />
          <div className="row" style={{ marginBottom: '1rem', justifyContent: 'space-between' }}>
            <Segmented value={f.unit_type} onChange={(v) => setF({ ...f, unit_type: v })} options={[{ value: 'apartment', label: 'شقة سكنية' }, { value: 'shop', label: 'محل تجاري' }]} />
            {!editing && <Segmented value={mode} onChange={setMode} options={[{ value: 'single', label: 'وحدة واحدة' }, { value: 'bulk', label: 'عدة وحدات' }]} />}
          </div>
          <div className="form-grid">
            <Field label="الدور" error={fe.floor_id}>
              <select value={f.floor_id} onChange={set('floor_id')} required>
                {floors.map((fl) => <option key={fl.id} value={fl.id}>{fl.name}</option>)}
              </select>
            </Field>
            {mode === 'single' || editing ? (
              <Field label={isShop ? 'رقم المحل' : 'رقم الشقة'} error={fe.unit_number}><input className="ltr" value={f.unit_number} onChange={set('unit_number')} required /></Field>
            ) : (
              <Field label="أرقام الوحدات" span={2} error={fe.unit_numbers} hint={bulkList.length ? `سيتم إنشاء ${bulkList.length}: ${bulkList.slice(0, 8).join('، ')}${bulkList.length > 8 ? '…' : ''}` : 'مثال: 101-104 أو 101, 102, 105'}>
                <input className="ltr" value={f.unit_numbers} onChange={set('unit_numbers')} placeholder="101-104" />
              </Field>
            )}
            <Field label="الحالة التشغيلية" error={fe.status} hint="حالة «مؤجرة» تُحدد تلقائياً من العقد الساري">
              <select value={f.status} onChange={set('status')}>
                {Object.entries(UNIT_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="المساحة (م²)" error={fe.area_sqm}><input type="number" step="0.01" min="0" value={f.area_sqm} onChange={set('area_sqm')} /></Field>
            <Field label="الإيجار السنوي المرجعي (ر.س)" error={fe.annual_rent_halalas} hint="القيمة المطلوبة للتأجير؛ قيمة العقد الفعلية تُسجل في العقد">
              <input inputMode="decimal" className="ltr" value={f.annual_rent} onChange={set('annual_rent')} placeholder="0" />
            </Field>
            {!isShop ? (
              <>
                <Field label="عدد الغرف" error={fe.rooms}><input type="number" min="0" value={f.rooms} onChange={set('rooms')} /></Field>
                <Field label="عدد دورات المياه" error={fe.bathrooms}><input type="number" min="0" value={f.bathrooms} onChange={set('bathrooms')} /></Field>
              </>
            ) : (
              <Field label="النشاط التجاري المسموح" error={fe.allowed_activity}><input value={f.allowed_activity} onChange={set('allowed_activity')} /></Field>
            )}
            <Field label="رقم عداد الكهرباء" error={fe.electricity_meter}><input className="ltr" value={f.electricity_meter} onChange={set('electricity_meter')} /></Field>
            <Field label="رقم عداد المياه" error={fe.water_meter}><input className="ltr" value={f.water_meter} onChange={set('water_meter')} /></Field>
            {isShop && <Field label="شروط الاستخدام" span={3} error={fe.usage_terms}><textarea value={f.usage_terms} onChange={set('usage_terms')} /></Field>}
            <Field label="ملاحظات" span={3} error={fe.notes}><textarea value={f.notes} onChange={set('notes')} /></Field>
          </div>
        </form>
      )}
    </Modal>
  );
}
