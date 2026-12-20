-- =====================================================================
-- وقف الراجحي – المرحلة الأولى: الأساس
-- الإعدادات، المستخدمون والصلاحيات، الجلسات، سجل التدقيق،
-- العقارات (المباني) والأدوار والوحدات والمرفقات.
--
-- قواعد عامة:
--  * المعرّفات نصية (UUID) تُولَّد في التطبيق.
--  * التواريخ بصيغة ISO-8601 (UTC) والتواريخ المجردة YYYY-MM-DD ميلادي.
--  * المبالغ المالية أعداد صحيحة بالهللة (1 ريال = 100 هللة) لتجنب أخطاء الكسور.
--  * عمود version للتحكم في التزامن (Optimistic Locking).
-- =====================================================================

-- ---------------------------------------------------------------------
-- الإعدادات العامة (هوية النظام)
-- ---------------------------------------------------------------------
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by  TEXT
);

INSERT INTO settings (key, value) VALUES
  ('system_name',   'وقف الراجحي – إدارة العقارات والأصول الوقفية'),
  ('waqf_name',     'وقف الراجحي'),
  ('primary_color', '#0f5c4d'),
  ('accent_color',  '#b8893b'),
  ('logo_file_id',  '');

-- ---------------------------------------------------------------------
-- الأدوار والصلاحيات
-- الصلاحية بصيغة resource.action ، والرمز '*' يعني جميع الصلاحيات.
-- ---------------------------------------------------------------------
CREATE TABLE roles (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  is_system   INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE role_permissions (
  role_id     TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);

INSERT INTO roles (id, code, name, description, is_system) VALUES
  ('role_admin',      'admin',            'مدير النظام',      'صلاحيات كاملة على النظام', 1),
  ('role_supervisor', 'supervisor',       'الناظر / المشرف',  'اطلاع كامل واعتماد العمليات', 1),
  ('role_property',   'property_manager', 'مدير العقارات',    'إدارة المبنى والوحدات والمستأجرين والعقود', 1),
  ('role_accountant', 'accountant',       'المحاسب',          'المحاسبة والمصروفات والتقارير المالية', 1),
  ('role_collector',  'collector',        'مسؤول التحصيل',    'تسجيل التحصيلات وسندات القبض', 1),
  ('role_maint',      'maintenance',      'مسؤول الصيانة',    'إدارة طلبات الصيانة', 1),
  ('role_viewer',     'viewer',           'مستخدم للعرض فقط', 'اطلاع دون تعديل', 1);

INSERT INTO role_permissions (role_id, permission) VALUES
  ('role_admin', '*'),

  ('role_supervisor', 'dashboard.view'),
  ('role_supervisor', 'building.view'),  ('role_supervisor', 'building.print'), ('role_supervisor', 'building.export'),
  ('role_supervisor', 'units.view'),     ('role_supervisor', 'units.print'),    ('role_supervisor', 'units.export'), ('role_supervisor', 'units.approve'),
  ('role_supervisor', 'files.view'),
  ('role_supervisor', 'users.view'),
  ('role_supervisor', 'audit.view'),
  ('role_supervisor', 'settings.view'),

  ('role_property', 'dashboard.view'),
  ('role_property', 'building.view'), ('role_property', 'building.create'), ('role_property', 'building.update'), ('role_property', 'building.print'), ('role_property', 'building.export'),
  ('role_property', 'units.view'), ('role_property', 'units.create'), ('role_property', 'units.update'), ('role_property', 'units.delete'), ('role_property', 'units.print'), ('role_property', 'units.export'),
  ('role_property', 'files.view'), ('role_property', 'files.create'), ('role_property', 'files.delete'),

  ('role_accountant', 'dashboard.view'),
  ('role_accountant', 'building.view'), ('role_accountant', 'building.print'), ('role_accountant', 'building.export'),
  ('role_accountant', 'units.view'), ('role_accountant', 'units.print'), ('role_accountant', 'units.export'),
  ('role_accountant', 'files.view'),

  ('role_collector', 'dashboard.view'),
  ('role_collector', 'building.view'),
  ('role_collector', 'units.view'),

  ('role_maint', 'building.view'),
  ('role_maint', 'units.view'),
  ('role_maint', 'files.view'), ('role_maint', 'files.create'),

  ('role_viewer', 'dashboard.view'),
  ('role_viewer', 'building.view'),
  ('role_viewer', 'units.view'),
  ('role_viewer', 'files.view');

-- ---------------------------------------------------------------------
-- المستخدمون
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id                    TEXT PRIMARY KEY,
  username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name             TEXT NOT NULL,
  email                 TEXT,
  phone                 TEXT,
  role_id               TEXT NOT NULL REFERENCES roles(id),
  password_hash         TEXT NOT NULL,
  is_active             INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  must_change_password  INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  failed_attempts       INTEGER NOT NULL DEFAULT 0,
  locked_until          TEXT,
  last_login_at         TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  version               INTEGER NOT NULL DEFAULT 1
);

-- تخصيص صلاحيات لمستخدم بعينه: منح إضافي أو منع صريح يتقدم على صلاحيات الدور
CREATE TABLE user_permission_overrides (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  effect      TEXT NOT NULL CHECK (effect IN ('grant','deny')),
  PRIMARY KEY (user_id, permission)
);

-- الجلسات: يُخزَّن تجزئة SHA-256 للرمز وليس الرمز نفسه
CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  ip            TEXT,
  user_agent    TEXT,
  revoked_at    TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- ---------------------------------------------------------------------
