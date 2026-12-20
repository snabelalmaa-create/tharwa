// كتالوج الصلاحيات – مشترك بين الخادم والواجهة.
// الموارد غير المفعلة بعد (مراحل لاحقة) تُضاف هنا عند تنفيذها فقط.

export const ACTIONS = {
  view: 'عرض',
  create: 'إضافة',
  update: 'تعديل',
  delete: 'حذف',
  approve: 'اعتماد',
  print: 'طباعة',
  export: 'تصدير',
} as const;
export type Action = keyof typeof ACTIONS;

export const RESOURCES: Record<string, { label: string; actions: Action[] }> = {
  dashboard: { label: 'لوحة التحكم', actions: ['view'] },
  building: { label: 'المبنى والأدوار', actions: ['view', 'create', 'update', 'delete', 'print', 'export'] },
  units: { label: 'الوحدات (الشقق والمحلات)', actions: ['view', 'create', 'update', 'delete', 'approve', 'print', 'export'] },
  tenants: { label: 'المستأجرون', actions: ['view', 'create', 'update', 'delete', 'print', 'export'] },
  contracts: { label: 'العقود', actions: ['view', 'create', 'update', 'approve', 'print', 'export'] },
  collections: { label: 'التحصيل وسندات القبض', actions: ['view', 'create', 'approve', 'print', 'export'] },
  accounting: { label: 'المحاسبة (الدليل والقيود والتقارير المالية)', actions: ['view', 'create', 'approve', 'print', 'export'] },
  expenses: { label: 'المصروفات وسندات الصرف والتأمينات', actions: ['view', 'create', 'approve', 'print', 'export'] },
  vendors: { label: 'الموردون', actions: ['view', 'create', 'update', 'delete', 'export'] },
  maintenance: { label: 'طلبات الصيانة', actions: ['view', 'create', 'update', 'approve', 'export'] },
  reports: { label: 'مركز التقارير', actions: ['view', 'print', 'export'] },
  governance: { label: 'الحوكمة الوقفية (الوثائق والقرارات والالتزامات)', actions: ['view', 'create', 'update', 'approve'] },
  assistant: { label: 'المساعد الذكي (قراءة فقط ضمن صلاحيات المستخدم)', actions: ['view'] },
  files: { label: 'المرفقات والصور', actions: ['view', 'create', 'delete'] },
  users: { label: 'المستخدمون والصلاحيات', actions: ['view', 'create', 'update', 'delete'] },
  settings: { label: 'إعدادات النظام والهوية', actions: ['view', 'update'] },
  audit: { label: 'سجل التدقيق', actions: ['view', 'export'] },
  backup: { label: 'النسخ الاحتياطي', actions: ['export'] },
};

export const ALL_PERMISSIONS: string[] = Object.entries(RESOURCES).flatMap(([r, def]) =>
  def.actions.map((a) => `${r}.${a}`),
);

export function isKnownPermission(p: string): boolean {
  return p === '*' || ALL_PERMISSIONS.includes(p);
}

/** يحسب الصلاحيات الفعلية: صلاحيات الدور + المنح − المنع. */
export function effectivePermissions(
  rolePerms: string[],
  overrides: { permission: string; effect: 'grant' | 'deny' }[],
): string[] {
  const set = new Set<string>(rolePerms.includes('*') ? ALL_PERMISSIONS : rolePerms.filter((p) => ALL_PERMISSIONS.includes(p)));
  for (const o of overrides) {
    if (!ALL_PERMISSIONS.includes(o.permission)) continue;
    if (o.effect === 'grant') set.add(o.permission);
  }
  for (const o of overrides) if (o.effect === 'deny') set.delete(o.permission);
  return [...set].sort();
}
