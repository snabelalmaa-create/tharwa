import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { applyBranding, useApp } from '../app-context';
import { useTheme, BrandLogo } from '../components/Layout';
import { Button, Card, Empty, ErrorBox, Field, Modal, PageHeader, Segmented, useToast } from '../components/ui';
import { useFetch } from '../hooks';

export function SettingsPage() {
  const { branding, refreshBranding, can } = useApp();
  const toast = useToast();
  const [theme, toggleTheme] = useTheme();
  const [f, setF] = useState({ system_name: '', waqf_name: '', primary_color: '#0f5c4d', accent_color: '#b8893b' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const logoInput = useRef<HTMLInputElement>(null);
  const editable = can('settings.update');

  useEffect(() => {
    if (branding) setF({ system_name: branding.system_name, waqf_name: branding.waqf_name, primary_color: branding.primary_color, accent_color: branding.accent_color });
  }, [branding]);
  // معاينة فورية للألوان
  useEffect(() => { if (editable) applyBranding(f); }, [f.primary_color, f.accent_color]);
  useEffect(() => () => { if (branding) applyBranding(branding); }, [branding]);

  return (
    <>
      <PageHeader title="الإعدادات" />
      <div className="grid grid-2">
        <Card title="تفضيلات العرض">
          <Field label="المظهر">
            <Segmented value={theme} onChange={(v) => v !== theme && toggleTheme()} options={[{ value: 'light', label: 'فاتح' }, { value: 'dark', label: 'داكن' }]} />
          </Field>
          <p className="muted small" style={{ marginTop: '1rem' }}>الأرقام بالإنجليزية والتقويم ميلادي والعملة ريال سعودي في جميع الشاشات.</p>
          <div style={{ marginTop: '1rem' }}><Link to="/account/password" className="btn">تغيير كلمة المرور</Link></div>
        </Card>

        <Card title="الشعار">
          <div className="row" style={{ gap: '1rem' }}>
            <BrandLogo size={72} />
            {editable && (
              <div className="row">
                <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const fd = new FormData(); fd.append('file', file);
                  try { await api.upload('/settings/logo', fd); toast('تم تحديث الشعار'); refreshBranding(); }
                  catch (er: any) { toast(er.message, 'error'); }
                  e.target.value = '';
                }} />
                <Button icon="upload" onClick={() => logoInput.current?.click()}>رفع شعار</Button>
                {branding?.has_logo && <Button variant="ghost" icon="trash" onClick={async () => { await api.del('/settings/logo'); toast('تمت إزالة الشعار'); refreshBranding(); }}>إزالة</Button>}
              </div>
            )}
          </div>
          <p className="muted small" style={{ marginTop: '.8rem' }}>PNG أو JPG أو WEBP بحد أقصى 2 ميجابايت. يفضّل شعار مربع بخلفية شفافة.</p>
        </Card>

        <Card title="هوية النظام" className="span-all">
          <form onSubmit={async (e) => {
            e.preventDefault(); setBusy(true); setErr(null); setFe({});
            try { await api.put('/settings', f); toast('تم حفظ الهوية'); await refreshBranding(); }
            catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFe(e.details); }
            finally { setBusy(false); }
          }}>
            <ErrorBox error={err} />
            <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>
              <div className="form-grid">
                <Field label="اسم النظام" span={2} error={fe.system_name}><input value={f.system_name} onChange={(e) => setF({ ...f, system_name: e.target.value })} required /></Field>
                <Field label="اسم الوقف" error={fe.waqf_name} hint="يظهر في القائمة والتقارير والسندات"><input value={f.waqf_name} onChange={(e) => setF({ ...f, waqf_name: e.target.value })} required /></Field>
                <Field label="اللون الأساسي" error={fe.primary_color}>
                  <div className="row"><input type="color" value={f.primary_color} onChange={(e) => setF({ ...f, primary_color: e.target.value })} /><input className="ltr" value={f.primary_color} onChange={(e) => setF({ ...f, primary_color: e.target.value })} /></div>
                </Field>
                <Field label="اللون الثانوي" error={fe.accent_color}>
                  <div className="row"><input type="color" value={f.accent_color} onChange={(e) => setF({ ...f, accent_color: e.target.value })} /><input className="ltr" value={f.accent_color} onChange={(e) => setF({ ...f, accent_color: e.target.value })} /></div>
                </Field>
                <Field label="معاينة"><div className="row"><span className="btn btn-primary">زر أساسي</span><span className="badge c-primary">شارة</span><span className="badge" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>ثانوي</span></div></Field>
              </div>
              {editable && <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}><Button type="submit" variant="primary" loading={busy}>حفظ الهوية</Button></div>}
            </fieldset>
          </form>
        </Card>

        <LeasingSettings editable={editable} />
        <AccountsSettings editable={editable} />

        {can('backup.export') && (
          <Card title="النسخ الاحتياطي" className="span-all">
            <p>قاعدة البيانات السحابية تحتفظ تلقائياً بسجل استعادة لحظي لآخر 7 أيام على الخطة المجانية و30 يوماً على المدفوعة (Cloudflare D1 Time Travel)، ويمكن الاستعادة لأي لحظة خلالها من لوحة Cloudflare أو بالأمر:</p>
            <pre className="diff" style={{ margin: '.6rem 0' }}>npx wrangler d1 time-travel restore waqf_db --timestamp=2026-01-01T10:00:00Z</pre>
            <p className="muted small">إضافة لذلك يمكنك تنزيل نسخة من بيانات الأعمال (دون كلمات المرور) بصيغة JSON للأرشفة الخارجية.</p>
            <a className="btn" href="/api/backup/export" download style={{ marginTop: '.6rem' }}>تنزيل نسخة احتياطية</a>
          </Card>
        )}
      </div>
    </>
  );
}

