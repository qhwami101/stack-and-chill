-- Admin multi-factor authentication (TOTP, RFC 6238) and single-use recovery codes.
-- The TOTP secret is stored encrypted (AES-256-GCM) with a key derived from ASCEND_AUDIT_KEY, which never lives in the database.
CREATE TABLE admin_mfa (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_enc TEXT NOT NULL,
  enabled_at TEXT,
  last_counter INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE admin_recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TEXT,
  UNIQUE (user_id, code_hash)
);
