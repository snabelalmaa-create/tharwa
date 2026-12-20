import { useState } from 'react';
import { formatSAR } from '../format';

/** ألوان السلاسل (مُتحقق منها لعمى الألوان والتباين في الوضعين) — تُعرّف في styles.css. */
export const SERIES = ['var(--series-1)', 'var(--series-2)'];

export interface Series { key: string; label: string }

/** أعمدة مجمّعة بمحور واحد، تلميح عند المرور، ووسيلة إيضاح، وعرض جدولي بديل. الاتجاه من اليمين لليسار. */
export function BarChart({ data, series, labelOf, height = 240, title }: { data: Record<string, any>[]; series: Series[]; labelOf: (d: any) => string; height?: number; title: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const W = 720, H = height, padT = 14, padB = 28, padS = 64;
  const max = Math.max(1, ...data.flatMap((d) => series.map((s) => d[s.key] ?? 0)));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const x0 = 8, x1 = W - padS; // محور القيم على اليمين
  const plotH = H - padT - padB;
  const band = (x1 - x0) / Math.max(1, data.length);
  const gap = 2;
  const barW = Math.max(3, Math.min(22, (band * 0.7 - gap * (series.length - 1)) / series.length));
  // RTL: العنصر الأول على اليمين
  const xOf = (i: number) => x1 - band * (i + 0.5);
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  return (
    <div className="chart">
      <div className="chart-head">
        {series.length > 1 && <div className="legend">{series.map((s, i) => <span key={s.key}><i style={{ background: SERIES[i] }} />{s.label}</span>)}</div>}
        <button type="button" className="link-btn" onClick={() => setTable(!table)}>{table ? 'عرض الرسم' : 'عرض كجدول'}</button>
      </div>
      {table ? (
        <div className="table-wrap"><table className="table compact">
          <thead><tr><th>{title}</th>{series.map((s) => <th key={s.key}>{s.label}</th>)}</tr></thead>
          <tbody>{data.map((d, i) => <tr key={i}><td className="num">{labelOf(d)}</td>{series.map((s) => <td key={s.key} className="num">{formatSAR(d[s.key] ?? 0)}</td>)}</tr>)}</tbody>
        </table></div>
      ) : (
        <div className="chart-plot" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} direction="ltr" style={{ width: "100%", height: "auto", display: "block", direction: "ltr" }}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={x0} x2={x1} y1={y(t)} y2={y(t)} className="grid-line" />
                <text x={W - 4} y={y(t) + 4} className="axis-label" textAnchor="end">{compact(t)}</text>
              </g>
            ))}
            {data.map((d, i) => {
              const cx = xOf(i);
              const groupW = series.length * barW + (series.length - 1) * gap;
              return (
                <g key={i}>
                  {hover === i && <rect x={cx - band / 2} y={padT} width={band} height={plotH} className="hover-band" />}
                  {series.map((s, j) => {
                    const v = d[s.key] ?? 0;
                    const h = Math.max(0, y(0) - y(v));
                    // RTL: أول سلسلة على اليمين
                    const x = cx + groupW / 2 - (j + 1) * barW - j * gap;
                    return v > 0 ? <path key={s.key} d={roundedTop(x, y(v), barW, h, Math.min(4, barW / 2))} fill={SERIES[j]} /> : null;
                  })}
                  <text x={cx} y={H - 8} className="axis-label" textAnchor="middle">{labelOf(d)}</text>
                  <rect x={cx - band / 2} y={padT} width={band} height={plotH + padB} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} />
                </g>
              );
            })}
            <line x1={x0} x2={x1} y1={y(0)} y2={y(0)} className="base-line" />
          </svg>
          {hover !== null && (
            <div className="chart-tip" style={{ left: `${(xOf(hover) / W) * 100}%` }}>
              <b className="num">{labelOf(data[hover])}</b>
              {series.map((s, j) => <div key={s.key}><i style={{ background: SERIES[j] }} />{s.label}: <span className="num">{formatSAR(data[hover][s.key] ?? 0)}</span></div>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** شريط نسبي لقيمتين أو أكثر مع تسميات مباشرة. */
export function ShareBar({ items }: { items: { label: string; value: number }[] }) {
  const total = items.reduce((s, x) => s + x.value, 0);
  return (
    <div>
      <div className="share-bar" role="img" aria-label={items.map((x) => `${x.label}: ${formatSAR(x.value)}`).join('، ')}>
        {total > 0 && items.map((x, i) => x.value > 0 && <span key={x.label} style={{ width: `${(x.value / total) * 100}%`, background: SERIES[i] }} title={`${x.label}: ${formatSAR(x.value)}`} />)}
      </div>
      <div className="share-legend">
        {items.map((x, i) => (
          <div key={x.label}><i style={{ background: SERIES[i] }} /><span>{x.label}</span><b className="num">{formatSAR(x.value)}</b><span className="muted num">{total ? Math.round((x.value / total) * 100) : 0}%</span></div>
        ))}
      </div>
    </div>
  );
}

function niceStep(raw: number) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
function compact(halalas: number) {
  const sar = halalas / 100;
  if (sar >= 1_000_000) return `${+(sar / 1_000_000).toFixed(1)}M`;
  if (sar >= 1000) return `${+(sar / 1000).toFixed(1)}K`;
  return String(Math.round(sar));
}
function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= r) return `M${x},${y + h}V${y}H${x + w}V${y + h}Z`;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
