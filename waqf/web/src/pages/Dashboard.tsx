import { Link } from 'react-router-dom';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { useProperty } from '../hooks-property';
import { fmtDateTime } from '../format';
import { Card, Empty, ErrorBox, Loading, PageHeader, Stat } from '../components/ui';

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

export function DashboardPage() {
  const { me, can } = useApp();
  const { propertyId } = useProperty();
  const { data, error, loading } = useFetch<{ generated_at: string; floors: number; all: Bucket; apartments: Bucket; shops: Bucket }>(propertyId ? `/dashboard/summary?property_id=${propertyId}` : null);
  if (loading || !data) return error ? <ErrorBox error={error} /> : <Loading />;
  const a = data.all;
  return (
    <>
      <PageHeader title={`مرحباً، ${me?.user.full_name}`} subtitle={<>آخر تحديث للبيانات: <span className="num">{fmtDateTime(data.generated_at)}</span></>} />
      {!a.total ? (
        <Card>
          <Empty icon="building" title="ابدأ بإعداد المبنى">
            أضف أدوار المبنى ثم الشقق والمحلات، وستظهر المؤشرات هنا تلقائياً من البيانات الفعلية.
            {can('building.view') && <div style={{ marginTop: '.8rem' }}><Link className="btn btn-primary" to="/building/manage">إدارة المبنى والأدوار</Link></div>}
          </Empty>
        </Card>
      ) : (
        <>
          <div className="stats">
            <Stat label="إجمالي الوحدات" value={a.total} icon="building" hint={`${data.floors} أدوار`} />
            <Stat label="الشقق" value={data.apartments.total} icon="apartment" />
            <Stat label="المحلات" value={data.shops.total} icon="shop" tone="accent" />
            <Stat label="المؤجرة" value={a.rented} icon="check" tone="green" />
            <Stat label="الشاغرة" value={a.vacant} icon="info" tone="gray" />
            <Stat label="نسبة الإشغال" value={<span className="num">{a.occupancy_pct}%</span>} icon="layers" tone="blue" />
          </div>
          <div className="grid grid-2">
            {([['الشقق السكنية', data.apartments, '/apartments'], ['المحلات التجارية', data.shops, '/shops']] as const).map(([t, b, to]) => (
              <Card key={t} title={t} actions={<Link to={to} className="small">عرض الكل</Link>}>
                <StatusBar b={b} />
                <dl className="details" style={{ marginTop: '1rem' }}>
                  <div><dt>الإجمالي</dt><dd>{b.total}</dd></div>
                  <div><dt>مؤجرة</dt><dd>{b.rented}</dd></div>
                  <div><dt>شاغرة</dt><dd>{b.vacant}</dd></div>
                  <div><dt>محجوزة</dt><dd>{b.reserved}</dd></div>
                  <div><dt>تحت الصيانة</dt><dd>{b.maintenance}</dd></div>
                  <div><dt>نسبة الإشغال</dt><dd className="num">{b.occupancy_pct}%</dd></div>
                </dl>
              </Card>
            ))}
          </div>
          <div className="alert alert-info" style={{ marginTop: '1rem' }}>
            المؤشرات المالية (الإيرادات المتعاقد عليها، المحصلة، المتأخرات، المصروفات، صافي الدخل) والرسوم البيانية تُضاف تباعاً مع تفعيل العقود والتحصيل والمحاسبة، وتُحسب دائماً من القيود الفعلية.
          </div>
        </>
      )}
    </>
  );
}
