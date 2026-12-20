-- =====================================================================
-- وقف الراجحي – المرحلة الثالثة: المحاسبة (القيد المزدوج)، المصروفات، الموردون، الصيانة، التأمينات
-- مبادئ:
--  * القيود تُولَّد من العمليات الفعلية بمحرك ترحيل متكرر الأمان: لكل مصدر قيد واحد فقط (فهرس فريد).
--  * القيد المرحّل لا يُعدَّل ولا يُحذف (مشغلات). التصحيح بقيد عكسي موثق.
--  * كل قيد متوازن (مجموع المدين = مجموع الدائن) ويُتحقق منه داخل الدفعة الذرية.
--  * الإيراد يُعترف به عند استحقاق الدفعة، والمقبوض قبل الاستحقاق إيراد مقدم، والتأمين التزام مستقل.
--  * الملفات تُحفظ في D1 (قطع Base64) عند عدم ربط R2 – دون أي تكلفة إضافية.
-- =====================================================================

-- ---------------------------------------------------------------------
-- تخزين الملفات داخل D1
-- ---------------------------------------------------------------------
ALTER TABLE files ADD COLUMN storage TEXT NOT NULL DEFAULT 'r2' CHECK (storage IN ('r2','d1'));
CREATE TABLE file_chunks (
  storage_key TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  data        TEXT NOT NULL,
  PRIMARY KEY (storage_key, seq)
);

INSERT INTO sequences (key, prefix, value) VALUES
  ('journal', 'JE-', 0), ('expense', 'EX-', 0), ('payment', 'PV-', 0), ('deposit', 'DP-', 0), ('maintenance', 'MR-', 0);

-- ---------------------------------------------------------------------
-- دليل الحسابات
-- system_key: حسابات يستخدمها محرك الترحيل ولا يُرحّل إليها يدوياً (ما عدا النقدية والإيرادات الأخرى)
-- ---------------------------------------------------------------------
CREATE TABLE accounts (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  parent_id   TEXT REFERENCES accounts(id),
  is_group    INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0,1)),
  system_key  TEXT UNIQUE,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  description TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_accounts_parent ON accounts(parent_id);

-- الحساب الفرعي يتبع نوع الحساب الرئيسي، والرئيسي يجب أن يكون تجميعياً
CREATE TRIGGER accounts_parent_check BEFORE INSERT ON accounts
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts p WHERE p.id = NEW.parent_id AND p.is_group = 1 AND p.type = NEW.type)
BEGIN SELECT RAISE(ABORT, 'account_parent_invalid'); END;
CREATE TRIGGER accounts_parent_check_upd BEFORE UPDATE OF parent_id, type ON accounts
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts p WHERE p.id = NEW.parent_id AND p.is_group = 1 AND p.type = NEW.type)
BEGIN SELECT RAISE(ABORT, 'account_parent_invalid'); END;

