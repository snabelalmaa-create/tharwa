import type { Context } from 'hono';
import { z } from 'zod';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = 'error', public details?: unknown) {
    super(message);
  }
}

export const notFound = (what = 'السجل') => new ApiError(404, `${what} غير موجود`, 'not_found');
export const forbidden = () => new ApiError(403, 'ليست لديك صلاحية لتنفيذ هذه العملية', 'forbidden');
export const conflict = (msg: string) => new ApiError(409, msg, 'conflict');
export const badRequest = (msg: string, details?: unknown) => new ApiError(400, msg, 'bad_request', details);

/** يتحقق من جسم الطلب ويعيد رسائل عربية واضحة. */
export async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest('جسم الطلب ليس JSON صالحاً');
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] = issue.message;
    throw badRequest('البيانات المدخلة غير صحيحة', fields);
  }
  return r.data;
}

/** يحوّل أخطاء قيود قاعدة البيانات إلى رسائل مفهومة. */
export function mapDbError(e: unknown): ApiError | null {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes('version_conflict')) return conflict('تم تعديل هذا السجل من مستخدم آخر، يرجى تحديث الصفحة');
  if (msg.includes('contract_overlap')) return conflict('يوجد عقد سارٍ آخر على نفس الوحدة يتداخل مع هذه الفترة');
  if (msg.includes('over_allocation')) return conflict('المبلغ الموزع يتجاوز المتبقي على الاستحقاق أو الاستحقاق ملغي');
  if (msg.includes('integrity_violation')) return conflict('تعذر تنفيذ العملية لعدم تطابق البيانات المالية، لم يُحفظ أي شيء');
  if (msg.includes('receipt_immutable') || msg.includes('charge_immutable') || msg.includes('charge_cancelled')) return conflict('لا يمكن تعديل أو حذف السجلات المالية المعتمدة');
  if (msg.includes('journal_immutable')) return conflict('القيود المرحّلة لا تُعدّل ولا تُحذف؛ صحّحها بقيد عكسي');
  if (msg.includes('expense_immutable') || msg.includes('payment_immutable') || msg.includes('deposit_immutable')) return conflict('لا يمكن تعديل أو حذف السجلات المالية المعتمدة؛ المسموح الإلغاء فقط');
  if (msg.includes('expense_not_approved')) return conflict('لا يمكن دفع مصروف غير معتمد');
  if (msg.includes('governance_immutable')) return conflict('السجلات الحوكمية لا تُحذف؛ يمكن أرشفتها');
  if (msg.includes('over_payment')) return conflict('المبلغ المدفوع يتجاوز المتبقي على المصروف أو المصروف ملغي');
  if (msg.includes('account_not_postable')) return badRequest('لا يمكن الترحيل إلى حساب تجميعي أو موقوف');
  if (msg.includes('account_parent_invalid')) return badRequest('الحساب الرئيسي يجب أن يكون تجميعياً ومن نفس النوع');
  if (msg.includes('UNIQUE constraint failed')) return conflict('القيمة مستخدمة مسبقاً (تكرار غير مسموح)');
  if (msg.includes('FOREIGN KEY constraint failed')) return conflict('لا يمكن تنفيذ العملية لوجود سجلات مرتبطة');
  if (msg.includes('CHECK constraint failed')) return badRequest('قيمة غير مسموحة في أحد الحقول');
  if (msg.includes('floor does not belong to property')) return badRequest('الدور المختار لا يتبع هذا المبنى');
  if (msg.includes('append-only')) return forbidden();
  return null;
}

// مخططات مساعدة
export const optText = (max = 500) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : typeof v === 'string' ? v.trim() : v), z.string().max(max, `الحد الأقصى ${max} حرفاً`).nullable().optional());
export const reqText = (max = 200) =>
  z.string({ error: 'هذا الحقل مطلوب' }).trim().min(1, 'هذا الحقل مطلوب').max(max, `الحد الأقصى ${max} حرفاً`);
export const optInt = (min = 0, max = 1_000_000) =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), z.number({ error: 'يجب أن يكون رقماً' }).int('يجب أن يكون عدداً صحيحاً').min(min).max(max).nullable().optional());
export const optPositive = () =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), z.number({ error: 'يجب أن يكون رقماً' }).positive('يجب أن يكون أكبر من صفر').max(1_000_000).nullable().optional());
export const optDate = () =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'صيغة التاريخ YYYY-MM-DD').nullable().optional());
