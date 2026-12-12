-- Reading sessions, for the statistics (12/12/2026): how long each sitting
-- with a book lasted while reading and how many pages were turned one by one.
-- They join across devices through Drive (<sha>.sessions), session by session.
CREATE TABLE reading_sessions (
    -- Made at random by the device that read.
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL, -- ms
    ended_at INTEGER NOT NULL,   -- ms
    -- Time reading: pauses longer than the reader allows do not count.
    seconds INTEGER NOT NULL,
    -- Pages turned forward one at a time, in the pages of that layout, and
    -- the share of the book they make, which does not depend on the layout.
    pages INTEGER NOT NULL,
    fraction REAL NOT NULL
);
CREATE INDEX reading_sessions_book ON reading_sessions(book_id, started_at);
ALTER TABLE books ADD COLUMN sessions_dirty INTEGER NOT NULL DEFAULT 0;

PRAGMA user_version = 21;
