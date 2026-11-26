-- Admin-created simulated accounts. They have no e-mail and no password, so nobody can sign in as them; they act only through the admin console.
ALTER TABLE users ADD COLUMN is_virtual INTEGER NOT NULL DEFAULT 0 CHECK (is_virtual IN (0,1));
ALTER TABLE users ADD COLUMN virtual_created_by TEXT;
CREATE INDEX idx_users_virtual ON users(is_virtual) WHERE is_virtual = 1;
