/**
 * كل المبالغ تُخزن وتُحسب كأعداد صحيحة بالهللة. لا يُستخدم الكسر العشري أبداً في الحساب.
 * التحويل من/إلى نص «ريال» يتم بمعالجة نصية بحتة دون Number العشري.
 */
import { AppError } from "./errors";

export type Halalas = number;

/** يتحقق أن القيمة عدد صحيح آمن (بالهللة). */
export function assertHalalas(value: unknown, field: string, opts: { allowZero?: boolean; allowNegative?: boolean } = {}): Halalas {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new AppError(400, "invalid_amount", `المبلغ في الحقل ${field} يجب أن يكون عدداً صحيحاً بالهللة`);
  }
  if (!opts.allowNegative && value < 0) throw new AppError(400, "invalid_amount", `المبلغ في الحقل ${field} لا يكون سالباً`);
  if (!opts.allowZero && value === 0) throw new AppError(400, "invalid_amount", `المبلغ في الحقل ${field} لا يكون صفراً`);
  return value;
}

/** جمع آمن يرفض تجاوز حدود الأعداد الصحيحة الآمنة. */
export function addH(a: Halalas, b: Halalas): Halalas {
  const r = a + b;
  if (!Number.isSafeInteger(r)) throw new AppError(400, "amount_overflow", "المجموع يتجاوز الحد المسموح");
  return r;
}

export function sumH(values: readonly Halalas[]): Halalas {
  return values.reduce(addH, 0);
}

/** يحوّل نصاً بالريال مثل "1,234.50" أو "-12.5" إلى هللات بدقة، ويرفض أكثر من منزلتين. */
export function parseSar(input: string): Halalas {
  const s = input.trim().replace(/,/g, "");
  const m = /^(-)?(\d{1,13})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new AppError(400, "invalid_amount", `صيغة المبلغ غير صحيحة: ${input}`);
  const whole = Number(m[2]);
  const frac = Number((m[3] ?? "").padEnd(2, "0"));
  const h = whole * 100 + frac;
  if (!Number.isSafeInteger(h)) throw new AppError(400, "invalid_amount", "المبلغ كبير جداً");
  return m[1] ? -h : h;
}

/** يعرض هللات كنص ريال بأرقام إنجليزية: 123456 → "1,234.56". */
export function formatSar(h: Halalas): string {
  if (!Number.isSafeInteger(h)) throw new Error("formatSar: not an integer");
  const neg = h < 0;
  const abs = Math.abs(h);
  const whole = Math.trunc(abs / 100);
  const frac = abs % 100;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}.${frac.toString().padStart(2, "0")}`;
}
