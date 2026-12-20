import { useNavigate } from 'react-router-dom';
import { fmtNum, formatSAR } from '../format';
import { UNIT_TYPES } from '../../../shared/domain';
import { FlagBadge, StatusBadge } from './ui';
import type { UnitView } from './UnitCard';

export function UnitTable({ units, showType = true }: { units: UnitView[]; showType?: boolean }) {
  const nav = useNavigate();
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>رقم الوحدة</th>{showType && <th>النوع</th>}<th>الدور</th><th>المساحة م²</th><th>الغرف / النشاط</th><th>الإيجار السنوي</th><th>المستأجر</th><th>انتهاء العقد</th><th>المستحق</th><th>الحالة</th>
          </tr>
        </thead>
        <tbody>
          {units.map((u) => (
            <tr key={u.id} className="clickable" onClick={() => nav('/units/' + u.id)}>
              <td><b className="num">{u.unit_number}</b></td>
              {showType && <td>{UNIT_TYPES[u.unit_type]}</td>}
              <td>{u.floor_name}</td>
              <td className="num">{fmtNum(u.area_sqm, 2)}</td>
              <td>{u.unit_type === 'apartment' ? (u.rooms !== null ? `${u.rooms} غرف · ${u.bathrooms ?? '—'} دورات` : '—') : u.allowed_activity ?? '—'}</td>
              <td className="num">{formatSAR(u.tenant_name ? u.contract_annual_rent_halalas : u.annual_rent_halalas)}{!u.tenant_name && u.annual_rent_halalas ? <span className="muted small"> (مرجعي)</span> : null}</td>
              <td>{u.tenant_name ?? '—'}</td>
              <td className="num">{u.contract_end ?? '—'}</td>
              <td className="num" style={{ color: u.overdue_halalas ? 'var(--red)' : undefined }}>{u.balance_halalas ? formatSAR(u.balance_halalas) : '—'}</td>
              <td><div className="row" style={{ gap: '.3rem' }}><StatusBadge status={u.display_status} />{u.flags.map((f) => <FlagBadge key={f} flag={f} />)}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
