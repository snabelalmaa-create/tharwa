-- =====================================================================
-- وقف الراجحي – المرحلة الثانية: المستأجرون، العقود، الاستحقاقات، التحصيل
-- مبادئ:
--  * المدفوع لكل استحقاق يُحسب من توزيعات السندات غير الملغاة (مصدر واحد للحقيقة).
--  * لا يمكن توزيع مبلغ على استحقاق يتجاوز قيمته أو على استحقاق ملغي (مشغل).
--  * لا تداخل بين عقدين ساريين على نفس الوحدة (مشغل).
--  * أرقام العقود والسندات تسلسلية فريدة لا يُعاد استخدامها حتى عند الإلغاء.
--  * لا حذف للسندات: الإلغاء بموافقة مخولة مع السبب.
-- =====================================================================

CREATE TABLE sequences (
  key     TEXT PRIMARY KEY,
  prefix  TEXT NOT NULL,
  value   INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sequences (key, prefix, value) VALUES ('contract', 'C-', 0), ('receipt', 'R-', 0);

-- حارس سلامة: إدراج صف هنا يُلغي الدفعة الذرية كاملة
CREATE TABLE _integrity_guard (
  ok INTEGER NOT NULL CONSTRAINT integrity_violation CHECK (ok = 1)
);

INSERT INTO settings (key, value) VALUES ('expiry_warning_days', '90');

-- ---------------------------------------------------------------------
-- الصناديق والحسابات البنكية (تُربط بدليل الحسابات في المرحلة الثالثة)
-- ---------------------------------------------------------------------
CREATE TABLE cash_accounts (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('cash','bank')),
  bank_name   TEXT,
  iban        TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO cash_accounts (id, name, kind) VALUES ('cash_main', 'الصندوق الرئيسي', 'cash');

-- ---------------------------------------------------------------------
-- المستأجرون
-- ---------------------------------------------------------------------
CREATE TABLE tenants (
  id              TEXT PRIMARY KEY,
  tenant_type     TEXT NOT NULL CHECK (tenant_type IN ('individual','company')),
  name            TEXT NOT NULL,
  id_type         TEXT CHECK (id_type IS NULL OR id_type IN ('national_id','iqama','passport','gcc_id','other')),
  id_number       TEXT,
  nationality     TEXT,
  mobile          TEXT,
  email           TEXT,
  address         TEXT,
  company_name    TEXT,
  cr_number       TEXT,
  vat_number      TEXT,
  contact_person  TEXT,
  contact_mobile  TEXT,
  notes           TEXT,
  is_archived     INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by      TEXT,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by      TEXT,
  version         INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX uq_tenants_identity ON tenants(id_type, id_number) WHERE id_number IS NOT NULL;
CREATE UNIQUE INDEX uq_tenants_cr ON tenants(cr_number) WHERE cr_number IS NOT NULL;

-- ملاحظات ومخالفات المستأجر
CREATE TABLE tenant_notes (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  kind        TEXT NOT NULL CHECK (kind IN ('note','violation')),
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by  TEXT,
  created_by_name TEXT
);
CREATE INDEX idx_tenant_notes ON tenant_notes(tenant_id);

-- ---------------------------------------------------------------------
-- العقود
-- status: active (سارٍ أو مجدول) | ended (منتهٍ) | terminated (مفسوخ مبكراً)
-- ---------------------------------------------------------------------
CREATE TABLE contracts (
  id                    TEXT PRIMARY KEY,
  contract_number       TEXT NOT NULL UNIQUE,
  property_id           TEXT NOT NULL REFERENCES properties(id),
  unit_id               TEXT NOT NULL REFERENCES units(id),
  tenant_id             TEXT NOT NULL REFERENCES tenants(id),
  contract_type         TEXT NOT NULL CHECK (contract_type IN ('residential','commercial')),
  start_date            TEXT NOT NULL,
  end_date              TEXT NOT NULL,
  annual_rent_halalas   INTEGER NOT NULL CHECK (annual_rent_halalas > 0),
  payment_frequency     TEXT NOT NULL CHECK (payment_frequency IN ('annual','semiannual','quarterly','monthly','custom')),
  deposit_halalas       INTEGER NOT NULL DEFAULT 0 CHECK (deposit_halalas >= 0),
  grace_days            INTEGER NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 365),
  -- خاص بالعقود التجارية
  business_activity     TEXT,
  payment_method_note   TEXT,
  terms                 TEXT,
  -- منصة إيجار (إدخال يدوي – لا يوجد تكامل آلي)
  ejar_number           TEXT,
  ejar_status           TEXT NOT NULL DEFAULT 'not_registered'
                          CHECK (ejar_status IN ('not_registered','pending','documented','cancelled')),
  ejar_documented_at    TEXT,
  status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','terminated')),
  previous_contract_id  TEXT REFERENCES contracts(id),
  closed_at             TEXT,
  close_reason          TEXT,
  move_out_date         TEXT,
  handover_date         TEXT,
  handover_notes        TEXT,
  notes                 TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by            TEXT,
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by            TEXT,
  version               INTEGER NOT NULL DEFAULT 1,
  CHECK (end_date > start_date),
  CHECK (contract_type = 'commercial' OR business_activity IS NULL)
);
CREATE INDEX idx_contracts_unit ON contracts(unit_id);
CREATE INDEX idx_contracts_tenant ON contracts(tenant_id);
CREATE UNIQUE INDEX uq_contracts_ejar ON contracts(ejar_number) WHERE ejar_number IS NOT NULL;

-- منع تداخل العقود السارية على نفس الوحدة
CREATE TRIGGER contracts_no_overlap_ins BEFORE INSERT ON contracts
WHEN NEW.status = 'active' AND EXISTS (
  SELECT 1 FROM contracts c WHERE c.unit_id = NEW.unit_id AND c.status = 'active'
    AND NOT (c.end_date < NEW.start_date OR c.start_date > NEW.end_date))
BEGIN SELECT RAISE(ABORT, 'contract_overlap'); END;

CREATE TRIGGER contracts_no_overlap_upd BEFORE UPDATE OF start_date, end_date, status, unit_id ON contracts
WHEN NEW.status = 'active' AND EXISTS (
  SELECT 1 FROM contracts c WHERE c.unit_id = NEW.unit_id AND c.status = 'active' AND c.id <> NEW.id
    AND NOT (c.end_date < NEW.start_date OR c.start_date > NEW.end_date))
BEGIN SELECT RAISE(ABORT, 'contract_overlap'); END;

-- سجل أحداث العقد (نسخة كاملة قبل/بعد لكل تعديل)
CREATE TABLE contract_events (
  id          TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  event       TEXT NOT NULL CHECK (event IN ('create','update','renew','extend','rent_change','close','move_out','handover','cancel_charge')),
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id     TEXT,
  username    TEXT,
  summary     TEXT,
  snapshot_before TEXT,
  snapshot_after  TEXT
);
CREATE INDEX idx_contract_events ON contract_events(contract_id);

-- ---------------------------------------------------------------------
-- الاستحقاقات
-- status: open | cancelled  (مدفوع/جزئي/متأخر حالات مشتقة من التوزيعات)
-- ---------------------------------------------------------------------
CREATE TABLE charges (
  id              TEXT PRIMARY KEY,
  contract_id     TEXT NOT NULL REFERENCES contracts(id),
  seq             INTEGER NOT NULL CHECK (seq > 0),
  charge_type     TEXT NOT NULL DEFAULT 'rent' CHECK (charge_type IN ('rent','other')),
  description     TEXT,
  due_date        TEXT NOT NULL,
  period_start    TEXT,
  period_end      TEXT,
  amount_halalas  INTEGER NOT NULL CHECK (amount_halalas > 0),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','cancelled')),
  cancelled_at    TEXT,
  cancelled_by    TEXT,
  cancel_reason   TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (contract_id, seq),
  CHECK (status = 'open' OR cancel_reason IS NOT NULL)
);
CREATE INDEX idx_charges_contract ON charges(contract_id);
CREATE INDEX idx_charges_due ON charges(due_date);

-- لا يُعاد فتح استحقاق ملغي، ولا يُعدَّل مبلغ استحقاق عليه دفعات
CREATE TRIGGER charges_no_reopen BEFORE UPDATE OF status ON charges
WHEN OLD.status = 'cancelled' BEGIN SELECT RAISE(ABORT, 'charge_cancelled'); END;
CREATE TRIGGER charges_immutable_amount BEFORE UPDATE OF amount_halalas, contract_id ON charges
BEGIN SELECT RAISE(ABORT, 'charge_immutable'); END;
CREATE TRIGGER charges_no_delete BEFORE DELETE ON charges
BEGIN SELECT RAISE(ABORT, 'charge_immutable'); END;

-- ---------------------------------------------------------------------
-- سندات القبض وتوزيعها على الاستحقاقات
-- ---------------------------------------------------------------------
CREATE TABLE receipts (
  id                TEXT PRIMARY KEY,
  receipt_number    TEXT NOT NULL UNIQUE,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  contract_id       TEXT NOT NULL REFERENCES contracts(id),
  unit_id           TEXT NOT NULL REFERENCES units(id),
  paid_on           TEXT NOT NULL,
  amount_halalas    INTEGER NOT NULL CHECK (amount_halalas > 0),
  method            TEXT NOT NULL CHECK (method IN ('cash','bank_transfer','deposit','card','other')),
  cash_account_id   TEXT NOT NULL REFERENCES cash_accounts(id),
  reference         TEXT,
  notes             TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by        TEXT NOT NULL,
  created_by_name   TEXT NOT NULL,
  voided_at         TEXT,
  voided_by         TEXT,
  voided_by_name    TEXT,
  void_reason       TEXT,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL)
);
CREATE INDEX idx_receipts_contract ON receipts(contract_id);
CREATE INDEX idx_receipts_tenant ON receipts(tenant_id);
CREATE INDEX idx_receipts_paid_on ON receipts(paid_on);

