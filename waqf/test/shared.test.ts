import { describe, expect, it } from 'vitest';
import { addMonths, todayRiyadh } from '../shared/dates';
import { contractTotal, generateSchedule } from '../shared/schedule';
import { amountInWords, numberToArabicWords } from '../shared/tafqit';

describe('جدول الاستحقاقات', () => {
  it('24,000 سنوياً بدفعتين = 12,000 × 2', () => {
    const s = generateSchedule('2026-01-01', '2026-12-31', 2_400_000, 'semiannual');
    expect(s).toEqual([
      { due_date: '2026-01-01', period_start: '2026-01-01', period_end: '2026-06-30', amount_halalas: 1_200_000 },
      { due_date: '2026-07-01', period_start: '2026-07-01', period_end: '2026-12-31', amount_halalas: 1_200_000 },
    ]);
  });
  it('سنوي / ربع سنوي / شهري', () => {
    expect(generateSchedule('2026-03-15', '2027-03-14', 3_600_000, 'annual')).toHaveLength(1);
    const q = generateSchedule('2026-03-15', '2027-03-14', 3_600_000, 'quarterly');
    expect(q.map((x) => x.due_date)).toEqual(['2026-03-15', '2026-06-15', '2026-09-15', '2026-12-15']);
    expect(q.every((x) => x.amount_halalas === 900_000)).toBe(true);
    const m = generateSchedule('2026-01-31', '2027-01-30', 1_000_000, 'monthly');
    expect(m).toHaveLength(12);
    expect(m[1].due_date).toBe('2026-02-28');
    expect(m.reduce((a, x) => a + x.amount_halalas, 0)).toBe(1_000_000);
  });
  it('مجموع الدفعات يطابق الإجمالي حتى مع الكسور والفترات الناقصة', () => {
    const s = generateSchedule('2026-01-01', '2026-12-31', 1_000_001, 'monthly');
    expect(s.reduce((a, x) => a + x.amount_halalas, 0)).toBe(1_000_001);
    const partial = generateSchedule('2026-01-01', '2027-06-30', 2_400_000, 'annual');
    expect(partial).toHaveLength(2);
    expect(partial[1].period_end).toBe('2027-06-30');
    expect(partial[1].amount_halalas).toBe(1_190_137); // 181 يوماً من 365
    expect(contractTotal('2026-01-01', '2027-12-31', 2_400_000)).toBe(4_800_000);
  });
  it('يرفض المدخلات غير الصحيحة', () => {
    expect(() => generateSchedule('2026-05-01', '2026-01-01', 100, 'annual')).toThrow();
    expect(() => generateSchedule('2026-01-01', '2026-12-31', 0, 'annual')).toThrow();
  });
  it('أدوات التاريخ', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(todayRiyadh(Date.parse('2026-12-31T22:00:00Z'))).toBe('2027-01-01');
  });
});

describe('التفقيط', () => {
  it('الأرقام', () => {
    expect(numberToArabicWords(12000)).toBe('اثنا عشر ألف');
    expect(numberToArabicWords(24000)).toBe('أربعة وعشرون ألف');
    expect(numberToArabicWords(3000)).toBe('ثلاثة آلاف');
    expect(numberToArabicWords(2000)).toBe('ألفان');
    expect(numberToArabicWords(1250)).toBe('ألف ومائتان وخمسون');
    expect(numberToArabicWords(105)).toBe('مائة وخمسة');
    expect(numberToArabicWords(1_500_000)).toBe('مليون وخمسمائة ألف');
  });
  it('المبالغ', () => {
    expect(amountInWords(1_200_000)).toBe('اثنا عشر ألف ريال سعودي فقط لا غير');
    expect(amountInWords(500)).toBe('خمسة ريالات سعودية فقط لا غير');
    expect(amountInWords(150_050)).toBe('ألف وخمسمائة ريال سعودي وخمسون هللة فقط لا غير');
    expect(amountInWords(100)).toBe('ريال سعودي واحد فقط لا غير');
  });
});
