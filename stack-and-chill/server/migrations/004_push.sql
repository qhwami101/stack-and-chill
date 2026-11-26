-- Web push. We store only the push-service endpoint: pushes carry NO payload (no keys needed), so message text never passes through
-- Google/Apple/Mozilla push servers. The service worker fetches the text from /api/push/pending using the user's own session.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  fail_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);
CREATE TABLE push_queue (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, tag TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_push_queue_user ON push_queue(user_id, created_at);