INSERT INTO accounts (id, code, name, type, parent_id, is_group, system_key) VALUES
  ('acc_1',    '1',    'الأصول',                          'asset',     NULL,    1, NULL),
  ('acc_11',   '11',   'النقدية والبنوك',                  'asset',     'acc_1', 1, 'cash_group'),
  ('acc_12',   '12',   'الذمم والأرصدة المدينة',           'asset',     'acc_1', 1, NULL),
  ('acc_1201', '1201', 'ذمم المستأجرين',                   'asset',     'acc_12', 0, 'ar'),
  ('acc_1202', '1202', 'مصروفات مدفوعة مقدماً',            'asset',     'acc_12', 0, NULL),
  ('acc_13',   '13',   'الأصول الثابتة',                   'asset',     'acc_1', 1, NULL),
  ('acc_1301', '1301', 'المباني',                          'asset',     'acc_13', 0, NULL),
  ('acc_1302', '1302', 'الأثاث والمعدات',                  'asset',     'acc_13', 0, NULL),
  ('acc_2',    '2',    'الخصوم',                           'liability', NULL,    1, NULL),
  ('acc_2101', '2101', 'تأمينات المستأجرين المستردة',      'liability', 'acc_2', 0, 'deposits'),
  ('acc_2102', '2102', 'إيرادات إيجار مقدمة',              'liability', 'acc_2', 0, 'advance'),
  ('acc_2103', '2103', 'ذمم الموردين',                     'liability', 'acc_2', 0, 'payables'),
  ('acc_2104', '2104', 'مستحقات أخرى',                     'liability', 'acc_2', 0, NULL),
  ('acc_3',    '3',    'حقوق الوقف',                       'equity',    NULL,    1, NULL),
  ('acc_3101', '3101', 'رأس مال الوقف والأرصدة الافتتاحية', 'equity',    'acc_3', 0, 'equity'),
  ('acc_3102', '3102', 'الفائض المتراكم',                  'equity',    'acc_3', 0, NULL),
  ('acc_4',    '4',    'الإيرادات',                        'revenue',   NULL,    1, NULL),
  ('acc_4101', '4101', 'إيرادات إيجار الشقق',              'revenue',   'acc_4', 0, 'rev_apartment'),
  ('acc_4102', '4102', 'إيرادات إيجار المحلات',            'revenue',   'acc_4', 0, 'rev_shop'),
  ('acc_4103', '4103', 'إيرادات أخرى',                     'revenue',   'acc_4', 0, 'rev_other'),
  ('acc_5',    '5',    'المصروفات',                        'expense',   NULL,    1, NULL),
  ('acc_51',   '51',   'مصروفات التشغيل',                  'expense',   'acc_5', 1, NULL),
  ('acc_5101', '5101', 'الصيانة والإصلاحات',               'expense',   'acc_51', 0, 'exp_maintenance'),
  ('acc_5102', '5102', 'الكهرباء والمياه',                 'expense',   'acc_51', 0, NULL),
  ('acc_5103', '5103', 'النظافة والأمن',                   'expense',   'acc_51', 0, NULL),
  ('acc_5104', '5104', 'الرواتب والأجور',                  'expense',   'acc_51', 0, NULL),
  ('acc_5105', '5105', 'الرسوم الحكومية والتراخيص',        'expense',   'acc_51', 0, NULL),
  ('acc_5106', '5106', 'التأمين على المبنى',               'expense',   'acc_51', 0, NULL),
  ('acc_5107', '5107', 'أتعاب الإدارة والخدمات المهنية',   'expense',   'acc_51', 0, NULL),
  ('acc_5108', '5108', 'مصروفات بنكية',                    'expense',   'acc_51', 0, NULL),
  ('acc_5109', '5109', 'مصروفات أخرى',                     'expense',   'acc_51', 0, NULL),
  ('acc_52',   '52',   'مصارف الوقف',                      'expense',   'acc_5', 1, NULL),
  ('acc_5201', '5201', 'توزيعات على المستفيدين',           'expense',   'acc_52', 0, NULL);

-- ربط الصناديق والحسابات البنكية بحسابات نقدية في الدليل (1101، 1102، …)
ALTER TABLE cash_accounts ADD COLUMN gl_account_id TEXT REFERENCES accounts(id);
INSERT INTO accounts (id, code, name, type, parent_id, is_group)
  SELECT 'acc_ca_' || id, CAST(1100 + ROW_NUMBER() OVER (ORDER BY CASE id WHEN 'cash_main' THEN 0 ELSE 1 END, created_at) AS TEXT), name, 'asset', 'acc_11', 0
  FROM cash_accounts;
UPDATE cash_accounts SET gl_account_id = 'acc_ca_' || id;

