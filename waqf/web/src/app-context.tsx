import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onUnauthorized } from './api';

export interface Me {
  user: { id: string; username: string; full_name: string; role_code: string; role_name: string; must_change_password: boolean };
  permissions: string[];
}
export interface Branding {
  system_name: string;
  waqf_name: string;
  primary_color: string;
  accent_color: string;
  has_logo: boolean;
  logo_version: string | null;
}

interface Ctx {
  me: Me | null;
  loading: boolean;
  branding: Branding | null;
  can: (perm: string) => boolean;
  refreshMe: () => Promise<void>;
  refreshBranding: () => Promise<void>;
  logout: () => Promise<void>;
}

const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);

export function applyBranding(b: Pick<Branding, 'primary_color' | 'accent_color'>) {
  const r = document.documentElement.style;
  r.setProperty('--primary', b.primary_color);
  r.setProperty('--accent', b.accent_color);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', b.primary_color);
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [branding, setBranding] = useState<Branding | null>(null);

  const refreshBranding = useCallback(async () => {
    try {
      const b = await api.get<Branding>('/public/settings');
      setBranding(b);
      applyBranding(b);
      document.title = b.system_name;
    } catch {
      /* يبقى بالقيم الافتراضية */
    }
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      setMe(await api.get<Me>('/auth/me'));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshBranding();
    refreshMe();
    return onUnauthorized(() => setMe(null));
  }, [refreshBranding, refreshMe]);

  const can = useCallback((p: string) => !!me?.permissions.includes(p), [me]);
  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => {});
    setMe(null);
  }, []);

  return <AppCtx.Provider value={{ me, loading, branding, can, refreshMe, refreshBranding, logout }}>{children}</AppCtx.Provider>;
}
