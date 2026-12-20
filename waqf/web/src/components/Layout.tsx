import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../app-context';
import { Icon } from './Icon';

export function BrandLogo({ size }: { size?: number }) {
  const { branding } = useApp();
  return (
    <span className="brand-logo" style={size ? { width: size, height: size } : undefined}>
      {branding?.has_logo ? <img src={`/api/public/logo?v=${branding.logo_version}`} alt="الشعار" /> : <Icon name="building" size={size ? size / 2 : 22} />}
    </span>
  );
}

export function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('waqf-theme', theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))] as const;
}

export function Layout({ children }: { children: ReactNode }) {
  const { me, branding, can, logout } = useApp();
  const [open, setOpen] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setOpen(false), [loc.pathname]);

  const items: { group?: string; to: string; label: string; icon: string; show: boolean; end?: boolean }[] = [
    { to: '/', label: 'لوحة التحكم', icon: 'home', show: can('dashboard.view'), end: true },
    { group: 'العقار', to: '/building', label: 'نظرة المبنى', icon: 'building', show: can('building.view'), end: true },
    { to: '/apartments', label: 'الشقق السكنية', icon: 'apartment', show: can('units.view') },
    { to: '/shops', label: 'المحلات التجارية', icon: 'shop', show: can('units.view') },
    { to: '/building/manage', label: 'المبنى والأدوار', icon: 'layers', show: can('building.view') },
    { group: 'الإيجار', to: '/tenants', label: 'المستأجرون', icon: 'users', show: can('tenants.view') },
    { to: '/contracts', label: 'العقود', icon: 'file', show: can('contracts.view') },
    { to: '/collections', label: 'التحصيل وسندات القبض', icon: 'wallet', show: can('collections.view') },
    { group: 'المالية والتشغيل', to: '/expenses', label: 'المصروفات', icon: 'receipt', show: can('expenses.view') },
    { to: '/vendors', label: 'الموردون', icon: 'users', show: can('vendors.view') },
    { to: '/maintenance', label: 'الصيانة', icon: 'wrench', show: can('maintenance.view') },
    { to: '/accounting/reports', label: 'التقارير المالية', icon: 'table', show: can('accounting.view') },
    { to: '/accounting/journal', label: 'القيود اليومية', icon: 'log', show: can('accounting.view') },
    { to: '/accounting/accounts', label: 'دليل الحسابات', icon: 'layers', show: can('accounting.view') },
    { group: 'الإدارة', to: '/users', label: 'المستخدمون', icon: 'shield', show: can('users.view') },
    { to: '/roles', label: 'الأدوار والصلاحيات', icon: 'key', show: can('users.view') },
    { to: '/audit', label: 'سجل التدقيق', icon: 'log', show: can('audit.view') },
    { to: '/settings', label: 'الإعدادات', icon: 'settings', show: true },
  ];
  let lastGroup = '';

  return (
    <div className={`shell ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar" aria-label="القائمة الرئيسية">
        <div className="brand">
          <BrandLogo />
          <div>
            <div className="brand-name">{branding?.waqf_name ?? 'وقف الراجحي'}</div>
            <div className="brand-sub">إدارة العقارات والأصول الوقفية</div>
          </div>
        </div>
        <nav className="nav">
          {items.filter((i) => i.show).map((i) => {
            const g = i.group && i.group !== lastGroup ? i.group : null;
            if (i.group) lastGroup = i.group;
            return (
              <div key={i.to}>
                {g && <div className="nav-group">{g}</div>}
                <NavLink to={i.to} end={i.end}><Icon name={i.icon} />{i.label}</NavLink>
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <span className="avatar">{me?.user.full_name.trim()[0]}</span>
          <div className="user-meta">
            <b>{me?.user.full_name}</b>
            <span>{me?.user.role_name}</span>
          </div>
          <button className="icon-btn" title={theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'} onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
          <button className="icon-btn" title="تسجيل الخروج" onClick={async () => { await logout(); nav('/'); }}><Icon name="logout" /></button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setOpen(false)} />
      <div className="main">
        <div className="topbar">
          <button className="icon-btn" onClick={() => setOpen(true)} aria-label="القائمة"><Icon name="menu" size={22} /></button>
          <BrandLogo size={32} />
          <b style={{ flex: 1 }}>{branding?.waqf_name ?? 'وقف الراجحي'}</b>
          <button className="icon-btn" onClick={toggleTheme} aria-label="تبديل الوضع"><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
        </div>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
