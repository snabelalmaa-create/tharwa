import { AppError } from "./errors";

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...headers },
  });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) {
    return json({ ok: false, error: { code: e.code, message: e.message, details: e.details } }, e.status);
  }
  console.error("unhandled", e instanceof Error ? e.stack : e);
  return json({ ok: false, error: { code: "internal", message: "خطأ داخلي. لم يتم تنفيذ العملية." } }, 500);
}

const MAX_BODY = 64 * 1024;

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.toLowerCase().startsWith("application/json")) throw new AppError(415, "bad_content_type", "نوع المحتوى يجب أن يكون JSON");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new AppError(413, "body_too_large", "حجم الطلب كبير");
  try {
    const v = JSON.parse(text) as unknown;
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v as T;
  } catch {
    throw new AppError(400, "bad_json", "صيغة الطلب غير صحيحة");
  }
}

export function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "unknown";
}

/** حماية CSRF: الطلبات المُعدِّلة تتطلب ترويسة مخصصة ومصدراً مطابقاً. */
export function assertCsrf(req: Request): void {
  if (req.method === "GET" || req.method === "HEAD") return;
  if (req.headers.get("x-sf-csrf") !== "1") throw new AppError(403, "csrf", "طلب مرفوض");
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) throw new AppError(403, "csrf", "طلب مرفوض");
}

export function str(v: unknown, field: string, opts: { min?: number; max?: number; optional?: boolean } = {}): string {
  if (v === undefined || v === null || v === "") {
    if (opts.optional) return "";
    throw new AppError(400, "missing_field", `الحقل ${field} مطلوب`);
  }
  if (typeof v !== "string") throw new AppError(400, "invalid_field", `الحقل ${field} غير صحيح`);
  const s = v.trim();
  if (opts.min !== undefined && s.length < opts.min) throw new AppError(400, "invalid_field", `الحقل ${field} قصير`);
  if (s.length > (opts.max ?? 500)) throw new AppError(400, "invalid_field", `الحقل ${field} طويل`);
  return s;
}
