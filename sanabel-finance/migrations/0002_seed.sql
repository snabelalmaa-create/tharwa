-- بيانات مرجعية فقط (المؤسسة، الفرع، الأدوار، دليل الحسابات).
-- لا توجد أي أرصدة أو حركات هنا. الأرصدة الافتتاحية تُدخل من شاشة التهيئة وتُعتمد.

-- حالة الرصيد الافتتاحي لكل حساب نقدي/مستحق: pending = غير مكتمل (لا يُعتبر صفراً)
CREATE TABLE opening_status (
  account_id  INTEGER PRIMARY KEY REFERENCES accounts(id),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','set')),
  entry_id    TEXT REFERENCES journal_entries(id),
  note        TEXT,
  set_by      TEXT,
  set_at      TEXT
);

INSERT INTO entities (id, name_ar, vat_number) VALUES (1, 'أسواق سنابل المع المركزية', '311174789100003');
INSERT INTO branches (id, entity_id, name_ar, smart_warehouse_id) VALUES (1, 1, 'سنابل ألمع', 1);

INSERT INTO settings (key, value_json, updated_by) VALUES
  ('go_live_date',            '"2026-12-01"', 'system'),
  ('timezone',                '"Asia/Riyadh"', 'system'),
  ('ledger.maker_checker',    'true', 'system'),
  ('savings.daily_target_h',  '700000', 'system'),
  ('vat.period_months',       '3', 'system'),
  ('shift.allowed_shortage_h','500', 'system');

INSERT INTO counters (name, value) VALUES ('journal', 0);

-- ===================== الأدوار =====================
INSERT INTO roles (id, name_ar, requires_totp) VALUES
  ('admin',      'مدير النظام', 1),
  ('manager',    'المدير', 0),
  ('accountant', 'المحاسب', 1),
  ('cashbox',    'أمين الصندوق', 0),
  ('custody',    'صاحب العهدة', 0),
  ('viewer',     'مطّلع', 0);

-- الأقسام: dashboard, ledger, accounts, opening, reports, users, audit, settings
-- مدير النظام: كل شيء
INSERT INTO role_permissions (role_id, section, action) VALUES
  ('admin','dashboard','view'),
  ('admin','dashboard','add'),
  ('admin','dashboard','edit'),
  ('admin','dashboard','approve'),
  ('admin','dashboard','print'),
  ('admin','ledger','view'),
  ('admin','ledger','add'),
  ('admin','ledger','edit'),
  ('admin','ledger','approve'),
  ('admin','ledger','print'),
  ('admin','accounts','view'),
  ('admin','accounts','add'),
  ('admin','accounts','edit'),
  ('admin','accounts','approve'),
  ('admin','accounts','print'),
  ('admin','opening','view'),
  ('admin','opening','add'),
  ('admin','opening','edit'),
  ('admin','opening','approve'),
  ('admin','opening','print'),
  ('admin','reports','view'),
  ('admin','reports','add'),
  ('admin','reports','edit'),
  ('admin','reports','approve'),
  ('admin','reports','print'),
  ('admin','users','view'),
  ('admin','users','add'),
  ('admin','users','edit'),
  ('admin','users','approve'),
  ('admin','users','print'),
  ('admin','audit','view'),
  ('admin','audit','add'),
  ('admin','audit','edit'),
  ('admin','audit','approve'),
  ('admin','audit','print'),
  ('admin','settings','view'),
  ('admin','settings','add'),
  ('admin','settings','edit'),
  ('admin','settings','approve'),
  ('admin','settings','print');

-- المدير: اطلاع كامل + اعتماد + إضافة
INSERT INTO role_permissions (role_id, section, action) VALUES
  ('manager','dashboard','view'),('manager','dashboard','print'),
  ('manager','ledger','view'),('manager','ledger','add'),('manager','ledger','approve'),('manager','ledger','print'),
  ('manager','accounts','view'),('manager','accounts','print'),
  ('manager','opening','view'),('manager','opening','add'),('manager','opening','approve'),
  ('manager','reports','view'),('manager','reports','print'),
  ('manager','audit','view');

-- المحاسب: إدخال وتعديل المسودات واعتماد (مع فصل المُدخل عن المعتمد)
INSERT INTO role_permissions (role_id, section, action) VALUES
  ('accountant','dashboard','view'),('accountant','dashboard','print'),
  ('accountant','ledger','view'),('accountant','ledger','add'),('accountant','ledger','edit'),('accountant','ledger','approve'),('accountant','ledger','print'),
  ('accountant','accounts','view'),('accountant','accounts','print'),
  ('accountant','opening','view'),('accountant','opening','add'),('accountant','opening','approve'),
  ('accountant','reports','view'),('accountant','reports','print'),
  ('accountant','audit','view');

