// مركز التنبيهات: تنبيهات محسوبة من البيانات الفعلية حسب صلاحيات المستخدم ودوره، مع إعداداتها.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { halalasToInput, parseSAR } from '../format';
import { ALERT_TYPES, type AlertSettings, type AlertType } from '../../../shared/alerts';
import { Button, Card, Empty, ErrorBox, Field, Loading, MoneyInput, PageHeader, Segmented, useToast } from '../components/ui';
import { useSubmit } from './Contracts';

interface AlertItem { key: string; type: AlertType; severity: 'info' | 'warning' | 'critical'; title: string; body: string; link: string; date: string; state: 'new' | 'read' | 'dismissed' }
const SEV = { critical: 'عاجل', warning: 'تنبيه', info: 'للعلم' };

/** يبلّغ القائمة الجانبية بتحديث العداد. */
export const notifyChanged = () => window.dispatchEvent(new Event('waqf-alerts'));

function AlertSettingsCard() {
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<AlertSettings>('/settings/alerts');
  const roles = useFetch<{ roles: any[] }>('/roles');
  const [f, setF] = useState<AlertSettings | null>(null);
  const [threshold, setThreshold] = useState('');
  useEffect(() => { if (data) { setF(data); setThreshold(data.expense_approval_threshold_halalas ? halalasToInput(data.expense_approval_threshold_halalas) : ''); } }, [data]);
  const s = useSubmit(() => {});
  if (loading && !f) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!f) return null;
  const num = (k: keyof AlertSettings, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint} error={s.fe[k as string]}>
      <input type="number" className="ltr" min={min} max={max} value={f[k] as number} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} required />
    </Field>
  );
  const roleList = roles.data?.roles ?? [];
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      s.run(async () => {
        const t = threshold ? parseSAR(threshold) : 0;
        if (t === null) throw new Error('حد الاعتماد غير صحيح');
        await api.put('/settings/alerts', { ...f, expense_approval_threshold_halalas: t });
        toast('تم حفظ إعدادات التنبيهات'); reload(); notifyChanged();
      });
    }}>
      <ErrorBox error={s.err} />
      <Card title="الحدود والمهل" className="mb">
        <div className="form-grid">
          {num('due_soon_days', 'قرب استحقاق الإيجار', 'عدد الأيام قبل تاريخ الاستحقاق', 1, 60)}
          {num('vacant_days', 'الوحدة الشاغرة', 'تنبيه بعد هذا العدد من أيام الشغور', 1, 365)}
          {num('maintenance_late_days', 'تأخر الصيانة', 'أيام بعد البلاغ إن لم يُجدول موعد', 1, 90)}
          {num('obligation_days', 'اقتراب الالتزامات', 'عدد الأيام قبل الاستحقاق', 1, 180)}
          {num('low_collection_pct', 'انخفاض نسبة التحصيل (%)', 'تنبيه إن قلت النسبة السنوية عن هذا الحد', 1, 100)}
          {num('expense_spike_pct', 'ارتفاع المصروفات (%)', 'زيادة مصروفات الشهر عن متوسط الأشهر الثلاثة السابقة', 10, 1000)}
          <Field label="حد اعتماد المصروفات" hint="المصروف الأعلى من هذا المبلغ يحتاج اعتماد صاحب صلاحية «اعتماد المصروفات». فارغ = بلا اعتماد">
            <MoneyInput value={threshold} onChange={setThreshold} placeholder="بلا حد" />
          </Field>
          <div className="small muted" style={{ alignSelf: 'center' }}>قرب انتهاء العقود يتبع «مدة التنبيه قبل انتهاء العقود» في إعدادات الإيجار.</div>
        </div>
      </Card>
      <Card title="أنواع التنبيهات ومن يراها" pad={false}>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>التنبيه</th><th>مفعّل</th><th>الصلاحية المطلوبة</th><th>الأدوار التي تراه (بدون تحديد = كل من يملك الصلاحية)</th></tr></thead>
            <tbody>
              {(Object.keys(ALERT_TYPES) as AlertType[]).map((t) => (
                <tr key={t}>
                  <td><b>{ALERT_TYPES[t].label}</b></td>
                  <td><input type="checkbox" checked={f.enabled[t]} onChange={(e) => setF({ ...f, enabled: { ...f.enabled, [t]: e.target.checked } })} /></td>
                  <td className="small muted ltr">{ALERT_TYPES[t].perm}</td>
                  <td>
                    {roles.error ? <span className="small muted">عرض الأدوار يتطلب صلاحية المستخدمين</span> : (
                      <div className="row" style={{ flexWrap: 'wrap', gap: '.3rem .8rem' }}>
                        {roleList.map((r) => (
                          <label key={r.code} className="row small" style={{ gap: '.25rem' }}>
                            <input type="checkbox" checked={f.roles[t].includes(r.code)} onChange={(e) => setF({ ...f, roles: { ...f.roles, [t]: e.target.checked ? [...f.roles[t], r.code] : f.roles[t].filter((x) => x !== r.code) } })} />
                            {r.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card-body row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)' }}>
          <span className="small muted">التنبيهات تظهر داخل النظام فقط. الإرسال بالبريد الإلكتروني أو واتساب غير مفعّل ويتطلب الربط بمزود رسمي معتمد لاحقاً.</span>
          <Button variant="primary" type="submit" loading={s.busy}>حفظ الإعدادات</Button>
        </div>
      </Card>
    </form>
  );
}

export function NotificationsPage() {
  const { can } = useApp();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'list';
  const [show, setShow] = useState<'active' | 'all'>('active');
  const [type, setType] = useState('');
  const { data, error, loading, reload } = useFetch<{ alerts: AlertItem[]; unread: number; dismissed: number }>(tab === 'list' ? `/notifications${show === 'all' ? '?all=1' : ''}` : null);
  const setState = async (keys: string[], state: 'read' | 'dismissed' | 'new') => {
    if (!keys.length) return;
    try { await api.post('/notifications/state', { keys, state }); reload(); notifyChanged(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const list = (data?.alerts ?? []).filter((a) => !type || a.type === type);
  const types = [...new Set((data?.alerts ?? []).map((a) => a.type))];
  return (
    <>
      <PageHeader title="مركز التنبيهات" subtitle="تُحسب لحظياً من بيانات النظام الفعلية وفق صلاحياتك ودورك"
        actions={tab === 'list' && !!data?.unread && <Button icon="check" onClick={() => setState(list.filter((a) => a.state === 'new').map((a) => a.key), 'read')}>تحديد الكل كمقروء</Button>} />
      {can('settings.update') && (
        <div style={{ marginBottom: '1rem' }}>
          <Segmented value={tab} onChange={(v) => setSp(v === 'list' ? {} : { tab: v })} options={[{ value: 'list', label: 'التنبيهات' }, { value: 'settings', label: 'إعدادات التنبيهات' }]} />
        </div>
      )}
      {tab === 'settings' && can('settings.update') ? <AlertSettingsCard /> : (
        <Card pad={false}>
          <div className="card-body filters" style={{ borderBottom: '1px solid var(--border)' }}>
            <Segmented value={show} onChange={setShow} options={[{ value: 'active', label: `الحالية${data ? ` (${data.unread} جديد)` : ''}` }, { value: 'all', label: `مع المخفية${data?.dismissed ? ` (${data.dismissed})` : ''}` }]} />
            <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">كل الأنواع</option>
              {types.map((t) => <option key={t} value={t}>{ALERT_TYPES[t].label}</option>)}
            </select>
          </div>
          <ErrorBox error={error} />
          {loading && !data ? <Loading /> : !list.length ? <Empty icon="bell" title="لا توجد تنبيهات">كل شيء على ما يرام وفق البيانات الحالية.</Empty> : (
            <div className="alert-list">
              {list.map((a) => (
                <div key={a.key} className={`alert-row ${a.state === 'new' ? 'is-new' : ''}`} style={{ opacity: a.state === 'dismissed' ? 0.55 : 1 }}>
                  <span className={`sev sev-${a.severity}`} title={SEV[a.severity]} />
                  <div className="grow">
                    <div className="row" style={{ gap: '.4rem', flexWrap: 'wrap' }}>
                      <span className={`badge ${a.severity === 'critical' ? 'c-red' : a.severity === 'warning' ? 'c-yellow' : 'c-blue'}`}>{ALERT_TYPES[a.type].label}</span>
                      {a.state === 'new' && <span className="badge c-primary">جديد</span>}
                      <b>{a.title}</b>
                    </div>
                    <div className="small muted" style={{ marginTop: '.25rem' }}>{a.body}</div>
                  </div>
                  <div className="acts">
                    <Link className="btn btn-default" to={a.link} onClick={() => a.state === 'new' && setState([a.key], 'read')}>فتح</Link>
                    {a.state === 'new' && <Button variant="ghost" onClick={() => setState([a.key], 'read')}>مقروء</Button>}
                    {a.state !== 'dismissed' ? <Button variant="ghost" onClick={() => setState([a.key], 'dismissed')}>إخفاء</Button>
                      : <Button variant="ghost" onClick={() => setState([a.key], 'new')}>إظهار</Button>}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="card-body small muted" style={{ borderTop: '1px solid var(--border)' }}>
            التنبيه المخفي يعود للظهور تلقائياً إذا تغيّر وضعه (مثلاً زادت المتأخرات أو اقترب الموعد أكثر). القنوات: داخل النظام فقط؛ البريد وواتساب غير مفعّلين.
          </div>
        </Card>
      )}
    </>
  );
}

