-- Profiles (15/12/2026): reading time of the account's other profiles, read
-- from Drive only when a page shows it. `other_sessions`: each profile's time
-- in a book, from its "<sha>.sessions" file, when the book page opens.
-- `other_totals`: each profile's total, from its "stats" file, when the
-- reading time page opens (the ranking). `version` is the file's md5, so a
-- file is read again only when it changed; `last_at` is the end of its last
-- session, to tell it from a copy in the profile's own database here.
CREATE TABLE other_sessions (
  profile TEXT NOT NULL,
  book_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  version TEXT,
  seconds INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile, book_id)
);
CREATE TABLE other_totals (
  profile TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  version TEXT,
  seconds INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0
);
-- This profile's own "stats" file as last sent, so it goes again only when
-- the total changed.
CREATE TABLE stats_sent (
  account TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
-- One full sync sends the first "stats" file.
UPDATE drive_feed SET stale = stale + 1;

PRAGMA user_version = 26;
