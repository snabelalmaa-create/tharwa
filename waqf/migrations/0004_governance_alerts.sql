-- =====================================================================
-- المرحلة الرابعة: الحوكمة الوقفية، التنبيهات، اعتماد المصروفات، تقييم الموردين
-- ترحيل إضافي آمن: لا يحذف أي بيانات؛ المصروفات الحالية تُعد معتمدة.
-- =====================================================================

-- ---------------------------------------------------------------------
-- اعتماد المصروفات
-- pending: ينتظر الاعتماد (لا يُدفع ولا يُرحّل) | approved | rejected
-- ---------------------------------------------------------------------
ALTER TABLE expenses ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'
  CHECK (approval_status IN ('pending','approved','rejected'));
ALTER TABLE expenses ADD COLUMN approved_by TEXT;
ALTER TABLE expenses ADD COLUMN approved_by_name TEXT;
ALTER TABLE expenses ADD COLUMN approved_at TEXT;
ALTER TABLE expenses ADD COLUMN approval_note TEXT;

-- القرار يُتخذ مرة واحدة فقط (من pending)
CREATE TRIGGER expenses_approval_once BEFORE UPDATE OF approval_status ON expenses
WHEN OLD.approval_status <> 'pending' OR NEW.approval_status = 'pending'
BEGIN SELECT RAISE(ABORT, 'expense_immutable'); END;

-- لا دفع لمصروف غير معتمد
CREATE TRIGGER payments_require_approval BEFORE INSERT ON expense_payments
WHEN (SELECT approval_status FROM expenses WHERE id = NEW.expense_id) <> 'approved'
BEGIN SELECT RAISE(ABORT, 'expense_not_approved'); END;

DROP VIEW v_expenses;
CREATE VIEW v_expenses AS
  SELECT e.*,
    COALESCE((SELECT SUM(p.amount_halalas) FROM expense_payments p WHERE p.expense_id = e.id AND p.voided_at IS NULL), 0) AS paid_halalas
  FROM expenses e;

-- ---------------------------------------------------------------------
-- تقييم أداء المورد عند إنجاز طلب الصيانة (1–5، اختياري)
-- ---------------------------------------------------------------------
ALTER TABLE maintenance_requests ADD COLUMN vendor_rating INTEGER CHECK (vendor_rating IS NULL OR vendor_rating BETWEEN 1 AND 5);

-- ---------------------------------------------------------------------
-- الحوكمة الوقفية: وثائق وقرارات ومحاضر والتزامات
-- kind: deed وثيقة الوقف | nazara النظارة والإدارة | decision قرار | minutes محضر اجتماع
--       approval موافقة | obligation التزام وقفي | document مستند رسمي | report تقرير دوري
-- status: active | done (للالتزامات المنفذة) | archived
-- ---------------------------------------------------------------------
INSERT INTO sequences (key, prefix, value) VALUES ('governance', 'GV-', 0);

CREATE TABLE governance_records (
  id              TEXT PRIMARY KEY,
  record_number   TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('deed','nazara','decision','minutes','approval','obligation','document','report')),
  title           TEXT NOT NULL,
  reference       TEXT,
  record_date     TEXT NOT NULL,
  due_date        TEXT,
  recurrence      TEXT NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','monthly','quarterly','semiannual','annual')),
  amount_halalas  INTEGER CHECK (amount_halalas IS NULL OR amount_halalas >= 0),
  party           TEXT,
  description     TEXT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','archived')),
  completed_at    TEXT,
  completed_by_name TEXT,
  completion_note TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  created_by      TEXT,
  created_by_name TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (kind <> 'obligation' OR due_date IS NOT NULL)
);
CREATE INDEX idx_gov_kind ON governance_records(kind);
CREATE INDEX idx_gov_due ON governance_records(due_date) WHERE due_date IS NOT NULL;
-- السجلات الحوكمية لا تُحذف (تُؤرشف فقط)
CREATE TRIGGER governance_no_delete BEFORE DELETE ON governance_records BEGIN SELECT RAISE(ABORT, 'governance_immutable'); END;

-- ---------------------------------------------------------------------
-- حالة التنبيهات لكل مستخدم (مقروء/مُخفى). التنبيهات نفسها تُحسب من البيانات الفعلية.
-- alert_key حتمي (مثل expiry:30:<contract_id>) فيعود التنبيه إذا تغير مستواه.
-- ---------------------------------------------------------------------
CREATE TABLE notification_state (
  user_id    TEXT NOT NULL REFERENCES users(id),
  alert_key  TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('read','dismissed')),
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, alert_key)
);

-- ---------------------------------------------------------------------
-- الصلاحيات الافتراضية للمرحلة الرابعة
-- ---------------------------------------------------------------------
INSERT INTO role_permissions (role_id, permission) VALUES
  ('role_supervisor', 'reports.view'), ('role_supervisor', 'reports.print'), ('role_supervisor', 'reports.export'),
  ('role_supervisor', 'governance.view'), ('role_supervisor', 'governance.create'), ('role_supervisor', 'governance.update'), ('role_supervisor', 'governance.approve'),
  ('role_property', 'reports.view'), ('role_property', 'reports.print'), ('role_property', 'reports.export'),
  ('role_accountant', 'reports.view'), ('role_accountant', 'reports.print'), ('role_accountant', 'reports.export'),
  ('role_accountant', 'governance.view'),
  ('role_collector', 'reports.view'), ('role_collector', 'reports.print'),
  ('role_maint', 'reports.view'),
  ('role_viewer', 'reports.view'), ('role_viewer', 'governance.view');
