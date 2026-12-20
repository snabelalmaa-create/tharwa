import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { applyBranding, useApp } from '../app-context';
import { useTheme, BrandLogo } from '../components/Layout';
import { Button, Card, ErrorBox, Field, PageHeader, Segmented, useToast } from '../components/ui';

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

        {can('backup.export') && (
          <Card title="النسخ الاحتياطي" className="span-all">
            <p>قاعدة البيانات السحابية تحتفظ تلقائياً بسجل استعادة لحظي لآخر 30 يوماً (Cloudflare D1 Time Travel)، ويمكن الاستعادة لأي لحظة خلالها من لوحة Cloudflare أو بالأمر:</p>
            <pre className="diff" style={{ margin: '.6rem 0' }}>npx wrangler d1 time-travel restore waqf_db --timestamp=2026-01-01T10:00:00Z</pre>
            <p className="muted small">إضافة لذلك يمكنك تنزيل نسخة من بيانات الأعمال (دون كلمات المرور) بصيغة JSON للأرشفة الخارجية.</p>
            <a className="btn" href="/api/backup/export" download style={{ marginTop: '.6rem' }}>تنزيل نسخة احتياطية</a>
          </Card>
        )}
      </div>
    </>
  );
}
