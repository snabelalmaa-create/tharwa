-- المرحلة الخامسة: المساعد الذكي وبوابة المستأجر
-- ترحيل إضافي آمن: جداول جديدة وصلاحيات فقط، دون تعديل أو حذف أي بيانات قائمة.

-- ---------------------------------------------------------------------
-- سجل أسئلة المساعد (للمراجعة والحوكمة ولحساب الحد اليومي لاستخدام النموذج)
-- ---------------------------------------------------------------------
CREATE TABLE assistant_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id),
  day         TEXT NOT NULL,              -- تاريخ الرياض YYYY-MM-DD
  question    TEXT NOT NULL,
  mode        TEXT NOT NULL CHECK (mode IN ('ai','rules','none')),
  tools       TEXT,                       -- أسماء الأدوات المستخدمة (JSON)
  verified    INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0,1)),
  fallback    TEXT,                       -- سبب الرجوع للإجابة الآلية إن وُجد
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_assistant_log_user_day ON assistant_log(user_id, day);

-- ---------------------------------------------------------------------
-- حسابات بوابة المستأجر: منفصلة تماماً عن مستخدمي الإدارة
-- ---------------------------------------------------------------------
CREATE TABLE tenant_accounts (
  id                    TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL UNIQUE REFERENCES tenants(id),
  username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash         TEXT NOT NULL,
  is_active             INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  must_change_password  INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0,1)),
  failed_attempts       INTEGER NOT NULL DEFAULT 0,
  locked_until          TEXT,
  last_login_at         TEXT,
  created_by            TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  version               INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE tenant_sessions (
  id                  TEXT PRIMARY KEY,     -- sha256 للرمز؛ الرمز نفسه في الكوكي فقط
  account_id          TEXT NOT NULL REFERENCES tenant_accounts(id) ON DELETE CASCADE,
  created_at          TEXT NOT NULL,
  expires_at          TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  last_seen_at        TEXT NOT NULL,
  ip                  TEXT,
  user_agent          TEXT,
  revoked_at          TEXT
);
CREATE INDEX idx_tenant_sessions_account ON tenant_sessions(account_id);

-- مصدر طلب الصيانة: من الإدارة أو من بوابة المستأجر
ALTER TABLE maintenance_requests ADD COLUMN source TEXT NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','portal'));

-- ---------------------------------------------------------------------
-- الصلاحيات الافتراضية للمرحلة الخامسة (المدير يملك * تلقائياً)
-- ---------------------------------------------------------------------
INSERT INTO role_permissions (role_id, permission) VALUES
  ('role_supervisor', 'assistant.view'),
  ('role_property', 'assistant.view'),
  ('role_accountant', 'assistant.view'),
  ('role_collector', 'assistant.view'),
  ('role_viewer', 'assistant.view');
