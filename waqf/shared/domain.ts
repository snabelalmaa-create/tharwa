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
  expired: { label: 'عقد منتهٍ لم يُغلق', color: 'yellow' },
} as const;
export type UnitFlag = keyof typeof UNIT_FLAGS;

export function displayStatusOf(status: UnitStatus, hasActiveContract: boolean): DisplayStatus {
  if (status === 'maintenance') return 'maintenance';
  if (hasActiveContract) return 'rented';
  if (status === 'available') return 'vacant';
  return status;
}

export const TENANT_TYPES = { individual: 'فرد', company: 'منشأة / شركة' } as const;
export const ID_TYPES = { national_id: 'هوية وطنية', iqama: 'إقامة', passport: 'جواز سفر', gcc_id: 'هوية خليجية', other: 'أخرى' } as const;
export const CONTRACT_TYPES = { residential: 'سكني', commercial: 'تجاري' } as const;
export const EJAR_STATUSES = { not_registered: 'غير مسجل', pending: 'قيد التوثيق', documented: 'موثق', cancelled: 'ملغي' } as const;

/** حالة العقد المعروضة (مشتقة من الحالة المخزنة والتواريخ). */
export const CONTRACT_STATES = {
  upcoming: { label: 'لم يبدأ بعد', color: 'purple' },
  active: { label: 'سارٍ', color: 'green' },
  expired: { label: 'منتهٍ – بانتظار الإغلاق', color: 'yellow' },
  ended: { label: 'منتهٍ', color: 'gray' },
  terminated: { label: 'مفسوخ', color: 'slate' },
} as const;
export type ContractState = keyof typeof CONTRACT_STATES;
export function contractStateOf(c: { status: string; start_date: string; end_date: string }, today: string): ContractState {
  if (c.status === 'ended') return 'ended';
  if (c.status === 'terminated') return 'terminated';
  if (today < c.start_date) return 'upcoming';
  if (today > c.end_date) return 'expired';
  return 'active';
}

/** حالة الاستحقاق المعروضة. */
export const CHARGE_STATES = {
  upcoming: { label: 'قادم', color: 'gray' },
  due: { label: 'مستحق', color: 'blue' },
  partial: { label: 'مدفوع جزئياً', color: 'yellow' },
  overdue: { label: 'متأخر', color: 'red' },
  paid: { label: 'مدفوع', color: 'green' },
  cancelled: { label: 'ملغي', color: 'slate' },
} as const;
export type ChargeState = keyof typeof CHARGE_STATES;
export function chargeStateOf(ch: { status: string; amount_halalas: number; paid_halalas: number; due_date: string }, graceDays: number, today: string, addDaysFn: (d: string, n: number) => string): ChargeState {
  if (ch.status === 'cancelled') return 'cancelled';
  if (ch.paid_halalas >= ch.amount_halalas) return 'paid';
  if (addDaysFn(ch.due_date, graceDays) < today) return 'overdue';
  if (ch.paid_halalas > 0) return 'partial';
  if (ch.due_date <= today) return 'due';
  return 'upcoming';
}

export const PAYMENT_METHODS = { cash: 'نقدي', bank_transfer: 'تحويل بنكي', deposit: 'إيداع', card: 'شبكة (مدى/بطاقة)', other: 'أخرى' } as const;
export type PaymentMethod = keyof typeof PAYMENT_METHODS;

// ---------------------------------------------------------------------------
// الصيانة
// ---------------------------------------------------------------------------
export const MAINT_CATEGORIES = {
  plumbing: 'سباكة', electrical: 'كهرباء', ac: 'تكييف', carpentry: 'نجارة', painting: 'دهان',
  cleaning: 'نظافة', elevator: 'مصاعد', other: 'أخرى',
} as const;
export const MAINT_PRIORITIES = { low: 'منخفضة', normal: 'عادية', high: 'عالية', urgent: 'عاجلة' } as const;
export const MAINT_STATUSES = { open: 'جديد', in_progress: 'قيد التنفيذ', on_hold: 'معلّق', completed: 'مكتمل', cancelled: 'ملغي' } as const;
export type MaintStatus = keyof typeof MAINT_STATUSES;
/** الانتقالات المسموحة لحالة طلب الصيانة. */
export const MAINT_TRANSITIONS: Record<MaintStatus, MaintStatus[]> = {
  open: ['in_progress', 'on_hold', 'completed', 'cancelled'],
  in_progress: ['on_hold', 'completed', 'cancelled'],
  on_hold: ['in_progress', 'completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

// ================================================================ الحوكمة الوقفية
export const GOV_KINDS = {
  deed: 'وثيقة الوقف',
  nazara: 'النظارة والإدارة',
  decision: 'قرار إداري',
  minutes: 'محضر اجتماع',
  approval: 'موافقة',
  obligation: 'التزام وقفي',
  document: 'مستند رسمي',
  report: 'تقرير دوري',
} as const;
export type GovKind = keyof typeof GOV_KINDS;
export const GOV_RECURRENCE = { none: 'بدون تكرار', monthly: 'شهري', quarterly: 'ربع سنوي', semiannual: 'نصف سنوي', annual: 'سنوي' } as const;
export const GOV_STATUSES = { active: 'نشط', done: 'منجز', archived: 'مؤرشف' } as const;
