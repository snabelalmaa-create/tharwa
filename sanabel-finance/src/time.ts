/** الرياض UTC+3 دون توقيت صيفي. */
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;

export function nowIso(now: Date = new Date()): string {
  return now.toISOString();
}

/** تاريخ اليوم بتوقيت الرياض بصيغة YYYY-MM-DD (ميلادي). */
export function riyadhToday(now: Date = new Date()): string {
  return new Date(now.getTime() + RIYADH_OFFSET_MS).toISOString().slice(0, 10);
}

/** يتحقق أن النص تاريخ تقويمي صحيح YYYY-MM-DD. */
export function isIsoDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addMinutesIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}
