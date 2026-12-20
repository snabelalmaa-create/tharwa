import { UNIT_STATUSES, UNIT_TYPES } from '../../shared/domain';
import { formatSAR } from './format';

export const FIELD_LABELS: Record<string, string> = {
  unit_number: 'رقم الوحدة', unit_type: 'النوع', floor_id: 'الدور', area_sqm: 'المساحة', status: 'الحالة', annual_rent_halalas: 'الإيجار المرجعي',
  electricity_meter: 'عداد الكهرباء', water_meter: 'عداد المياه', rooms: 'الغرف', bathrooms: 'دورات المياه', allowed_activity: 'النشاط المسموح',
  usage_terms: 'شروط الاستخدام', notes: 'ملاحظات', name: 'الاسم', level: 'رقم الدور', code: 'الرمز', city: 'المدينة', district: 'الحي', address: 'العنوان',
  deed_number: 'رقم الصك', deed_date: 'تاريخ الصك', plot_number: 'رقم القطعة', land_area_sqm: 'مساحة الأرض', year_built: 'سنة البناء', description: 'الوصف',
  full_name: 'الاسم', email: 'البريد', phone: 'الجوال', role_id: 'الدور', is_active: 'فعّال', overrides: 'الصلاحيات المخصصة', permissions: 'الصلاحيات',
  system_name: 'اسم النظام', waqf_name: 'اسم الوقف', primary_color: 'اللون الأساسي', accent_color: 'اللون الثانوي', logo_file_id: 'الشعار', property_type: 'نوع العقار',
};

export const ACTION_LABELS: Record<string, string> = {
  create: 'إضافة', update: 'تعديل', delete: 'حذف', archive: 'أرشفة', restore: 'استعادة', upload: 'رفع ملف', delete_file: 'حذف ملف', login: 'تسجيل دخول',
  login_failed: 'محاولة دخول فاشلة', setup: 'تهيئة النظام', change_password: 'تغيير كلمة المرور', reset_password: 'إعادة تعيين كلمة المرور', export: 'تصدير',
};

export const ENTITY_LABELS: Record<string, string> = {
  unit: 'وحدة', floor: 'دور', property: 'مبنى', user: 'مستخدم', role: 'دور صلاحيات', settings: 'الإعدادات', backup: 'نسخ احتياطي',
};

export function fmtValue(key: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (key === 'annual_rent_halalas' && typeof v === 'number') return formatSAR(v);
  if (key === 'status' && typeof v === 'string') return (UNIT_STATUSES as any)[v] ?? v;
  if (key === 'unit_type' && typeof v === 'string') return (UNIT_TYPES as any)[v] ?? v;
  if (key === 'is_active') return v ? 'نعم' : 'لا';
  if (Array.isArray(v)) return v.length ? `${v.length} عنصر` : 'لا شيء';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** يعرض الفرق بين القيم السابقة والجديدة بصيغة مقروءة. */
export function describeChange(beforeJson: string | null, afterJson: string | null): { field: string; from: string; to: string }[] {
  const b = beforeJson ? JSON.parse(beforeJson) : {};
  const a = afterJson ? JSON.parse(afterJson) : {};
  if (!beforeJson) return [];
  return Object.keys(a).map((k) => ({ field: FIELD_LABELS[k] ?? k, from: fmtValue(k, b[k]), to: fmtValue(k, a[k]) }));
}
