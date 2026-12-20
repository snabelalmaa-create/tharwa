import { sarToHalalas } from '../../shared/money';
export { formatSAR, sarToHalalas, halalasToInput } from '../../shared/money';

/** تحويل آمن لحقول الإدخال: يعيد null للفارغ أو غير الصالح بدلاً من رمي خطأ. */
export function parseSAR(input: string): number | null {
  if (!input || !input.trim()) return null;
  try { return sarToHalalas(input); } catch { return null; }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** تاريخ ميلادي بأرقام إنجليزية YYYY-MM-DD بالتوقيت المحلي. */
export function fmtDate(iso?: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function fmtDateTime(iso?: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${fmtDate(iso)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fmtNum = (n: number | null | undefined, digits = 0) =>
  n === null || n === undefined ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: digits });

/** تصدير CSV متوافق مع Excel العربي (UTF-8 BOM). */
export function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
