// تخزين الملفات: داخل قاعدة البيانات D1 افتراضياً (مجاني دون بطاقة دفع)،
// أو في R2 إذا رُبطت حاوية FILES في wrangler.jsonc.
import type { Env } from '../types';

/** حجم القطعة النصية (Base64) – أقل من حد الصف في D1 (2MB). */
const CHUNK_CHARS = 1_000_000;

export type StorageKind = 'd1' | 'r2';
export const storageKind = (env: Env): StorageKind => (env.FILES ? 'r2' : 'd1');

/** الحد الأقصى لحجم الملف حسب نوع التخزين. */
export const maxFileBytes = (env: Env) => (env.FILES ? 10 : 5) * 1024 * 1024;

const toB64 = (b: Uint8Array): string => (b as any).toBase64();
const fromB64 = (s: string): Uint8Array => (Uint8Array as any).fromBase64(s);

/**
 * يجهز الحفظ. في وضع D1 تُعاد جمل الإدراج لتُنفذ في نفس دفعة سجل الملف (ذرياً: لا ملفات يتيمة).
 * في وضع R2 يُرفع الملف فوراً وتُعاد دالة تنظيف عند فشل الدفعة.
 */
export async function prepareStore(env: Env, key: string, bytes: Uint8Array, mime: string) {
  if (env.FILES) {
    await env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
    return { kind: 'r2' as const, stmts: [] as D1PreparedStatement[], rollback: () => env.FILES!.delete(key) };
  }
  const b64 = toB64(bytes);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0, seq = 0; i < b64.length; i += CHUNK_CHARS, seq++) {
    stmts.push(env.DB.prepare('INSERT INTO file_chunks (storage_key, seq, data) VALUES (?, ?, ?)').bind(key, seq, b64.slice(i, i + CHUNK_CHARS)));
  }
  return { kind: 'd1' as const, stmts, rollback: async () => {} };
}

export async function loadObject(env: Env, kind: StorageKind, key: string): Promise<BodyInit | null> {
  if (kind === 'r2') {
    if (!env.FILES) return null;
    const obj = await env.FILES.get(key);
    return obj ? obj.body : null;
  }
  const { results } = await env.DB.prepare('SELECT data FROM file_chunks WHERE storage_key = ? ORDER BY seq').bind(key).all<{ data: string }>();
  if (!results.length) return null;
  return fromB64(results.map((r) => r.data).join('')) as Uint8Array<ArrayBuffer>;
}