-- ---------------------------------------------------------------------
-- القيود اليومية
-- ---------------------------------------------------------------------
CREATE TABLE journal_entries (
  id                TEXT PRIMARY KEY,
  entry_number      TEXT NOT NULL UNIQUE,
  entry_date        TEXT NOT NULL,
  description       TEXT NOT NULL,
  source_type       TEXT NOT NULL CHECK (source_type IN (
                      'manual','accrual','charge_cancel','receipt','receipt_void',
                      'expense','expense_void','payment','payment_void','deposit','deposit_void','reversal')),
  source_id         TEXT,
  reverses_entry_id TEXT UNIQUE REFERENCES journal_entries(id),
  total_halalas     INTEGER NOT NULL CHECK (total_halalas > 0),
  created_by        TEXT,
  created_by_name   TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- لكل عملية مصدر قيد واحد فقط: يمنع تكرار الإيراد أو التحصيل مهما تكرر الترحيل
CREATE UNIQUE INDEX uq_journal_source ON journal_entries(source_type, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX idx_journal_date ON journal_entries(entry_date);

CREATE TABLE journal_lines (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id       TEXT NOT NULL REFERENCES journal_entries(id),
  account_id     TEXT NOT NULL REFERENCES accounts(id),
  debit_halalas  INTEGER NOT NULL DEFAULT 0 CHECK (debit_halalas >= 0),
  credit_halalas INTEGER NOT NULL DEFAULT 0 CHECK (credit_halalas >= 0),
  description    TEXT,
  unit_id        TEXT,
  contract_id    TEXT,
  tenant_id      TEXT,
  vendor_id      TEXT,
  charge_id      TEXT,
  CHECK ((debit_halalas > 0 AND credit_halalas = 0) OR (credit_halalas > 0 AND debit_halalas = 0))
);
CREATE INDEX idx_lines_entry ON journal_lines(entry_id);
CREATE INDEX idx_lines_account ON journal_lines(account_id);
CREATE INDEX idx_lines_charge ON journal_lines(charge_id) WHERE charge_id IS NOT NULL;
CREATE INDEX idx_lines_vendor ON journal_lines(vendor_id) WHERE vendor_id IS NOT NULL;

-- لا ترحيل إلى حساب تجميعي أو موقوف
CREATE TRIGGER journal_lines_postable BEFORE INSERT ON journal_lines
WHEN NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.account_id AND a.is_group = 0 AND a.is_active = 1)
BEGIN SELECT RAISE(ABORT, 'account_not_postable'); END;

-- القيود المرحّلة غير قابلة للتعديل أو الحذف
CREATE TRIGGER journal_entries_no_update BEFORE UPDATE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal_immutable'); END;
CREATE TRIGGER journal_entries_no_delete BEFORE DELETE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal_immutable'); END;
CREATE TRIGGER journal_lines_no_update BEFORE UPDATE ON journal_lines BEGIN SELECT RAISE(ABORT, 'journal_immutable'); END;
CREATE TRIGGER journal_lines_no_delete BEFORE DELETE ON journal_lines BEGIN SELECT RAISE(ABORT, 'journal_immutable'); END;

-- ---------------------------------------------------------------------
-- الموردون ومقدمو الخدمات
-- ---------------------------------------------------------------------
CREATE TABLE vendors (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  vendor_type    TEXT NOT NULL DEFAULT 'company' CHECK (vendor_type IN ('company','individual')),
  service        TEXT,
  cr_number      TEXT,
  vat_number     TEXT,
  mobile         TEXT,
  email          TEXT,
  contact_person TEXT,
  bank_name      TEXT,
  iban           TEXT,
  notes          TEXT,
  is_archived    INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
  version        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX uq_vendors_cr ON vendors(cr_number) WHERE cr_number IS NOT NULL;

-- ---------------------------------------------------------------------
-- طلبات الصيانة
-- ---------------------------------------------------------------------
CREATE TABLE maintenance_requests (
  id               TEXT PRIMARY KEY,
  request_number   TEXT NOT NULL UNIQUE,
  property_id      TEXT NOT NULL REFERENCES properties(id),
  unit_id          TEXT REFERENCES units(id),
  title            TEXT NOT NULL,
  description      TEXT,
  category         TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('plumbing','electrical','ac','carpentry','painting','cleaning','elevator','other')),
  priority         TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','on_hold','completed','cancelled')),
  reported_by      TEXT,
  tenant_id        TEXT REFERENCES tenants(id),
  reported_on      TEXT NOT NULL,
  assigned_user_id TEXT REFERENCES users(id),
  vendor_id        TEXT REFERENCES vendors(id),
  scheduled_date   TEXT,
  estimated_cost_halalas INTEGER CHECK (estimated_cost_halalas IS NULL OR estimated_cost_halalas >= 0),
  completed_on     TEXT,
  resolution       TEXT,
  -- 1 = الطلب حوّل حالة الوحدة إلى "صيانة" ويعيدها "متاحة" عند الإنجاز أو الإلغاء
  unit_blocked     INTEGER NOT NULL DEFAULT 0 CHECK (unit_blocked IN (0,1)),
  version          INTEGER NOT NULL DEFAULT 1,
  created_by       TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_maint_unit ON maintenance_requests(unit_id);
CREATE INDEX idx_maint_status ON maintenance_requests(status);

CREATE TABLE maintenance_updates (
  id          TEXT PRIMARY KEY,
  request_id  TEXT NOT NULL REFERENCES maintenance_requests(id),
  kind        TEXT NOT NULL CHECK (kind IN ('created','status','comment','update')),
  status_from TEXT,
  status_to   TEXT,
  body        TEXT,
  user_id     TEXT,
  username    TEXT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_maint_updates ON maintenance_updates(request_id);

-- ---------------------------------------------------------------------
-- المصروفات (فواتير) وسندات الصرف (المدفوعات)
-- ---------------------------------------------------------------------
CREATE TABLE expenses (
  id              TEXT PRIMARY KEY,
  expense_number  TEXT NOT NULL UNIQUE,
  expense_date    TEXT NOT NULL,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  vendor_id       TEXT REFERENCES vendors(id),
  property_id     TEXT REFERENCES properties(id),
  unit_id         TEXT REFERENCES units(id),
  maintenance_id  TEXT REFERENCES maintenance_requests(id),
  description     TEXT NOT NULL,
  invoice_number  TEXT,
  amount_halalas  INTEGER NOT NULL CHECK (amount_halalas > 0),
  vat_halalas     INTEGER NOT NULL DEFAULT 0 CHECK (vat_halalas >= 0),
  notes           TEXT,
  created_by      TEXT,
  created_by_name TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  voided_at       TEXT,
  voided_by       TEXT,
  voided_by_name  TEXT,
  void_reason     TEXT,
  CHECK (vat_halalas < amount_halalas)
);
CREATE INDEX idx_expenses_date ON expenses(expense_date);
CREATE INDEX idx_expenses_vendor ON expenses(vendor_id);
CREATE INDEX idx_expenses_maint ON expenses(maintenance_id);

-- المصروف المعتمد: تعديل البيانات المالية ممنوع، والإلغاء مرة واحدة
CREATE TRIGGER expenses_immutable BEFORE UPDATE OF expense_date, account_id, vendor_id, amount_halalas, vat_halalas, unit_id ON expenses
BEGIN SELECT RAISE(ABORT, 'expense_immutable'); END;
CREATE TRIGGER expenses_void_once BEFORE UPDATE OF voided_at ON expenses
WHEN OLD.voided_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'expense_immutable'); END;
CREATE TRIGGER expenses_no_delete BEFORE DELETE ON expenses BEGIN SELECT RAISE(ABORT, 'expense_immutable'); END;

CREATE TABLE expense_payments (
  id              TEXT PRIMARY KEY,
  payment_number  TEXT NOT NULL UNIQUE,
  expense_id      TEXT NOT NULL REFERENCES expenses(id),
  paid_on         TEXT NOT NULL,
  amount_halalas  INTEGER NOT NULL CHECK (amount_halalas > 0),
  method          TEXT NOT NULL CHECK (method IN ('cash','bank_transfer','deposit','card','other')),
  cash_account_id TEXT NOT NULL REFERENCES cash_accounts(id),
  reference       TEXT,
  notes           TEXT,
  created_by      TEXT,
  created_by_name TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  voided_at       TEXT,
  voided_by       TEXT,
  voided_by_name  TEXT,
  void_reason     TEXT
);
CREATE INDEX idx_payments_expense ON expense_payments(expense_id);

-- لا يتجاوز المدفوع قيمة المصروف، ولا دفع لمصروف ملغي
CREATE TRIGGER payments_check BEFORE INSERT ON expense_payments
WHEN (SELECT voided_at FROM expenses WHERE id = NEW.expense_id) IS NOT NULL
  OR NEW.amount_halalas + COALESCE((SELECT SUM(amount_halalas) FROM expense_payments WHERE expense_id = NEW.expense_id AND voided_at IS NULL), 0)
     > (SELECT amount_halalas FROM expenses WHERE id = NEW.expense_id)
BEGIN SELECT RAISE(ABORT, 'over_payment'); END;
CREATE TRIGGER payments_immutable BEFORE UPDATE OF expense_id, paid_on, amount_halalas, method, cash_account_id ON expense_payments
BEGIN SELECT RAISE(ABORT, 'payment_immutable'); END;
CREATE TRIGGER payments_void_once BEFORE UPDATE OF voided_at ON expense_payments
WHEN OLD.voided_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'payment_immutable'); END;
CREATE TRIGGER payments_no_delete BEFORE DELETE ON expense_payments BEGIN SELECT RAISE(ABORT, 'payment_immutable'); END;

CREATE VIEW v_expenses AS
  SELECT e.*,
    COALESCE((SELECT SUM(p.amount_halalas) FROM expense_payments p WHERE p.expense_id = e.id AND p.voided_at IS NULL), 0) AS paid_halalas
  FROM expenses e;

-- ---------------------------------------------------------------------
-- حركات التأمين (التزام مستقل عن الإيراد)
-- collect: تحصيل | refund: رد للمستأجر | forfeit: خصم (أضرار/مستحقات) يُسجل إيراداً آخر
-- ---------------------------------------------------------------------
CREATE TABLE deposit_transactions (
  id              TEXT PRIMARY KEY,
  voucher_number  TEXT NOT NULL UNIQUE,
  contract_id     TEXT NOT NULL REFERENCES contracts(id),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  kind            TEXT NOT NULL CHECK (kind IN ('collect','refund','forfeit')),
  txn_date        TEXT NOT NULL,
  amount_halalas  INTEGER NOT NULL CHECK (amount_halalas > 0),
  method          TEXT CHECK (method IN ('cash','bank_transfer','deposit','card','other')),
  cash_account_id TEXT REFERENCES cash_accounts(id),
  reference       TEXT,
  notes           TEXT,
  created_by      TEXT,
  created_by_name TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  voided_at       TEXT,
  voided_by       TEXT,
  voided_by_name  TEXT,
  void_reason     TEXT,
  CHECK ((kind = 'forfeit') OR (cash_account_id IS NOT NULL AND method IS NOT NULL))
);
CREATE INDEX idx_deposits_contract ON deposit_transactions(contract_id);
CREATE TRIGGER deposits_immutable BEFORE UPDATE OF contract_id, kind, txn_date, amount_halalas, cash_account_id ON deposit_transactions
BEGIN SELECT RAISE(ABORT, 'deposit_immutable'); END;
CREATE TRIGGER deposits_void_once BEFORE UPDATE OF voided_at ON deposit_transactions
WHEN OLD.voided_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'deposit_immutable'); END;
CREATE TRIGGER deposits_no_delete BEFORE DELETE ON deposit_transactions BEGIN SELECT RAISE(ABORT, 'deposit_immutable'); END;

