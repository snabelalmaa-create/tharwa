import { displayStatusOf, type DisplayStatus, type UnitFlag, type UnitStatus } from '../../shared/domain';

/**
 * المكان الوحيد لاشتقاق حالة الوحدة المعروضة.
 * المرحلة الأولى: لا توجد عقود بعد، فتُشتق الحالة من الحالة التشغيلية فقط.
 * المرحلة الثانية: يُمرَّر هنا العقد الساري والمتأخرات لاشتقاق "مؤجرة" والتنبيهات.
 */
export function decorateUnit<T extends { status: UnitStatus }>(u: T): T & { display_status: DisplayStatus; flags: UnitFlag[] } {
  return { ...u, display_status: displayStatusOf(u.status, false), flags: [] };
}

export const UNIT_SELECT = `
  u.id, u.property_id, u.floor_id, f.name AS floor_name, f.level AS floor_level,
  u.unit_type, u.unit_number, u.area_sqm, u.status, u.annual_rent_halalas,
  u.electricity_meter, u.water_meter, u.rooms, u.bathrooms, u.allowed_activity, u.usage_terms,
  u.notes, u.is_archived, u.created_at, u.updated_at, u.version`;
