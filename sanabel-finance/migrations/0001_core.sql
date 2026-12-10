-- Sanabel Finance — المرحلة 1: الهيكل الأساسي
-- جميع المبالغ بالهللة (INTEGER). لا أرقام عشرية في التخزين.
-- القيود المعتمدة لا تُعدّل ولا تُحذف؛ التصحيح بقيد عكسي فقط.

-- ===================== المؤسسات والفروع =====================
CREATE TABLE entities (
  id            INTEGER PRIMARY KEY,
  name_ar       TEXT NOT NULL,
  vat_number    TEXT,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE branches (
  id                  INTEGER PRIMARY KEY,
  entity_id           INTEGER NOT NULL REFERENCES entities(id),
  name_ar             TEXT NOT NULL,
  smart_warehouse_id  INTEGER,
  is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ===================== الإعدادات =====================
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_by  TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE counters (
  name   TEXT PRIMARY KEY,
  value  INTEGER NOT NULL DEFAULT 0
);

-- ===================== المستخدمون والصلاحيات =====================
CREATE TABLE users (
  id               TEXT PRIMARY KEY,
  username         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name     TEXT NOT NULL,
  pin_hash         TEXT NOT NULL,
  pin_salt         TEXT NOT NULL,
  pin_iters        INTEGER NOT NULL,
  must_change_pin  INTEGER NOT NULL DEFAULT 0 CHECK (must_change_pin IN (0,1)),
  totp_secret_enc  TEXT,
  totp_enabled     INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0,1)),
  totp_last_step   INTEGER,
  scope_restricted INTEGER NOT NULL DEFAULT 0 CHECK (scope_restricted IN (0,1)),
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  failed_count     INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  lock_level       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by       TEXT,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE roles (
  id                 TEXT PRIMARY KEY,
  name_ar            TEXT NOT NULL,
  requires_totp      INTEGER NOT NULL DEFAULT 0 CHECK (requires_totp IN (0,1))
);

-- action: view | add | edit | approve | print
CREATE TABLE role_permissions (
  role_id  TEXT NOT NULL REFERENCES roles(id),
  section  TEXT NOT NULL,
  action   TEXT NOT NULL CHECK (action IN ('view','add','edit','approve','print')),
  PRIMARY KEY (role_id, section, action)
);

CREATE TABLE user_roles (
  user_id  TEXT NOT NULL REFERENCES users(id),
  role_id  TEXT NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);

-- للمستخدم المقيّد بحسابات محددة (أحمد: الصندوق، رائد: العهدة)
CREATE TABLE user_scopes (
  user_id     TEXT NOT NULL REFERENCES users(id),
  account_id  INTEGER NOT NULL REFERENCES accounts(id),
  PRIMARY KEY (user_id, account_id)
);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,           -- SHA-256 للرمز، لا يُخزن الرمز نفسه
  user_id       TEXT NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  revoked_at    TEXT,
  ip            TEXT,
  user_agent    TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id, revoked_at);

CREATE TABLE login_attempts (
  id        INTEGER PRIMARY KEY,
  at        TEXT NOT NULL,
  ip        TEXT,
  username  TEXT,
  success   INTEGER NOT NULL CHECK (success IN (0,1)),
  reason    TEXT
);
CREATE INDEX idx_login_attempts_ip ON login_attempts(ip, at);

