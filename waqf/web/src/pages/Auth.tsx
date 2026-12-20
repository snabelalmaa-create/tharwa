import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useApp } from '../app-context';
import { BrandLogo } from '../components/Layout';
import { Button, ErrorBox, Field, PageHeader, Card, useToast } from '../components/ui';

function AuthShell({ children, subtitle }: { children: React.ReactNode; subtitle: string }) {
  const { branding } = useApp();
  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <BrandLogo size={64} />
          <h1>{branding?.system_name ?? 'وقف الراجحي – إدارة العقارات والأصول الوقفية'}</h1>
          <p className="muted small">{subtitle}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

export function LoginPage() {
  const { refreshMe } = useApp();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  useEffect(() => { api.get('/auth/status').then((s) => setNeedsSetup(s.needsSetup)).catch(() => {}); }, []);

  return (
    <AuthShell subtitle="تسجيل الدخول إلى النظام">
      {needsSetup && <div className="alert alert-info">النظام لم يُهيأ بعد. <Link to="/setup">ابدأ التهيئة الأولى</Link></div>}
      <ErrorBox error={err} />
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await api.post('/auth/login', { username, password }); await refreshMe(); }
        catch (e) { setErr(e); } finally { setBusy(false); }
      }}>
        <Field label="اسم المستخدم"><input className="ltr" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus /></Field>
        <Field label="كلمة المرور"><input type="password" className="ltr" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
        <Button type="submit" variant="primary" loading={busy}>دخول</Button>
      </form>
    </AuthShell>
  );
}

export function SetupPage() {
  const nav = useNavigate();
  const [f, setF] = useState({ setupToken: '', fullName: '', username: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <AuthShell subtitle="التهيئة الأولى: إنشاء حساب مدير النظام">
      <ErrorBox error={err} />
      <form onSubmit={async (e) => {
        e.preventDefault(); setErr(null); setFieldErr({});
        if (f.password !== f.confirm) return setFieldErr({ confirm: 'كلمتا المرور غير متطابقتين' });
        setBusy(true);
        try { await api.post('/auth/setup', f); nav('/'); }
        catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFieldErr(e.details); }
        finally { setBusy(false); }
      }}>
        <Field label="رمز التهيئة" hint="الرمز السري المضبوط على الخادم (SETUP_TOKEN)" error={fieldErr.setupToken}><input type="password" className="ltr" value={f.setupToken} onChange={set('setupToken')} required /></Field>
        <Field label="الاسم الكامل" error={fieldErr.fullName}><input value={f.fullName} onChange={set('fullName')} required /></Field>
        <Field label="اسم المستخدم" error={fieldErr.username}><input className="ltr" value={f.username} onChange={set('username')} required /></Field>
        <Field label="كلمة المرور" hint="10 أحرف على الأقل وتحتوي حروفاً وأرقاماً" error={fieldErr.password}><input type="password" className="ltr" autoComplete="new-password" value={f.password} onChange={set('password')} required /></Field>
        <Field label="تأكيد كلمة المرور" error={fieldErr.confirm}><input type="password" className="ltr" autoComplete="new-password" value={f.confirm} onChange={set('confirm')} required /></Field>
        <Button type="submit" variant="primary" loading={busy}>إنشاء مدير النظام</Button>
        <Link to="/" className="small" style={{ textAlign: 'center' }}>العودة لتسجيل الدخول</Link>
      </form>
    </AuthShell>
  );
}

export function ChangePasswordPage({ forced }: { forced?: boolean }) {
  const { refreshMe, logout } = useApp();
  const toast = useToast();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const form = (
    <form style={{ display: 'grid', gap: '.9rem', maxWidth: 420 }} onSubmit={async (e) => {
      e.preventDefault(); setErr(null); setFieldErr({});
      if (f.newPassword !== f.confirm) return setFieldErr({ confirm: 'كلمتا المرور غير متطابقتين' });
      setBusy(true);
      try {
        await api.post('/auth/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword });
        toast('تم تغيير كلمة المرور');
        setF({ currentPassword: '', newPassword: '', confirm: '' });
        await refreshMe();
      } catch (e) { setErr(e); if (e instanceof ApiError && e.details) setFieldErr(e.details); }
      finally { setBusy(false); }
    }}>
      <ErrorBox error={err} />
      <Field label="كلمة المرور الحالية" error={fieldErr.currentPassword}><input type="password" className="ltr" autoComplete="current-password" value={f.currentPassword} onChange={set('currentPassword')} required /></Field>
      <Field label="كلمة المرور الجديدة" hint="10 أحرف على الأقل وتحتوي حروفاً وأرقاماً" error={fieldErr.newPassword}><input type="password" className="ltr" autoComplete="new-password" value={f.newPassword} onChange={set('newPassword')} required /></Field>
      <Field label="تأكيد كلمة المرور الجديدة" error={fieldErr.confirm}><input type="password" className="ltr" autoComplete="new-password" value={f.confirm} onChange={set('confirm')} required /></Field>
      <Button type="submit" variant="primary" loading={busy}>حفظ كلمة المرور</Button>
      {forced && <Button variant="ghost" onClick={logout}>تسجيل الخروج</Button>}
    </form>
  );
  if (forced) return <AuthShell subtitle="لأمان حسابك، يجب تغيير كلمة المرور المؤقتة قبل المتابعة">{form}</AuthShell>;
  return (
    <>
      <PageHeader title="تغيير كلمة المرور" />
      <Card>{form}</Card>
    </>
  );
}
