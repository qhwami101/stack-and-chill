-- Ascend schema v1. Portable SQL where practical (TEXT ids, ISO-8601 UTC timestamps, explicit CHECKs and FKs).
-- SQLite-specific: FTS5 virtual tables, partial/expression indexes (both exist in PostgreSQL with different syntax),
-- and the append-only triggers on admin_audit_events.

-- ───────────── identity ─────────────
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE COLLATE NOCASE,                 -- lower-cased by the service; NULL after erasure
  email_verified_at TEXT,
  password_hash TEXT,                               -- NULL for future OAuth-only accounts
  tech_name TEXT,                                   -- display form; NULL until onboarding step 1
  tech_name_norm TEXT UNIQUE,                       -- THE uniqueness invariant (NFKC + lower-case, ASCII only)
  tech_name_skel TEXT UNIQUE,                       -- confusable-skeleton (0/o, 1/l/i, rn/m, '_' removed): blocks look-alike impersonation
  tech_name_changed_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','restricted','suspended','deleted')),
  restricted_until TEXT,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0,1)),
  onboarding_step INTEGER NOT NULL DEFAULT 0,
  onboarding_done_at TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  deleted_at TEXT
);
CREATE INDEX idx_users_created ON users(created_at);

CREATE TABLE auth_identities (                      -- future OAuth providers slot in here; 'password' is the only one used now
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                              -- SHA-256 of the opaque cookie token; the token itself is never stored
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,                         -- absolute lifetime
  elevated_at TEXT,                                 -- admin step-up: when the password was last re-entered for this session
  ip TEXT,
  user_agent TEXT,
  revoked_at TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE email_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('verify','reset')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE login_throttle (
  key TEXT PRIMARY KEY,                             -- 'ip:<addr>' or 'acct:<email-hash>'
  failures INTEGER NOT NULL,
  window_start TEXT NOT NULL,
  locked_until TEXT
);

CREATE TABLE security_events (                      -- user-level security log (login ok/fail, resets, session revocation)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT,
  kind TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  detail TEXT
);
CREATE INDEX idx_security_events_at ON security_events(at);
CREATE INDEX idx_security_events_user ON security_events(user_id, at);

-- ───────────── profile ─────────────
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  experience_level TEXT NOT NULL DEFAULT '' CHECK (experience_level IN ('','student','junior','mid','senior','lead')),
  updated_at TEXT NOT NULL
);
CREATE TABLE user_tags (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('skill','language','technology','interest','learning','career')),
  tag TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, kind, tag)
);
CREATE TABLE profile_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_profile_links_user ON profile_links(user_id);
CREATE TABLE avatar_configs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  config TEXT NOT NULL CHECK (json_valid(config)),
  updated_at TEXT NOT NULL
);
CREATE TABLE avatar_presets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config TEXT NOT NULL CHECK (json_valid(config)),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE tech_name_history (                    -- released names stay reserved for their previous owner (anti-impersonation)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tech_name_norm TEXT NOT NULL,
  released_at TEXT NOT NULL
);
CREATE INDEX idx_tech_name_history_norm ON tech_name_history(tech_name_norm);

-- ───────────── content ─────────────
CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);

CREATE TABLE communities (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  category_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','removed')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE community_categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE community_members (
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','moderator','owner')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (community_id, user_id)
);
CREATE INDEX idx_community_members_user ON community_members(user_id);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('text','code','meme','project','question','link')),
  body TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','followers')),
  community_id TEXT REFERENCES communities(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','removed')),
  created_at TEXT NOT NULL,
  edited_at TEXT,
  removed_at TEXT,                                  -- soft delete (author) or moderation removal; purged after retention
  removed_reason TEXT,
  pinned_at TEXT
);
CREATE INDEX idx_posts_author ON posts(author_id, created_at DESC);
CREATE INDEX idx_posts_feed ON posts(created_at DESC, id DESC) WHERE removed_at IS NULL;
CREATE INDEX idx_posts_kind ON posts(kind, created_at DESC) WHERE removed_at IS NULL;
CREATE INDEX idx_posts_community ON posts(community_id, created_at DESC) WHERE removed_at IS NULL;

