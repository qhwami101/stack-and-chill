-- migrate:no-fk
-- One e-mail address may now own several accounts (limited by the max_accounts_per_email setting; each account has its own unique Tech Name
-- and its own password). SQLite cannot drop a UNIQUE constraint, so the users table is rebuilt. Foreign keys are switched off by the
-- migration runner for this file (and checked afterwards) so dropping the old table does not cascade into the data that points at it.
CREATE TABLE users_new (
  id TEXT PRIMARY KEY,
  email TEXT COLLATE NOCASE,
  email_verified_at TEXT,
  password_hash TEXT,
  tech_name TEXT,
  tech_name_norm TEXT UNIQUE,
  tech_name_skel TEXT UNIQUE,
  tech_name_changed_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','restricted','suspended','deleted')),
  restricted_until TEXT,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0,1)),
  onboarding_step INTEGER NOT NULL DEFAULT 0,
  onboarding_done_at TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  deleted_at TEXT,
  is_virtual INTEGER NOT NULL DEFAULT 0 CHECK (is_virtual IN (0,1)),
  virtual_created_by TEXT
);
INSERT INTO users_new SELECT id, email, email_verified_at, password_hash, tech_name, tech_name_norm, tech_name_skel, tech_name_changed_at, status, restricted_until, verified, onboarding_step, onboarding_done_at, created_at, last_seen_at, deleted_at, is_virtual, virtual_created_by FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE INDEX idx_users_created ON users(created_at);
CREATE INDEX idx_users_virtual ON users(is_virtual) WHERE is_virtual = 1;
CREATE INDEX idx_users_email ON users(email) WHERE email IS NOT NULL;