-- سجل التدقيق: إلحاقي فقط، لا يقبل التعديل أو الحذف
-- ---------------------------------------------------------------------
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id     TEXT,
  username    TEXT,
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  summary     TEXT,
  before_json TEXT,
  after_json  TEXT,
  ip          TEXT
);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id);
CREATE INDEX idx_audit_at ON audit_log(at);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- ---------------------------------------------------------------------
-- العقارات (المباني) – جاهزة لاستيعاب أكثر من مبنى مستقبلاً
-- ---------------------------------------------------------------------
CREATE TABLE properties (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  property_type TEXT NOT NULL DEFAULT 'building' CHECK (property_type IN ('building','land','other')),
  city          TEXT,
  district      TEXT,
  address       TEXT,
  deed_number   TEXT,
  deed_date     TEXT,
  plot_number   TEXT,
  land_area_sqm REAL CHECK (land_area_sqm IS NULL OR land_area_sqm > 0),
  year_built    INTEGER CHECK (year_built IS NULL OR year_built BETWEEN 1800 AND 2200),
  description   TEXT,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  version       INTEGER NOT NULL DEFAULT 1
);

-- المبنى الافتراضي (دون افتراض أي عدد للأدوار أو الوحدات)
INSERT INTO properties (id, code, name) VALUES ('prop_main', 'B-01', 'مبنى وقف الراجحي');

CREATE TABLE floors (
  id          TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id),
  name        TEXT NOT NULL,
  level       INTEGER NOT NULL,           -- 0 = الأرضي، سالب = قبو
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  version     INTEGER NOT NULL DEFAULT 1,
  UNIQUE (property_id, level),
  UNIQUE (property_id, name)
);

-- ---------------------------------------------------------------------
-- الوحدات (شقق ومحلات)
-- status = الحالة التشغيلية التي يحددها المدير.
-- حالة "مؤجرة" لا تُدخل يدوياً، بل تُشتق من وجود عقد ساري (المرحلة الثانية).
-- بيانات المستأجر/المنشأة/السجل التجاري لا تُخزن هنا بل في المستأجر والعقد
-- منعاً لتكرار المعلومات.
-- ---------------------------------------------------------------------
CREATE TABLE units (
  id                  TEXT PRIMARY KEY,
  property_id         TEXT NOT NULL REFERENCES properties(id),
  floor_id            TEXT NOT NULL REFERENCES floors(id),
  unit_type           TEXT NOT NULL CHECK (unit_type IN ('apartment','shop')),
  unit_number         TEXT NOT NULL,
  area_sqm            REAL CHECK (area_sqm IS NULL OR area_sqm > 0),
  status              TEXT NOT NULL DEFAULT 'available'
                        CHECK (status IN ('available','reserved','maintenance','unavailable')),
  annual_rent_halalas INTEGER CHECK (annual_rent_halalas IS NULL OR annual_rent_halalas >= 0),
  electricity_meter   TEXT,
  water_meter         TEXT,
  -- خاص بالشقق
  rooms               INTEGER CHECK (rooms IS NULL OR rooms >= 0),
  bathrooms           INTEGER CHECK (bathrooms IS NULL OR bathrooms >= 0),
  -- خاص بالمحلات
  allowed_activity    TEXT,
  usage_terms         TEXT,
  notes               TEXT,
  is_archived         INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by          TEXT,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by          TEXT,
  version             INTEGER NOT NULL DEFAULT 1,
  CHECK (unit_type = 'apartment' OR (rooms IS NULL AND bathrooms IS NULL)),
  CHECK (unit_type = 'shop' OR (allowed_activity IS NULL AND usage_terms IS NULL))
);
-- رقم الوحدة فريد داخل المبنى (للوحدات غير المؤرشفة)
CREATE UNIQUE INDEX uq_units_number ON units(property_id, unit_number) WHERE is_archived = 0;
CREATE INDEX idx_units_floor ON units(floor_id);

-- الوحدة يجب أن تتبع دوراً من نفس المبنى
CREATE TRIGGER units_floor_property_ins BEFORE INSERT ON units
WHEN (SELECT property_id FROM floors WHERE id = NEW.floor_id) IS NOT NEW.property_id
BEGIN SELECT RAISE(ABORT, 'floor does not belong to property'); END;
CREATE TRIGGER units_floor_property_upd BEFORE UPDATE OF floor_id, property_id ON units
WHEN (SELECT property_id FROM floors WHERE id = NEW.floor_id) IS NOT NEW.property_id
BEGIN SELECT RAISE(ABORT, 'floor does not belong to property'); END;

-- ---------------------------------------------------------------------
-- المرفقات (المحتوى في R2 والبيانات الوصفية هنا) – حذف منطقي فقط
-- ---------------------------------------------------------------------
CREATE TABLE files (
  id           TEXT PRIMARY KEY,
  r2_key       TEXT NOT NULL UNIQUE,
  entity       TEXT NOT NULL,          -- unit, property, settings, ...
  entity_id    TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'document' CHECK (category IN ('photo','document','logo')),
  filename     TEXT NOT NULL,
  mime_type    TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256       TEXT NOT NULL,
  uploaded_by  TEXT REFERENCES users(id),
  uploaded_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at   TEXT,
  deleted_by   TEXT
);
CREATE INDEX idx_files_entity ON files(entity, entity_id);

-- ---------------------------------------------------------------------
-- حارس الدفعات الذرية: إدراج صف هنا يفشل دائماً، فيُلغي الدفعة كاملة.
-- يُستخدم بعد UPDATE مشروط بالإصدار: إذا لم يتغير أي صف (تعارض تزامن)
-- تُلغى جميع جمل الدفعة (التعديل + سجل التدقيق + الجداول التابعة).
-- ---------------------------------------------------------------------
CREATE TABLE _batch_guard (
  ok INTEGER NOT NULL CONSTRAINT version_conflict CHECK (ok = 1)
);
