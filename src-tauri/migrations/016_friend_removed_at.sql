-- When a friend was removed (UTC, RFC 3339). An invitation they share again
-- after that brings them back; an older one stays hidden.
ALTER TABLE friends ADD COLUMN removed_at TEXT;

PRAGMA user_version = 16;