-- ===================== سجل التدقيق (إضافة فقط) =====================
CREATE TABLE audit_log (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id      TEXT,
  action       TEXT NOT NULL,
  table_name   TEXT,
  row_id       TEXT,
  before_json  TEXT,
  after_json   TEXT,
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX idx_audit_at ON audit_log(at);
CREATE INDEX idx_audit_row ON audit_log(table_name, row_id);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- ===================== دليل الحسابات =====================
-- class: asset | liability | equity | revenue | expense
-- liquidity: actual (أموال موجودة) | in_transit (في الطريق) | receivable (مستحقات) | none
CREATE TABLE accounts (
  id               INTEGER PRIMARY KEY,
  entity_id        INTEGER NOT NULL REFERENCES entities(id),
  code             TEXT NOT NULL,
  name_ar          TEXT NOT NULL,
  class            TEXT NOT NULL CHECK (class IN ('asset','liability','equity','revenue','expense')),
  kind             TEXT NOT NULL,
  liquidity        TEXT NOT NULL DEFAULT 'none' CHECK (liquidity IN ('actual','in_transit','receivable','none')),
  holds_real_money INTEGER NOT NULL DEFAULT 0 CHECK (holds_real_money IN (0,1)),
  custodian_label  TEXT,
  parent_id        INTEGER REFERENCES accounts(id),
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  is_system        INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (entity_id, code)
);

-- ===================== الدفتر مزدوج القيد =====================
-- status: draft | approved | reversed | cancelled
--   reversed = كان معتمداً ثم عُكس بقيد عكسي (القيدان يبقيان ويصفّران بعضهما)
--   cancelled = مسودة أُلغيت قبل الاعتماد (لم تؤثر على أي رصيد)
CREATE TABLE journal_entries (
  id                   TEXT PRIMARY KEY,
  ref_no               TEXT NOT NULL UNIQUE,
  entity_id            INTEGER NOT NULL REFERENCES entities(id),
  branch_id            INTEGER REFERENCES branches(id),
  op_date              TEXT NOT NULL CHECK (op_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  type                 TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','reversed','cancelled')),
  memo                 TEXT,
  source_code          TEXT NOT NULL DEFAULT 'manual',
  source_external_id   TEXT,
  source_version       INTEGER NOT NULL DEFAULT 1,
  reverses_entry_id    TEXT REFERENCES journal_entries(id),
  reversed_by_entry_id TEXT REFERENCES journal_entries(id),
  total_h              INTEGER NOT NULL CHECK (total_h > 0),
  content_hash         TEXT NOT NULL,
  created_by           TEXT NOT NULL,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  approved_by          TEXT,
  approved_at          TEXT,
  cancelled_by         TEXT,
  cancelled_at         TEXT,
  reason               TEXT
);
CREATE UNIQUE INDEX uq_journal_source ON journal_entries(source_code, source_external_id, source_version)
  WHERE source_external_id IS NOT NULL;
CREATE INDEX idx_journal_date ON journal_entries(entity_id, op_date, status);

CREATE TABLE journal_lines (
  id          INTEGER PRIMARY KEY,
  entry_id    TEXT NOT NULL REFERENCES journal_entries(id),
  line_no     INTEGER NOT NULL,
  account_id  INTEGER NOT NULL REFERENCES accounts(id),
  debit_h     INTEGER NOT NULL DEFAULT 0 CHECK (debit_h >= 0),
  credit_h    INTEGER NOT NULL DEFAULT 0 CHECK (credit_h >= 0),
  party_type  TEXT,
  party_id    TEXT,
  memo        TEXT,
  CHECK ((debit_h > 0 AND credit_h = 0) OR (credit_h > 0 AND debit_h = 0)),
  UNIQUE (entry_id, line_no)
);
CREATE INDEX idx_lines_account ON journal_lines(account_id, entry_id);

-- لا حذف للقيود أو سطورها إطلاقاً
CREATE TRIGGER journal_entries_no_delete BEFORE DELETE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal entries cannot be deleted'); END;
CREATE TRIGGER journal_lines_no_delete BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal lines cannot be deleted'); END;

-- سطور القيد لا تُعدّل ولا تُضاف بعد خروج القيد من حالة المسودة
CREATE TRIGGER journal_lines_no_update BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal lines are immutable'); END;
CREATE TRIGGER journal_lines_insert_only_draft BEFORE INSERT ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id = NEW.entry_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'lines can only be added to draft entries'); END;

-- القيد المعتمد: الانتقال الوحيد المسموح هو إلى «معكوس» مع ربطه بالقيد العكسي
CREATE TRIGGER journal_entries_approved_immutable BEFORE UPDATE ON journal_entries
WHEN OLD.status IN ('approved','reversed','cancelled') AND NOT (
  OLD.status = 'approved' AND NEW.status = 'reversed'
  AND NEW.reversed_by_entry_id IS NOT NULL AND OLD.reversed_by_entry_id IS NULL
  AND NEW.ref_no = OLD.ref_no AND NEW.op_date = OLD.op_date AND NEW.total_h = OLD.total_h
  AND NEW.entity_id = OLD.entity_id AND IFNULL(NEW.branch_id,-1) = IFNULL(OLD.branch_id,-1)
  AND NEW.type = OLD.type AND NEW.content_hash = OLD.content_hash AND IFNULL(NEW.approved_by,'') = IFNULL(OLD.approved_by,'')
  AND IFNULL(NEW.approved_at,'') = IFNULL(OLD.approved_at,'')
)
BEGIN SELECT RAISE(ABORT, 'approved entries are immutable; use a reversing entry'); END;

-- ===================== إقفال الفترات =====================
-- لا يُرحَّل ولا يُعتمد ولا يُعكس أي قيد بتاريخ داخل فترة مقفلة
CREATE TABLE period_locks (
  entity_id    INTEGER NOT NULL REFERENCES entities(id),
  locked_through TEXT NOT NULL,             -- آخر يوم مقفل (شامل)
  locked_by    TEXT NOT NULL,
  locked_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (entity_id)
);