-- السند لا يُحذف ولا تتغير بياناته المالية؛ المسموح فقط الإلغاء (مرة واحدة)
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
BEGIN SELECT RAISE(ABORT, 'receipt_immutable'); END;
CREATE TRIGGER receipts_immutable BEFORE UPDATE OF receipt_number, tenant_id, contract_id, unit_id, paid_on, amount_halalas, method, cash_account_id ON receipts
BEGIN SELECT RAISE(ABORT, 'receipt_immutable'); END;
CREATE TRIGGER receipts_void_once BEFORE UPDATE OF voided_at ON receipts
WHEN OLD.voided_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'receipt_immutable'); END;

CREATE TABLE receipt_allocations (
  receipt_id      TEXT NOT NULL REFERENCES receipts(id),
  charge_id       TEXT NOT NULL REFERENCES charges(id),
  amount_halalas  INTEGER NOT NULL CHECK (amount_halalas > 0),
  PRIMARY KEY (receipt_id, charge_id)
);
CREATE INDEX idx_alloc_charge ON receipt_allocations(charge_id);

-- لا توزيع على استحقاق ملغي، ولا يتجاوز مجموع المدفوع قيمة الاستحقاق،
-- والاستحقاق يجب أن يتبع نفس عقد السند
CREATE TRIGGER alloc_check BEFORE INSERT ON receipt_allocations
WHEN (SELECT status FROM charges WHERE id = NEW.charge_id) <> 'open'
  OR (SELECT contract_id FROM charges WHERE id = NEW.charge_id) IS NOT (SELECT contract_id FROM receipts WHERE id = NEW.receipt_id)
  OR NEW.amount_halalas + COALESCE((
       SELECT SUM(a.amount_halalas) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id
        WHERE a.charge_id = NEW.charge_id AND r.voided_at IS NULL), 0)
     > (SELECT amount_halalas FROM charges WHERE id = NEW.charge_id)