CREATE TABLE post_stats (                           -- denormalised counters, recomputed from source rows in the same transaction
  post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  like INTEGER NOT NULL DEFAULT 0, fire INTEGER NOT NULL DEFAULT 0, mind INTEGER NOT NULL DEFAULT 0, bug INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0, reposts INTEGER NOT NULL DEFAULT 0, bookmarks INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_post_stats_score ON post_stats(score DESC, post_id);

CREATE TABLE code_snippets (
  post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  title TEXT NOT NULL, language TEXT NOT NULL, source TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE code_revisions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL, language TEXT NOT NULL, source TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, revision)
);
CREATE TABLE post_memes (post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, alt TEXT NOT NULL);
CREATE TABLE meme_panels (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  caption TEXT NOT NULL,
  mood TEXT NOT NULL CHECK (mood IN ('calm','panic','smug','tired')),
  PRIMARY KEY (post_id, position)
);
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
  name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', repo_url TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_projects_owner ON projects(owner_id);
CREATE TABLE project_tags (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (project_id, tag_id)
);
CREATE TABLE post_links (post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '');
CREATE TABLE post_tags (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (post_id, tag_id)
);
CREATE INDEX idx_post_tags_tag ON post_tags(tag_id, post_id);
CREATE TABLE post_media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,   -- NULL until attached to a post
  purpose TEXT NOT NULL DEFAULT 'post' CHECK (purpose IN ('post','branding')),
  storage_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE INDEX idx_post_media_post ON post_media(post_id);
CREATE INDEX idx_post_media_owner ON post_media(owner_id, created_at);
CREATE TABLE post_drafts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind)
);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  removed_at TEXT,
  removed_reason TEXT
);
CREATE INDEX idx_comments_post ON comments(post_id, created_at);

CREATE TABLE reactions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('like','fire','mind','bug')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)                    -- one reaction per user per post, enforced by the database
);
CREATE INDEX idx_reactions_post ON reactions(post_id);
CREATE TABLE bookmarks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE TABLE reposts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX idx_follows_followee ON follows(followee_id);
CREATE TABLE user_blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX idx_user_blocks_blocked ON user_blocks(blocked_id);
CREATE TABLE recent_searches (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  q TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (user_id, q)
);

-- ───────────── messaging & notifications ─────────────
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  pair_key TEXT NOT NULL UNIQUE,                    -- "<lowId>:<highId>" so a pair can only ever have one direct conversation
  created_at TEXT NOT NULL
);
CREATE TABLE conversation_participants (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  hidden_before_seq INTEGER NOT NULL DEFAULT 0,     -- per-participant delete: messages up to here are hidden for this user only
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX idx_participants_user ON conversation_participants(user_id);
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_messages_conv ON messages(conversation_id, seq);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('follow','reaction','comment','mention','message','community','moderation')),
  actor_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE UNIQUE INDEX uq_notifications_dedupe ON notifications(user_id, kind, COALESCE(actor_id,''), COALESCE(post_id,'')) WHERE kind IN ('reaction','follow');
CREATE TABLE notification_prefs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  PRIMARY KEY (user_id, kind)
);
CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL, body TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  withdrawn_at TEXT
);
CREATE TABLE announcement_reads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, announcement_id)
);

-- ───────────── moderation ─────────────
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('post','comment','user','message','community')),
  target_id TEXT NOT NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  community_id TEXT REFERENCES communities(id) ON DELETE SET NULL,
  reason TEXT NOT NULL CHECK (reason IN ('spam','abuse','misinformation','malicious-code','impersonation','other')),
  details TEXT NOT NULL DEFAULT '',
  snapshot TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(snapshot)),   -- content as reported; the only way moderators ever see a private message
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','actioned','dismissed')),
  created_at TEXT NOT NULL,
  resolved_by TEXT, resolved_at TEXT, resolution_note TEXT
);
CREATE UNIQUE INDEX uq_reports_open ON reports(reporter_id, target_type, target_id) WHERE status = 'open';
CREATE INDEX idx_reports_status ON reports(status, created_at);
CREATE TABLE moderation_actions (
  id TEXT PRIMARY KEY,
  report_id TEXT REFERENCES reports(id) ON DELETE SET NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL, target_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('warn','restrict','suspend','reinstate','remove_content','restore_content','verify','unverify','dismiss','no_action')),
  reason TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE INDEX idx_mod_actions_user ON moderation_actions(target_user_id, created_at);
