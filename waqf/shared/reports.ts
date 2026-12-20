// كتالوج التقارير الثمانية عشر – مشترك بين الخادم والواجهة.
// كل تقرير يحدد صلاحية البيانات التي يحتاجها (إضافة إلى reports.view) والمرشحات التي يقبلها.

export type ReportFilter = 'period' | 'date' | 'type' | 'unit' | 'status' | 'days' | 'group';
export type ColType = 'text' | 'money' | 'number' | 'date' | 'pct' | 'link';

export interface ReportDef {
  title: string;
  group: 'units' | 'leasing' | 'collection' | 'finance' | 'operations';
  perm: string;
  filters: ReportFilter[];
  /** خيارات مرشح الحالة إن وُجد. */
  statuses?: Record<string, string>;
  description: string;
}

export const REPORT_GROUPS = {
  units: 'المبنى والوحدات',
  leasing: 'العقود',
  collection: 'الإيجارات والتحصيل',
  finance: 'المالية',
  operations: 'التشغيل والصيانة',
} as const;

const UNIT_STATUS_FILTER = { rented: 'مؤجرة', vacant: 'شاغرة', reserved: 'محجوزة', maintenance: 'تحت الصيانة', unavailable: 'غير قابلة للتأجير' };

export const REPORTS: Record<string, ReportDef> = {
  building: { title: 'التقرير الشامل للمبنى', group: 'units', perm: 'units.view', filters: ['period'], description: 'الإشغال حسب الدور، والإيرادات والتحصيل والمصروفات وصافي الدخل للفترة.' },
  apartments: { title: 'تقرير الشقق', group: 'units', perm: 'units.view', filters: ['status'], statuses: UNIT_STATUS_FILTER, description: 'جميع الشقق بحالتها ومستأجرها وإيجارها ورصيدها.' },
  shops: { title: 'تقرير المحلات', group: 'units', perm: 'units.view', filters: ['status'], statuses: UNIT_STATUS_FILTER, description: 'جميع المحلات بحالتها ومستأجرها وإيجارها ورصيدها.' },
  occupancy: { title: 'الوحدات المؤجرة والشاغرة', group: 'units', perm: 'units.view', filters: ['type', 'status'], statuses: { rented: 'مؤجرة', vacant: 'شاغرة' }, description: 'الوحدات المؤجرة والشاغرة ومدة الشغور.' },
  contracts: { title: 'تقرير العقود', group: 'leasing', perm: 'contracts.view', filters: ['period', 'type', 'unit', 'status'],
    statuses: { upcoming: 'لم يبدأ بعد', active: 'سارٍ', expired: 'منتهٍ – بانتظار الإغلاق', ended: 'منتهٍ', terminated: 'مفسوخ' }, description: 'العقود السارية خلال الفترة (أو جميعها دون فترة).' },
  expiring: { title: 'العقود المنتهية والقريبة من الانتهاء', group: 'leasing', perm: 'contracts.view', filters: ['days', 'type'], description: 'العقود السارية التي تنتهي خلال المدة المحددة، والمنتهية التي لم تُغلق.' },
  due: { title: 'الإيجارات المستحقة', group: 'collection', perm: 'collections.view', filters: ['period', 'type', 'unit', 'status'],
    statuses: { overdue: 'متأخر', due: 'مستحق', partial: 'مدفوع جزئياً', upcoming: 'قادم' }, description: 'الدفعات غير المسددة التي تستحق خلال الفترة.' },
  daily_collection: { title: 'التحصيل اليومي', group: 'collection', perm: 'collections.view', filters: ['date', 'type'], description: 'سندات القبض في يوم محدد مع الإجمالي حسب طريقة الدفع.' },
  periodic_collection: { title: 'التحصيل الشهري والسنوي', group: 'collection', perm: 'collections.view', filters: ['period', 'group', 'type'], description: 'المحصل والمستحق ونسبة التحصيل لكل شهر أو سنة.' },
  arrears: { title: 'المتأخرات حسب المستأجر', group: 'collection', perm: 'collections.view', filters: ['type'], description: 'المتأخرات بعد فترة السماح مع أعمار الديون.' },
  revenue_by_unit: { title: 'الإيرادات حسب الوحدة', group: 'finance', perm: 'collections.view', filters: ['period', 'type'], description: 'الإيراد المستحق محاسبياً والمحصل والرصيد لكل وحدة.' },
  expenses_by_unit: { title: 'المصروفات حسب الوحدة', group: 'finance', perm: 'expenses.view', filters: ['period', 'type'], description: 'المصروفات المعتمدة لكل وحدة، والمصروفات العامة للمبنى.' },
  net_income: { title: 'صافي دخل المبنى', group: 'finance', perm: 'accounting.view', filters: ['period', 'group'], description: 'الإيرادات والمصروفات وصافي الدخل من دفتر الأستاذ.' },
  type_comparison: { title: 'مقارنة الشقق والمحلات', group: 'finance', perm: 'collections.view', filters: ['period'], description: 'الإشغال والإيراد والتحصيل والمتأخرات والمصروفات لكل نوع.' },
  cash_flow: { title: 'التدفقات النقدية', group: 'finance', perm: 'accounting.view', filters: ['period', 'group'], description: 'المقبوضات والمدفوعات النقدية والبنكية من دفتر الأستاذ.' },
  maintenance: { title: 'تقرير الصيانة', group: 'operations', perm: 'maintenance.view', filters: ['period', 'unit', 'status'],
    statuses: { open: 'جديد', in_progress: 'قيد التنفيذ', on_hold: 'معلّق', completed: 'مكتمل', cancelled: 'ملغي' }, description: 'طلبات الصيانة المبلغ عنها خلال الفترة ومدة الإنجاز والتكلفة.' },
  vendor_performance: { title: 'أداء الموردين', group: 'operations', perm: 'vendors.view', filters: ['period'], description: 'عدد الطلبات ومدة الإنجاز والتأخر والتقييم والمبالغ لكل مورد.' },
  cash_balances: { title: 'أرصدة البنوك والصندوق', group: 'finance', perm: 'accounting.view', filters: ['period'], description: 'الرصيد الافتتاحي والحركة والرصيد الختامي لكل صندوق وحساب بنكي.' },
};

export interface ReportColumn { key: string; label: string; type: ColType; link?: string }
export interface ReportResult {
  key: string;
  title: string;
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  totals?: Record<string, unknown> | null;
  summary?: { label: string; value: number | string | null; type: ColType }[];
  notes?: string[];
  params: Record<string, string>;
  generated_at: string;
}