-- أمين الصندوق وصاحب العهدة: اطلاع على حساباتهم فقط (عبر user_scopes)
INSERT INTO role_permissions (role_id, section, action) VALUES
  ('cashbox','dashboard','view'),('cashbox','accounts','view'),('cashbox','ledger','view'),
  ('custody','dashboard','view'),('custody','accounts','view'),('custody','ledger','view'),
  ('viewer','dashboard','view'),('viewer','reports','view');

-- ===================== دليل الحسابات =====================
INSERT INTO accounts (id, entity_id, code, name_ar, class, kind, liquidity, holds_real_money, custodian_label, is_active, is_system) VALUES
  -- أموال فعلية
  (1101, 1, '1101', 'صندوق أحمد الشريمي',            'asset', 'cash',               'actual',     1, 'احمد الشريمي', 1, 1),
  (1102, 1, '1102', 'عهدة المشتريات — رائد',         'asset', 'custody',            'actual',     1, 'رائد',          1, 1),
  (1111, 1, '1111', 'بنك الراجحي — الحساب التشغيلي', 'asset', 'bank',               'actual',     1, NULL,            1, 1),
  (1112, 1, '1112', 'بنك الراجحي — حساب الادخار',    'asset', 'savings',            'actual',     1, NULL,            1, 1),
  -- أموال في الطريق
  (1131, 1, '1131', 'نقدية ورديات بانتظار التسليم',  'asset', 'cash_in_transit',    'in_transit', 0, NULL,            1, 1),
  (1132, 1, '1132', 'إيداعات نقدية في الطريق',       'asset', 'deposit_in_transit', 'in_transit', 0, NULL,            1, 1),
  -- مستحقات
  (1121, 1, '1121', 'مستحقات الشبكة — نيولوب',       'asset', 'receivable_card',    'receivable', 0, NULL,            1, 1),
  (1122, 1, '1122', 'مستحقات الشبكة — جيديا',        'asset', 'receivable_card',    'receivable', 0, NULL,            1, 1),
  (1123, 1, '1123', 'مستحقات تمارا (متوقفة)',        'asset', 'receivable_tamara',  'receivable', 0, NULL,            0, 1),
  (1141, 1, '1141', 'ذمم العملاء (الآجل)',           'asset', 'ar',                 'receivable', 0, NULL,            1, 1),
  -- أصول أخرى
  (1151, 1, '1151', 'المخزون (جرد دوري)',            'asset', 'inventory',          'none',       0, NULL,            1, 1),
  (1161, 1, '1161', 'ضريبة القيمة المضافة — مدخلات', 'asset', 'vat_input',          'none',       0, NULL,            1, 1),
  -- التزامات
  (2101, 1, '2101', 'ذمم الموردين',                  'liability', 'ap',             'none',       0, NULL,            1, 1),
  (2201, 1, '2201', 'ضريبة القيمة المضافة — مخرجات', 'liability', 'vat_output',     'none',       0, NULL,            1, 1),
  (2202, 1, '2202', 'ضريبة القيمة المضافة — مستحقة للفترات السابقة', 'liability', 'vat_payable', 'none', 0, NULL,    1, 1),
  -- حقوق الملكية
  (3101, 1, '3101', 'رأس المال والأرصدة الافتتاحية', 'equity', 'equity_opening',    'none',       0, NULL,            1, 1),
  (3201, 1, '3201', 'مسحوبات المالك',                'equity', 'drawings',          'none',       0, NULL,            1, 1),
  -- إيرادات
  (4101, 1, '4101', 'المبيعات',                      'revenue', 'sales',            'none',       0, NULL,            1, 1),
  (4102, 1, '4102', 'مردودات وخصومات المبيعات',      'revenue', 'sales_contra',     'none',       0, NULL,            1, 1),
  (4901, 1, '4901', 'زيادات الصناديق',               'revenue', 'cash_over',        'none',       0, NULL,            1, 1),
  -- مصروفات
  (5101, 1, '5101', 'المشتريات',                     'expense', 'purchases',        'none',       0, NULL,            1, 1),
  (5201, 1, '5201', 'رسوم الشبكات',                  'expense', 'card_fees',        'none',       0, NULL,            1, 1),
  (5301, 1, '5301', 'مصروفات تشغيلية',               'expense', 'opex',             'none',       0, NULL,            1, 1),
  (5901, 1, '5901', 'عجز الصناديق',                  'expense', 'cash_short',       'none',       0, NULL,            1, 1);

-- كل حساب مالي يبدأ «غير مكتمل» حتى يُعتمد رصيده الافتتاحي
INSERT INTO opening_status (account_id, status)
  SELECT id, 'pending' FROM accounts WHERE class IN ('asset','liability') AND is_active = 1;

-- تمارا: قرار الإدارة رصيدها صفر (موثّق، وليس افتراضاً)
INSERT INTO opening_status (account_id, status, note, set_by, set_at)
  VALUES (1123, 'set', 'قرار الإدارة: تمارا متوقفة ورصيدها صفر', 'system', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
