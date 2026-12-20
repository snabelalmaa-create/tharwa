import { useState } from 'react';
import { Link } from 'react-router-dom';
import { qs } from '../api';
import { formatSAR } from '../format';
import { UNIT_TYPES, type UnitType } from '../../../shared/domain';
import { todayRiyadh } from '../../../shared/dates';
import { BarChart, ShareBar } from '../components/Charts';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { useProperty } from '../hooks-property';
import { fmtDateTime } from '../format';
import { Card, Empty, ErrorBox, Loading, PageHeader, Segmented, Stat } from '../components/ui';

type Bucket = { total: number; rented: number; vacant: number; reserved: number; maintenance: number; unavailable: number; occupancy_pct: number };

function StatusBar({ b }: { b: Bucket }) {
  if (!b.total) return <div className="bar" />;
  const seg = (n: number, c: string, label: string) => n ? <span title={`${label}: ${n}`} style={{ width: `${(n / b.total) * 100}%`, background: c }} /> : null;
  return (
    <div className="bar" role="img" aria-label="توزيع حالات الوحدات">
      {seg(b.rented, 'var(--green)', 'مؤجرة')}{seg(b.reserved, 'var(--purple)', 'محجوزة')}{seg(b.maintenance, 'var(--blue)', 'صيانة')}
      {seg(b.vacant, 'var(--border-strong)', 'شاغرة')}{seg(b.unavailable, 'var(--slate)', 'غير قابلة للتأجير')}
    </div>
  );
}

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

/** مستوى التنبيه لعقد قريب الانتهاء: 7 / 30 / 60 / 90 يوماً. */
function expiryLevel(days: number) {
  if (days < 0) return { label: 'منتهٍ', cls: 'c-red' };
  if (days <= 7) return { label: '≤ 7 أيام', cls: 'c-red' };
  if (days <= 30) return { label: '≤ 30 يوماً', cls: 'c-yellow' };
  if (days <= 60) return { label: '≤ 60 يوماً', cls: 'c-yellow' };
  return { label: '≤ 90 يوماً', cls: 'c-gray' };
}