-- ---------------------------------------------------------------------
-- الصلاحيات الافتراضية للمرحلة الثالثة
-- ---------------------------------------------------------------------
INSERT INTO role_permissions (role_id, permission) VALUES
  ('role_supervisor', 'accounting.view'), ('role_supervisor', 'accounting.print'), ('role_supervisor', 'accounting.export'),
  ('role_supervisor', 'expenses.view'), ('role_supervisor', 'expenses.approve'), ('role_supervisor', 'expenses.print'), ('role_supervisor', 'expenses.export'),
  ('role_supervisor', 'vendors.view'), ('role_supervisor', 'vendors.export'),
  ('role_supervisor', 'maintenance.view'), ('role_supervisor', 'maintenance.approve'), ('role_supervisor', 'maintenance.export'),
  ('role_property', 'expenses.view'), ('role_property', 'expenses.create'), ('role_property', 'expenses.print'),
  ('role_property', 'vendors.view'), ('role_property', 'vendors.create'), ('role_property', 'vendors.update'),
  ('role_property', 'maintenance.view'), ('role_property', 'maintenance.create'), ('role_property', 'maintenance.update'), ('role_property', 'maintenance.approve'), ('role_property', 'maintenance.export'),
  ('role_accountant', 'accounting.view'), ('role_accountant', 'accounting.create'), ('role_accountant', 'accounting.approve'), ('role_accountant', 'accounting.print'), ('role_accountant', 'accounting.export'),
  ('role_accountant', 'expenses.view'), ('role_accountant', 'expenses.create'), ('role_accountant', 'expenses.approve'), ('role_accountant', 'expenses.print'), ('role_accountant', 'expenses.export'),
  ('role_accountant', 'vendors.view'), ('role_accountant', 'vendors.create'), ('role_accountant', 'vendors.update'), ('role_accountant', 'vendors.delete'), ('role_accountant', 'vendors.export'),
  ('role_accountant', 'maintenance.view'),
  ('role_maint', 'maintenance.view'), ('role_maint', 'maintenance.create'), ('role_maint', 'maintenance.update'),
  ('role_maint', 'vendors.view'),
  ('role_viewer', 'accounting.view'), ('role_viewer', 'expenses.view'), ('role_viewer', 'vendors.view'), ('role_viewer', 'maintenance.view');
