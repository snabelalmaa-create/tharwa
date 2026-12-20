import { ACTIONS, RESOURCES, type Action } from '../../../shared/permissions';

/** مصفوفة صلاحيات الدور: مربعات اختيار لكل (مورد × إجراء). */
export function RolePermissionMatrix({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const set = new Set(value);
  const toggle = (p: string) => { const n = new Set(set); n.has(p) ? n.delete(p) : n.add(p); onChange([...n]); };
  return (
    <div className="table-wrap">
      <table className="table perm-table">
        <thead><tr><th>القسم</th>{Object.values(ACTIONS).map((a) => <th key={a}>{a}</th>)}</tr></thead>
        <tbody>
          {Object.entries(RESOURCES).map(([r, def]) => (
            <tr key={r}>
              <td><b>{def.label}</b></td>
              {(Object.keys(ACTIONS) as Action[]).map((a) => (
                <td key={a}>{def.actions.includes(a) ? <input type="checkbox" className="check" style={{ width: 17, height: 17, accentColor: 'var(--primary)' }} disabled={disabled} checked={set.has(`${r}.${a}`)} onChange={() => toggle(`${r}.${a}`)} aria-label={`${def.label} – ${ACTIONS[a]}`} /> : <span className="muted">·</span>}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type Override = { permission: string; effect: 'grant' | 'deny' };

/** تخصيص صلاحيات مستخدم: موروث من الدور / منح / منع. */
export function UserOverrideMatrix({ rolePerms, value, onChange }: { rolePerms: string[]; value: Override[]; onChange: (v: Override[]) => void }) {
  const all = rolePerms.includes('*');
  const map = new Map(value.map((o) => [o.permission, o.effect]));
  const setP = (p: string, eff: 'inherit' | 'grant' | 'deny') => {
    const n = new Map(map);
    if (eff === 'inherit') n.delete(p); else n.set(p, eff);
    onChange([...n].map(([permission, effect]) => ({ permission, effect })));
  };
  return (
    <div className="table-wrap">
      <table className="table perm-table">
        <thead><tr><th>القسم</th>{Object.values(ACTIONS).map((a) => <th key={a}>{a}</th>)}</tr></thead>
        <tbody>
          {Object.entries(RESOURCES).map(([r, def]) => (
            <tr key={r}>
              <td><b>{def.label}</b></td>
              {(Object.keys(ACTIONS) as Action[]).map((a) => {
                const p = `${r}.${a}`;
                if (!def.actions.includes(a)) return <td key={a}><span className="muted">·</span></td>;
                const cur = map.get(p) ?? 'inherit';
                const inherited = all || rolePerms.includes(p);
                return (
                  <td key={a}>
                    <div className="tri" title={inherited ? 'متاحة من الدور' : 'غير متاحة في الدور'}>
                      <button type="button" className={cur === 'inherit' ? 'on-inherit' : ''} onClick={() => setP(p, 'inherit')}>{inherited ? '✓' : '–'}</button>
                      <button type="button" className={cur === 'grant' ? 'on-grant' : ''} onClick={() => setP(p, 'grant')}>منح</button>
                      <button type="button" className={cur === 'deny' ? 'on-deny' : ''} onClick={() => setP(p, 'deny')}>منع</button>
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