CREATE TABLE appeals (
  id TEXT PRIMARY KEY,
  action_id TEXT NOT NULL REFERENCES moderation_actions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','overturned')),
  decided_by TEXT, decided_at TEXT, decision_note TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (action_id, user_id)
);
CREATE TABLE deletion_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_at TEXT NOT NULL,
  process_after TEXT NOT NULL,                      -- grace period; the user can cancel until then
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed','cancelled')),
  processed_by TEXT, processed_at TEXT
);
CREATE UNIQUE INDEX uq_deletion_pending ON deletion_requests(user_id) WHERE status = 'pending';

-- ───────────── administration ─────────────
CREATE TABLE roles (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, rank INTEGER NOT NULL);
CREATE TABLE role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);
CREATE TABLE admin_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  description TEXT NOT NULL DEFAULT '',
  last_login_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  disabled_at TEXT
);
CREATE TABLE admin_role_assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES admin_profiles(user_id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id),
  granted_by TEXT, granted_at TEXT NOT NULL,
  revoked_at TEXT, revoked_by TEXT
);
CREATE UNIQUE INDEX uq_admin_active_role ON admin_role_assignments(user_id) WHERE revoked_at IS NULL;
CREATE TABLE admin_invitations (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  role_id TEXT NOT NULL REFERENCES roles(id),
  description TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  accepted_at TEXT, accepted_by TEXT, revoked_at TEXT
);

CREATE TABLE admin_audit_events (                   -- append-only + hash-chained (HMAC with a key that is NOT in this database)
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  actor_id TEXT,                                    -- user id of the admin; NULL for the local CLI
  actor_label TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT, target_id TEXT,
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
  ip TEXT,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX idx_admin_audit_at ON admin_audit_events(at);
CREATE INDEX idx_admin_audit_target ON admin_audit_events(target_type, target_id);
CREATE TRIGGER admin_audit_no_update BEFORE UPDATE ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'admin_audit_events is append-only'); END;
CREATE TRIGGER admin_audit_no_delete BEFORE DELETE ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'admin_audit_events is append-only'); END;

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK (json_valid(value)), updated_by TEXT, updated_at TEXT NOT NULL);
CREATE TABLE feature_flags (key TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), description TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at TEXT NOT NULL);

CREATE TABLE audit_scans (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL, finished_at TEXT,
  started_by TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  target TEXT NOT NULL
);
CREATE TABLE audit_findings (
  id TEXT PRIMARY KEY,
  scan_id TEXT NOT NULL REFERENCES audit_scans(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL, category TEXT NOT NULL, name TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low','info')),
  status TEXT NOT NULL CHECK (status IN ('pass','fail','manual','unsupported','error')),
  component TEXT NOT NULL, evidence TEXT NOT NULL, remediation TEXT NOT NULL,
  simulated INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL
);
CREATE INDEX idx_audit_findings_scan ON audit_findings(scan_id);
CREATE INDEX idx_audit_findings_check ON audit_findings(check_id, at);

-- ───────────── operations ─────────────
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed')),
  started_at TEXT NOT NULL, finished_at TEXT, detail TEXT NOT NULL DEFAULT '', last_error TEXT
);
CREATE INDEX idx_jobs_kind ON jobs(kind, started_at DESC);
CREATE TABLE request_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL, ms REAL NOT NULL
);
CREATE INDEX idx_request_log_at ON request_log(at);
CREATE TABLE user_activity (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, PRIMARY KEY (user_id, day));
CREATE INDEX idx_user_activity_day ON user_activity(day);
CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL);

-- ───────────── search (FTS5) ─────────────
CREATE VIRTUAL TABLE fts_posts USING fts5(post_id UNINDEXED, text, tokenize = "unicode61 remove_diacritics 2", prefix = '2 3');
CREATE VIRTUAL TABLE fts_users USING fts5(user_id UNINDEXED, text, tokenize = "unicode61 remove_diacritics 2", prefix = '2 3');
CREATE VIRTUAL TABLE fts_communities USING fts5(community_id UNINDEXED, text, tokenize = "unicode61 remove_diacritics 2", prefix = '2 3');
