// تعريفات المجال المشتركة بين الخادم والواجهة.

export const UNIT_TYPES = { apartment: 'شقة', shop: 'محل' } as const;
export type UnitType = keyof typeof UNIT_TYPES;

/** الحالة التشغيلية التي يحددها المدير. */
export const UNIT_STATUSES = {
  available: 'شاغرة',
  reserved: 'محجوزة',
  maintenance: 'تحت الصيانة',
  unavailable: 'غير قابلة للتأجير',
} as const;
export type UnitStatus = keyof typeof UNIT_STATUSES;

/** حالة العرض (تشمل "مؤجرة" المشتقة من العقود). */
export const DISPLAY_STATUSES = {
  rented: { label: 'مؤجرة', color: 'green' },
  vacant: { label: 'شاغرة', color: 'gray' },
  reserved: { label: 'محجوزة', color: 'purple' },
  maintenance: { label: 'تحت الصيانة', color: 'blue' },
  unavailable: { label: 'غير قابلة للتأجير', color: 'slate' },
} as const;
export type DisplayStatus = keyof typeof DISPLAY_STATUSES;

/** تنبيهات إضافية تظهر مع الحالة دون إخفائها (تُفعَّل مع العقود والتحصيل). */
export const UNIT_FLAGS = {
  overdue: { label: 'متأخرة في السداد', color: 'red' },
  expiring: { label: 'عقد قريب الانتهاء', color: 'yellow' },
} as const;
export type UnitFlag = keyof typeof UNIT_FLAGS;

export function displayStatusOf(status: UnitStatus, hasActiveContract: boolean): DisplayStatus {
  if (status === 'maintenance') return 'maintenance';
  if (hasActiveContract) return 'rented';
  if (status === 'available') return 'vacant';
  return status;
}
