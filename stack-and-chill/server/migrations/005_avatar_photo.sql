-- Uploaded profile pictures. The image itself lives in post_media; this table marks it as a public avatar owned by one user.
CREATE TABLE avatar_photos (
  media_id TEXT PRIMARY KEY REFERENCES post_media(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
