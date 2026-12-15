-- Profiles (15/12/2026): how far the account's other profiles are in each
-- book, read from their "<sha>.state" file on Google Drive when the book page
-- opens (only that book, only then), and shown at once the next time. `profile` is the mark
-- of the files ('' for the legacy profile, whose files have none); `version`
-- is the file's md5, so a file is read again only when it changed.
CREATE TABLE other_states (
  profile TEXT NOT NULL,
  book_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  version TEXT,
  status TEXT,
  progress INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile, book_id)
);
CREATE INDEX other_states_file ON other_states(file_id);

PRAGMA user_version = 25;
