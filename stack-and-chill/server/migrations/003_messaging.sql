-- Group chats, replies, reactions and images in messages.
-- Group conversations use a synthetic unique pair_key ("g:<id>") so the existing UNIQUE(pair_key) rule keeps protecting direct chats.
ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct','group'));
ALTER TABLE conversations ADD COLUMN title TEXT;
ALTER TABLE conversations ADD COLUMN created_by TEXT;
ALTER TABLE conversation_participants ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member'));
ALTER TABLE conversation_participants ADD COLUMN joined_at TEXT;
ALTER TABLE messages ADD COLUMN reply_to_id TEXT;
CREATE TABLE message_reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('like','fire','mind','bug')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
-- An uploaded image attached to a message. Readable only by participants of that conversation (see uploads.readMedia).
CREATE TABLE message_media (
  media_id TEXT PRIMARY KEY REFERENCES post_media(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE
);
CREATE INDEX idx_message_media_msg ON message_media(message_id);
