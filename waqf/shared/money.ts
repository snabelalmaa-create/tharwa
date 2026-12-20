// جميع المبالغ تُخزن وتُنقل بالهللة كأعداد صحيحة.

export function sarToHalalas(input: string | number): number {
  const s = String(input).trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error('صيغة المبلغ غير صحيحة');
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

export function formatSAR(halalas: number | null | undefined, withCurrency = true): string {
  if (halalas === null || halalas === undefined) return '—';
  const neg = halalas < 0;
  const abs = Math.abs(halalas);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const txt = whole.toLocaleString('en-US') + (frac ? '.' + String(frac).padStart(2, '0') : '');
  return (neg ? '-' : '') + txt + (withCurrency ? ' ر.س' : '');
}

export function halalasToInput(halalas: number | null | undefined): string {
  if (halalas === null || halalas === undefined) return '';
  const whole = Math.floor(halalas / 100);
  const frac = halalas % 100;
  return frac ? `${whole}.${String(frac).padStart(2, '0')}` : String(whole);
}
