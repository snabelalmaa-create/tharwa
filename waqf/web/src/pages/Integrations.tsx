// حالة التكاملات كما هي فعلياً على الخادم – لا يُعرض أي تكامل غير منفذ على أنه متصل.
import { useFetch } from '../hooks';
import { Card, ErrorBox, Loading, PageHeader } from '../components/ui';
import { Icon } from '../components/Icon';

type Status = 'connected' | 'manual' | 'not_connected';
const LABEL: Record<Status, { text: string; cls: string }> = {
  connected: { text: 'متصل / مفعل', cls: 'c-green' },
  manual: { text: 'يدوي – لا يوجد ربط', cls: 'c-yellow' },
  not_connected: { text: 'غير متصل', cls: 'c-slate' },
};

export function IntegrationsPage() {
  const { data, error, loading } = useFetch<{ integrations: { key: string; name: string; status: Status; description: string; detail?: string }[] }>('/integrations');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  return (
    <>
      <PageHeader title="التكاملات" subtitle="الحالة الفعلية لكل تكامل في هذه البيئة. التكاملات غير المنفذة تظهر بوضوح على أنها غير متصلة." />
      <div className="integrations">
        {data!.integrations.map((i) => (
          <Card key={i.key}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <h3 className="row" style={{ margin: 0, fontSize: '1rem' }}><Icon name={i.key === 'workers_ai' ? 'sparkle' : i.key === 'tenant_portal' ? 'users' : i.key === 'storage' ? 'database' : 'plug'} size={18} />{i.name}</h3>
              <span className={`badge ${LABEL[i.status].cls}`}>{LABEL[i.status].text}</span>
            </div>
            <p className="small" style={{ marginTop: '.5rem' }}>{i.description}</p>
            {i.detail && <p className="small muted num">{i.detail}</p>}
          </Card>
        ))}
      </div>
    </>
  );
}
