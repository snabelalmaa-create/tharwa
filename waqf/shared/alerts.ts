// كتالوج التنبيهات وإعداداتها الافتراضية – مشترك بين الخادم والواجهة.
// كل تنبيه يتطلب صلاحية معينة، ويمكن حصره في أدوار محددة من الإعدادات.

export const ALERT_TYPES = {
  rent_due_soon: { label: 'قرب استحقاق الإيجار', perm: 'collections.view' },
  overdue: { label: 'التأخر عن السداد', perm: 'collections.view' },
  contract_expiry: { label: 'قرب انتهاء العقد', perm: 'contracts.view' },
  vacant_unit: { label: 'وحدة شاغرة', perm: 'units.view' },
  maintenance_late: { label: 'تأخر تنفيذ الصيانة', perm: 'maintenance.view' },
  expense_pending: { label: 'مصروف ينتظر الاعتماد', perm: 'expenses.approve' },
  obligation_due: { label: 'اقتراب موعد التزام', perm: 'governance.view' },
  low_collection: { label: 'انخفاض نسبة التحصيل', perm: 'collections.view' },
  expense_spike: { label: 'ارتفاع غير طبيعي في المصروفات', perm: 'expenses.view' },
} as const;
export type AlertType = keyof typeof ALERT_TYPES;

export interface AlertSettings {
  enabled: Record<AlertType, boolean>;
  /** أكواد الأدوار التي يظهر لها التنبيه؛ فارغة = كل من يملك الصلاحية. */
  roles: Record<AlertType, string[]>;
  due_soon_days: number;
  vacant_days: number;
  maintenance_late_days: number;
  obligation_days: number;
  low_collection_pct: number;
  expense_spike_pct: number;
  /** المصروفات التي تتجاوز هذا المبلغ تنتظر الاعتماد (0 = بلا اعتماد). */
  expense_approval_threshold_halalas: number;
}

const types = Object.keys(ALERT_TYPES) as AlertType[];
export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: Object.fromEntries(types.map((t) => [t, true])) as Record<AlertType, boolean>,
  roles: Object.fromEntries(types.map((t) => [t, [] as string[]])) as Record<AlertType, string[]>,
  due_soon_days: 7,
  vacant_days: 30,
  maintenance_late_days: 7,
  obligation_days: 30,
  low_collection_pct: 80,
  expense_spike_pct: 50,
  expense_approval_threshold_halalas: 0,
};

export function mergeAlertSettings(raw: string | null | undefined): AlertSettings {
  let v: Partial<AlertSettings> = {};
  try { v = raw ? JSON.parse(raw) : {}; } catch { v = {}; }
  return {
    ...DEFAULT_ALERT_SETTINGS, ...v,
    enabled: { ...DEFAULT_ALERT_SETTINGS.enabled, ...(v.enabled ?? {}) },
    roles: { ...DEFAULT_ALERT_SETTINGS.roles, ...(v.roles ?? {}) },
  };
}
