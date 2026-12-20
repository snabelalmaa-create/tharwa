import { formatSAR } from '../format';
import { UNIT_TYPES, type DisplayStatus, type UnitFlag, type UnitType } from '../../../shared/domain';
import { FlagBadge, StatusBadge } from './ui';
import { Icon } from './Icon';

export interface UnitView {
  id: string; unit_type: UnitType; unit_number: string; floor_id: string; floor_name: string; floor_level: number;
  area_sqm: number | null; status: string; annual_rent_halalas: number | null; display_status: DisplayStatus; flags: UnitFlag[];
  rooms: number | null; bathrooms: number | null; allowed_activity: string | null; electricity_meter: string | null;
  tenant_name?: string | null; contract_end?: string | null; balance_halalas?: number | null; version: number;
  contract_annual_rent_halalas?: number | null; contract_id?: string | null; contract_number?: string | null; days_to_expiry?: number | null; overdue_halalas?: number;
}

export function UnitCard({ u, onOpen }: { u: UnitView; onOpen: () => void }) {
  return (
    <button className={`unit-card s-${u.display_status} ${u.flags.map((f) => 'f-' + f).join(' ')}`} onClick={onOpen} aria-label={`${UNIT_TYPES[u.unit_type]} ${u.unit_number}`}>
      <div className="uc-top">
        <span className="uc-num"><Icon name={u.unit_type === 'shop' ? 'shop' : 'apartment'} size={17} /><span className="num">{u.unit_number}</span></span>
        <span className={`uc-type ${u.unit_type}`}>{UNIT_TYPES[u.unit_type]}</span>
      </div>
      <div className="uc-rows">
        <div><span>المستأجر</span><b>{u.tenant_name ?? '—'}</b></div>
        <div><span>{u.tenant_name ? 'الإيجار السنوي' : 'الإيجار المرجعي'}</span><b className="num">{formatSAR(u.tenant_name ? u.contract_annual_rent_halalas : u.annual_rent_halalas)}</b></div>
        {u.contract_end && <div><span>انتهاء العقد</span><b className="num">{u.contract_end}</b></div>}
        {!!u.balance_halalas && <div><span>المستحق غير المدفوع</span><b className="num" style={{ color: u.overdue_halalas ? 'var(--red)' : undefined }}>{formatSAR(u.balance_halalas)}</b></div>}
        {!u.tenant_name && u.area_sqm && <div><span>المساحة</span><b><span className="num">{u.area_sqm}</span> م²</b></div>}
      </div>
      <div className="uc-flags">
        <StatusBadge status={u.display_status} />
        {u.flags.map((f) => <FlagBadge key={f} flag={f} />)}
        {u.flags.includes('expiring') && u.days_to_expiry !== null && u.days_to_expiry !== undefined && <span className="badge c-yellow"><span className="num">{u.days_to_expiry}</span> يوم</span>}
      </div>
    </button>
  );
}
