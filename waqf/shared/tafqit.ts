// تفقيط المبالغ بالعربية: "اثنا عشر ألف ريال سعودي وخمسون هللة فقط لا غير".

const ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة',
  'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

function below1000(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h) parts.push(HUNDREDS[h]);
  if (r) {
    if (r < 20) parts.push(ONES[r]);
    else {
      const o = r % 10;
      const t = Math.floor(r / 10);
      parts.push(o ? `${ONES[o]} و${TENS[t]}` : TENS[t]);
    }
  }
  return parts.join(' و');
}

// [مفرد، مثنى، جمع (3-10)، تمييز مفرد (11+)]
const SCALES: [string, string, string, string][] = [
  ['ألف', 'ألفان', 'آلاف', 'ألف'],
  ['مليون', 'مليونان', 'ملايين', 'مليون'],
  ['مليار', 'ملياران', 'مليارات', 'مليار'],
];

function scaleWords(n: number, s: [string, string, string, string]): string {
  if (n === 1) return s[0];
  if (n === 2) return s[1];
  if (n >= 3 && n <= 10) return `${below1000(n)} ${s[2]}`;
  return `${below1000(n)} ${s[3]}`;
}

export function numberToArabicWords(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error('رقم غير صالح');
  if (n === 0) return 'صفر';
  const groups: number[] = [];
  let x = n;
  while (x > 0) { groups.push(x % 1000); x = Math.floor(x / 1000); }
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    parts.push(i === 0 ? below1000(g) : scaleWords(g, SCALES[i - 1]));
  }
  return parts.join(' و');
}

function riyalWord(n: number): string {
  const r = n % 100;
  if (n === 1) return 'ريال سعودي واحد';
  if (n === 2) return 'ريالان سعوديان';
  if (r >= 3 && r <= 10) return `${numberToArabicWords(n)} ريالات سعودية`;
  return `${numberToArabicWords(n)} ريال سعودي`;
}
function halalaWord(n: number): string {
  if (n === 1) return 'هللة واحدة';
  if (n === 2) return 'هللتان';
  if (n >= 3 && n <= 10) return `${numberToArabicWords(n)} هللات`;
  return `${numberToArabicWords(n)} هللة`;
}

export function amountInWords(halalas: number): string {
  const riyals = Math.floor(halalas / 100);
  const h = halalas % 100;
  const parts: string[] = [];
  if (riyals) parts.push(riyalWord(riyals));
  if (h) parts.push(halalaWord(h));
  if (!parts.length) parts.push('صفر ريال');
  return parts.join(' و') + ' فقط لا غير';
}
