import type { Context } from 'hono';

export interface Env {
  DB: D1Database;
  FILES?: R2Bucket; // اختياري: بدونه تُحفظ الملفات في D1
  ASSETS?: Fetcher;
  /** رمز التهيئة الأولى لإنشاء مدير النظام – يُضبط كـ secret ولا يوضع في الكود. */
  SETUP_TOKEN?: string;
  /** Workers AI للمساعد الذكي – اختياري؛ بدونه يعمل المساعد بالمطابقة الآلية على نفس الأدوات. */
  AI?: Ai;
}

export interface AuthUser {
  id: string;
  username: string;
  full_name: string;
  role_id: string;
  role_code: string;
  role_name: string;
  must_change_password: number;
  sessionId: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { user: AuthUser; perms: Set<string> };
};

export type AppContext = Context<AppEnv>;
