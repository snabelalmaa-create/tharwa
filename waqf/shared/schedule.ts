// توليد جدول الاستحقاقات – دالة نقية مختبرة، المصدر الوحيد لحساب الدفعات.
import { addDays, addMonths, daysBetween } from './dates';

export const FREQUENCIES = {
  annual: { label: 'سنوي', months: 12 },
  semiannual: { label: 'نصف سنوي', months: 6 },
  quarterly: { label: 'ربع سنوي', months: 3 },
  monthly: { label: 'شهري', months: 1 },
  custom: { label: 'دفعات مخصصة', months: 0 },
} as const;
export type Frequency = keyof typeof FREQUENCIES;

export interface ScheduleItem {
  due_date: string;
  period_start: string;
  period_end: string;
  amount_halalas: number;
}

/**
 * يقسم مدة [from, to] (شاملة) إلى فترات بطول step أشهر.
 * الفترة الكاملة = الإيجار السنوي × step / 12. الفترة الأخيرة الناقصة تُحسب بالأيام.
 * الاستحقاق في بداية كل فترة (مقدماً) وهو العرف في السوق السعودي.
 * تُوزَّع الهللات المتبقية من التقريب على الدفعة الأخيرة ليتطابق المجموع تماماً.
 */
export function generateSchedule(from: string, to: string, annualRentHalalas: number, frequency: Exclude<Frequency, 'custom'>): ScheduleItem[] {
  const step = FREQUENCIES[frequency].months;
  if (!(to >= from)) throw new Error('تاريخ النهاية يجب أن يكون بعد البداية');
  if (!Number.isInteger(annualRentHalalas) || annualRentHalalas <= 0) throw new Error('قيمة الإيجار غير صحيحة');
  const items: ScheduleItem[] = [];
  let exactTotal = 0;
  for (let i = 0; i < 1200; i++) {
    const start = addMonths(from, i * step);
    if (start > to) break;
    const fullEnd = addDays(addMonths(from, (i + 1) * step), -1);
    const end = fullEnd <= to ? fullEnd : to;
    let exact: number;
    if (end === fullEnd) exact = (annualRentHalalas * step) / 12;
    else {
      const fullDays = daysBetween(start, fullEnd) + 1;
      const partDays = daysBetween(start, end) + 1;
      exact = ((annualRentHalalas * step) / 12) * (partDays / fullDays);
    }
    exactTotal += exact;
    items.push({ due_date: start, period_start: start, period_end: end, amount_halalas: Math.floor(exact) });
  }
  const target = Math.round(exactTotal);
  const sum = items.reduce((s, x) => s + x.amount_halalas, 0);
  items[items.length - 1].amount_halalas += target - sum;
  return items.filter((x) => x.amount_halalas > 0);
}

/** القيمة الإجمالية للعقد وفق المدة والإيجار السنوي. */
export function contractTotal(from: string, to: string, annualRentHalalas: number): number {
  return generateSchedule(from, to, annualRentHalalas, 'monthly').reduce((s, x) => s + x.amount_halalas, 0);
}