export function DashboardPage() {
  const { me, can } = useApp();
  const { propertyId } = useProperty();
  const thisYear = Number(todayRiyadh().slice(0, 4));
  const [type, setType] = useState<'' | 'apartment' | 'shop'>('');
  const [year, setYear] = useState(thisYear);
  const { data, error, loading } = useFetch<any>(propertyId ? `/dashboard/summary${qs({ property_id: propertyId, type, year })}` : null);
  const fin = useFetch<any>(can('accounting.view') ? `/accounting/summary${qs({ from: `${thisYear}-01-01` })}` : null);
  const maint = useFetch<any>(can('maintenance.view') ? '/maintenance?status=active' : null);
  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  const a = data.all as Bucket;
  const k = data.kpis;
  const years = Array.from(new Set([thisYear + 1, thisYear, ...data.yearly.map((y: any) => Number(y.year))])).sort((x, y) => y - x);
  return (
    <>
      <PageHeader title={`مرحباً، ${me?.user.full_name}`} subtitle={<>آخر تحديث للبيانات: <span className="num">{fmtDateTime(data.generated_at)}</span>{loading && ' · جارٍ التحديث…'}</>} />
      {!a.total && !type ? (
        <Card>
          <Empty icon="building" title="ابدأ بإعداد المبنى">
            أضف أدوار المبنى ثم الشقق والمحلات، وستظهر المؤشرات هنا تلقائياً من البيانات الفعلية.
            {can('building.view') && <div style={{ marginTop: '.8rem' }}><Link className="btn btn-primary" to="/building/manage">إدارة المبنى والأدوار</Link></div>}
          </Empty>
        </Card>
      ) : (
        <>
          <div className="filters" style={{ marginBottom: '1rem' }}>
            <Segmented value={type} onChange={setType} options={[{ value: '', label: 'كل الوحدات' }, { value: 'apartment', label: 'الشقق' }, { value: 'shop', label: 'المحلات' }]} />
            <select className="input num" style={{ width: 'auto' }} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="السنة">{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
          </div>
          <div className="stats stats-4">
            <Stat label="إجمالي الوحدات" value={a.total} icon="building" hint={type ? undefined : `${data.floors} أدوار · ${data.apartments.total} شقة · ${data.shops.total} محل`} />
            <Stat label="المؤجرة" value={a.rented} icon="check" tone="green" hint={`الشاغرة ${a.vacant}`} />
            <Stat label="نسبة الإشغال" value={<span className="num">{a.occupancy_pct}%</span>} icon="layers" tone="blue" />
            <Stat label="الإيرادات المتعاقد عليها" value={<span className="num">{formatSAR(k.contracted_annual_halalas, false)}</span>} hint="ر.س سنوياً · العقود السارية" icon="file" />
            <Stat label="المحصل هذا الشهر" value={<span className="num">{formatSAR(k.collected_month_halalas, false)}</span>} hint={`ر.س · المستحق هذا الشهر ${formatSAR(k.due_month_halalas, false)}`} icon="wallet" tone="green" />
            <Stat label="المستحق غير المدفوع" value={<span className="num">{formatSAR(k.outstanding_due_halalas, false)}</span>} hint="ر.س · حتى اليوم" icon="calendar" tone="blue" />
            <Stat label="المتأخرات" value={<span className="num" style={{ color: k.arrears_halalas ? 'var(--red)' : undefined }}>{formatSAR(k.arrears_halalas, false)}</span>} hint="ر.س · بعد فترة السماح" icon="alert" tone="gray" />
            <Stat label="نسبة التحصيل" value={<span className="num">{k.collection_rate_pct === null ? '—' : `${k.collection_rate_pct}%`}</span>} hint={<span className="num">{formatSAR(k.collection_basis.paid_halalas, false)} من {formatSAR(k.collection_basis.due_halalas, false)} · {year}</span>} icon="check" tone="accent" />
          </div>

          {fin.data && (
            <Card title={<span>الموقف المالي المحاسبي – منذ بداية <span className="num">{thisYear}</span></span>} actions={<Link to="/accounting/reports" className="small">التقارير المالية</Link>} className="mb">
              <div className="stats stats-4" style={{ marginBottom: 0 }}>
                <Stat label="الإيرادات المستحقة" value={<span className="num">{formatSAR(fin.data.revenue, false)}</span>} hint="ر.س · أساس الاستحقاق" icon="wallet" tone="green" />
                <Stat label="المصروفات" value={<span className="num">{formatSAR(fin.data.expenses, false)}</span>} hint="ر.س" icon="receipt" tone="gray" />
                <Stat label="صافي الفائض" value={<span className="num" style={{ color: fin.data.net < 0 ? 'var(--red)' : undefined }}>{formatSAR(fin.data.net, false)}</span>} hint="ر.س" icon="check" tone="blue" />
                <Stat label="النقدية والبنوك" value={<span className="num">{formatSAR(fin.data.cash, false)}</span>} hint="ر.س · الرصيد الدفتري" icon="database" />
                <Stat label="ذمم المستأجرين" value={<span className="num">{formatSAR(fin.data.receivables, false)}</span>} hint="ر.س · مستحق غير محصل" icon="calendar" />
                <Stat label="إيرادات مقدمة" value={<span className="num">{formatSAR(fin.data.advance, false)}</span>} hint="ر.س · دفعات قبل موعدها" icon="info" />
                <Stat label="تأمينات المستأجرين" value={<span className="num">{formatSAR(fin.data.deposits, false)}</span>} hint="ر.س · التزام مسترد" icon="shield" />
                <Stat label="مستحق للموردين" value={<span className="num" style={{ color: fin.data.payables ? 'var(--red)' : undefined }}>{formatSAR(fin.data.payables, false)}</span>} hint="ر.س" icon="alert" tone="gray" />
              </div>
            </Card>
          )}
          <div className="grid grid-2">
            {maint.data && maint.data.requests.length > 0 && (
              <Card title={`طلبات صيانة مفتوحة (${maint.data.requests.length})`} pad={false} actions={<Link to="/maintenance" className="small">كل الطلبات</Link>}>
                <div className="table-wrap"><table className="table compact"><tbody>{maint.data.requests.slice(0, 6).map((m: any) => (
                  <tr key={m.id}><td className="num"><Link to={'/maintenance/' + m.id}>{m.request_number}</Link></td><td>{m.title}</td><td className="num">{m.unit_number ?? '—'}</td>
                    <td>{m.priority === 'urgent' ? <span className="badge c-red">عاجلة</span> : m.priority === 'high' ? <span className="badge c-yellow">عالية</span> : null}</td></tr>
                ))}</tbody></table></div>
              </Card>
            )}
            <Card title={`المستحق مقابل المحصل شهرياً – ${year}`} className="span-all">
              <BarChart title="الشهر" data={data.monthly} labelOf={(d) => MONTHS[Number(d.month.slice(5)) - 1]}
                series={[{ key: 'accrued_halalas', label: 'المستحق (حسب تاريخ الاستحقاق)' }, { key: 'collected_halalas', label: 'المحصل (حسب تاريخ الدفع)' }]} />
            </Card>
            {!type && (
              <Card title={`المحصل حسب نوع الوحدة – ${year}`}>
                <ShareBar items={[{ label: 'الشقق', value: data.collected_by_type.apartment }, { label: 'المحلات', value: data.collected_by_type.shop }]} />
              </Card>
            )}
            <Card title="المحصل سنوياً">
              {!data.yearly.length ? <Empty title="لا توجد تحصيلات بعد" /> : <BarChart title="السنة" height={180} data={data.yearly} labelOf={(d) => String(d.year)} series={[{ key: 'collected_halalas', label: 'المحصل' }]} />}
            </Card>
            <Card title={`عقود تنتهي خلال ${data.warn_days} يوماً (${data.expiring.length})`} pad={false} actions={<Link to="/contracts" className="small">كل العقود</Link>}>
              {!data.expiring.length ? <div className="card-body"><Empty icon="check" title="لا توجد عقود قريبة الانتهاء" /></div> : (
                <div className="table-wrap"><table className="table compact">
                  <thead><tr><th>الوحدة</th><th>المستأجر</th><th>تنتهي في</th><th>المتبقي</th></tr></thead>
                  <tbody>{data.expiring.map((x: any) => { const l = expiryLevel(x.days_left); return (
                    <tr key={x.id}><td><Link to={`/contracts/${x.id}`}>{UNIT_TYPES[x.unit_type as UnitType]} <span className="num">{x.unit_number}</span></Link></td><td>{x.tenant_name}</td><td className="num">{x.end_date}</td>
                      <td><span className={`badge level-badge ${l.cls}`}>{x.days_left < 0 ? l.label : <><span className="num">{x.days_left}</span> يوم</>}</span></td></tr>); })}</tbody>
                </table></div>
              )}
            </Card>
            <Card title="المستأجرون المتأخرون" pad={false} actions={can('collections.view') && <Link to="/collections" className="small">مركز التحصيل</Link>}>
              {!data.late_tenants.length ? <div className="card-body"><Empty icon="check" title="لا توجد متأخرات" /></div> : (
                <div className="table-wrap"><table className="table compact">
                  <thead><tr><th>المستأجر</th><th>المتأخر</th></tr></thead>
                  <tbody>{data.late_tenants.map((t: any) => <tr key={t.id}><td><Link to={`/tenants/${t.id}`}>{t.name}</Link></td><td className="num" style={{ color: 'var(--red)', fontWeight: 700 }}>{formatSAR(t.overdue)}</td></tr>)}</tbody>
                </table></div>
              )}
            </Card>
            {!type && ([['الشقق السكنية', data.apartments, '/apartments'], ['المحلات التجارية', data.shops, '/shops']] as const).map(([t, b, to]) => (
              <Card key={t} title={t} actions={<Link to={to} className="small">عرض الكل</Link>}>
                <StatusBar b={b} />
                <dl className="details" style={{ marginTop: '1rem' }}>
                  <div><dt>الإجمالي</dt><dd>{b.total}</dd></div>
                  <div><dt>مؤجرة</dt><dd>{b.rented}</dd></div>
                  <div><dt>شاغرة</dt><dd>{b.vacant}</dd></div>
                  <div><dt>محجوزة</dt><dd>{b.reserved}</dd></div>
                  <div><dt>تحت الصيانة</dt><dd>{b.maintenance}</dd></div>
                  <div><dt>نسبة الإشغال</dt><dd className="num">{b.occupancy_pct}%</dd></div>
                  <div><dt>المتعاقد عليه سنوياً</dt><dd className="num">{formatSAR((b as any).contracted_annual_halalas)}</dd></div>
                </dl>
              </Card>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: '1rem' }}>جميع الأرقام محسوبة مباشرة من العقود والاستحقاقات وسندات القبض والمصروفات المسجلة فعلياً؛ الموقف المحاسبي مأخوذ من القيود المرحّلة.</p>
        </>
      )}
    </>
  );
}