function LeasingSettings({ editable }: { editable: boolean }) {
  const toast = useToast();
  const { data } = useFetch<{ expiry_warning_days: number }>('/settings/leasing');
  const [days, setDays] = useState('');
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { if (data) setDays(String(data.expiry_warning_days)); }, [data]);
  return (
    <Card title="تنبيهات العقود">
      <form onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api.put('/settings/leasing', { expiry_warning_days: Number(days) }); toast('تم الحفظ'); } catch (er) { setErr(er); } }}>
        <ErrorBox error={err} />
        <Field label="التنبيه قبل انتهاء العقد (أيام)" hint="تظهر الوحدة باللون الأصفر خلال هذه المدة. لوحة التحكم تصنف العقود حسب 90 / 60 / 30 / 7 أيام.">
          <input type="number" min={7} max={365} className="ltr" value={days} onChange={(e) => setDays(e.target.value)} disabled={!editable} required />
        </Field>
        {editable && <div className="row" style={{ justifyContent: 'flex-end', marginTop: '.8rem' }}><Button type="submit" variant="primary">حفظ</Button></div>}
      </form>
    </Card>
  );
}

function AccountsSettings({ editable }: { editable: boolean }) {
  const { data, reload } = useFetch<{ accounts: any[] }>('/cash-accounts');
  const [edit, setEdit] = useState<any>(null);
  return (
    <Card title="الصناديق والحسابات البنكية" actions={editable && <Button icon="plus" onClick={() => setEdit({})}>إضافة</Button>} pad={false}>
      {!data?.accounts.length ? <div className="card-body"><Empty title="لا توجد حسابات" /></div> : (
        <table className="table compact">
          <thead><tr><th>الاسم</th><th>النوع</th><th>البنك / الآيبان</th><th>الحالة</th>{editable && <th />}</tr></thead>
          <tbody>{data.accounts.map((a) => (
            <tr key={a.id}><td><b>{a.name}</b></td><td>{a.kind === 'bank' ? 'حساب بنكي' : 'صندوق نقدي'}</td><td className="small">{a.bank_name ?? ''}{a.iban && <div className="num">{a.iban}</div>}</td>
              <td>{a.is_active ? <span className="badge c-green">مفعّل</span> : <span className="badge c-slate">موقوف</span>}</td>
              {editable && <td><Button variant="ghost" icon="edit" onClick={() => setEdit(a)}>تعديل</Button></td>}</tr>))}</tbody>
        </table>
      )}
      {edit && <AccountForm a={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </Card>
  );
}

function AccountForm({ a, onClose, onSaved }: { a: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: a.name ?? '', kind: a.kind ?? 'bank', bank_name: a.bank_name ?? '', iban: a.iban ?? '', is_active: a.is_active === undefined ? true : !!a.is_active });
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  return (
    <Modal title={a.id ? `تعديل ${a.name}` : 'إضافة صندوق أو حساب بنكي'} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="acc">حفظ</Button></>}>
      <form id="acc" onSubmit={async (e) => {
        e.preventDefault(); setErr(null); setFe({});
        try { if (a.id) await api.put(`/cash-accounts/${a.id}`, f); else await api.post('/cash-accounts', f); toast('تم الحفظ'); onSaved(); }
        catch (er) { setErr(er); if (er instanceof ApiError && er.details) setFe(er.details); }
      }}>
        <ErrorBox error={err} />
        <div className="form-grid cols-1">
          <Field label="النوع"><Segmented value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: 'bank', label: 'حساب بنكي' }, { value: 'cash', label: 'صندوق نقدي' }]} /></Field>
          <Field label="الاسم" error={fe.name}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          {f.kind === 'bank' && <>
            <Field label="اسم البنك" error={fe.bank_name}><input value={f.bank_name} onChange={(e) => setF({ ...f, bank_name: e.target.value })} /></Field>
            <Field label="رقم الآيبان" error={fe.iban}><input className="ltr" value={f.iban} onChange={(e) => setF({ ...f, iban: e.target.value })} placeholder="SA0000000000000000000000" /></Field>
          </>}
          <label className="check"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />مفعّل للتحصيل</label>
        </div>
      </form>
    </Modal>
  );
}