BEGIN SELECT RAISE(ABORT, 'over_allocation'); END;
CREATE TRIGGER alloc_immutable BEFORE UPDATE ON receipt_allocations
BEGIN SELECT RAISE(ABORT, 'receipt_immutable'); END;
CREATE TRIGGER alloc_no_delete BEFORE DELETE ON receipt_allocations
BEGIN SELECT RAISE(ABORT, 'receipt_immutable'); END;

-- رصيد كل استحقاق (المدفوع من السندات غير الملغاة)
CREATE VIEW v_charges AS
SELECT c.*,
  COALESCE((SELECT SUM(a.amount_halalas) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id
            WHERE a.charge_id = c.id AND r.voided_at IS NULL), 0) AS paid_halalas
FROM charges c;

-- ---------------------------------------------------------------------
-- صلاحيات المرحلة الثانية للأدوار الأساسية
-- ---------------------------------------------------------------------
INSERT INTO role_permissions (role_id, permission) VALUES
  ('role_supervisor', 'tenants.view'), ('role_supervisor', 'tenants.print'), ('role_supervisor', 'tenants.export'),
  ('role_supervisor', 'contracts.view'), ('role_supervisor', 'contracts.approve'), ('role_supervisor', 'contracts.print'), ('role_supervisor', 'contracts.export'),
  ('role_supervisor', 'collections.view'), ('role_supervisor', 'collections.approve'), ('role_supervisor', 'collections.print'), ('role_supervisor', 'collections.export'),

  ('role_property', 'tenants.view'), ('role_property', 'tenants.create'), ('role_property', 'tenants.update'), ('role_property', 'tenants.delete'), ('role_property', 'tenants.print'), ('role_property', 'tenants.export'),
  ('role_property', 'contracts.view'), ('role_property', 'contracts.create'), ('role_property', 'contracts.update'), ('role_property', 'contracts.print'), ('role_property', 'contracts.export'),
  ('role_property', 'collections.view'),

  ('role_accountant', 'tenants.view'), ('role_accountant', 'tenants.print'), ('role_accountant', 'tenants.export'),
  ('role_accountant', 'contracts.view'), ('role_accountant', 'contracts.print'), ('role_accountant', 'contracts.export'),
  ('role_accountant', 'collections.view'), ('role_accountant', 'collections.create'), ('role_accountant', 'collections.approve'), ('role_accountant', 'collections.print'), ('role_accountant', 'collections.export'),

  ('role_collector', 'tenants.view'),
  ('role_collector', 'contracts.view'),
  ('role_collector', 'collections.view'), ('role_collector', 'collections.create'), ('role_collector', 'collections.print'),
  ('role_collector', 'files.view'), ('role_collector', 'files.create'),

  ('role_viewer', 'tenants.view'), ('role_viewer', 'contracts.view'), ('role_viewer', 'collections.view');
