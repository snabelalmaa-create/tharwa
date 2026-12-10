export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_ENV: string;
  TZ_OFFSET_MINUTES: string;
  /** رمز التهيئة الأولى لإنشاء أول مدير. سر (wrangler secret). */
  SETUP_CODE?: string;
  /** فلفل (pepper) يُخلط مع الرقم السري قبل الاشتقاق. سر. */
  PIN_PEPPER?: string;
  /** مفتاح AES-256 (base64) لتشفير أسرار TOTP. سر. */
  TOTP_KEY?: string;
}
